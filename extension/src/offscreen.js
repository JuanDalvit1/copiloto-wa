// Offscreen document: local speech-to-text with Whisper (transformers.js + ONNX Runtime Web).
// Weights download once from Hugging Face into Cache Storage; after that it works offline.
import { env, pipeline } from '@huggingface/transformers';

// Chrome on Windows warns that the WebGPU powerPreference option is ignored (crbug.com/369219127).
// ONNX Runtime passes that option itself; the warning is harmless, so drop only that line.
const warn = console.warn;
console.warn = (...args) => {
  if (typeof args[0] === 'string' && args[0].includes('powerPreference option is currently ignored')) return;
  warn(...args);
};

env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = false; // blob-URL import of the wasm factory is blocked by the extension CSP
env.backends.onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.mjs'),
  wasm: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.wasm'),
};

let current = null; // { model, device, promise }

async function getAdapter() {
  try {
    return (await navigator.gpu?.requestAdapter()) || null;
  } catch {
    return null;
  }
}

/** Weights to load. Large v3 Turbo in full precision is over 3 GB, so it always runs quantized to 4 bits. */
function pickDtype(model, adapter) {
  if (!adapter) return 'q8';
  if (model.includes('large')) return adapter.features.has('shader-f16') ? 'q4f16' : 'q4';
  return { encoder_model: 'fp32', decoder_model_merged: 'q4' };
}

function sendProgress(model, p) {
  if (p?.status !== 'progress' && p?.status !== 'done' && p?.status !== 'ready') return;
  chrome.runtime.sendMessage({ type: 'asr-progress', model, file: p.file, progress: p.progress, status: p.status }).catch(() => {});
}

async function getPipeline(model) {
  if (current?.model === model) return current.promise;
  const adapter = await getAdapter();
  const device = adapter ? 'webgpu' : 'wasm';
  const dtype = pickDtype(model, adapter);
  const promise = pipeline('automatic-speech-recognition', model, {
    device,
    dtype,
    progress_callback: (p) => sendProgress(model, p),
  });
  current = { model, device, promise };
  promise.catch(() => {
    if (current?.promise === promise) current = null;
  });
  return promise;
}

function base64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/** Decode any audio WhatsApp sends (ogg/opus, mp4, mpeg) into 16 kHz mono Float32. */
async function decodeTo16kMono(buffer) {
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    const audio = await ctx.decodeAudioData(buffer);
    if (audio.numberOfChannels === 1) return audio.getChannelData(0);
    const out = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < data.length; i++) out[i] += data[i] / audio.numberOfChannels;
    }
    return out;
  } finally {
    ctx.close();
  }
}

async function transcribe({ b64, model, language }) {
  const samples = await decodeTo16kMono(base64ToArrayBuffer(b64));
  if (!samples.length) throw new Error('Áudio vazio.');
  const asr = await getPipeline(model);
  const out = await asr(samples, {
    language: language || 'portuguese',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  });
  const text = (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text || '').trim();
  return { text: text || '(sem fala detectada)', device: current?.device };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return false;
  const run =
    message.type === 'transcribe'
      ? transcribe(message)
      : message.type === 'preload'
        ? getPipeline(message.model).then(() => ({ ok: true, device: current?.device }))
        : Promise.reject(new Error(`Tipo desconhecido: ${message.type}`));
  run.then((result) => sendResponse({ result })).catch((err) => sendResponse({ error: err?.message || String(err) }));
  return true;
});
