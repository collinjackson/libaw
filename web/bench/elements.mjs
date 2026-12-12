// Element-cost bench: does a bitmap board cost the same with one <span> (CSS background-image)
// per sprite as with one SVG <image> (or <use>) per sprite? web/bench/elements.html draws the same
// game states with minimal renderers that share all their logic and differ only in element type;
// this drives it in Chromium and measures, per renderer (median of --reps runs):
//   nodes, board_nodes  DOM elements in the page and in the board
//   build_ms            the whole board built from nothing, to the second frame after
//   step_ms / sync_ms   one action forward (only changed tiles and units touched) to the second
//                       frame / script plus forced style and layout only; median and p95
//   task_ms             Chrome's main-thread time per step (CDP TaskDuration over the steps)
//   zoom_ms             one zoom step (x1.25 in, then out) to the next frame: spans a CSS transform
//                       on the board, SVG its viewBox; zoom_resize_ms: every element resized instead
//   zoom_task_ms        Chrome's main-thread time per zoom step (and zoom_resize_task_ms)
//   scrub_ms            the board rebuilt at 90% of the game (a far jump), to the second frame
//   heap_mb, board_heap_mb  JS heap after a forced GC at the end of the steps, and less the heap
//                       before the board was built
// and, with --check, whether the renderers draw the same pixels (screenshots of one state diffed
// against the svg one) and whether background shows through between tiles at device scale 1.25
// (each board drawn on two backgrounds; pixels that differ are where the background shows).
//
//   node web/bench/elements.mjs --games DIR [--game g16-50x50.json] [--out elements.json]
//        [--reps 3] [--steps 120] [--renderers spans,spans-lt,spans-contain,svg,svg-use] [--check] [--chrome-gpu] [--md table.md]
//
// --chrome-gpu: the installed Google Chrome (channel 'chrome'), still headless, with GPU flags
// (Metal ANGLE, GPU rasterization) instead of Chromium with software rendering. Never headed.
// Sprites are lib.mjs's stand-ins (AWBW is never asked), loaded
// and decoded before anything is timed. Timings never fail anything.
import { readdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, serve, launch, chromium, context, median, pct, r1 } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench/games');
const GAME = args.game ?? readdirSync(GAMES).filter((f) => f.endsWith('.json')).sort((a, b) => (b.startsWith('g16') ? 1 : 0) - (a.startsWith('g16') ? 1 : 0))[0];
const REPS = Number(args.reps ?? 3), STEPS = Number(args.steps ?? 120);
const RENDERERS = (args.renderers ?? 'spans,spans-lt,spans-contain,svg,svg-use').split(',');
const GPU = !!args['chrome-gpu'];
const OUT = args.out ?? join(GAMES, '..', GPU ? 'elements-chrome-gpu.json' : 'elements.json');

async function browserFor() {
  if (!GPU) return launch();
  // Always headless (a headed window takes the desktop's focus); the GPU asked for, not disabled.
  return (await chromium()).launch({ channel: 'chrome', headless: true, args: ['--js-flags=--expose-gc', '--enable-precise-memory-info', '--force-color-profile=srgb',
    '--enable-gpu', '--use-angle=metal', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
}

async function open(browser, base, r, { bg = null, scale = 1 } = {}) {
  const ctx = await context(browser, { artLatency: 300, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error(`page error (${r}): ${e.message}`));
  await page.goto(`${base}/web/bench/elements.html?r=${r}${bg ? `&bg=${encodeURIComponent(bg)}` : ''}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__elReady, null, { timeout: 30000 });
  const info = await page.evaluate((o) => window.__el.init(o), { game: `/bench-games/${GAME}`, steps: STEPS });
  return { ctx, page, info };
}

async function measure(browser, base, r) {
  const t0 = Date.now();
  const { ctx, page, info } = await open(browser, base, r);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage').catch(() => {}); return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576; };
  const heap0 = await heap();
  const build = await page.evaluate((i) => window.__el.build(i), info.start);
  const first = Date.now() - t0;
  const nodes = await page.evaluate(() => window.__el.nodes());
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const before = await metrics();
  const s = await page.evaluate(([a, b]) => window.__el.steps(a, b), [info.start, info.end]);
  const after = await metrics();
  const heap1 = await heap();
  const d = (k) => r1(((after[k] ?? 0) - (before[k] ?? 0)) * 1000 / Math.max(1, s.step.length));
  const zm = await metrics();
  const zoom = await page.evaluate(() => window.__el.zoom('native'));
  const zm1 = await metrics();
  const zoomResize = r.startsWith('spans') ? await page.evaluate(() => window.__el.zoom('resize')) : null;
  const zm2 = await metrics();
  const zt = (a, b) => r1(((b.TaskDuration ?? 0) - (a.TaskDuration ?? 0)) * 1000 / zoom.length);
  const scrub = await page.evaluate((i) => window.__el.build(i), info.scrub);
  await ctx.close();
  return {
    renderer: r, ...nodes, tile_px: info.S, gpu: info.gpu, size: `${info.W}x${info.H}`, actions: info.N, from: info.start, to: info.end,
    first_ms: first, build_ms: r1(build), step_ms_median: r1(median(s.step)), step_ms_p95: r1(pct(s.step, 0.95)),
    sync_ms_median: r1(median(s.sync)), sync_ms_p95: r1(pct(s.sync, 0.95)), touched_per_step: r1(median(s.touched)),
    task_ms: d('TaskDuration'), script_ms: d('ScriptDuration'), style_ms: d('RecalcStyleDuration'), layout_ms: d('LayoutDuration'),
    zoom_ms: r1(median(zoom)), zoom_resize_ms: zoomResize ? r1(median(zoomResize)) : null,
    zoom_task_ms: zt(zm, zm1), zoom_resize_task_ms: zoomResize ? zt(zm1, zm2) : null, scrub_ms: r1(scrub),
    heap_mb: r1(heap1), board_heap_mb: r1(heap1 - heap0),
  };
}

// Pixels: screenshots decoded and compared in a blank page's canvas (no image library needed).
async function compare(browser, a, b, skipTop = 0) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const out = await page.evaluate(async ([a, b, skipTop]) => {
    const load = (s) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = `data:image/png;base64,${s}`; });
    const [A, B] = await Promise.all([load(a), load(b)]);
    const px = (img) => { const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
    if (A.width !== B.width || A.height !== B.height) return { sizes: [`${A.width}x${A.height}`, `${B.width}x${B.height}`] };
    const pa = px(A), pb = px(B);
    let diff = 0, strong = 0, n = 0;
    for (let y = skipTop; y < A.height; y++) for (let x = 0; x < A.width; x++) {
      const k = (y * A.width + x) * 4; n++;
      const m = Math.max(Math.abs(pa[k] - pb[k]), Math.abs(pa[k + 1] - pb[k + 1]), Math.abs(pa[k + 2] - pb[k + 2]));
      if (m) diff++;
      if (m > 128) strong++;
    }
    return { pixels: n, diff, strong, same_pct: Math.round((1 - diff / n) * 1e5) / 1e3, size: `${A.width}x${A.height}` };
  }, [a.toString('base64'), b.toString('base64'), skipTop]);
  await ctx.close();
  return out;
}

async function shot(browser, base, r, { bg, scale = 1 } = {}) {
  const { ctx, page, info } = await open(browser, base, r, { bg, scale });
  await page.evaluate((i) => window.__el.build(i), info.end);
  await page.waitForTimeout(500);
  const png = await page.locator('#wrap').screenshot();
  await ctx.close();
  return { png, info };
}

async function check(browser, base) {
  const out = { same_as_svg: {}, cracks: {} };
  for (const scale of [1, 1.25]) {
    const ref = await shot(browser, base, 'svg', { bg: '#ff00ff', scale });
    for (const r of RENDERERS.filter((x) => x !== 'svg')) out.same_as_svg[`${r}@${scale}`] = await compare(browser, ref.png, (await shot(browser, base, r, { bg: '#ff00ff', scale })).png);
  }
  // Background showing between tiles: below the headroom row (where the background shows by design).
  // diff: pixels the background tints at all (a seam blended at a tile edge that falls between device
  // pixels); strong: pixels that are mostly background (an open crack).
  for (const scale of [1, 1.25]) for (const r of RENDERERS) {
    const a = await shot(browser, base, r, { bg: '#ff00ff', scale }), b = await shot(browser, base, r, { bg: '#00ff00', scale });
    out.cracks[`${r}@${scale}`] = await compare(browser, a.png, b.png, Math.ceil(a.info.S * scale));
  }
  return out;
}

async function main() {
  const srv = await serve(GAMES);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await browserFor();
  const results = [];
  let checks = null;
  try {
    for (let rep = 0; rep < REPS; rep++) for (const r of RENDERERS) {
      const row = { rep, ...(await measure(browser, base, r)) };
      results.push(row);
      console.error(`${GAME} ${r} #${rep}: ${row.board_nodes} board nodes, build ${row.build_ms} ms, step ${row.step_ms_median}/${row.step_ms_p95} ms, sync ${row.sync_ms_median} ms, task ${row.task_ms} ms/step, zoom ${row.zoom_ms}${row.zoom_resize_ms != null ? ` (resize ${row.zoom_resize_ms})` : ''} ms, scrub ${row.scrub_ms} ms, heap ${row.heap_mb} MB (board ${row.board_heap_mb})`);
    }
    if (args.check) { checks = await check(browser, base); console.error(JSON.stringify(checks, null, 1)); }
  } finally { await browser.close(); srv.close(); }
  const keys = ['nodes', 'board_nodes', 'first_ms', 'build_ms', 'step_ms_median', 'step_ms_p95', 'sync_ms_median', 'sync_ms_p95', 'task_ms', 'script_ms', 'style_ms', 'layout_ms', 'zoom_ms', 'zoom_resize_ms', 'zoom_task_ms', 'zoom_resize_task_ms', 'scrub_ms', 'heap_mb', 'board_heap_mb'];
  const summary = RENDERERS.map((r) => {
    const rows = results.filter((x) => x.renderer === r);
    const s = { renderer: r, gpu: rows[0]?.gpu, reps: rows.length, size: rows[0]?.size, tile_px: rows[0]?.tile_px, units: rows[0]?.units, touched_per_step: rows[0]?.touched_per_step };
    for (const k of keys) { const v = rows.map((x) => x[k]).filter((x) => x != null); s[k] = v.length ? r1(median(v)) : null; }
    return s;
  });
  const svg = summary.find((s) => s.renderer === 'svg');
  if (svg) for (const s of summary) s.vs_svg = Object.fromEntries(keys.map((k) => [k, s[k] != null && svg[k] ? Math.round((s[k] / svg[k]) * 100) / 100 : null]));
  const doc = { when: new Date().toISOString(), game: GAME, reps: REPS, steps: STEPS, chrome_gpu: GPU, browser: browser.version?.() ?? null, results, summary, checks };
  writeFileSync(OUT, JSON.stringify(doc, null, 1));
  console.table(summary.map(({ vs_svg, ...s }) => s));
  if (args.md) {
    // A table for a job summary: one column per renderer, x of svg in brackets.
    const rows = [['board nodes', 'board_nodes'], ['build (ms)', 'build_ms'], ['step to 2nd frame, median (ms)', 'step_ms_median'], ['step p95 (ms)', 'step_ms_p95'],
      ['step script+style+layout (ms)', 'sync_ms_median'], ['main thread per step (ms)', 'task_ms'], ['zoom step (ms)', 'zoom_ms'], ['main thread per zoom (ms)', 'zoom_task_ms'],
      ['zoom by resizing every element (ms)', 'zoom_resize_ms'], ['main thread per resize zoom (ms)', 'zoom_resize_task_ms'], ['rebuild at 90% (ms)', 'scrub_ms'], ['JS heap (MB)', 'heap_mb']];
    const cell = (s, k) => (s[k] == null ? '-' : `${s[k]}${s.renderer !== 'svg' && s.vs_svg?.[k] != null ? ` (${s.vs_svg[k]}x)` : ''}`);
    let md = `### Element cost: spans vs SVG images (${GAME}, ${summary[0]?.size}, ${summary[0]?.units} units, ${summary[0]?.tile_px} px tiles; ${GPU ? 'headless Chrome, GPU flags' : 'headless Chromium, software'}; median of ${REPS})\n\n`;
    md += `| | ${summary.map((s) => s.renderer).join(' | ')} |\n|---|${summary.map(() => '---:').join('|')}|\n`;
    for (const [label, k] of rows) md += `| ${label} | ${summary.map((s) => cell(s, k)).join(' | ')} |\n`;
    if (checks) {
      md += `\nSame pixels as svg: ${Object.entries(checks.same_as_svg).map(([r, c]) => `${r} ${c.same_pct}%`).join(', ')}. `;
      md += `Background tinting tile edges (pixels; strong): ${Object.entries(checks.cracks).map(([r, c]) => `${r} ${c.diff}; ${c.strong}`).join(', ')}.\n`;
    }
    writeFileSync(args.md, md);
  }
  console.error(`wrote ${OUT}`);
}
await main();
