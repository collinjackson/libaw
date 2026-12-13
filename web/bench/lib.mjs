// Shared by web/bench/bench.mjs and goldens.mjs: a static server for the repo and the games, the
// browser, and stand-in sprites for AWBW's art (AWBW's site is never asked for anything).
import { createServer } from 'http';
import { readFileSync, statSync, existsSync } from 'fs';
import { extname, join, resolve, basename } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { deflateSync, gzipSync } from 'zlib';

export const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2), v = argv[i + 1];
    if (v == null || v.startsWith('--')) out[k] = '1'; else { out[k] = v; i++; }
  }
  return out;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.gif': 'image/gif' };
/** Serves the repo at / and the files of `games` at /bench-games/NAME. gzip: text files gzipped
 *  for a client that accepts it, as a real host serves them (for network-throttled loads). */
const gzipped = new Map();
export function serve(games, { gzip = false } = {}) {
  const srv = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = p.startsWith('/bench-games/') ? join(games, basename(p)) : join(ROOT, p);
    if (!file.startsWith(ROOT) && !file.startsWith(games)) { res.writeHead(403); return res.end(); }
    if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    if (gzip && /gzip/.test(req.headers['accept-encoding'] ?? '') && /json|javascript|svg|css|html|wasm/.test(type)) {
      if (!gzipped.has(file)) gzipped.set(file, gzipSync(readFileSync(file)));
      res.writeHead(200, { 'content-type': type, 'content-encoding': 'gzip', 'cache-control': 'no-store' });
      return res.end(gzipped.get(file));
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

/** Playwright: the 'playwright' package, or PLAYWRIGHT=/path/to/playwright-core (with CHROME=). */
export async function chromium() {
  const m = process.env.PLAYWRIGHT ? await import(pathToFileURL(join(process.env.PLAYWRIGHT, 'index.js')).href) : await import('playwright');
  return (m.default ?? m).chromium;
}

/** The browser, set up to draw the same pixels every run: software rendering, sRGB, no LCD text. */
export async function launch(extra = []) {
  return (await chromium()).launch({
    headless: true, executablePath: process.env.CHROME || undefined,
    args: ['--js-flags=--expose-gc', '--enable-precise-memory-info', '--disable-gpu', '--force-color-profile=srgb',
      '--font-render-hinting=none', '--disable-lcd-text', '--disable-font-subpixel-positioning', ...extra],
  });
}

function crc32(b) { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; }
/** An RGBA PNG from a pixel function (x, y) -> [r, g, b, a]. */
export function png(w, h, px) {
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(px(x, y), y * (w * 4 + 1) + 1 + x * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A stand-in for one of AWBW's sprites: 16 wide, 32 tall for its tall buildings and mountains
 *  (so the board's headroom logic sees the shapes it would), in a colour and pattern from the
 *  name, with a border, so a sprite drawn in the wrong place or size shows in a pixel diff. */
const cache = new Map();
export function standIn(url) {
  const name = basename(new URL(url).pathname).replace(/\.\w+$/, '');
  if (cache.has(name)) return cache.get(name);
  let hsh = 2166136261; for (const ch of name) hsh = Math.imul(hsh ^ ch.charCodeAt(0), 16777619) >>> 0;
  const tall = /hq|base|city|airport|port|tower|lab|mountain|silo/i.test(name) && !/^(os|bm|ge|yc|bh|rf|gs|bd|ab|js|ci|pc|tg|pl|ar|wn|aa|ne|sc|uw)[a-z-]*(infantry|mech|tank|recon|apc|artillery|rocket|missile|anti|piperunner|fighter|bomber|stealth|bomb|copter|battleship|cruiser|sub|lander|boat|carrier)/.test(name);
  const w = 16, h = tall ? 32 : 16, unit = /infantry|mech|tank|recon|apc|artillery|rocket|missile|anti|piperunner|fighter|bomber|stealth|bomb|copter|battleship|cruiser|sub|lander|boat|carrier/i.test(name);
  const r = hsh & 255, g = (hsh >> 8) & 255, b = (hsh >> 16) & 255, stripe = 2 + ((hsh >> 24) & 3);
  const buf = png(w, h, (x, y) => {
    if (unit && (x < 3 || x > 12 || y < 3)) return [0, 0, 0, 0];   // units: a smaller shape, transparent around it
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return [70, 64, 58, 255];   // not the screen's background (cracks are told by it)
    return (x + y) % stripe === 0 ? [255 - r, 255 - g, 255 - b, 255] : [r, g, b, 255];
  });
  cache.set(name, buf);
  return buf;
}

/** A GIF89a (global palette of up to 256 [r, g, b], index 0 transparent) from frames of palette
 *  indices, each {px: Uint8Array(w*h), delay: hundredths of a second}; disposal per frame. */
export function gif(w, h, palette, frames, disposal = 2) {
  const bits = Math.max(1, Math.ceil(Math.log2(Math.max(2, palette.length)))), size = 1 << bits;
  const out = [...Buffer.from('GIF89a'), w & 255, w >> 8, h & 255, h >> 8, 0x80 | 0x70 | (bits - 1), 0, 0];
  for (let i = 0; i < size; i++) out.push(...(palette[i] ?? [0, 0, 0]));
  out.push(0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0);   // loop forever
  const minCode = Math.max(2, bits);
  for (const f of frames) {
    out.push(0x21, 0xf9, 4, (disposal << 2) | 1, f.delay & 255, f.delay >> 8, 0, 0);
    out.push(0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, minCode);
    const data = lzw(f.px, minCode);
    for (let i = 0; i < data.length; i += 255) { const c = data.slice(i, i + 255); out.push(c.length, ...c); }
    out.push(0);
  }
  out.push(0x3b);
  return Buffer.from(out);
}
function lzw(px, minCode) {
  const clear = 1 << minCode, eoi = clear + 1, out = [];
  let size = minCode + 1, next = eoi + 1, dict = new Map(), cur = 0, nbits = 0;
  const emit = (c) => { cur |= c << nbits; nbits += size; while (nbits >= 8) { out.push(cur & 255); cur >>>= 8; nbits -= 8; } };
  emit(clear);
  let prefix = px[0];
  for (let i = 1; i < px.length; i++) {
    const k = px[i], key = prefix * 256 + k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next === 4096) { emit(clear); dict = new Map(); size = minCode + 1; next = eoi + 1; }
    else { if (next >= 1 << size) size++; dict.set(key, next++); }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (nbits) out.push(cur & 255);
  return out;
}

/** An animated stand-in, with AWBW's frame counts and timings (read once off three of its GIFs'
 *  headers, 2026-12-12; nothing of AWBW's kept): units 16x16, 4 frames of 160/160/320/160 ms,
 *  disposed to background; owned buildings their declared height, 3 frames of 300/1200/100 ms.
 *  Other terrain stays the still PNG (null here). The stripes shift each frame, so every frame
 *  differs and the browser has to repaint. */
const UNIT_RE = /infantry|mech|tank|recon|apc|artillery|rocket|missile|anti|piperunner|fighter|bomber|stealth|bomb|copter|battleship|cruiser|sub|lander|boat|carrier/i;
const COUNTRY_RE = /^(orangestar|bluemoon|greenearth|yellowcomet|blackhole|redfire|greysky|browndesert|amberblossom|jadesun|cobaltice|pinkcosmos|tealgalaxy|purplelightning|acidrain|whitenova|azureasteroid|noireclipse|silverclaw|umberwilds)/;
const BUILDING_H = [[/hq$/, 31], [/(base|comtower)$/, 25], [/^missilesilo$|lab$/, 24], [/airport$/, 18], [/(city|port)$/, 22]];
const gifCache = new Map();
export function animatedStandIn(url) {
  const name = basename(new URL(url).pathname).replace(/\.\w+$/, '');
  if (gifCache.has(name)) return gifCache.get(name);
  const unit = UNIT_RE.test(name) && !COUNTRY_RE.test(name), owned = COUNTRY_RE.test(name);
  let buf = null;
  if (unit || owned) {
    let hsh = 2166136261; for (const ch of name) hsh = Math.imul(hsh ^ ch.charCodeAt(0), 16777619) >>> 0;
    const r = hsh & 255, g = (hsh >> 8) & 255, b = (hsh >> 16) & 255, stripe = 2 + ((hsh >> 24) & 3);
    const w = 16, h = unit ? 16 : (BUILDING_H.find(([re]) => re.test(name))?.[1] ?? 16);
    const pal = [[0, 0, 0], [70, 64, 58], [r, g, b], [255 - r, 255 - g, 255 - b]];
    const delays = unit ? [16, 16, 32, 16] : [30, 120, 10];
    const frames = delays.map((delay, f) => {
      const px = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let v;
        if (unit && (x < 3 || x > 12 || y < 3 + (f % 2))) v = 0;   // units bob a pixel, as AWBW's march
        else if (x === 0 || y === 0 || x === w - 1 || y === h - 1) v = 1;
        else v = (x + y + f) % stripe === 0 ? 3 : 2;
        px[y * w + x] = v;
      }
      return { px, delay };
    });
    buf = gif(w, h, pal, frames, unit ? 2 : 1);
  }
  gifCache.set(name, buf);
  return buf;
}

/** A browser context whose requests to AWBW's site get the stand-in sprites. */
/** artLatency: ms each stand-in sprite takes to arrive (a real network's), default none.
 *  animated: units and owned buildings as animated GIF stand-ins (animatedStandIn). */
export async function context(browser, { artLatency = 0, animated = false, ...opts } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', ...opts });
  await ctx.route(/^https:\/\/awbw\.amarriner\.com\//, async (route) => {
    if (artLatency) await new Promise((ok) => setTimeout(ok, artLatency));
    const a = animated ? animatedStandIn(route.request().url()) : null;
    route.fulfill({ status: 200, contentType: a ? 'image/gif' : 'image/png', headers: { 'access-control-allow-origin': '*' }, body: a ?? standIn(route.request().url()) });
  });
  return ctx;
}

export const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
export const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
export const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

/** In the viewer: waits until the board's canvases (render=canvas) have every image they need
 *  and have painted, then two frames. */
export async function settled(fr) {
  await fr.waitForFunction(() => {
    const b = window.__replay?.board;
    if (!b) return false;
    const busy = (l) => l && (l.pending > 0 || l.raf || l.isDirty);
    return !busy(b.tlayer) && !busy(b.flayer);
  }, null, { timeout: 30000, polling: 50 });
  await fr.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
}
