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
// Tolerance, and why exact equality isn't reached: the board's scale puts every tile on whole
// device pixels (board.js setBox), so neither renderer has seams and the two agree on ~97-99.5%
// of pixels, the rest within a few levels (mean difference under 0.3 of 255). What's left: the
// canvas paints each libaw sprite from an image of the symbol, where SVG rasterizes it in place,
// so a few anti-aliased edge pixels differ (up to ~80 of 255 on a thin stroke); and under a
// weather filter (snow, rain) Chrome can raster SVG's filtered terrain in tiles whose edges show
// as faint lines on a row or two. So a case passes when at most MAX_OFF (0.5%) of its pixels
// differ by more than TOL (48/255) in any channel, and the image sizes match. Exact equality is
// reported too. Switching renderers in place must give what the target mode draws from the
// start (SVG after svg -> canvas -> svg: 99.99% exact).
import { readdirSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, serve, launch, context, settled, ROOT } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench');
const OUT = resolve(args.out ?? join(GAMES, 'goldens-out'));
const GOLD = resolve(args['golden-dir'] ?? join(ROOT, 'web/bench/goldens'));
const TOL = Number(args.tol ?? 48), MAX_OFF = Number(args['max-off'] ?? 0.005);   // channel levels; share of pixels
const GOLD_TOL = Number(args['gold-tol'] ?? 8), GOLD_MAX_OFF = Number(args['gold-max-off'] ?? 0.002);
mkdirSync(OUT, { recursive: true });

const BASE = { capture: '1', face: 'sides', pad: 'even', cap: 'numbers', powanim: 'off' };   // power animations run on their own clock: none in goldens
// Variants: each crossed with the moments below. golden: the SVG screenshot is kept in the repo.
const VARIANTS = [
  { name: 'libaw', flags: { art: 'libaw' }, golden: true },
  { name: 'libaw-hp', flags: { art: 'libaw', hp: 'bars' }, golden: true },
  { name: 'libaw-fog', flags: { art: 'libaw', fog: '1' }, fog: true, golden: true },
  // Light and dark (capture=1 defaults to dark), and embedded as Battle Lab embeds the board
  // (embed=1, bg= its board colour), at one moment only and not in the window-size sweep.
  { name: 'libaw-light', flags: { art: 'libaw', theme: 'light' }, golden: true, moments: [0.5], sweep: false },
  { name: 'libaw-embed-light', flags: { art: 'libaw', theme: 'light', embed: '1', bg: '#ffffff', power: '0' }, golden: true, moments: [0.5], sweep: false },
  { name: 'libaw-embed-dark', flags: { art: 'libaw', theme: 'dark', embed: '1', bg: '#0b0d11', power: '0' }, golden: true, moments: [0.5], sweep: false },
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
    const colOff = new Uint32Array(w), rowOff = new Uint32Array(h);
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
      if (d === 0) same++;
      if (d > tol) { off++; colOff[(i / 4) % w]++; rowOff[Math.floor(i / 4 / w)]++; }
      sum += d; if (d > max) max = d;
      // The diff image: the SVG board faded, differences in red by size.
      const g = (da[i] + da[i + 1] + da[i + 2]) / 3;
      out.data.set(d ? [255, Math.max(0, 200 - d * 2), Math.max(0, 200 - d * 2), 255] : [g * 0.35 + 160, g * 0.35 + 160, g * 0.35 + 160, 255], i);
    }
    const n = da.length / 4, c = new OffscreenCanvas(w, h);
    c.getContext('2d').putImageData(out, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/png' });
    const diff = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
    // Cracks: a pixel column (row) that differs over a quarter of its length or more, a line
    // between tiles that one renderer leaves unpainted or doubled.
    const cracks = { cols: [...colOff].flatMap((v, x) => (v > h / 4 ? [x] : [])), rows: [...rowOff].flatMap((v, y) => (v > w / 4 ? [y] : [])) };
    return { w, h, same: same / n, off: off / n, mean: sum / n, max, sizeMatch: ia.width === ib.width && ia.height === ib.height, diff, cracks };
  }, [a, b, args.tolNow ?? TOL]);
}

const dataUrl = (buf) => `data:image/png;base64,${buf.toString('base64')}`;

async function shot(browser, base, game, flags, at, render, toggles = [], tip = false, view = {}) {
  const ctx = await context(browser, { viewport: { width: view.w ?? 1000, height: view.h ?? 1000 }, deviceScaleFactor: view.dpr ?? Number(args.dpr ?? 1) });
  const page = await ctx.newPage();
  const p = new URLSearchParams({ ...BASE, ...flags, game: `/bench-games/${game}`, ...(render ? { render } : {}) });
  await page.goto(`${base}/web/replay.html?${p}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__game?.info && window.__replay?.ready, null, { timeout: 120000, polling: 50 });
  await page.evaluate(async ([at, fog]) => {
    const G = window.__game;
    if (fog) { const v = G.viewers.filter((o) => o.pid != null)[1]; await G.setView(v.id); if (!G.view) throw new Error('fog view unavailable: build web/pkg (wasm-pack)'); }
    await G.go(G.game.at(Math.round(G.game.index(G.game.last()) * at)));
  }, [at, !!flags.fog]);
  await settled(page);
  // Switched in place (Battle Lab's Renderer setting): the board must end up as if never switched.
  for (const m of toggles) { await page.evaluate((m) => window.__replay.setRender(m), m); await settled(page); }
  if (view.zoom) { await page.evaluate((z) => window.__replay.zoomBy(z), view.zoom); await settled(page); }
  const info = await page.evaluate(() => { const s = window.__game.game.stateAt(window.__game.at); return { day: s.day, weather: s.weather ?? 'C', units: Object.keys(s.units).length, moved: Object.values(s.units).filter((u) => u.moved).length }; });
  const png = await page.locator('#board').screenshot({ animations: 'disabled', caret: 'hide' });
  // Cracks: in the map's own area, a pixel column (row) where a quarter or more of the pixels are
  // the screen's background, showing through between tiles.
  const cracks = await page.evaluate(async (src) => {
    const s = document.getElementById('board'), r = s.getBoundingClientRect(), m = s.getScreenCTM(), st = window.__replay.board.state, d = devicePixelRatio;
    const bg = getComputedStyle(s.closest('.screen') ?? s).backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
    const im = new Image(); im.src = src; await im.decode();
    const c = new OffscreenCanvas(im.width, im.height), x = c.getContext('2d'); x.drawImage(im, 0, 0);
    const px = x.getImageData(0, 0, im.width, im.height).data, w = im.width, k = im.width / r.width;
    // The map's tiles, in the screenshot's pixels (an edge pixel in from each side).
    const X0 = Math.ceil((m.e - r.left) * k) + 1, Y0 = Math.ceil((m.f - r.top) * k) + 1;
    const X1 = Math.min(w - 1, Math.floor((m.e - r.left + st.width * 40 * m.a) * k) - 1), Y1 = Math.min(im.height - 1, Math.floor((m.f - r.top + st.height * 40 * m.d) * k) - 1);
    // How far a pixel is from the background; a crack pixel is pulled toward it (a gap, wholly or
    // partly uncovered) compared with the pixels on both sides of the line.
    const far = (X, Y) => { const i = (Y * w + X) * 4; return Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]); };
    const gap = (a, b, c) => b + 24 < a && b + 24 < c;
    const cols = [], rows = [];
    // Only lines where tiles meet (and the pixel either side): art inside a tile is the art.
    const tx = 40 * m.a * k, ty = 40 * m.d * k, ox = (m.e - r.left) * k, oy = (m.f - r.top) * k;
    const nearEdge = (v, o, t) => { const f = (v + 0.5 - o) / t; return Math.abs(f - Math.round(f)) * t <= 1.5; };
    for (let X = Math.max(1, X0); X <= Math.min(X1, w - 2); X++) { if (!nearEdge(X, ox, tx)) continue; let n = 0; for (let Y = Math.max(0, Y0); Y <= Y1; Y++) n += gap(far(X - 1, Y), far(X, Y), far(X + 1, Y)); if (n > (Y1 - Y0) / 4) cols.push(X); }
    for (let Y = Math.max(1, Y0); Y <= Math.min(Y1, im.height - 2); Y++) { if (!nearEdge(Y, oy, ty)) continue; let n = 0; for (let X = Math.max(0, X0); X <= X1; X++) n += gap(far(X, Y - 1), far(X, Y), far(X, Y + 1)); if (n > (X1 - X0) / 4) rows.push(Y); }
    return { cols, rows };
  }, 'data:image/png;base64,' + png.toString('base64'));
  // The tooltip of a tile with a building: its tile icon (canvas mode draws the tile afresh).
  let tipPng = null;
  if (tip) {
    const at = await page.evaluate(() => { const b = window.__replay.board.state.buildings?.[0]; return b ? [b[0], b[1]] : [0, 0]; });
    await page.evaluate(([x, y]) => window.__replay.board.onTile(x, y), at);
    await page.waitForSelector('#tip .ico', { timeout: 10000 });
    await settled(page);
    tipPng = await page.locator('#tip .ico').first().screenshot({ animations: 'disabled' });
  }
  await ctx.close();
  return { png, info, tipPng, cracks };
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
  for (const g of games) for (const v of VARIANTS) for (const at of v.moments ?? MOMENTS) {
    if (args.only && !`${g}-${v.name}-${at}`.includes(args.only)) continue;
    const id = `${g.replace(/\.json$/, '')}-${v.name}-${String(Math.round(at * 100)).padStart(2, '0')}`;
    const tip = at === 0.5 && !v.flags.fog;
    const svg = await shot(browser, base, g, v.flags, at, undefined, [], tip);
    const can = await shot(browser, base, g, v.flags, at, 'canvas', [], tip);
    const c = await compare(cmpPage, dataUrl(svg.png), dataUrl(can.png));
    const row = { id, game: g, variant: v.name, at, ...svg.info, w: c.w, h: c.h, exact: +(c.same * 100).toFixed(3), off_pct: +(c.off * 100).toFixed(3), mean: +c.mean.toFixed(3), max: c.max, size_match: c.sizeMatch };
    const cracked = (x) => x.cracks.cols.length + x.cracks.rows.length;
    // AWBW's pixel art, scaled by a non-whole factor without smoothing: SVG and canvas pick a
    // slightly different source pixel to repeat in some columns and rows (no gaps, the same
    // sprites), up to ~4% of pixels on a 50x50 map. So those cases allow 5%.
    const allowed = v.flags.art === 'awbw' ? 0.05 : MAX_OFF;
    row.pass = c.sizeMatch && c.off <= allowed && !cracked(svg) && !cracked(can);
    if (cracked(svg) || cracked(can)) row.cracks = { svg: svg.cracks, canvas: can.cracks };
    if (tip) {
      const k = await compare(cmpPage, dataUrl(svg.tipPng), dataUrl(can.tipPng));
      row.tip = { exact: +(k.same * 100).toFixed(3), off_pct: +(k.off * 100).toFixed(3), max: k.max, size_match: k.sizeMatch };
      // A blank icon (the canvas mode bug this guards against) differs on most of its pixels; a
      // drawn one by at most an edge: SVG's icon is a window on the board's terrain, so a sliver of
      // the next tile can show at its edge, where canvas mode draws the tile alone (10% allowed).
      if (!k.sizeMatch || k.off > 0.1) { row.pass = false; row.tip.fail = true; writeFileSync(join(OUT, `${id}-tip-svg.png`), svg.tipPng); writeFileSync(join(OUT, `${id}-tip-canvas.png`), can.tipPng); }
    }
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
    // Switching mid-game: svg -> canvas -> svg must draw what svg drew, and svg -> canvas what canvas drew.
    if (at === 0.5) {
      const back = await shot(browser, base, g, v.flags, at, undefined, ['canvas', 'svg']);
      const to = await shot(browser, base, g, v.flags, at, undefined, ['canvas']);
      const k1 = await compare(cmpPage, dataUrl(svg.png), dataUrl(back.png));
      args.tolNow = TOL; const k2 = await compare(cmpPage, dataUrl(can.png), dataUrl(to.png)); delete args.tolNow;
      row.toggle = { svg_canvas_svg_exact: +(k1.same * 100).toFixed(3), svg_canvas_svg_max: k1.max, to_canvas_exact: +(k2.same * 100).toFixed(3), to_canvas_max: k2.max };
      if (!k1.sizeMatch || k1.same < 0.9999 || !k2.sizeMatch || k2.off > MAX_OFF) {
        row.pass = false; row.toggle.fail = true;
        if (v.golden || args['all-images']) { writeFileSync(join(OUT, `${id}-toggled.png`), back.png); writeFileSync(join(OUT, `${id}-toggle-diff.png`), Buffer.from(k1.diff.split(',')[1], 'base64')); }
      }
    }
    if (!row.pass) failed++;
    // Images for a person to look at: only libaw art (the stand-in AWBW cases are diff stats only).
    if (v.golden || args['all-images']) {
      writeFileSync(join(OUT, `${id}-svg.png`), svg.png);
      writeFileSync(join(OUT, `${id}-canvas.png`), can.png);
      writeFileSync(join(OUT, `${id}-diff.png`), Buffer.from(c.diff.split(',')[1], 'base64'));
    }
    rows.push(row);
    console.error(`${row.pass ? 'ok  ' : 'FAIL'} ${id}: exact ${row.exact}%, >${TOL}: ${row.off_pct}%, mean ${row.mean}, max ${row.max}${row.toggle ? ` | toggle svg>canvas>svg ${row.toggle.svg_canvas_svg_exact}% exact, svg>canvas vs canvas ${row.toggle.to_canvas_exact}%` : ''}${row.tip ? ` | tip icon ${row.tip.exact}% exact` : ''}${row.golden ? ` | golden ${typeof row.golden === 'string' ? row.golden : `${row.golden.exact}% exact, max ${row.golden.max}`}` : ''}`);
  }
  // Cracks across window sizes, devicePixelRatios (1.25 and 1.5 as on many laptops; 0.9 and 1.1
  // as browser zoom 90% and 110% give) and a fractional reader's zoom: canvas against SVG, both
  // art sets. Sizes chosen so a tile is a fraction of a pixel before the board snaps it.
  const VIEWS = [{ w: 1337, h: 900, dpr: 1 }, { w: 1337, h: 900, dpr: 1.25 }, { w: 1201, h: 803, dpr: 1.5 }, { w: 1440, h: 900, dpr: 2 },
    { w: 1280, h: 777, dpr: 0.9 }, { w: 1280, h: 777, dpr: 1.1 }, { w: 1000, h: 1000, dpr: 1, zoom: 1.37 }, { w: 1100, h: 850, dpr: 1.25, zoom: 2.3 }];
  for (const g of games) for (const v of VARIANTS.filter((x) => !x.flags.fog && !x.flags.hp && x.sweep !== false)) for (const view of VIEWS) {
    const id = `${g.replace(/\.json$/, '')}-${v.name}-${view.w}x${view.h}@${view.dpr}${view.zoom ? `-zoom${view.zoom}` : ''}`;
    if (args.only && !id.includes(args.only)) continue;
    const a = await shot(browser, base, g, v.flags, 0.5, undefined, [], false, view);
    const b = await shot(browser, base, g, v.flags, 0.5, 'canvas', [], false, view);
    const c = await compare(cmpPage, dataUrl(a.png), dataUrl(b.png));
    const n = (x) => x.cracks.cols.length + x.cracks.rows.length;
    const row = { id, game: g, variant: v.name, view, exact: +(c.same * 100).toFixed(3), off_pct: +(c.off * 100).toFixed(3), mean: +c.mean.toFixed(3), max: c.max, size_match: c.sizeMatch, cracks: { svg: a.cracks, canvas: b.cracks } };
    // Here only cracks fail (in either renderer): at a fractional devicePixelRatio, AWBW's pixel
    // art scaled without smoothing picks slightly different source pixels in SVG and canvas.
    row.pass = c.sizeMatch && !n(a) && !n(b);
    if (!row.pass) { failed++; writeFileSync(join(OUT, `${id}-diff.png`), Buffer.from(c.diff.split(',')[1], 'base64')); }
    rows.push(row);
    console.error(`${row.pass ? 'ok  ' : 'FAIL'} ${id}: exact ${row.exact}%, >${TOL}: ${row.off_pct}%, cracks: svg ${n(a)}, canvas ${n(b)}`);
  }
} finally { await browser.close(); srv.close(); }
writeFileSync(join(OUT, 'goldens.json'), JSON.stringify({ tol: TOL, max_off: MAX_OFF, gold_tol: GOLD_TOL, gold_max_off: GOLD_MAX_OFF, rows }, null, 1));
console.error(`${rows.length - failed}/${rows.length} passed; ${join(OUT, 'goldens.json')}`);
process.exit(failed ? 1 : 0);
