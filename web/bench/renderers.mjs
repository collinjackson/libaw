// Spans, SVG, canvas or WebGL for a big board's sprites? elements.html's minimal renderers, all
// with the same logic for what changes, through the same scenarios:
//   build       the whole board drawn from nothing, to the second frame (ms, main-thread ms)
//   step        one action forward, only what changed touched (median ms to the second frame,
//               main-thread ms per action)
//   bursts      the board jumps at once, only changed sprites touched: one turn, 20 turns (a
//               replay scrub), 50% -> 95% of the game, 5% -> 95%: elements touched, ms to the
//               second frame, main-thread ms, long tasks
//   rebuild     the board rebuilt from nothing at 90% of the game
//   panzoom     1.5 s of pan and zoom (1x -> 3x -> 1x), one view change per frame: fps, dropped
//               frames, longest gap, main-thread ms per frame, and per frame the busy ms of the
//               compositor, raster and GPU threads (trace)
//   anim        N sprites sliding to new tiles for 1 s, positions written from JS each frame:
//               N = 250 .. 64000 until the fps falls under 20; fps, dropped, main-thread and
//               off-main-thread ms per frame. max_n_60fps: the largest N that kept 57+ fps.
// Renderers: spans-lt (left/top, AWBW's way), spans (transform), spans-wc (transform +
// will-change), spans-batch (left/top, writes in one rAF), spans-thrash (left/top, a layout read
// after each write), svg, canvas (full redraw), canvas-dirty, webgl, pixi (PixiJS 8, needs
// web/bench/node_modules: npm i --no-save --prefix web/bench pixi.js@8.23.0), and webgl-dom,
// canvas-dirty-dom, pixi-dom: the same plus an invisible DOM layer, one element per unit, for
// userscripts and screen readers.
//
//   node web/bench/renderers.mjs --games DIR [--game g16-50x50.json] [--out renderers.json]
//        [--reps 3] [--renderers a,b] [--cpu 1|4] [--phone] [--chrome-gpu] [--counts 250,500,...]
// --phone: 390x844 at 3x, touch, CPU 4x (phone.mjs's emulation, no network throttle: nothing is
// loaded while timing). --chrome-gpu: installed Chrome, headless, GPU flags; otherwise Chromium
// with software rendering (WebGL on SwiftShader). Headless only. Timings never fail anything.
import { writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, serve, launch, chromium, context, median, r1 } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench/games');
const GAME = args.game ?? 'g16-50x50.json';
const REPS = Number(args.reps ?? 3);
const GPU = !!args['chrome-gpu'], PHONE = !!args.phone, CPU = Number(args.cpu ?? (PHONE ? 4 : 1));
const TAG = `${GPU ? 'gpu' : 'sw'}${PHONE ? '-phone' : ''}-cpu${CPU}`;
const OUT = args.out ?? join(GAMES, '..', `renderers-${TAG}.json`);
const RENDERERS = (args.renderers ?? 'spans-lt,spans,spans-wc,spans-batch,spans-thrash,svg,canvas,canvas-dirty,webgl,pixi,webgl-dom,canvas-dirty-dom,pixi-dom').split(',');
const COUNTS = (args.counts ?? '250,500,1000,2000,4000,8000,16000,32000,64000').split(',').map(Number);
const FPS_OK = 57, FPS_STOP = 20;

async function browserFor() {
  if (!GPU) return launch(['--enable-unsafe-swiftshader']);
  return (await chromium()).launch({ channel: 'chrome', headless: true, args: ['--js-flags=--expose-gc', '--force-color-profile=srgb', '--enable-gpu', '--use-angle=metal', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
}

// Off-main-thread work from a trace: per thread, the union of its top-level events' time.
// raster: the renderer process's worker threads (software raster, image decode; with GPU raster
// the raster work is on the GPU thread instead).
const THREADS = { main: /^CrRendererMain$/, compositor: /^Compositor$/, raster: /^(CompositorTileWorker|ThreadPoolForegroundWorker)/, gpu: /^CrGpuMain$/, viz: /^VizCompositorThread$/ };
const CATS = ['toplevel', 'cc', 'viz', 'gpu'];
function busy(trace) {
  const names = new Map(), spans = new Map(), renderers = new Set();
  for (const e of trace.traceEvents ?? []) {
    if (e.ph === 'M' && e.name === 'thread_name') { names.set(`${e.pid}:${e.tid}`, e.args?.name ?? ''); if (e.args?.name === 'CrRendererMain') renderers.add(e.pid); }
    else if (e.ph === 'X' && e.dur) { const k = `${e.pid}:${e.tid}`; if (!spans.has(k)) spans.set(k, []); spans.get(k).push([e.ts, e.ts + e.dur]); }
  }
  const out = Object.fromEntries(Object.keys(THREADS).map((k) => [k, 0]));
  for (const [k, iv] of spans) {
    let cls = Object.keys(THREADS).find((c) => THREADS[c].test(names.get(k) ?? ''));
    if (cls === 'raster' && !renderers.has(Number(k.split(':')[0]))) cls = undefined;
    if (!cls) continue;
    iv.sort((a, b) => a[0] - b[0]);
    let s = -1, e = -1, sum = 0;
    for (const [a, b] of iv) { if (a > e) { sum += e - s; s = a; e = b; } else if (b > e) e = b; }
    sum += e - s;
    out[cls] += sum / 1000;
  }
  return out;
}

async function run(browser, base, r) {
  const ctx = await context(browser, PHONE ? { artLatency: 300, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { artLatency: 300 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error(`page error (${r}): ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const taskMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value * 1000;
  const long = () => page.evaluate(() => ({ ...window.__long }));
  await page.goto(`${base}/web/bench/elements.html?r=${r}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__elReady, null, { timeout: 30000 });
  // After the navigation: a throttle set before it would be lost with the old renderer process.
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  const info = await page.evaluate((o) => window.__el.init(o), { game: `/bench-games/${GAME}`, steps: 60 });
  const at = (f) => Math.round(info.N * f);
  /** fn timed: its result, main-thread ms and long tasks over it. */
  const timed = async (fn) => { const t0 = await taskMs(), l0 = await long(); const v = await fn(); const t1 = await taskMs(), l1 = await long(); return { v, task: r1(t1 - t0), long_n: l1.n - l0.n, long_ms: r1(l1.ms - l0.ms) }; };
  /** fn traced: busy ms of each thread class over it. */
  const traced = async (fn) => {
    await browser.startTracing(page, { categories: CATS });
    const v = await timed(fn);
    return { ...v, busy: busy(JSON.parse((await browser.stopTracing()).toString())) };
  };
  const row = { renderer: r, size: `${info.W}x${info.H}`, tile_px: info.S, gpu: info.gpu };
  const b = await timed(() => page.evaluate((i) => window.__el.build(i), info.start));
  Object.assign(row, { build_ms: r1(b.v), build_task_ms: b.task }, await page.evaluate(() => window.__el.nodes()));
  const s = await timed(() => page.evaluate(([a, z]) => window.__el.steps(a, z), [info.start, info.end]));
  Object.assign(row, { step_ms: r1(median(s.v.step)), step_task_ms: r1(s.task / s.v.step.length) });
  // Bursts. 20 turns: from 80% of the game, 20 turns on (a little over a day of 16 players).
  const i80 = at(0.8), turn = await page.evaluate((i) => window.__el.turnAfter(i), i80);
  let t20 = i80; for (let k = 0; k < 20; k++) t20 = await page.evaluate((i) => window.__el.turnAfter(i), t20);
  row.bursts = {};
  for (const [name, i, j] of [['one turn', i80, turn], ['20 turns', i80, t20], ['50% -> 95%', at(0.5), at(0.95)]]) {
    await page.evaluate((i) => window.__el.build(i), i);
    await page.waitForTimeout(200);
    const x = await timed(() => page.evaluate(([i, j]) => window.__el.burst(i, j), [i, j]));
    row.bursts[name] = { touched: x.v.touched, ms: r1(x.v.ms), task_ms: x.task, long_n: x.long_n };
  }
  // A thousand (and four thousand) sprites moved at once: more than any real jump in this game
  // touches, as on a bigger or busier board.
  for (const n of [1000, 4000]) {
    if (r === 'spans-thrash' && n > 1000) continue;   // seconds per thousand: O(n) layouts of O(n) elements
    await page.evaluate(([j, n]) => window.__el.prepMove(j, n), [at(0.95), n]);
    const x = await timed(() => page.evaluate(() => window.__el.burstMove()));
    row.bursts[`move ${n}`] = { touched: n, ms: r1(x.v.ms), task_ms: x.task, long_n: x.long_n };
  }
  const rb = await timed(() => page.evaluate((i) => window.__el.build(i), info.scrub));
  Object.assign(row, { rebuild_ms: r1(rb.v), rebuild_task_ms: rb.task });
  // Pan and zoom, on the board at 95%.
  await page.evaluate((i) => window.__el.build(i), info.end);
  await page.waitForTimeout(200);
  const pz = await traced(() => page.evaluate(() => window.__el.panzoom({ dur: 1500 })));
  const per = (x, n) => r1(x / Math.max(1, n));
  row.panzoom = { fps: r1(pz.v.fps), dropped: pz.v.dropped, max_gap_ms: r1(pz.v.max_gap), task_ms_per_frame: per(pz.task, pz.v.frames), long_n: pz.long_n,
    ...Object.fromEntries(Object.entries(pz.busy).map(([k, v]) => [`${k}_ms_per_frame`, per(v, pz.v.frames)])) };
  // Animation sweep.
  row.anim = {};
  row.max_n_60fps = 0;
  let ok = true;
  for (const n of COUNTS) {
    const a = await traced(() => page.evaluate((o) => window.__el.animate(o), { i: at(0.5), j: at(0.95), n, mode: 'raf', dur: 1000 }));
    row.anim[n] = { fps: r1(a.v.fps), dropped: a.v.dropped, max_gap_ms: r1(a.v.max_gap), js_ms_per_frame: r1(a.v.js_per_frame), task_ms_per_frame: per(a.task, a.v.frames), long_n: a.long_n,
      ...Object.fromEntries(Object.entries(a.busy).map(([k, v]) => [`${k}_ms_per_frame`, per(v, a.v.frames)])) };
    if (ok && a.v.fps >= FPS_OK) row.max_n_60fps = n; else ok = false;
    if (a.v.fps < FPS_STOP) break;
  }
  await ctx.close();
  return row;
}

async function main() {
  const srv = await serve(GAMES);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await browserFor();
  const results = [];
  try {
    for (let rep = 0; rep < REPS; rep++) for (const r of RENDERERS) {
      const row = { rep, ...(await run(browser, base, r)) };
      results.push(row);
      const an = Object.entries(row.anim).map(([n, a]) => `${n}:${a.fps}`).join(' ');
      console.error(`[${TAG}] ${r} #${rep}: build ${row.build_ms} ms (${row.build_task_ms} task), step task ${row.step_task_ms} ms, bursts ${Object.entries(row.bursts).map(([k, v]) => `${k} ${v.touched}/${v.task_ms}ms`).join(', ')}, rebuild ${row.rebuild_task_ms} ms, panzoom ${row.panzoom.fps} fps (main ${row.panzoom.task_ms_per_frame}, gpu ${row.panzoom.gpu_ms_per_frame}, raster ${row.panzoom.raster_ms_per_frame} ms/frame), anim fps ${an}, 60fps to N=${row.max_n_60fps}`);
    }
  } finally { await browser.close(); srv.close(); }
  // Medians over reps, per renderer, of every number (nested too).
  const medOf = (rows) => {
    const first = rows[0];
    if (typeof first === 'number') return r1(median(rows));
    if (first && typeof first === 'object') {
      const keys = [...new Set(rows.flatMap((x) => Object.keys(x ?? {})))];
      return Object.fromEntries(keys.map((k) => [k, medOf(rows.map((x) => x?.[k]).filter((v) => v != null))]));
    }
    return first;
  };
  const summary = RENDERERS.map((r) => ({ reps: results.filter((x) => x.renderer === r).length, ...medOf(results.filter((x) => x.renderer === r).map(({ rep, ...x }) => x)) }));
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), game: GAME, reps: REPS, gpu_flags: GPU, phone: PHONE, cpu: CPU, browser: browser.version?.() ?? null, results, summary }, null, 1));
  console.error(`wrote ${OUT}`);
}
await main();
