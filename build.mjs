// Builds the unpacked extension into extension/dist. Usage: node build.mjs
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, 'extension', 'src');
const out = path.join(here, 'extension', 'dist');
const nm = path.join(here, 'node_modules');

// wa-js probes for WhatsApp internals and logs console.error/warn when this WhatsApp version lacks one.
// Chrome lists those as extension errors, so log the probes at debug level. Real errors stay as they are.
async function patchedWaJs() {
  let code = await readFile(path.join(nm, '@wppconnect', 'wa-js', 'dist', 'wppconnect-wa.js'), 'utf8');
  const patches = [
    [/console\.error\((\w)\)(,(?:void)?\(0,\w\.trackException\)\(\1\))/g, 'console.debug($1)$2', 4],
    [/console\.warn\(("\w+ function is not available")\)/g, 'console.debug($1)', 4],
  ];
  for (const [pattern, replacement, expected] of patches) {
    const found = code.match(pattern)?.length ?? 0;
    if (found !== expected) throw new Error(`wa-js mudou: ${pattern} achou ${found}, esperado ${expected}. Revise o patch.`);
    code = code.replace(pattern, replacement);
  }
  return `/* Modified by Copiloto WA: missing-module probes log at debug level. */\n${code}`;
}

await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, 'vendor'), { recursive: true });
await mkdir(path.join(out, 'ort'), { recursive: true });
await mkdir(path.join(out, 'icons'), { recursive: true });

const common = { bundle: true, platform: 'browser', target: 'chrome116', logLevel: 'warning', legalComments: 'none' };
await build({ ...common, entryPoints: [path.join(src, 'content.js')], outfile: path.join(out, 'content.js'), format: 'iife' });
for (const name of ['background', 'offscreen', 'popup']) {
  await build({ ...common, entryPoints: [path.join(src, `${name}.js`)], outfile: path.join(out, `${name}.js`), format: 'esm' });
}

for (const f of ['manifest.json', 'page.js', 'offscreen.html', 'popup.html', 'pages.css', 'pre.js']) {
  await cp(path.join(src, f), path.join(out, f));
}
await writeFile(path.join(out, 'vendor', 'wppconnect-wa.js'), await patchedWaJs());
await cp(path.join(nm, '@wppconnect', 'wa-js', 'LICENSE'), path.join(out, 'vendor', 'LICENSE-wa-js.txt')).catch(() => {});
for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
  await cp(path.join(nm, 'onnxruntime-web', 'dist', f), path.join(out, 'ort', f));
}

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// Original icon: green chat bubble with a white AI sparkle (no third-party art). 4x4 supersampled.
function inBubble(u, v) {
  const dx = u - 0.5;
  const dy = v - 0.46;
  if (dx * dx + dy * dy <= 0.4 * 0.4) return true;
  // tail at the bottom-left: triangle (0.13,0.93) (0.2,0.66) (0.42,0.8)
  const [ax, ay, bx, by, cx, cy] = [0.13, 0.93, 0.2, 0.66, 0.42, 0.8];
  const s1 = (bx - ax) * (v - ay) - (by - ay) * (u - ax);
  const s2 = (cx - bx) * (v - by) - (cy - by) * (u - bx);
  const s3 = (ax - cx) * (v - cy) - (ay - cy) * (u - cx);
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
}
function inStar(u, v, cx, cy, a) {
  const x = Math.abs(u - cx) / a;
  const y = Math.abs(v - cy) / a;
  return Math.sqrt(x) + Math.sqrt(y) <= 1;
}
function icon(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const SS = 4;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let cover = 0;
      let white = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / size;
          const v = (y + (sy + 0.5) / SS) / size;
          if (!inBubble(u, v)) continue;
          cover++;
          if (inStar(u, v, 0.47, 0.49, 0.25) || inStar(u, v, 0.7, 0.27, 0.1)) white++;
        }
      }
      const i = y * (size * 4 + 1) + 1 + x * 4;
      const t = y / (size - 1); // vertical gradient #3fe07f -> #0a8a4a
      const g = [63 + (10 - 63) * t, 224 + (138 - 224) * t, 127 + (74 - 127) * t];
      const w = cover ? white / cover : 0;
      raw[i] = Math.round(g[0] + (255 - g[0]) * w);
      raw[i + 1] = Math.round(g[1] + (255 - g[1]) * w);
      raw[i + 2] = Math.round(g[2] + (255 - g[2]) * w);
      raw[i + 3] = Math.round((255 * cover) / (SS * SS));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
for (const s of [16, 48, 128]) await writeFile(path.join(out, 'icons', `${s}.png`), icon(s));

console.log(`Build pronto em ${out}`);
