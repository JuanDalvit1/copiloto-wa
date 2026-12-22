// Shadow-DOM styles for the panel. Semantic tokens; dark values follow the OS theme.
export const PANEL_CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.fab, .panel {
  --bg: #ffffff; --fg: #111b21; --muted: #54656f; --border: #d1d7db; --surface: #f0f2f5;
  --primary: #00704a; --primary-fg: #ffffff; --danger: #b3261e; --focus: #1d6ef5;
}
@media (prefers-color-scheme: dark) {
  .fab, .panel {
    --bg: #111b21; --fg: #e9edef; --muted: #aebac1; --border: #2a3942; --surface: #202c33;
    --primary: #25d366; --primary-fg: #0b141a; --danger: #ff8a80; --focus: #7fb0ff;
  }
}
.fab {
  position: fixed; right: 20px; bottom: 84px; z-index: 2147483000;
  width: 48px; height: 48px; border-radius: 50%; border: 1px solid var(--border);
  background: var(--primary); color: var(--primary-fg); font-weight: 700; font-size: 14px; cursor: pointer;
  box-shadow: 0 2px 8px rgba(0,0,0,.25);
}
.fab[hidden] { display: none; }
.fab:hover { filter: brightness(1.08); }
.panel {
  position: fixed; right: 20px; bottom: 140px; z-index: 2147483000;
  width: 360px; max-width: calc(100vw - 40px); max-height: calc(100vh - 170px); overflow-y: auto;
  background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 12px;
  box-shadow: 0 8px 28px rgba(0,0,0,.28); font-size: 14px;
}
.panel[hidden] { display: none; }
header { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;
  padding: 12px 14px; border-bottom: 1px solid var(--border); position: sticky; top: 0; background: var(--bg); }
.title { font-weight: 700; font-size: 15px; }
.chat-name { color: var(--muted); font-size: 13px; margin-top: 2px; word-break: break-word; }
section { padding: 10px 14px 12px; border-bottom: 1px solid var(--border); }
section:last-child { border-bottom: 0; }
h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 0 0 8px; }
.section-body { display: flex; flex-direction: column; gap: 8px; }
.row { display: flex; flex-wrap: wrap; gap: 6px; }
button {
  border: 1px solid var(--primary); background: var(--primary); color: var(--primary-fg);
  border-radius: 8px; padding: 6px 10px; font-size: 13px; cursor: pointer;
}
button.ghost { background: transparent; color: var(--fg); border-color: var(--border); }
button.icon { background: transparent; color: var(--muted); border: 0; font-size: 16px; padding: 2px 6px; }
button:hover:not(:disabled) { filter: brightness(1.08); }
button:disabled { opacity: .55; cursor: not-allowed; }
button:focus-visible, textarea:focus-visible, input:focus-visible, .result:focus-visible, .fab:focus-visible {
  outline: 2px solid var(--focus); outline-offset: 2px;
}
textarea, input {
  width: 100%; background: var(--surface); color: var(--fg); border: 1px solid var(--border);
  border-radius: 8px; padding: 6px 8px; font-size: 13px; resize: vertical;
}
.result { background: var(--surface); border-radius: 8px; padding: 8px 10px; white-space: pre-wrap; line-height: 1.45; }
.muted { color: var(--muted); margin: 0; }
.small { font-size: 12px; }
.error { color: var(--danger); margin: 0; font-size: 13px; }
.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.list li { border: 1px solid var(--border); border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.meta { color: var(--muted); font-size: 12px; }
.transcript { margin: 0; white-space: pre-wrap; line-height: 1.4; }
`;
