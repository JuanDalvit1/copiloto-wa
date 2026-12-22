// WebSocket hub between MCP server processes and the Chrome extension.
// The first process on the port is the host: the extension and other MCP processes (peers) connect to it.
// Later processes (for example Claude Desktop and Claude Code at the same time) run as peers and relay through the host.
import { WebSocketServer, WebSocket } from 'ws';
import { timingSafeEqual } from 'node:crypto';

export const NO_EXTENSION =
  'Extensão não conectada. Abra o Chrome com o WhatsApp Web e ative "Conectar ao servidor MCP local" nas configurações do Copiloto WA.';

function sameToken(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export class Bridge {
  constructor({ port, token, host = '127.0.0.1', log = () => {}, timeoutMs = 120_000 }) {
    this.port = port;
    this.token = token;
    this.host = host;
    this.log = log;
    this.timeoutMs = timeoutMs;
    this.mode = 'idle';
    this.extension = null;
    this.pending = new Map();
    this.seq = 0;
    this.closed = false;
  }

  async start() {
    try {
      await this.#startHost();
      this.mode = 'host';
      this.log(`Hub MCP ouvindo em ws://${this.host}:${this.port}`);
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
      await this.#startPeer();
      this.mode = 'peer';
      this.log(`Porta ${this.port} em uso: conectado como peer ao hub existente.`);
    }
  }

  #startHost() {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ host: this.host, port: this.port, maxPayload: 64 * 1024 * 1024 });
      wss.once('error', reject);
      wss.once('listening', () => {
        wss.off('error', reject);
        wss.on('error', (e) => this.log(`erro no hub: ${e.message}`));
        this.wss = wss;
        resolve();
      });
      wss.on('connection', (socket, req) => this.#onConnection(socket, req));
    });
  }

  #onConnection(socket, req) {
    const url = new URL(req.url, 'ws://local');
    const role = url.searchParams.get('role');
    const origin = req.headers.origin || '';
    if (!sameToken(url.searchParams.get('token'), this.token)) {
      socket.close(1008, 'token');
      return;
    }
    if (role === 'extension' && origin.startsWith('chrome-extension://')) {
      if (this.extension && this.extension !== socket) this.extension.close(1000, 'substituída');
      this.extension = socket;
      this.log('Extensão conectada.');
      socket.on('message', (raw) => this.#onExtensionMessage(socket, raw));
      socket.on('close', () => {
        if (this.extension === socket) this.extension = null;
        this.log('Extensão desconectada.');
      });
      return;
    }
    // Browsers always send Origin, so a web page cannot pose as a peer process.
    if (role === 'peer' && !origin) {
      socket.on('message', (raw) => this.#onPeerMessage(socket, raw));
      return;
    }
    socket.close(1008, 'role');
  }

  #onExtensionMessage(socket, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    const p = msg.id && this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error));
    else p.resolve(msg.result);
  }

  async #onPeerMessage(socket, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg.id || !msg.method) return;
    try {
      const result = await this.#callExtension(msg.method, msg.params);
      socket.send(JSON.stringify({ id: msg.id, result }));
    } catch (err) {
      socket.send(JSON.stringify({ id: msg.id, error: err.message }));
    }
  }

  #track(id, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Tempo esgotado esperando a extensão.'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  #callExtension(method, params = {}) {
    if (!this.extension || this.extension.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(NO_EXTENSION));
    }
    const id = `h${Date.now()}-${++this.seq}`;
    const promise = this.#track(id, this.timeoutMs);
    this.extension.send(JSON.stringify({ id, method, params }));
    return promise;
  }

  #startPeer() {
    return new Promise((resolve, reject) => {
      const url = `ws://${this.host}:${this.port}/?role=peer&token=${encodeURIComponent(this.token)}`;
      const socket = new WebSocket(url);
      socket.once('open', () => {
        this.upstream = socket;
        resolve();
      });
      socket.once('error', reject);
      socket.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        const p = msg.id && this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error));
        else p.resolve(msg.result);
      });
      socket.on('close', (code) => {
        if (this.upstream === socket) this.upstream = null;
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(code === 1008 ? 'Hub recusou o token.' : 'Conexão com o hub caiu.'));
          this.pending.delete(id);
        }
        // The host may have exited: try to take over or reconnect.
        if (!this.closed) setTimeout(() => this.start().catch((e) => this.log(`reconexão falhou: ${e.message}`)), 1000);
      });
    });
  }

  call(method, params = {}) {
    if (this.mode === 'host') return this.#callExtension(method, params);
    if (this.mode === 'peer' && this.upstream?.readyState === WebSocket.OPEN) {
      const id = `p${process.pid}-${Date.now()}-${++this.seq}`;
      const promise = this.#track(id, this.timeoutMs + 5000);
      this.upstream.send(JSON.stringify({ id, method, params }));
      return promise;
    }
    return Promise.reject(new Error('Hub MCP local indisponível. Tente de novo em alguns segundos.'));
  }

  get extensionConnected() {
    return Boolean(this.extension && this.extension.readyState === WebSocket.OPEN);
  }

  async close() {
    this.closed = true;
    this.upstream?.close();
    if (this.wss) {
      for (const c of this.wss.clients) c.terminate();
      await new Promise((r) => this.wss.close(() => r()));
    }
  }
}
