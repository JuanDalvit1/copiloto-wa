import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { Bridge, NO_EXTENSION } from '../bridge.js';

const TOKEN = 'a'.repeat(48);
let nextPort = 38700 + Math.floor(Math.random() * 500);

function fakeExtension(port, { token = TOKEN, origin = 'chrome-extension://abc' } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?role=extension&token=${token}`, { origin });
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (!msg.id) return;
      if (msg.method === 'list_chats') ws.send(JSON.stringify({ id: msg.id, result: [{ id: '1@c.us', name: 'Ana' }] }));
      else ws.send(JSON.stringify({ id: msg.id, error: `sem ${msg.method}` }));
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function closedWith(ws) {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)));
}

async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timeout');
}

test('host relays calls to the extension and returns results and errors', async () => {
  const port = nextPort++;
  const host = new Bridge({ port, token: TOKEN });
  await host.start();
  assert.equal(host.mode, 'host');
  await assert.rejects(host.call('list_chats'), { message: NO_EXTENSION });
  const ext = await fakeExtension(port);
  await waitFor(() => host.extensionConnected);
  assert.deepEqual(await host.call('list_chats', {}), [{ id: '1@c.us', name: 'Ana' }]);
  await assert.rejects(host.call('nada'), /sem nada/);
  ext.close();
  await host.close();
});

test('second process becomes a peer and relays through the host', async () => {
  const port = nextPort++;
  const host = new Bridge({ port, token: TOKEN });
  await host.start();
  const ext = await fakeExtension(port);
  await waitFor(() => host.extensionConnected);
  const peer = new Bridge({ port, token: TOKEN });
  await peer.start();
  assert.equal(peer.mode, 'peer');
  assert.deepEqual(await peer.call('list_chats'), [{ id: '1@c.us', name: 'Ana' }]);
  await peer.close();
  ext.close();
  await host.close();
});

test('rejects wrong token, web-page origins and peers with an Origin header', async () => {
  const port = nextPort++;
  const host = new Bridge({ port, token: TOKEN });
  await host.start();
  const bad = new WebSocket(`ws://127.0.0.1:${port}/?role=extension&token=wrong`, { origin: 'chrome-extension://abc' });
  assert.equal(await closedWith(bad), 1008);
  const page = new WebSocket(`ws://127.0.0.1:${port}/?role=extension&token=${TOKEN}`, { origin: 'https://evil.example' });
  assert.equal(await closedWith(page), 1008);
  const fakePeer = new WebSocket(`ws://127.0.0.1:${port}/?role=peer&token=${TOKEN}`, { origin: 'https://evil.example' });
  assert.equal(await closedWith(fakePeer), 1008);
  assert.equal(host.extensionConnected, false);
  await host.close();
});
