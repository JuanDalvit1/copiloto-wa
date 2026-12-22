// Service worker: Claude calls, local transcription routing, scheduler and the local MCP bridge.
import Anthropic from '@anthropic-ai/sdk';
import { normalizeSettings, DEFAULT_SETTINGS } from './lib/settings.js';
import { buildSummaryPrompt, buildReplyPrompt, buildTranslatePrompt, buildVoiceSummaryPrompt, isVoice } from './lib/conversation.js';
import { validateScheduled, validateReminder } from './lib/schedule.js';

// ---------- settings ----------
async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return normalizeSettings(settings);
}

// ---------- WhatsApp tab ----------
async function findWaTab() {
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (!tabs.length) throw new Error('Abra o WhatsApp Web neste navegador.');
  return tabs.find((t) => t.active) || tabs[0];
}

async function pageRpc(method, params = {}, timeoutMs = 60_000) {
  const tab = await findWaTab();
  const res = await chrome.tabs.sendMessage(tab.id, { type: 'page-rpc', method, params, timeoutMs });
  if (!res) throw new Error('A aba do WhatsApp não respondeu. Recarregue a aba.');
  if (res.error) throw new Error(res.error);
  return res.result;
}

// ---------- Claude ----------
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

function friendlyApiError(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'Chave da Anthropic inválida. Confira nas configurações.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'A chave não tem permissão para este modelo.';
  if (err instanceof Anthropic.RateLimitError) return 'Limite de uso da API atingido. Tente de novo em instantes.';
  if (err instanceof Anthropic.BadRequestError) return `Pedido recusado pela API: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Sem conexão com a API da Anthropic.';
  if (err instanceof Anthropic.APIError) return `Erro da API (${err.status ?? '?'}): ${err.message}`;
  return err?.message || String(err);
}

async function askClaude({ system, user }) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error('Cadastre sua chave da Anthropic nas configurações.');
  const client = new Anthropic({ apiKey: s.apiKey, dangerouslyAllowBrowser: true });
  const params = {
    model: s.model,
    max_tokens: 8000,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort: s.effort },
  };
  let response;
  try {
    response = FALLBACK_MODELS.has(s.model)
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params);
  } catch (err) {
    throw new Error(friendlyApiError(err));
  }
  if (response.stop_reason === 'refusal') {
    throw new Error('O modelo recusou este pedido.');
  }
  const text = response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
  if (!text) throw new Error('Resposta vazia do modelo.');
  return text;
}

async function runAiTask({ task, chatName, messages, instruction, text }) {
  const s = await getSettings();
  if (task === 'translate') {
    if (!text) throw new Error('Nada para traduzir.');
    return askClaude(buildTranslatePrompt({ text, target: s.translateTarget }));
  }
  if (!Array.isArray(messages) || !messages.length) throw new Error('Conversa sem mensagens.');
  const transcripts = await getTranscripts(messages.filter(isVoice).map((m) => m.id));
  if (task === 'summary') return askClaude(buildSummaryPrompt({ chatName, messages, transcripts }));
  if (task === 'reply') return askClaude(buildReplyPrompt({ chatName, messages, transcripts, instruction }));
  throw new Error(`Tarefa desconhecida: ${task}`);
}

// ---------- transcription ----------
const TR_PREFIX = 'tr:';

const SUMMARY_PREFIX = 'sm:';

async function readByIds(prefix, ids) {
  if (!ids.length) return {};
  const stored = await chrome.storage.local.get(ids.map((id) => prefix + id));
  const out = {};
  for (const id of ids) if (stored[prefix + id]) out[id] = stored[prefix + id];
  return out;
}
const getTranscripts = (ids) => readByIds(TR_PREFIX, ids);

/** Summary of one voice note from its saved transcript. Saved too, so each one is paid for once. */
async function summarizeVoice(msgId) {
  if (!msgId) throw new Error('Áudio inválido.');
  const saved = (await readByIds(SUMMARY_PREFIX, [msgId]))[msgId];
  if (saved) return { text: saved };
  const transcript = (await getTranscripts([msgId]))[msgId];
  if (!transcript) throw new Error('Transcreva o áudio antes de resumir.');
  const text = await askClaude(buildVoiceSummaryPrompt({ transcript }));
  await chrome.storage.local.set({ [SUMMARY_PREFIX + msgId]: text });
  return { text };
}

let creatingOffscreen = null;
async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Rodar o modelo local de transcrição de voz (Whisper).',
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

// The Whisper model holds hundreds of MB in the offscreen document: free it after a few idle minutes.
const ASR_IDLE_ALARM = 'asr-idle';
const ASR_IDLE_MINUTES = 3;
let asrActive = 0;

async function closeIdleOffscreen() {
  if (asrActive > 0 || creatingOffscreen) return;
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) await chrome.offscreen.closeDocument().catch(() => {});
}

async function offscreenCall(payload) {
  asrActive++;
  chrome.alarms.clear(ASR_IDLE_ALARM);
  try {
    return await offscreenCallNow(payload);
  } finally {
    asrActive--;
    if (asrActive === 0) chrome.alarms.create(ASR_IDLE_ALARM, { delayInMinutes: ASR_IDLE_MINUTES });
  }
}

async function offscreenCallNow(payload) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', ...payload });
  if (!res) throw new Error('O transcritor local não respondeu.');
  if (res.error) throw new Error(res.error);
  return res.result;
}

const inflight = new Map();
async function transcribe({ msgId, b64, force = false }) {
  if (!msgId || !b64) throw new Error('Áudio inválido.');
  const cached = force ? {} : await getTranscripts([msgId]);
  if (cached[msgId]) return { text: cached[msgId] };
  if (inflight.has(msgId)) return inflight.get(msgId);
  const job = (async () => {
    const s = await getSettings();
    const { text } = await offscreenCall({ type: 'transcribe', b64, model: s.asrModel, language: s.asrLanguage });
    await chrome.storage.local.set({ [TR_PREFIX + msgId]: text });
    if (force) await chrome.storage.local.remove(SUMMARY_PREFIX + msgId); // it described the old text
    return { text };
  })().finally(() => inflight.delete(msgId));
  inflight.set(msgId, job);
  return job;
}

async function transcribeById(msgId) {
  const cached = await getTranscripts([msgId]);
  if (cached[msgId]) return { text: cached[msgId] };
  const { b64 } = await pageRpc('downloadAudio', { msgId }, 120_000);
  const result = await transcribe({ msgId, b64 });
  const tab = await findWaTab().catch(() => null);
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'transcript-ready', msgId, text: result.text }).catch(() => {});
  return result;
}

// ---------- scheduler ----------
async function getScheduled() {
  const { scheduled } = await chrome.storage.local.get('scheduled');
  return Array.isArray(scheduled) ? scheduled : [];
}

async function saveScheduled(list) {
  // Keep pending items and the last 100 finished ones.
  const pendingItems = list.filter((s) => s.status === 'pending');
  const done = list.filter((s) => s.status !== 'pending').sort((a, b) => b.when - a.when).slice(0, 100);
  await chrome.storage.local.set({ scheduled: [...pendingItems, ...done] });
  const tab = await findWaTab().catch(() => null);
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'scheduled-changed' }).catch(() => {});
}

async function addScheduled(kind, item) {
  const entry = kind === 'reminder' ? validateReminder(item) : validateScheduled(item);
  const list = await getScheduled();
  list.push(entry);
  await saveScheduled(list);
  await chrome.alarms.create(entry.id, { when: entry.when });
  return entry;
}

async function cancelScheduled(id) {
  const list = await getScheduled();
  const item = list.find((s) => s.id === id);
  if (item && item.status === 'pending') item.status = 'cancelled';
  await chrome.alarms.clear(id);
  await saveScheduled(list);
  return { ok: true };
}

function notify(title, message) {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icons/128.png', title, message: message.slice(0, 250) });
}

async function fireScheduled(id) {
  const list = await getScheduled();
  const item = list.find((s) => s.id === id && s.status === 'pending');
  if (!item) return;
  if (item.kind === 'reminder') {
    item.status = 'done';
    notify(`Lembrete${item.chatName ? ` · ${item.chatName}` : ''}`, item.text);
  } else {
    try {
      await pageRpc('sendText', { chatId: item.chatId, text: item.text });
      item.status = 'sent';
      item.sentAt = Date.now();
      notify(`Mensagem enviada para ${item.chatName || 'contato'}`, item.text);
    } catch (err) {
      item.status = 'failed';
      item.error = err.message;
      notify(`Falha ao enviar para ${item.chatName || 'contato'}`, err.message);
    }
  }
  await saveScheduled(list);
}

async function resyncAlarms() {
  const list = await getScheduled();
  const now = Date.now();
  for (const item of list.filter((s) => s.status === 'pending')) {
    if (item.when > now) await chrome.alarms.create(item.id, { when: item.when });
    else if (now - item.when < 10 * 60_000) await fireScheduled(item.id);
    else {
      item.status = 'missed';
      notify('Agendamento perdido', `${item.chatName || ''}: ${item.text}`);
    }
  }
  await saveScheduled(list);
}

// ---------- local MCP bridge ----------
const MCP_ALARM = 'mcp-reconnect';
let ws = null;
let mcpStatus = 'off';
let mcpError = '';
let keepalive = null;

const mcpMethods = {
  async list_chats(p) {
    return pageRpc('listChats', { limit: p.limit ?? 30, unreadOnly: Boolean(p.unread_only), query: p.query || '' });
  },
  async get_active_chat() {
    return pageRpc('getActiveChat');
  },
  async read_messages(p) {
    const msgs = await pageRpc('getMessages', { chatId: p.chat_id, limit: p.limit ?? 40 });
    const tr = await getTranscripts(msgs.filter(isVoice).map((m) => m.id));
    return msgs.map((m) => (tr[m.id] ? { ...m, transcript: tr[m.id] } : m));
  },
  async transcribe_audio(p) {
    return transcribeById(p.message_id);
  },
  async draft_message(p) {
    await pageRpc('setInputText', { chatId: p.chat_id, text: p.text });
    return { ok: true, note: 'Texto colocado no campo de mensagem. Nada foi enviado.' };
  },
  async send_message(p) {
    const s = await getSettings();
    if (!s.mcpAllowSend) throw new Error('Envio via MCP está desligado nas configurações da extensão. Use draft_message.');
    return pageRpc('sendText', { chatId: p.chat_id, text: p.text });
  },
  async schedule_message(p) {
    const s = await getSettings();
    if (!s.mcpAllowSend) throw new Error('Envio via MCP está desligado nas configurações da extensão.');
    const chats = await pageRpc('listChats', { limit: 200, query: '' }).catch(() => []);
    const chat = chats.find((c) => c.id === p.chat_id);
    return addScheduled('message', { chatId: p.chat_id, chatName: chat?.name || '', text: p.text, when: p.send_at });
  },
  async list_scheduled() {
    return (await getScheduled()).filter((s) => s.status === 'pending');
  },
};

function setMcpStatus(status, error = '') {
  mcpStatus = status;
  mcpError = error;
}

async function mcpConnect() {
  const s = await getSettings();
  if (!s.mcpEnabled || !s.mcpToken) {
    if (ws) ws.close();
    ws = null;
    setMcpStatus('off');
    await chrome.alarms.clear(MCP_ALARM);
    return;
  }
  await chrome.alarms.create(MCP_ALARM, { periodInMinutes: 0.5 });
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  setMcpStatus('connecting');
  const url = `ws://127.0.0.1:${s.mcpPort}/?role=extension&token=${encodeURIComponent(s.mcpToken)}`;
  const socket = new WebSocket(url);
  ws = socket;
  socket.onopen = () => {
    setMcpStatus('connected');
    clearInterval(keepalive);
    // Traffic every 20 s keeps the service worker alive while connected (Chrome 116+).
    keepalive = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }));
    }, 20_000);
  };
  socket.onclose = (ev) => {
    if (ws === socket) ws = null;
    clearInterval(keepalive);
    setMcpStatus('error', ev.code === 1008 ? 'Token recusado pelo servidor MCP.' : 'Servidor MCP local não está rodando.');
  };
  socket.onerror = () => {};
  socket.onmessage = async (ev) => {
    let req;
    try {
      req = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (req.type === 'pong' || !req.id || !req.method) return;
    const reply = (body) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ id: req.id, ...body }));
    try {
      const fn = mcpMethods[req.method];
      if (!fn) throw new Error(`Método desconhecido: ${req.method}`);
      reply({ result: await fn(req.params || {}) });
    } catch (err) {
      reply({ error: err?.message || String(err) });
    }
  };
}

// ---------- message router ----------
const handlers = {
  async getPublicSettings() {
    const s = await getSettings();
    return { hasKey: Boolean(s.apiKey), autoTranscribe: s.autoTranscribe, translateTarget: s.translateTarget, model: s.model };
  },
  async getStatus() {
    const s = await getSettings();
    const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
    return { hasKey: Boolean(s.apiKey), waOpen: tabs.length > 0, mcpStatus, mcpError, mcpEnabled: s.mcpEnabled };
  },
  async ai(msg) {
    return { text: await runAiTask(msg) };
  },
  async transcribe(msg) {
    return transcribe(msg);
  },
  async summarizeVoice(msg) {
    return summarizeVoice(msg.msgId);
  },
  async getVoiceData(msg) {
    const ids = Array.isArray(msg.ids) ? msg.ids.slice(0, 500) : [];
    return { transcripts: await getTranscripts(ids), summaries: await readByIds(SUMMARY_PREFIX, ids) };
  },
  async getTranscripts(msg) {
    return getTranscripts(Array.isArray(msg.ids) ? msg.ids.slice(0, 500) : []);
  },
  async schedule(msg) {
    return addScheduled(msg.kind, msg.item || {});
  },
  async listScheduled() {
    return getScheduled();
  },
  async cancelScheduled(msg) {
    return cancelScheduled(msg.id);
  },
  async openOptions() {
    // Settings live in the toolbar popup; fall back to the options dialog if it cannot open.
    try {
      await chrome.action.openPopup();
    } catch {
      await chrome.runtime.openOptionsPage();
    }
    return { ok: true };
  },
  async getAsrState() {
    const { asrState } = await chrome.storage.local.get('asrState');
    return asrState || { state: 'idle' };
  },
  async retryAsrDownload() {
    await chrome.storage.local.remove('asrCached');
    autoDownloadAsr();
    return { ok: true };
  },
  async preloadAsr() {
    const s = await getSettings();
    return offscreenCall({ type: 'preload', model: s.asrModel });
  },
  async testApiKey() {
    const text = await askClaude({ system: 'Responda só com: ok', user: 'teste' });
    return { ok: true, text };
  },
  async mcpReconnect() {
    if (ws) ws.close();
    ws = null;
    await mcpConnect();
    return { status: mcpStatus };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === 'offscreen' || message?.type === 'asr-progress') return false;
  if (sender.id !== chrome.runtime.id) return false;
  const handler = handlers[message?.type];
  if (!handler) return false;
  handler(message)
    .then((result) => sendResponse({ result }))
    .catch((err) => sendResponse({ error: err?.message || String(err) }));
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === MCP_ALARM) mcpConnect();
  else if (alarm.name === ASR_IDLE_ALARM) closeIdleOffscreen();
  else fireScheduled(alarm.name);
});

/** Once: move installs that still have the old default (Whisper Small) to the better one. */
async function migrateAsrModel() {
  const { settings, asrTurboMigrated } = await chrome.storage.local.get(['settings', 'asrTurboMigrated']);
  if (asrTurboMigrated) return;
  await chrome.storage.local.set({ asrTurboMigrated: true });
  if (settings?.asrModel === 'onnx-community/whisper-small') {
    await chrome.storage.local.set({ settings: { ...settings, asrModel: DEFAULT_SETTINGS.asrModel } });
  }
}

/** Voice models take hundreds of MB each: keep only the one in use. */
async function dropOtherModels(model) {
  const cache = await caches.open('transformers-cache');
  for (const req of await cache.keys()) {
    if (req.url.includes('huggingface.co/') && !req.url.includes(`/${model}/`)) await cache.delete(req);
  }
}

// Download the local voice model automatically (once per model), then free its memory.
let asrDownload = null;
function autoDownloadAsr() {
  asrDownload ??= (async () => {
    const s = await getSettings();
    const { asrCached } = await chrome.storage.local.get('asrCached');
    if (asrCached === s.asrModel) {
      await chrome.storage.local.set({ asrState: { state: 'ready', model: s.asrModel } });
      return;
    }
    await chrome.storage.local.set({ asrState: { state: 'downloading', model: s.asrModel } });
    try {
      const r = await offscreenCall({ type: 'preload', model: s.asrModel });
      await chrome.storage.local.set({
        asrCached: s.asrModel,
        asrState: { state: 'ready', model: s.asrModel, device: r?.device },
      });
      await dropOtherModels(s.asrModel).catch(() => {});
    } catch (err) {
      await chrome.storage.local.set({ asrState: { state: 'error', model: s.asrModel, error: err.message } });
    }
  })().finally(() => {
    asrDownload = null;
  });
  return asrDownload;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  mcpConnect();
  if (changes.settings.oldValue?.asrModel !== changes.settings.newValue?.asrModel) autoDownloadAsr();
});

chrome.runtime.onStartup.addListener(() => {
  resyncAlarms();
  mcpConnect();
  autoDownloadAsr();
});
chrome.runtime.onInstalled.addListener(() => {
  resyncAlarms();
  mcpConnect();
  migrateAsrModel().then(autoDownloadAsr);
});
mcpConnect();
