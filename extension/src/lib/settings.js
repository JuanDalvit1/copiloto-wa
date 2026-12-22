// Settings shared by background, options and popup. Stored in chrome.storage.local.

export const DEFAULT_SETTINGS = Object.freeze({
  apiKey: '',
  model: 'claude-opus-5-5',
  effort: 'low',
  asrModel: 'onnx-community/whisper-large-v3-turbo',
  asrLanguage: 'portuguese',
  autoTranscribe: false,
  translateTarget: 'inglês',
  mcpEnabled: false,
  mcpPort: 8787,
  mcpToken: '',
  mcpAllowSend: false,
});

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (melhor qualidade)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (equilíbrio)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (mais barato)' },
];

export const ASR_MODELS = [
  { id: 'onnx-community/whisper-large-v3-turbo', label: 'Whisper Large v3 Turbo (melhor, ~560 MB, pede placa de vídeo)' },
  { id: 'onnx-community/whisper-small', label: 'Whisper Small (~590 MB, erra mais)' },
  { id: 'onnx-community/whisper-base', label: 'Whisper Base (mais leve, erra bastante)' },
];

export const EFFORTS = ['low', 'medium', 'high'];

// Only Portuguese and English are offered.
export const ASR_LANGUAGES = [
  { id: 'portuguese', label: 'Português' },
  { id: 'english', label: 'Inglês' },
];
export const TRANSLATE_TARGETS = [
  { id: 'inglês', label: 'Inglês' },
  { id: 'português', label: 'Português' },
];

/** Merge stored values over defaults, dropping unknown keys and wrong types. */
export function normalizeSettings(stored) {
  const out = { ...DEFAULT_SETTINGS };
  if (!stored || typeof stored !== 'object') return out;
  for (const [key, def] of Object.entries(DEFAULT_SETTINGS)) {
    const value = stored[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== typeof def) continue;
    out[key] = value;
  }
  if (!MODELS.some((m) => m.id === out.model)) out.model = DEFAULT_SETTINGS.model;
  if (!EFFORTS.includes(out.effort)) out.effort = DEFAULT_SETTINGS.effort;
  if (!ASR_MODELS.some((m) => m.id === out.asrModel)) out.asrModel = DEFAULT_SETTINGS.asrModel;
  if (!ASR_LANGUAGES.some((l) => l.id === out.asrLanguage)) out.asrLanguage = DEFAULT_SETTINGS.asrLanguage;
  if (!TRANSLATE_TARGETS.some((l) => l.id === out.translateTarget)) out.translateTarget = DEFAULT_SETTINGS.translateTarget;
  if (!Number.isInteger(out.mcpPort) || out.mcpPort < 1024 || out.mcpPort > 65535) {
    out.mcpPort = DEFAULT_SETTINGS.mcpPort;
  }
  return out;
}
