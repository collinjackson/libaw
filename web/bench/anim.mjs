// Animated sprites: what AWBW's animated GIFs (units march, owned buildings flash) cost a big board,
// against still sprites. lib.mjs's animated stand-ins have AWBW's sizes, frame counts and timings
// (no AWBW art). For libaw's viewer (SVG and render=canvas, art=awbw) and elements.html's minimal
// renderers (spans, svg), each with still and animated sprites, measures:
//   step_ms      one action to the second frame, median and p95 (the last --steps actions before 95%)
//   task_ms      Chrome's main-thread time per step (CDP TaskDuration)
//   idle         --idle ms with nothing happening: main-thread ms per second, and per second the
//                compositor frames with new content, main-thread paints, raster tasks and image
//                decodes, and the raster and decode threads' ms per second (trace)
// render=canvas paints terrain on a canvas, which shows a GIF's first frame only (units stay SVG).
//
//   node web/bench/anim.mjs --games DIR [--game g16-50x50.json] [--out anim.json] [--reps 3]
//        [--steps 120] [--idle 5000] [--targets viewer-svg,viewer-canvas,spans,svg] [--md table.md]
// Headless only. Timings never fail anything.
import { writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, serve, launch, context, median, pct, r1, settled } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench/games');
const GAME = args.game ?? 'g16-50x50.json';
const REPS = Number(args.reps ?? 3), STEPS = Number(args.steps ?? 120), IDLE = Number(args.idle ?? 5000);
const OUT = args.out ?? join(GAMES, '..', 'anim.json');
const TARGETS = {
  'viewer-svg': { viewer: { art: 'awbw', anim: '1' } },
  'viewer-canvas': { viewer: { art: 'awbw', anim: '1', render: 'canvas' } },
  spans: { el: 'spans' },
  svg: { el: 'svg' },
};
const targets = (args.targets ?? Object.keys(TARGETS).join(',')).split(',').filter((t) => TARGETS[t]);
const BASE = { capture: '1', face: 'sides', pad: 'even', wheel: 'zoom' };
// Trace events counted while idle: compositor frames activated with new content, main-thread
// paints, raster tasks and image decodes (their durations too: the work off the main thread).
const COUNT = ['LayerTreeHostImpl::ActivateSyncTree', 'Paint', 'RasterTask', 'ImageDecodeTask'];

async function run(browser, base, name, animated) {
  const t = TARGETS[name];
  const ctx = await context(browser, { artLatency: 300, animated });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error(`page error (${name}): ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const frame = () => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  let steps;
  if (t.viewer) {
    const q = new URLSearchParams({ ...BASE, ...t.viewer, game: `/bench-games/${GAME}` });
    await page.goto(`${base}/web/replay.html?${q}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__game?.info && window.__replay?.ready, null, { timeout: 120000, polling: 50 });
    await settled(page);
    const before = await metrics();
    steps = await page.evaluate(async ({ steps }) => {
      const G = window.__game, frame = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      const N = G.game.index(G.game.last()), end = Math.max(1, Math.floor(N * 0.95)), start = Math.max(0, end - steps);
      await G.go(G.game.at(start)); await frame();
      const out = [];
      for (let i = start + 1; i <= end; i++) { const t0 = performance.now(); await G.go(G.game.at(i)); await frame(); out.push(performance.now() - t0); }
      return out;
    }, { steps: STEPS });
    // The first go() above is inside the window; it's one of ~120, as in bench.mjs.
    steps = { step: steps, before, after: await metrics() };
  } else {
    await page.goto(`${base}/web/bench/elements.html?r=${t.el}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__elReady, null, { timeout: 30000 });
    const info = await page.evaluate((o) => window.__el.init(o), { game: `/bench-games/${GAME}`, steps: STEPS });
    await page.evaluate((i) => window.__el.build(i), info.start);
    const before = await metrics();
    const s = await page.evaluate(([a, b]) => window.__el.steps(a, b), [info.start, info.end]);
    steps = { step: s.step, before, after: await metrics() };
  }
  const n = steps.step.length;
  const task = r1(((steps.after.TaskDuration ?? 0) - (steps.before.TaskDuration ?? 0)) * 1000 / n);
  // Idle: let the last step's work and decodes finish, then watch.
  await page.waitForTimeout(1500); await frame();
  const m0 = await metrics();
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'viz', 'cc', 'blink'] });
  await page.waitForTimeout(IDLE);
  const trace = JSON.parse((await browser.stopTracing()).toString());
  const m1 = await metrics();
  const counts = Object.fromEntries(COUNT.map((k) => [k, 0])), dur = Object.fromEntries(COUNT.map((k) => [k, 0]));
  for (const e of trace.traceEvents ?? []) if (e.name in counts && (e.ph === 'X' || e.ph === 'B')) { counts[e.name]++; dur[e.name] += (e.dur ?? 0) / 1000; }
  const sec = IDLE / 1000;
  const nodes = await page.evaluate(() => document.getElementsByTagName('*').length);
  await ctx.close();
  return {
    target: name, animated, nodes, steps: n, step_ms_median: r1(median(steps.step)), step_ms_p95: r1(pct(steps.step, 0.95)), task_ms: task,
    idle_task_ms_per_s: r1(((m1.TaskDuration ?? 0) - (m0.TaskDuration ?? 0)) * 1000 / sec),
    idle_frames_per_s: r1(counts['LayerTreeHostImpl::ActivateSyncTree'] / sec), idle_paints_per_s: r1(counts.Paint / sec), idle_raster_per_s: r1(counts.RasterTask / sec),
    idle_decodes_per_s: r1(counts.ImageDecodeTask / sec), idle_raster_decode_ms_per_s: r1((dur.RasterTask + dur.ImageDecodeTask) / sec),
  };
}

async function main() {
  const srv = await serve(GAMES);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const results = [];
  try {
    for (let rep = 0; rep < REPS; rep++) for (const name of targets) for (const animated of [false, true]) {
      const row = { rep, ...(await run(browser, base, name, animated)) };
      results.push(row);
      console.error(`${GAME} ${name} ${animated ? 'animated' : 'still'} #${rep}: step ${row.step_ms_median}/${row.step_ms_p95} ms, task ${row.task_ms} ms/step; idle ${row.idle_task_ms_per_s} ms/s main thread, ${row.idle_frames_per_s} frames/s, ${row.idle_paints_per_s} paints/s, ${row.idle_raster_per_s} raster/s, ${row.idle_decodes_per_s} decodes/s, raster+decode ${row.idle_raster_decode_ms_per_s} ms/s`);
    }
  } finally { await browser.close(); srv.close(); }
  const keys = ['nodes', 'step_ms_median', 'step_ms_p95', 'task_ms', 'idle_task_ms_per_s', 'idle_frames_per_s', 'idle_paints_per_s', 'idle_raster_per_s', 'idle_decodes_per_s', 'idle_raster_decode_ms_per_s'];
  const summary = [];
  for (const name of targets) for (const animated of [false, true]) {
    const rows = results.filter((r) => r.target === name && r.animated === animated);
    const s = { target: name, sprites: animated ? 'animated' : 'still', reps: rows.length };
    for (const k of keys) s[k] = r1(median(rows.map((r) => r[k])));
    summary.push(s);
  }
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), game: GAME, reps: REPS, steps: STEPS, idle_ms: IDLE, browser: browser.version?.() ?? null, results, summary }, null, 1));
  console.table(summary);
  if (args.md) {
    let md = `### Animated sprites (${GAME}; headless Chromium, software; median of ${REPS}; idle ${IDLE / 1000} s)\n\n| target | sprites | step median / p95 (ms) | main thread per step (ms) | idle main thread (ms/s) | idle frames/s | idle paints/s | idle raster tasks/s | idle decodes/s | idle raster+decode (ms/s) |\n|---|---|---:|---:|---:|---:|---:|---:|---:|---:|\n`;
    for (const s of summary) md += `| ${s.target} | ${s.sprites} | ${s.step_ms_median} / ${s.step_ms_p95} | ${s.task_ms} | ${s.idle_task_ms_per_s} | ${s.idle_frames_per_s} | ${s.idle_paints_per_s} | ${s.idle_raster_per_s} | ${s.idle_decodes_per_s} | ${s.idle_raster_decode_ms_per_s} |\n`;
    writeFileSync(args.md, md);
  }
  console.error(`wrote ${OUT}`);
}
await main();
