// Toolbar popup: status plus every setting. Changes save on their own (the popup closes on blur).
import { normalizeSettings, MODELS, ASR_MODELS, ASR_LANGUAGES, TRANSLATE_TARGETS } from './lib/settings.js';

const $ = (id) => document.getElementById(id);
const FIELDS = ['apiKey', 'model', 'effort', 'translateTarget', 'asrModel', 'asrLanguage', 'autoTranscribe', 'mcpEnabled', 'mcpPort', 'mcpToken', 'mcpAllowSend'];

function bg(message) {
  return chrome.runtime.sendMessage(message).then((res) => {
    if (!res) throw new Error('Sem resposta da extensão.');
    if (res.error) throw new Error(res.error);
    return res.result;
  });
}

function fillSelect(select, items) {
  select.replaceChildren(...items.map((m) => new Option(m.label, m.id)));
}

function readForm() {
  const out = {};
  for (const f of FIELDS) {
    const input = $(f);
    if (input.type === 'checkbox') out[f] = input.checked;
    else if (input.type === 'number') out[f] = Number.parseInt(input.value, 10);
    else out[f] = input.value.trim();
  }
  return normalizeSettings(out);
}

let saveTimer = null;
async function save() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    await chrome.storage.local.set({ settings: readForm() });
    $('saveStatus').textContent = 'Salvo.';
  } catch (err) {
    $('saveStatus').textContent = `Erro ao salvar: ${err.message}`;
  }
}
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}

// ---------- status ----------
function item(ok, text) {
  const li = document.createElement('li');
  li.className = ok ? 'ok' : 'warn';
  li.textContent = `${ok ? '●' : '○'} ${text}`;
  return li;
}

async function refreshStatus() {
  try {
    const s = await bg({ type: 'getStatus' });
    const mcp = {
      off: 'MCP local desligado',
      connecting: 'MCP local conectando…',
      connected: 'MCP local conectado',
      error: `MCP: ${s.mcpError || 'erro'}`,
    }[s.mcpStatus];
    $('status').replaceChildren(
      item(s.waOpen, s.waOpen ? 'WhatsApp Web aberto' : 'WhatsApp Web fechado'),
      item(s.hasKey, s.hasKey ? 'Chave da Anthropic cadastrada' : 'Sem chave da Anthropic'),
    );
    $('mcpStatus').textContent = mcp;
  } catch (err) {
    $('status').replaceChildren(item(false, err.message));
  }
}

// ---------- voice model (downloads on its own) ----------
function showAsr(st) {
  const text = {
    idle: 'O modelo baixa sozinho em instantes.',
    downloading: 'Baixando o modelo de voz… pode levar alguns minutos.',
    ready: `Modelo pronto${st.device === 'webgpu' ? ' (GPU)' : ''}. Funciona offline.`,
    error: `Falha ao baixar: ${st.error || 'erro'}`,
  }[st.state];
  $('asrStatus').textContent = text || '';
  $('asrRetry').hidden = st.state !== 'error';
  $('asrBar').hidden = st.state !== 'downloading';
  if (st.state === 'ready') $('asrBar').value = 100;
}

const progressByFile = new Map();
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'asr-progress') return false;
  if (msg.file && typeof msg.progress === 'number') progressByFile.set(msg.file, msg.progress);
  const values = [...progressByFile.values()];
  if (values.length) {
    $('asrBar').hidden = false;
    $('asrBar').value = values.reduce((a, b) => a + b, 0) / values.length;
  }
  return false;
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.asrState?.newValue) showAsr(changes.asrState.newValue);
});

// ---------- events ----------
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  save();
});
$('form').addEventListener('change', save);
$('form').addEventListener('input', (e) => {
  if (e.target.matches('input[type=password], input[type=number]')) saveSoon();
});
window.addEventListener('pagehide', () => {
  if (saveTimer) save();
});

$('testKey').addEventListener('click', async () => {
  const btn = $('testKey');
  const status = $('testKeyStatus');
  btn.disabled = true;
  status.textContent = 'Testando…';
  try {
    await save();
    await bg({ type: 'testApiKey' });
    status.textContent = 'Chave funcionando.';
  } catch (err) {
    status.textContent = err.message;
  } finally {
    btn.disabled = false;
    refreshStatus();
  }
});

$('asrRetry').addEventListener('click', async () => {
  progressByFile.clear();
  showAsr({ state: 'downloading' });
  await bg({ type: 'retryAsrDownload' }).catch((err) => showAsr({ state: 'error', error: err.message }));
});

$('mcpReconnect').addEventListener('click', async () => {
  await save();
  await bg({ type: 'mcpReconnect' }).catch(() => {});
  setTimeout(refreshStatus, 800);
});

$('openWa').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (tab) await chrome.tabs.update(tab.id, { active: true });
  else await chrome.tabs.create({ url: 'https://web.whatsapp.com/' });
  window.close();
});

// ---------- boot ----------
async function load() {
  fillSelect($('model'), MODELS);
  fillSelect($('asrModel'), ASR_MODELS);
  fillSelect($('asrLanguage'), ASR_LANGUAGES);
  fillSelect($('translateTarget'), TRANSLATE_TARGETS);
  const { settings } = await chrome.storage.local.get('settings');
  const s = normalizeSettings(settings);
  for (const f of FIELDS) {
    const input = $(f);
    if (input.type === 'checkbox') input.checked = s[f];
    else input.value = s[f];
  }
  showAsr(await bg({ type: 'getAsrState' }).catch(() => ({ state: 'idle' })));
  refreshStatus();
}

load();
setInterval(refreshStatus, 3000);
