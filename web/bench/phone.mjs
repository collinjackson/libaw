// Phone emulation for libaw's viewer (headless only): a 390x844 screen at device scale 3 with touch,
// the CPU slowed 4x (CDP) and a Fast-3G-like network for the first load (files gzipped, as a host
// serves them; AWBW's art from stand-in sprites, each 300 ms away). Per game and renderer (SVG,
// render=canvas), median of --reps:
//   load        ms from navigation to the viewer's marks: fetched, first-paint, units, board, ready
//   step_ms     one action to the second frame (median, p95), task_ms main-thread time per step
//   pinch       a two-finger pinch out, 12 moves: input to next frame per move (median, max), zoom after
//   hold        a long press on a unit: ms from the 350 ms hold until its ranges change the board
//
//   node web/bench/phone.mjs --games DIR [--out phone.json] [--reps 3] [--steps 30]
//        [--renders svg,canvas] [--net fast3g|none] [--cpu 4] [--md table.md]
// Each *.json storyboard in DIR is measured. Timings never fail anything.
import { readdirSync, writeFileSync } from 'fs';
import { join, resolve, basename } from 'path';
import { parseArgs, serve, launch, context, median, pct, r1 } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench/phone');
const REPS = Number(args.reps ?? 3), STEPS = Number(args.steps ?? 30), CPU = Number(args.cpu ?? 4);
const RENDERS = (args.renders ?? 'svg,canvas').split(',');
const OUT = args.out ?? join(GAMES, '..', 'phone.json');
// Chrome DevTools' "Fast 3G" preset: 150 ms RTT x 3.75, 1.6 Mbps x 0.9 down, 750 kbps x 0.9 up.
const NET = args.net === 'none' ? null : { offline: false, latency: 562.5, downloadThroughput: (1.6 * 1024 * 1024 / 8) * 0.9, uploadThroughput: (750 * 1024 / 8) * 0.9 };
const FLAGS = { art: 'awbw', anim: '1', face: 'sides', turn: '999' };   // opened at the game's end: the board full

async function run(browser, base, game, render) {
  const ctx = await context(browser, { artLatency: 300, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error(`page error (${game} ${render}): ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  // The origin first (the bench page, which waits to be driven), so the viewer's load runs in the throttled renderer: a
  // throttle set before a navigation to a new origin is lost with the process it was set on.
  await page.goto(`${base}/web/bench/elements.html`);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  if (NET) { await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', NET); }
  const q = new URLSearchParams({ ...FLAGS, ...(render === 'canvas' ? { render: 'canvas' } : {}), game: `/bench-games/${game}` });
  const t0 = Date.now();
  await page.goto(`${base}/web/replay.html?${q}`, { waitUntil: 'load', timeout: 300000 });
  await page.waitForFunction(() => window.__game?.info && window.__replay?.ready, null, { timeout: 300000, polling: 100 });
  const wall = Date.now() - t0;
  await page.waitForFunction(() => performance.getEntriesByName('libaw:units').length && performance.getEntriesByName('libaw:board').length, null, { timeout: 60000, polling: 100 }).catch(() => {});
  const marks = await page.evaluate(() => Object.fromEntries(performance.getEntriesByType('mark').filter((m) => m.name.startsWith('libaw:')).map((m) => [m.name.slice(6), Math.round(m.startTime)])));
  if (NET) await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const nodes = await page.evaluate(() => document.getElementsByTagName('*').length);
  // Steps, at the slowed CPU.
  const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const step = await page.evaluate(async ({ steps }) => {
    const G = window.__game, frame = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const N = G.game.index(G.game.last()), end = Math.max(1, Math.floor(N * 0.95)), start = Math.max(0, end - steps);
    await G.go(G.game.at(start)); await frame();
    const out = [];
    for (let i = start + 1; i <= end; i++) { const t = performance.now(); await G.go(G.game.at(i)); await frame(); out.push(performance.now() - t); }
    return out;
  }, { steps: STEPS });
  const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const task = r1(((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000 / step.length);
  // Touch: where a unit is on screen (the board's SVG coordinates: 40 units a tile).
  const spot = await page.evaluate(() => {
    const G = window.__game, s = G.game.stateAt(G.at), b = document.getElementById('board'), m = b.getScreenCTM(), r = b.getBoundingClientRect();
    const u = Object.values(s.units).find((u) => u.carried_by == null && u.owner === s.current) ?? Object.values(s.units).find((u) => u.carried_by == null);
    const pt = (x, y) => { const p = new DOMPoint(x, y).matrixTransform(m); return [p.x, p.y]; };
    window.__lat = [];
    b.addEventListener('pointermove', (e) => { const ts = e.timeStamp; requestAnimationFrame(() => window.__lat.push(performance.now() - ts)); }, { capture: true, passive: true });
    return { unit: u ? pt(u.x * 40 + 20, u.y * 40 + 20) : null, mid: [r.left + r.width / 2, r.top + Math.min(r.height, innerHeight) / 2] };
  });
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })) });
  const [cx, cy] = spot.mid;
  await touch('touchStart', [[cx - 20, cy], [cx + 20, cy]]);
  for (let k = 1; k <= 12; k++) { await touch('touchMove', [[cx - 20 - k * 8, cy], [cx + 20 + k * 8, cy]]); await page.waitForTimeout(50); }
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  const pinch = await page.evaluate(() => ({ lat: window.__lat, zoom: window.__replay.zoom }));
  await page.evaluate(() => window.__replay.fit());
  await page.waitForTimeout(300);
  // Long press on a unit: the board's first change after the 350 ms hold (its ranges).
  let hold = null;
  if (spot.unit) {
    await page.evaluate(() => {
      const b = document.getElementById('board');
      window.__hold = { t: null };
      new MutationObserver(() => { if (window.__hold.t0 != null && window.__hold.t == null && performance.now() >= window.__hold.t0 + 350) window.__hold.t = performance.now(); })
        .observe(b, { subtree: true, childList: true, attributes: true });
      b.addEventListener('pointerdown', (e) => { window.__hold.t0 = e.timeStamp; }, { capture: true, passive: true, once: true });
    });
    const tile = await page.evaluate(() => { const b = document.getElementById('board'), m = b.getScreenCTM(); return Math.abs(m.a) * 40; });
    await touch('touchStart', [spot.unit]);
    await page.waitForTimeout(1500);
    const h = await page.evaluate(() => window.__hold);
    await touch('touchEnd', []);
    hold = h.t != null ? r1(h.t - h.t0 - 350) : null;
    hold = { ms: hold, tile_px: r1(tile) };
  }
  await ctx.close();
  return {
    game, render, nodes, wall_ms: wall, fetched_ms: marks.fetched, first_paint_ms: marks['first-paint'], units_ms: marks.units, board_ms: marks.board, ready_ms: marks.ready,
    step_ms_median: r1(median(step)), step_ms_p95: r1(pct(step, 0.95)), task_ms: task,
    pinch_ms_median: r1(median(pinch.lat)), pinch_ms_max: r1(Math.max(...pinch.lat)), pinch_moves: pinch.lat.length, pinch_zoom: r1(pinch.zoom),
    hold_ms: hold?.ms ?? null, tile_px: hold?.tile_px ?? null,
  };
}

async function main() {
  const games = readdirSync(GAMES).filter((f) => f.endsWith('.json')).sort();
  const srv = await serve(GAMES, { gzip: true });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const results = [];
  try {
    for (let rep = 0; rep < REPS; rep++) for (const g of games) for (const render of RENDERS) {
      const row = { rep, ...(await run(browser, base, g, render)) };
      results.push(row);
      console.error(`${g} ${render} #${rep}: fetched ${row.fetched_ms}, first paint ${row.first_paint_ms}, units ${row.units_ms}, board ${row.board_ms}, ready ${row.ready_ms} ms; ${row.nodes} nodes; step ${row.step_ms_median}/${row.step_ms_p95} ms, task ${row.task_ms} ms; pinch ${row.pinch_ms_median}/${row.pinch_ms_max} ms over ${row.pinch_moves} moves -> zoom ${row.pinch_zoom}; hold ${row.hold_ms} ms (tile ${row.tile_px} px)`);
    }
  } finally { await browser.close(); srv.close(); }
  const keys = ['nodes', 'fetched_ms', 'first_paint_ms', 'units_ms', 'board_ms', 'ready_ms', 'step_ms_median', 'step_ms_p95', 'task_ms', 'pinch_ms_median', 'pinch_ms_max', 'pinch_zoom', 'hold_ms', 'tile_px'];
  const summary = [];
  for (const g of games) for (const render of RENDERS) {
    const rows = results.filter((r) => r.game === g && r.render === render);
    const s = { game: g, render, reps: rows.length };
    for (const k of keys) { const v = rows.map((r) => r[k]).filter((x) => x != null); s[k] = v.length ? r1(median(v)) : null; }
    summary.push(s);
  }
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), reps: REPS, steps: STEPS, cpu: CPU, net: NET, browser: browser.version?.() ?? null, results, summary }, null, 1));
  console.table(summary);
  if (args.md) {
    let md = `### Phone (390x844 @3x, touch, CPU ${CPU}x slower, ${NET ? 'Fast 3G' : 'no network throttle'}; median of ${REPS})\n\n| game | render | nodes | fetched | first paint | units | board | ready (ms) | step median / p95 (ms) | main thread per step (ms) | pinch input to frame median / max (ms) | long press to ranges (ms) |\n|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n`;
    for (const s of summary) md += `| ${basename(s.game, '.json')} | ${s.render} | ${s.nodes} | ${s.fetched_ms} | ${s.first_paint_ms} | ${s.units_ms} | ${s.board_ms} | ${s.ready_ms} | ${s.step_ms_median} / ${s.step_ms_p95} | ${s.task_ms} | ${s.pinch_ms_median} / ${s.pinch_ms_max} | ${s.hold_ms} |\n`;
    writeFileSync(args.md, md);
  }
  console.error(`wrote ${OUT}`);
}
await main();
