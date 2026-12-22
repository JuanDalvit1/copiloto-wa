// Transcript area inside a WhatsApp voice-note bubble. DOM only: no extension APIs.

const PLAY = 'button[aria-label*="voz" i], button[aria-label*="voice" i], button[aria-label*="áudio" i]';
const ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h7"/><path d="M17 15v6M20 18h-6"/></svg>';

const SPARKLE =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="#21c063" style="flex:none">' +
  '<path d="M10 4c.9 5 3 7.1 8 8-5 .9-7.1 3-8 8-.9-5-3-7.1-8-8 5-.9 7.1-3 8-8z"/><path d="M19 2c.35 1.9 1.1 2.65 3 3-1.9.35-2.65 1.1-3 3-.35-1.9-1.1-2.65-3-3 1.9-.35 2.65-1.1 3-3z"/></svg>';
const REDO =
  '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5v6h-6"/></svg>';
const MIN_CHARS_TO_SUMMARIZE = 80; // shorter transcripts are already a summary
// Room beside the player for the actions plus WhatsApp's hover menu arrow in the corner.
const ROOM_FULL = 215;
const ROOM_REDO_ONLY = 90;

const isPainted = (style) => !/^(transparent|rgba\(.*,\s*0\))$/.test(style.backgroundColor);

/** The element that paints the bubble background, so what we add is drawn inside the bubble. */
export function findBubble(row) {
  const play = row.querySelector(PLAY);
  for (let node = play?.parentElement; node && node !== row; node = node.parentElement) {
    if (!isPainted(getComputedStyle(node))) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width >= 200 && rect.height >= 40) return node; // skip small painted controls
  }
  return null;
}

function createButton(css, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.style.cssText = 'align-items:center;gap:6px;color:inherit;font:inherit;font-size:13px;line-height:18px;' + css;
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    onClick();
  });
  btn.addEventListener('focus', () => {
    if (btn.matches(':focus-visible')) btn.style.outline = '2px solid #7fb0ff';
  });
  btn.addEventListener('blur', () => (btn.style.outline = 'none'));
  return btn;
}

function setButton(btn, { visible, busy, icon, label, title }) {
  // Inline display on purpose: an inline "inline-flex" would win over the hidden attribute.
  btn.style.display = visible ? 'inline-flex' : 'none';
  btn.disabled = Boolean(busy);
  btn.style.cursor = busy ? 'progress' : 'pointer';
  btn.style.opacity = busy ? '0.7' : '1';
  btn.setAttribute('aria-busy', String(Boolean(busy)));
  btn.title = title || '';
  btn.innerHTML = icon;
  btn.append(label);
}

function createBox(bubble, { onClick, onSummarize, onRedo }) {
  const box = document.createElement('div');
  box.className = 'copiloto-tr';
  box.dataset.player = String(bubble.clientWidth); // bubble width before we widen it = the player's
  // As wide as the text needs, up to max-width (set on render); never narrower than the player.
  box.style.cssText =
    'position:relative;box-sizing:border-box;width:max-content;min-width:100%;flex:0 0 100%;padding:0 9px 8px;color:inherit;text-align:left;';
  const btn = createButton('padding:4px 0;border:0;border-radius:4px;background:none;', onClick);
  const text = document.createElement('div');
  // Same size and rhythm as a WhatsApp text message.
  text.style.cssText =
    'padding-top:6px;border-top:1px solid rgba(134,150,160,.25);font-size:14.2px;line-height:19px;' +
    'white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;cursor:text;';
  const sumBtn = createButton(
    'padding:5px 12px;border:0;border-radius:16px;background:rgba(134,150,160,.2);white-space:nowrap;',
    onSummarize,
  );
  const redoBtn = createButton('padding:7px;border:0;border-radius:16px;background:rgba(134,150,160,.2);', onRedo);
  const actions = document.createElement('div');
  actions.style.cssText = 'gap:6px;align-items:center;';
  actions.append(sumBtn, redoBtn);
  const summary = document.createElement('div');
  summary.setAttribute('role', 'status');
  summary.style.cssText =
    'padding:7px 10px 8px;border-left:3px solid #21c063;border-radius:6px;background:rgba(33,192,99,.13);' +
    'font-size:14.2px;line-height:19px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;cursor:text;';
  box.append(btn, text, actions, summary);
  const style = getComputedStyle(bubble);
  if (style.display.includes('flex') && style.flexDirection.startsWith('row')) bubble.style.flexWrap = 'wrap';
  bubble.appendChild(box);
  return box;
}

/** Widest transcript for a chat pane: 65% of it, like WhatsApp's text messages, up to a readable line. */
export const transcriptMaxWidth = (paneWidth) => Math.round(Math.min(680, paneWidth * 0.65));

/**
 * Show the "Transcrever" action, or the transcript in its place once it exists. With a transcript, add a
 * "Resumir" button beside the player; the summary goes in a highlighted block under the transcript.
 */
export function renderVoiceBox(bubble, props) {
  const { transcript, busy, error, maxWidth, summary, summaryBusy, summaryError } = props;
  const box = bubble.querySelector(':scope > .copiloto-tr') || createBox(bubble, props);
  const state = JSON.stringify([transcript, Boolean(busy), error, maxWidth, summary, Boolean(summaryBusy), summaryError]);
  if (box.dataset.state === state) return box; // unchanged: no DOM writes, so no observer loop
  box.dataset.state = state;
  const [btn, text, actions, sumBox] = box.children;
  const [sumBtn, redoBtn] = actions.children;
  box.style.maxWidth = `${maxWidth}px`;

  setButton(btn, {
    visible: !transcript,
    busy,
    icon: ICON,
    label: busy ? 'Transcrevendo…' : error ? 'Falhou. Tentar de novo' : 'Transcrever',
    title: error ? `Falhou: ${error}` : '',
  });

  text.style.display = transcript ? 'block' : 'none';
  text.textContent = transcript || '';
  // WhatsApp pins the time to the bubble's bottom-right corner: keep the last line clear of it.
  const spacer = document.createElement('span');
  spacer.style.cssText = 'display:inline-block;width:112px;height:1px;';
  text.append(spacer);

  const canSummarize = Boolean(transcript) && !summary && transcript.length >= MIN_CHARS_TO_SUMMARIZE;
  setButton(sumBtn, {
    visible: canSummarize && !busy,
    busy: summaryBusy,
    icon: SPARKLE,
    label: summaryBusy ? 'Resumindo…' : summaryError ? 'Tentar de novo' : 'Resumir',
  });
  const redoLabel = error ? `Falhou: ${error}. Tentar de novo` : 'Transcrever de novo';
  setButton(redoBtn, { visible: !summaryBusy, busy, icon: REDO, label: busy ? 'Refazendo…' : '', title: redoLabel });
  redoBtn.setAttribute('aria-label', busy ? 'Refazendo a transcrição' : redoLabel);
  redoBtn.style.color = error ? '#f15c6d' : 'inherit';

  // Right of the contact photo when the bubble has room; under the transcript in a narrow window.
  const player = Number(box.dataset.player);
  const width = player + (canSummarize || busy ? ROOM_FULL : ROOM_REDO_ONLY);
  const beside = maxWidth >= width;
  box.style.minWidth = transcript && beside ? `max(100%, ${width}px)` : '100%';
  Object.assign(actions.style, {
    display: transcript ? 'flex' : 'none',
    position: beside ? 'absolute' : 'static',
    left: beside ? `${player + 8}px` : '',
    bottom: beside ? 'calc(100% + 20px)' : '',
    margin: beside ? '' : '6px 0 16px',
  });

  const shown = summary || summaryError;
  sumBox.style.display = shown ? 'block' : 'none';
  sumBox.style.margin = '8px 0 14px'; // room for the time under the block
  sumBox.style.borderLeftColor = summary ? '#21c063' : '#f15c6d';
  sumBox.style.background = summary ? 'rgba(33,192,99,.13)' : 'rgba(241,92,109,.13)';
  const label = document.createElement('div');
  label.style.cssText = 'display:flex;align-items:center;gap:5px;font-weight:600;font-size:12.5px;margin-bottom:2px;';
  if (summary) label.innerHTML = SPARKLE;
  label.append(summary ? 'Resumo' : 'Não deu para resumir');
  sumBox.replaceChildren(label, shown || '');
  return box;
}
