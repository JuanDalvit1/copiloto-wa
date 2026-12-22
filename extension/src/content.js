// Isolated-world content script on web.whatsapp.com.
// Bridges page.js (WhatsApp internals) and the background worker, and draws the side panel.
import { findBubble, renderVoiceBox, transcriptMaxWidth } from './lib/voice-bubble.js';
import { isVoice, formatTime, lastMessages } from './lib/conversation.js';
import { PANEL_CSS } from './panel-css.js';

const CS = 'copiloto-cs';
const PAGE = 'copiloto-page';
const HISTORY = 40;

// ---------- RPC to page.js ----------
let rpcSeq = 0;
const pending = new Map();

function pageCall(method, params = {}, timeoutMs = 60_000) {
  const id = `${Date.now()}-${++rpcSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Tempo esgotado em ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    window.postMessage({ source: CS, id, method, params }, location.origin);
  });
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.data?.source !== PAGE) return;
  const data = event.data;
  if (data.id && pending.has(data.id)) {
    const p = pending.get(data.id);
    pending.delete(data.id);
    clearTimeout(p.timer);
    if (data.error) p.reject(new Error(data.error));
    else p.resolve(data.result);
    return;
  }
  if (data.event) onPageEvent(data.event, data.data);
});

// ---------- messaging with background ----------
function bg(message) {
  return new Promise((resolve, reject) => {
    // After the extension is reloaded, this old content script is orphaned: fail quietly.
    if (!chrome.runtime?.id) return; // stays pending: the page needs F5 after an extension reload
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) return reject(new Error(lastErr.message));
        if (!response) return reject(new Error('Sem resposta da extensão.'));
        if (response.error) return reject(new Error(response.error));
        resolve(response.result);
      });
    } catch {
      // extension reloaded while this page stayed open: stay pending, the page needs F5
    }
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'page-rpc') {
    pageCall(message.method, message.params, message.timeoutMs)
      .then((result) => sendResponse({ result }))
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }
  if (message?.type === 'transcript-ready') {
    transcripts[message.msgId] = message.text;
    renderAudios();
    injectInline();
  }
  if (message?.type === 'scheduled-changed') refreshScheduled();
  return false;
});

// ---------- state ----------
const state = {
  open: false,
  ready: false,
  chat: null,
  messages: [],
  settings: { hasKey: false, autoTranscribe: false, translateTarget: 'inglês' },
  busy: '',
  aiResult: null, // { kind, text }
  aiError: '',
  audioBusy: new Set(),
  audioErrors: {},
  scheduled: [],
  scheduleError: '',
};
const transcripts = {};
const summaries = {};
const summaryBusy = new Set();
const summaryErrors = {};

// ---------- transcription ----------
async function transcribe(msgId, force = false) {
  if (state.audioBusy.has(msgId) || (transcripts[msgId] && !force)) return;
  state.audioBusy.add(msgId);
  delete state.audioErrors[msgId];
  renderAudios();
  scheduleDecorate();
  try {
    const { b64, mime } = await pageCall('downloadAudio', { msgId }, 120_000);
    const { text } = await bg({ type: 'transcribe', msgId, b64, mime, force });
    transcripts[msgId] = text;
    if (force) delete summaries[msgId];
    injectInline();
  } catch (err) {
    state.audioErrors[msgId] = err.message;
  } finally {
    state.audioBusy.delete(msgId);
    renderAudios();
    scheduleDecorate();
  }
}

async function summarizeVoice(msgId) {
  if (summaryBusy.has(msgId) || summaries[msgId]) return;
  summaryBusy.add(msgId);
  delete summaryErrors[msgId];
  scheduleDecorate();
  try {
    if (!state.settings.hasKey) bg({ type: 'openOptions' }).catch(() => {});
    summaries[msgId] = (await bg({ type: 'summarizeVoice', msgId })).text;
  } catch (err) {
    summaryErrors[msgId] = err.message;
  } finally {
    summaryBusy.delete(msgId);
    scheduleDecorate();
  }
}

// ---------- inside the WhatsApp UI ----------
// Chat rows carry data-id = the short message key (the 3rd part of the full id).
const msgKey = (id) => String(id).split('_')[2] || String(id);
const voiceByKey = new Map(); // key -> full id, or null when the row is not a voice note

// Chat bubble with a sparkle, drawn in the rail's own icon color.
const RAIL_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">' +
  '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" ' +
  'd="M12 3.2a8.6 8.6 0 0 0-7.4 13l-1.2 4.4 4.5-1.2A8.6 8.6 0 1 0 12 3.2z"/>' +
  '<path fill="currentColor" d="M11.6 7.2c.4 2.3 1.5 3.4 3.8 3.8-2.3.4-3.4 1.5-3.8 3.8-.4-2.3-1.5-3.4-3.8-3.8 2.3-.4 3.4-1.5 3.8-3.8z"/>' +
  '<path fill="currentColor" d="M16.1 5.6c.15.8.55 1.2 1.35 1.35-.8.15-1.2.55-1.35 1.35-.15-.8-.55-1.2-1.35-1.35.8-.15 1.2-.55 1.35-1.35z"/>' +
  '</svg>';

function decorateVoiceRow(row, msgId, maxWidth) {
  let bubble = row.__copilotoBubble;
  if (!bubble?.isConnected || !row.contains(bubble)) {
    bubble = findBubble(row); // reads layout once per row
    if (!bubble) return;
    row.__copilotoBubble = bubble;
  }
  renderVoiceBox(bubble, {
    transcript: transcripts[msgId],
    busy: state.audioBusy.has(msgId),
    error: state.audioErrors[msgId],
    maxWidth,
    onClick: () => transcribe(msgId),
    summary: summaries[msgId],
    summaryBusy: summaryBusy.has(msgId),
    summaryError: summaryErrors[msgId],
    onRedo: () => transcribe(msgId, true),
    onSummarize: () => summarizeVoice(msgId),
  });
}

async function decorateChat() {
  if (!state.ready || document.hidden) return;
  const rows = [...document.querySelectorAll('#main [data-id]')];
  const unknown = rows.map((r) => r.getAttribute('data-id')).filter((k) => k && !voiceByKey.has(k));
  if (unknown.length) {
    try {
      const found = await pageCall('voiceIds', { keys: unknown }, 5000);
      const ids = Object.values(found).filter(Boolean);
      if (ids.length) {
        const saved = await bg({ type: 'getVoiceData', ids });
        Object.assign(transcripts, saved.transcripts);
        Object.assign(summaries, saved.summaries);
      }
      for (const [k, v] of Object.entries(found)) voiceByKey.set(k, v);
    } catch {
      return;
    }
  }
  const maxWidth = transcriptMaxWidth(document.getElementById('main')?.clientWidth || 0);
  for (const row of rows) {
    const msgId = voiceByKey.get(row.getAttribute('data-id'));
    if (msgId) decorateVoiceRow(row, msgId, maxWidth);
  }
}
const injectInline = () => scheduleDecorate();

// The Copiloto entry sits in WhatsApp's left navigation rail, at the top of the bottom group
// (just above "Mídia" / "Você"), as one more item of that column.
function findRailAnchor() {
  const items = [...document.querySelectorAll('[data-navbar-item]')];
  const first = items.find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.left < 120 && r.top > window.innerHeight / 2;
  });
  if (!first) return null;
  let item = first;
  while (item.parentElement && item.parentElement.children.length === 1) item = item.parentElement;
  return item.parentElement ? item : null;
}

function ensureRailButton() {
  if (ui.rail?.isConnected) return true;
  const anchor = findRailAnchor();
  if (!anchor) return false;
  const wrap = document.createElement('div');
  wrap.id = 'copiloto-rail';
  wrap.style.cssText = 'display:flex;justify-content:center;margin:4px 0;';
  const shadow = wrap.attachShadow({ mode: 'open' });
  const css = document.createElement('style');
  css.textContent =
    'button{width:40px;height:40px;border-radius:50%;border:0;background:transparent;color:inherit;cursor:pointer;' +
    'display:flex;align-items:center;justify-content:center;padding:0}' +
    'button:hover{background:rgba(134,150,160,.18)}' +
    'button[aria-expanded="true"]{background:rgba(134,150,160,.28)}' +
    'button:focus-visible{outline:2px solid #7fb0ff;outline-offset:2px}' +
    'svg{display:block}';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.title = 'Copiloto';
  btn.setAttribute('aria-label', 'Abrir Copiloto');
  btn.setAttribute('aria-expanded', String(state.open));
  btn.innerHTML = RAIL_ICON;
  btn.addEventListener('click', toggle);
  shadow.append(css, btn);
  anchor.parentElement.insertBefore(wrap, anchor);
  ui.rail = wrap;
  ui.railBtn = btn;
  ui.fab.hidden = true;
  return true;
}

function placePanel() {
  if (ui.rail?.isConnected) {
    const r = ui.rail.getBoundingClientRect();
    Object.assign(ui.panel.style, { left: `${Math.round(r.right + 8)}px`, right: 'auto', bottom: '12px' });
  } else {
    Object.assign(ui.panel.style, { left: '', right: '', bottom: '' });
  }
}

let decorateTimer = null;
function scheduleDecorate() {
  if (decorateTimer) return;
  decorateTimer = setTimeout(() => {
    decorateTimer = null;
    if (!chrome.runtime?.id) return; // extension reloaded: this copy is stale
    ensureRailButton();
    decorateChat();
  }, 300);
}
new MutationObserver(scheduleDecorate).observe(document.body, { childList: true, subtree: true });
document.addEventListener('visibilitychange', scheduleDecorate);
window.addEventListener('resize', scheduleDecorate);
setTimeout(() => {
  if (!ui.rail?.isConnected) ui.fab.hidden = false;
}, 20_000);

// ---------- page events ----------
async function onPageEvent(event, data) {
  if (event === 'ready') {
    state.ready = true;
    scheduleDecorate();
    if (state.open) await loadActiveChat();
    else render();
  } else if (event === 'active_chat') {
    state.chat = data;
    state.aiResult = null;
    state.aiError = '';
    if (state.open) await loadMessages();
  } else if (event === 'new_message' && data) {
    if (state.chat && data.chatId === state.chat.id) {
      state.messages = lastMessages([...state.messages.filter((m) => m.id !== data.id), data], HISTORY);
      renderAudios();
    }
    if (isVoice(data) && !data.fromMe && state.settings.autoTranscribe) transcribe(data.id);
  }
}

async function loadActiveChat() {
  try {
    state.chat = await pageCall('getActiveChat');
  } catch {
    state.chat = null;
  }
  await loadMessages();
}

async function loadMessages() {
  state.messages = [];
  if (state.chat) {
    try {
      state.messages = lastMessages(await pageCall('getMessages', { chatId: state.chat.id, limit: HISTORY }), HISTORY);
      const ids = state.messages.filter(isVoice).map((m) => m.id);
      if (ids.length) Object.assign(transcripts, await bg({ type: 'getTranscripts', ids }));
    } catch (err) {
      state.aiError = err.message;
    }
  }
  render();
  injectInline();
  refreshScheduled();
}

async function refreshSettings() {
  try {
    state.settings = await bg({ type: 'getPublicSettings' });
  } catch {
    /* keep defaults */
  }
}

async function refreshScheduled() {
  try {
    state.scheduled = await bg({ type: 'listScheduled' });
  } catch {
    state.scheduled = [];
  }
  renderSchedule();
}

// ---------- AI actions ----------
async function runAi(task) {
  if (!state.chat) return;
  state.busy = task;
  state.aiError = '';
  state.aiResult = null;
  renderAi();
  try {
    const instruction = ui.instruction.value;
    let payload;
    if (task === 'translate') {
      const last = [...state.messages].reverse().find((m) => !m.fromMe && (m.body || m.caption || transcripts[m.id]));
      if (!last) throw new Error('Nenhuma mensagem recebida com texto para traduzir.');
      payload = { type: 'ai', task, text: last.body || last.caption || transcripts[last.id] };
    } else {
      payload = { type: 'ai', task, chatName: state.chat.name, messages: state.messages, instruction };
    }
    const { text } = await bg(payload);
    state.aiResult = { kind: task, text };
  } catch (err) {
    state.aiError = err.message;
  } finally {
    state.busy = '';
    renderAi();
  }
}

// ---------- UI ----------
const host = document.createElement('div');
host.id = 'copiloto-wa-host';
const root = host.attachShadow({ mode: 'open' });
const ui = {};

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v !== undefined) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

function buildUi() {
  const style = el('style');
  style.textContent = PANEL_CSS;
  ui.fab = el(
    'button',
    { class: 'fab', type: 'button', 'aria-label': 'Abrir Copiloto', 'aria-expanded': 'false', onclick: toggle, hidden: true },
    'IA',
  );
  ui.chatName = el('div', { class: 'chat-name' });
  ui.aiBody = el('div', { class: 'section-body' });
  ui.instruction = el('textarea', {
    rows: 2,
    placeholder: 'Opcional: o que você quer dizer na resposta',
    'aria-label': 'Instrução para a resposta',
  });
  ui.audios = el('div', { class: 'section-body' });
  ui.schedule = el('div', { class: 'section-body' });
  ui.panel = el(
    'aside',
    { class: 'panel', role: 'complementary', 'aria-label': 'Copiloto WA', hidden: true },
    el(
      'header',
      {},
      el('div', {}, el('div', { class: 'title' }, 'Copiloto'), ui.chatName),
      el('button', { class: 'icon', type: 'button', 'aria-label': 'Fechar painel', onclick: toggle }, '✕'),
    ),
    el('section', { 'aria-labelledby': 'cw-ai' }, el('h2', { id: 'cw-ai' }, 'IA'), ui.aiBody),
    el('section', { 'aria-labelledby': 'cw-aud' }, el('h2', { id: 'cw-aud' }, 'Áudios'), ui.audios),
    el('section', { 'aria-labelledby': 'cw-sch' }, el('h2', { id: 'cw-sch' }, 'Agendar'), ui.schedule),
  );
  root.append(style, ui.fab, ui.panel);
  document.body.appendChild(host);
}

async function toggle() {
  state.open = !state.open;
  ui.panel.hidden = !state.open;
  ui.fab.setAttribute('aria-expanded', String(state.open));
  ui.railBtn?.setAttribute('aria-expanded', String(state.open));
  if (state.open) placePanel();
  if (state.open) {
    await refreshSettings();
    await loadActiveChat();
  }
}

function render() {
  ui.chatName.textContent = state.chat ? state.chat.name : state.ready ? 'Nenhuma conversa aberta' : 'WhatsApp carregando…';
  renderAi();
  renderAudios();
  renderSchedule();
}

function renderAi() {
  const b = ui.aiBody;
  b.replaceChildren();
  if (!state.settings.hasKey) {
    b.append(
      el('p', { class: 'muted' }, 'Cadastre sua chave da Anthropic para usar resumo, resposta e tradução.'),
      el('button', { type: 'button', onclick: () => bg({ type: 'openOptions' }) }, 'Abrir configurações'),
    );
    return;
  }
  if (!state.chat) {
    b.append(el('p', { class: 'muted' }, 'Abra uma conversa para usar a IA.'));
    return;
  }
  const disabled = Boolean(state.busy);
  const btn = (task, label) =>
    el('button', { type: 'button', disabled, 'aria-busy': state.busy === task ? 'true' : false, onclick: () => runAi(task) },
      state.busy === task ? 'Gerando…' : label);
  b.append(
    el('div', { class: 'row' }, btn('summary', 'Resumir'), btn('reply', 'Sugerir resposta'), btn('translate', `Traduzir última (${state.settings.translateTarget})`)),
    ui.instruction,
  );
  if (state.aiError) b.append(el('p', { class: 'error', role: 'alert' }, state.aiError));
  if (state.aiResult) {
    const out = el('div', { class: 'result', tabindex: '0' });
    out.textContent = state.aiResult.text;
    const actions = el('div', { class: 'row' },
      el('button', { type: 'button', class: 'ghost', onclick: () => copy(state.aiResult.text) }, 'Copiar'));
    if (state.aiResult.kind !== 'summary') {
      actions.append(el('button', { type: 'button', class: 'ghost', onclick: () => fillComposer(state.aiResult.text) }, 'Colocar no campo'));
    }
    b.append(out, actions);
  }
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    state.aiError = 'Não foi possível copiar.';
    renderAi();
  }
}

async function fillComposer(text) {
  try {
    await pageCall('setInputText', { chatId: state.chat.id, text });
  } catch (err) {
    state.aiError = err.message;
    renderAi();
  }
}

function renderAudios() {
  const b = ui.audios;
  if (!b) return;
  b.replaceChildren();
  if (!state.chat) {
    b.append(el('p', { class: 'muted' }, 'Abra uma conversa para ver os áudios.'));
    return;
  }
  const voices = state.messages.filter(isVoice).reverse();
  if (!voices.length) {
    b.append(el('p', { class: 'muted' }, `Nenhum áudio nas últimas ${HISTORY} mensagens.`));
    return;
  }
  const list = el('ul', { class: 'list' });
  for (const m of voices) {
    const busy = state.audioBusy.has(m.id);
    const meta = `${formatTime(m.t)} · ${m.fromMe ? 'Eu' : m.sender}${m.duration ? ` · ${m.duration}s` : ''}`;
    const item = el('li', {}, el('div', { class: 'meta' }, meta));
    if (transcripts[m.id]) {
      const p = el('p', { class: 'transcript' });
      p.textContent = transcripts[m.id];
      item.append(p);
    } else {
      item.append(
        el('button', { type: 'button', class: 'ghost', disabled: busy, 'aria-busy': busy ? 'true' : false, onclick: () => transcribe(m.id) },
          busy ? 'Transcrevendo no seu computador…' : 'Transcrever'),
      );
    }
    if (state.audioErrors[m.id]) item.append(el('p', { class: 'error', role: 'alert' }, state.audioErrors[m.id]));
    list.append(item);
  }
  b.append(list);
}

function renderSchedule() {
  const b = ui.schedule;
  if (!b) return;
  b.replaceChildren();
  if (!state.chat) {
    b.append(el('p', { class: 'muted' }, 'Abra uma conversa para agendar.'));
    return;
  }
  const when = el('input', { type: 'datetime-local', 'aria-label': 'Data e hora' });
  const text = el('textarea', { rows: 2, placeholder: 'Mensagem ou lembrete', 'aria-label': 'Texto' });
  const submit = async (kind) => {
    state.scheduleError = '';
    try {
      await bg({ type: 'schedule', kind, item: { chatId: state.chat.id, chatName: state.chat.name, text: text.value, when: when.value } });
      text.value = '';
    } catch (err) {
      state.scheduleError = err.message;
    }
    await refreshScheduled();
  };
  b.append(
    when,
    text,
    el('div', { class: 'row' },
      el('button', { type: 'button', onclick: () => submit('message') }, 'Agendar mensagem'),
      el('button', { type: 'button', class: 'ghost', onclick: () => submit('reminder') }, 'Criar lembrete')),
    el('p', { class: 'muted small' }, 'Mensagens agendadas só saem com o WhatsApp Web aberto neste navegador.'),
  );
  if (state.scheduleError) b.append(el('p', { class: 'error', role: 'alert' }, state.scheduleError));
  const mine = state.scheduled.filter((s) => s.chatId === state.chat.id && s.status === 'pending');
  if (!mine.length) {
    b.append(el('p', { class: 'muted' }, 'Nada agendado nesta conversa.'));
    return;
  }
  const list = el('ul', { class: 'list' });
  for (const s of mine) {
    const label = `${new Date(s.when).toLocaleString('pt-BR')} · ${s.kind === 'reminder' ? 'Lembrete' : 'Mensagem'}`;
    const p = el('p', { class: 'transcript' });
    p.textContent = s.text;
    list.append(
      el('li', {}, el('div', { class: 'meta' }, label), p,
        el('button', { type: 'button', class: 'ghost', onclick: async () => { await bg({ type: 'cancelScheduled', id: s.id }); refreshScheduled(); } }, 'Cancelar')),
    );
  }
  b.append(list);
}

// ---------- boot ----------
buildUi();
render();
refreshSettings().then(render);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) refreshSettings().then(render);
});
// The page's one-shot 'ready' event can be missed (slow load, tab restored, page script late),
// so poll the page status until WhatsApp Web reports ready.
(function pollReady(attempt = 0) {
  if (state.ready) return;
  pageCall('status', {}, 3000)
    .then((s) => {
      if (s.ready && !state.ready) onPageEvent('ready');
    })
    .catch(() => {})
    .finally(() => {
      if (!state.ready) setTimeout(() => pollReady(attempt + 1), attempt < 30 ? 1000 : 5000);
    });
})();
