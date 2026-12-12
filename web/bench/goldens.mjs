// Goldens: the board drawn with render=canvas must match the SVG board, and the SVG board must
// match its saved screenshots (web/bench/goldens/*.png, libaw's own art and synthetic games only).
//
//   node web/bench/goldens.mjs --games DIR [--out DIR] [--update] [--golden-dir web/bench/goldens]
//
// For each case (a game storyboard in DIR, a moment in it, viewer flags), the board element is
// screenshotted in both modes and compared pixel by pixel, in the browser. A pixel "differs" when
// any channel differs; the report gives the exact-match share, the mean and max channel difference,
// and the share of pixels off by more than TOL (see below). AWBW's art is drawn from stand-in
// sprites (lib.mjs: AWBW's site is never asked), so the AWBW-art cases test placement, size and
// layering, not AWBW's pixels; their images are never saved as goldens.
//
// Tolerance: canvas mode paints each libaw sprite as an image rasterised at the tile's screen
// size, where SVG rasterises the vector directly; edges where a tile ends mid-pixel are blended
// differently. So a case passes when at most MAX_OFF of its pixels differ by more than TOL in any
// channel. Exact equality is reported too.
import { readdirSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, serve, launch, context, settled, ROOT } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench');
const OUT = resolve(args.out ?? join(GAMES, 'goldens-out'));
const GOLD = resolve(args['golden-dir'] ?? join(ROOT, 'web/bench/goldens'));
const TOL = Number(args.tol ?? 48), MAX_OFF = Number(args['max-off'] ?? 0.01);   // channel levels; share of pixels
const GOLD_TOL = Number(args['gold-tol'] ?? 8), GOLD_MAX_OFF = Number(args['gold-max-off'] ?? 0.002);
mkdirSync(OUT, { recursive: true });

const BASE = { capture: '1', face: 'sides', pad: 'even', cap: 'numbers' };
// Variants: each crossed with the moments below. golden: the SVG screenshot is kept in the repo.
const VARIANTS = [
  { name: 'libaw', flags: { art: 'libaw' }, golden: true },
  { name: 'libaw-hp', flags: { art: 'libaw', hp: 'bars' }, golden: true },
  { name: 'libaw-fog', flags: { art: 'libaw', fog: '1' }, fog: true, golden: true },
  { name: 'awbw-standin', flags: { art: 'awbw', anim: '0' } },
  { name: 'awbw-standin-hp', flags: { art: 'awbw', anim: '0', hp: 'bars' } },
];
const MOMENTS = [0.15, 0.5, 0.85];   // shares of the game's actions (mid-turn: units that moved are dimmed)

async function compare(page, a, b) {
  return page.evaluate(async ([a, b, tol]) => {
    const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
    const px = (im) => { const c = new OffscreenCanvas(w, h), x = c.getContext('2d'); x.drawImage(im, 0, 0); return x.getImageData(0, 0, w, h).data; };
    const da = px(ia), db = px(ib);
    const out = new ImageData(w, h);
    let same = 0, off = 0, sum = 0, max = 0;
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
      if (d === 0) same++; if (d > tol) off++;
      sum += d; if (d > max) max = d;
      // The diff image: the SVG board faded, differences in red by size.
      const g = (da[i] + da[i + 1] + da[i + 2]) / 3;
      out.data.set(d ? [255, Math.max(0, 200 - d * 2), Math.max(0, 200 - d * 2), 255] : [g * 0.35 + 160, g * 0.35 + 160, g * 0.35 + 160, 255], i);
    }
    const n = da.length / 4, c = new OffscreenCanvas(w, h);
    c.getContext('2d').putImageData(out, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/png' });
    const diff = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
    return { w, h, same: same / n, off: off / n, mean: sum / n, max, sizeMatch: ia.width === ib.width && ia.height === ib.height, diff };
  }, [a, b, args.tolNow ?? TOL]);
}

const dataUrl = (buf) => `data:image/png;base64,${buf.toString('base64')}`;

async function shot(browser, base, game, flags, at, render) {
  const ctx = await context(browser, { viewport: { width: 1000, height: 1000 } });
  const page = await ctx.newPage();
  const p = new URLSearchParams({ ...BASE, ...flags, game: `/bench-games/${game}`, ...(render ? { render } : {}) });
  await page.goto(`${base}/web/replay.html?${p}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__game?.info && window.__replay?.ready, null, { timeout: 120000, polling: 50 });
  await page.evaluate(async ([at, fog]) => {
    const G = window.__game;
    if (fog) { const v = G.viewers.filter((o) => o.pid != null)[1]; if (v) await G.setView(v.id); }
    await G.go(G.game.at(Math.round(G.game.index(G.game.last()) * at)));
  }, [at, !!flags.fog]);
  await settled(page);
  const info = await page.evaluate(() => { const s = window.__game.game.stateAt(window.__game.at); return { day: s.day, weather: s.weather ?? 'C', units: Object.keys(s.units).length, moved: Object.values(s.units).filter((u) => u.moved).length }; });
  const png = await page.locator('#board').screenshot({ animations: 'disabled', caret: 'hide' });
  await ctx.close();
  return { png, info };
}

const games = readdirSync(GAMES).filter((f) => f.endsWith('.json') && !f.startsWith('results')).sort();
const srv = await serve(GAMES);
const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await launch();
const cmpCtx = await browser.newContext();
const cmpPage = await cmpCtx.newPage();
const rows = [];
let failed = 0;
try {
  for (const g of games) for (const v of VARIANTS) for (const at of MOMENTS) {
    const id = `${g.replace(/\.json$/, '')}-${v.name}-${String(Math.round(at * 100)).padStart(2, '0')}`;
    const svg = await shot(browser, base, g, v.flags, at);
    const can = await shot(browser, base, g, v.flags, at, 'canvas');
    const c = await compare(cmpPage, dataUrl(svg.png), dataUrl(can.png));
    const row = { id, game: g, variant: v.name, at, ...svg.info, w: c.w, h: c.h, exact: +(c.same * 100).toFixed(3), off_pct: +(c.off * 100).toFixed(3), mean: +c.mean.toFixed(3), max: c.max, size_match: c.sizeMatch };
    row.pass = c.sizeMatch && c.off <= MAX_OFF;
    // Against the saved SVG golden (libaw art only).
    if (v.golden) {
      const gf = join(GOLD, `${id}.png`);
      if (args.update) { mkdirSync(GOLD, { recursive: true }); writeFileSync(gf, svg.png); row.golden = 'written'; }
      else if (existsSync(gf)) {
        args.tolNow = GOLD_TOL;
        const k = await compare(cmpPage, dataUrl(readFileSync(gf)), dataUrl(svg.png));
        delete args.tolNow;
        row.golden = { exact: +(k.same * 100).toFixed(3), off_pct: +(k.off * 100).toFixed(3), max: k.max, size_match: k.sizeMatch };
        if (!k.sizeMatch || k.off > GOLD_MAX_OFF) { row.pass = false; row.golden.fail = true; writeFileSync(join(OUT, `${id}-golden-diff.png`), Buffer.from(k.diff.split(',')[1], 'base64')); }
      } else row.golden = 'missing';
    }
    if (!row.pass) failed++;
    // Images for a person to look at: only libaw art (the stand-in AWBW cases are diff stats only).
    if (v.golden || args['all-images']) {
      writeFileSync(join(OUT, `${id}-svg.png`), svg.png);
      writeFileSync(join(OUT, `${id}-canvas.png`), can.png);
      writeFileSync(join(OUT, `${id}-diff.png`), Buffer.from(c.diff.split(',')[1], 'base64'));
    }
    rows.push(row);
    console.error(`${row.pass ? 'ok  ' : 'FAIL'} ${id}: exact ${row.exact}%, >${TOL}: ${row.off_pct}%, mean ${row.mean}, max ${row.max}${row.golden ? ` | golden ${typeof row.golden === 'string' ? row.golden : `${row.golden.exact}% exact, max ${row.golden.max}`}` : ''}`);
  }
} finally { await browser.close(); srv.close(); }
writeFileSync(join(OUT, 'goldens.json'), JSON.stringify({ tol: TOL, max_off: MAX_OFF, gold_tol: GOLD_TOL, gold_max_off: GOLD_MAX_OFF, rows }, null, 1));
console.error(`${rows.length - failed}/${rows.length} passed; ${join(OUT, 'goldens.json')}`);
process.exit(failed ? 1 : 0);
