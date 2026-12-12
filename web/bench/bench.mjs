// Board rendering benchmark: libaw's replay viewer (web/replay.html) in headless Chromium, on
// synthetic games (web/bench/make_map.py + awbw-replay --match + --game-storyboard; bench.sh makes
// them), once per combination of viewer flags. Measures what a big board costs the browser:
//   nodes      DOM elements in the viewer page and in the board's SVG (stable: good for regressions)
//   first_ms   page navigation until the viewer is ready with the first board drawn
//   step_ms    one action forward (G.go): script + style + layout until the next frame, median/p95
//   sync_ms    the same, script + forced style/layout only (no frame wait, so no 16.7 ms steps)
//   zoom_ms    one zoom step (×1.25 in, then out) to the next frame, median
//   heap_mb    JS heap after a forced GC, at the end of the step run
//
//   node web/bench/bench.mjs --games DIR [--out results.json] [--reps 3] [--steps 120]
//                            [--combos default|full|NAME,NAME] [--url TEMPLATE] [--frame SELECTOR]
//
// DIR holds game storyboards (*.json); each is benchmarked under every combination. With --url
// (e.g. a Battle Lab page: http://127.0.0.1:8790/replay.html?game={game}&{params}), the viewer is
// measured inside the iframe --frame selects. Playwright: the 'playwright' package, or
// PLAYWRIGHT=/path/to/playwright-core with CHROME=/path/to/chrome. Requests to AWBW's site (its
// art, for art=awbw) never leave the machine: they're answered with a blank placeholder sprite of
// AWBW's size, so the board's structure is the same and AWBW isn't asked for anything.
import { readdirSync, writeFileSync } from 'fs';
import { join, resolve, basename } from 'path';
import { parseArgs, serve, launch, context, median, pct, r1, settled } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench');
const REPS = Number(args.reps ?? 3), STEPS = Number(args.steps ?? 120);
const ART_LATENCY = Number(args['art-latency'] ?? 300);   // ms a stand-in AWBW sprite takes to arrive
const OUT = args.out ?? join(GAMES, 'results.json');

// The flags that change what the board costs. 'default' is a short list for CI; 'full' crosses more.
const BASE = { capture: '1', face: 'sides', pad: 'even', wheel: 'zoom' };   // as a host page embeds it
const COMBOS = {
  'svg':               { art: 'libaw', anim: '1' },
  'canvas':            { art: 'libaw', anim: '1', render: 'canvas' },
  'svg-awbw':          { art: 'awbw', anim: '1' },
  'canvas-awbw':       { art: 'awbw', anim: '1', render: 'canvas' },
  'svg-awbw-hp':       { art: 'awbw', anim: '1', hp: 'bars' },
  'canvas-awbw-hp':    { art: 'awbw', anim: '1', hp: 'bars', render: 'canvas' },
  'svg-awbw-still':    { art: 'awbw', anim: '0' },
  'canvas-awbw-still': { art: 'awbw', anim: '0', render: 'canvas' },
  'svg-fog':           { art: 'libaw', anim: '1', fog: '1' },
  'canvas-fog':        { art: 'libaw', anim: '1', fog: '1', render: 'canvas' },
};
const SETS = { default: ['svg', 'canvas', 'svg-awbw', 'canvas-awbw', 'svg-awbw-hp', 'canvas-awbw-hp', 'svg-fog', 'canvas-fog'], full: Object.keys(COMBOS) };
const combos = (SETS[args.combos ?? 'default'] ?? (args.combos ?? '').split(',')).filter((c) => COMBOS[c]);

// Runs in the viewer's window: the measurements that need its own clock.
async function inViewer({ steps }) {
  const w = window;
  const G = w.__game, doc = w.document, board = doc.getElementById('board');
  const frame = () => new Promise((ok) => w.requestAnimationFrame(() => w.requestAnimationFrame(ok)));
  const N = G.game.index(G.game.last());
  // A stretch late in the game, where the board is fullest: the last `steps` actions before the
  // final quarter's end (or the whole game if it's short).
  const end = Math.max(1, Math.floor(N * 0.95)), start = Math.max(0, end - steps);
  await G.go(G.game.at(start)); await frame();
  const step = [], sync = [];
  for (let i = start + 1; i <= end; i++) {
    const t0 = w.performance.now();
    await G.go(G.game.at(i));
    void doc.body.offsetHeight; board.getBBox?.();   // style and layout now
    const t1 = w.performance.now();
    await frame();
    step.push(w.performance.now() - t0); sync.push(t1 - t0);
  }
  const zoom = [];
  if (w.__replay?.zoomBy) {
    for (const f of [1.25, 1.25, 1.25, 0.8, 0.8, 0.8]) { const t0 = w.performance.now(); w.__replay.zoomBy(f); await frame(); zoom.push(w.performance.now() - t0); }
    w.__replay.fit?.();
    await frame();
  }
  const units = G.game.stateAt(G.at)?.units;
  return {
    step, sync, zoom,
    nodes: doc.getElementsByTagName('*').length,
    svg_nodes: board.getElementsByTagName('*').length,
    canvas: !!board.querySelector('canvas'),
    actions: N, from: start, to: end,
    units: units ? Object.keys(units).length : null,
    size: (() => { const s = G.game.stateAt(G.at); return s ? `${s.width}x${s.height}` : null; })(),
    players: G.game.stateAt(G.at)?.players?.length ?? null,
  };
}

async function main() {
  const games = readdirSync(GAMES).filter((f) => f.endsWith('.json') && f !== basename(OUT) && !f.startsWith('results')).sort();
  if (!games.length) throw new Error(`no game storyboards in ${GAMES}`);
  const srv = await serve(GAMES);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const results = [];
  try {
    for (const g of games) for (const name of combos) for (let rep = 0; rep < REPS; rep++) {
      const ctx = await context(browser, { artLatency: ART_LATENCY });
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Performance.enable');
      const params = new URLSearchParams({ ...BASE, ...COMBOS[name], game: args.url ? `${args.gameBase ?? base + '/bench-games/'}${g}` : `/bench-games/${g}` });
      const url = args.url ? args.url.replace('{game}', encodeURIComponent(`${args.gameBase ?? base + '/bench-games/'}${g}`)).replace('{params}', params.toString())
        : `${base}/web/replay.html?${params}`;
      const t0 = Date.now();
      await page.goto(url, { waitUntil: 'load' });
      let fr = page;
      if (args.frame) { const h = await page.waitForSelector(args.frame, { timeout: 60000 }); fr = await h.contentFrame(); }
      await fr.waitForFunction(() => window.__game?.info && window.__replay?.ready, null, { timeout: 120000, polling: 50 });
      await settled(fr);
      const first = Date.now() - t0;
      // The viewer's own first-load marks (replay.html): ms from navigation.
      const marks = await fr.evaluate(() => Object.fromEntries(performance.getEntriesByType('mark').filter((m) => m.name.startsWith('libaw:')).map((m) => [m.name.slice(6), Math.round(m.startTime)])));
      // The first jump far into the game, at once (a scrub to near its end): no sprites it needs
      // that weren't shown yet may hold the board (AWBW art: each takes ART_LATENCY ms to arrive).
      const scrub = await fr.evaluate(async () => {
        const G = window.__game, t = performance.now();
        await G.go(G.game.at(Math.round(G.game.index(G.game.last()) * 0.9)));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return performance.now() - t;
      });
      // fog=1: the game seen as its second player sees it (fog rules on), so the fog layer is full.
      if (COMBOS[name].fog) await fr.evaluate(async () => { const G = window.__game, v = G.viewers.filter((o) => o.pid != null)[1] ?? G.viewers.find((o) => o.pid != null); await G.setView(v.id); if (!G.view) throw new Error("fog view unavailable: build web/pkg (wasm-pack)"); });
      const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
      const m = await fr.evaluate(inViewer, { steps: STEPS });
      const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
      await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
      const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
      const d = (k) => r1(((after[k] ?? 0) - (before[k] ?? 0)) * 1000 / Math.max(1, m.step.length));
      const row = {
        game: g, combo: name, flags: COMBOS[name], rep, size: m.size, players: m.players, units: m.units,
        nodes: m.nodes, svg_nodes: m.svg_nodes, canvas: m.canvas,
        first_ms: first, scrub_ms: r1(scrub),
        load: { fetched_ms: marks.fetched, parse_ms: marks.parsed - marks.fetched, game_ms: marks.game - marks.parsed, first_paint_ms: marks['first-paint'], board_ms: marks.board, ready_ms: marks.ready }, step_ms_median: r1(median(m.step)), step_ms_p95: r1(pct(m.step, 0.95)),
        sync_ms_median: r1(median(m.sync)), sync_ms_p95: r1(pct(m.sync, 0.95)), zoom_ms_median: r1(median(m.zoom)),
        heap_mb: r1(heap), steps: m.step.length,
        per_step: { script_ms: d('ScriptDuration'), style_ms: d('RecalcStyleDuration'), layout_ms: d('LayoutDuration'), task_ms: d('TaskDuration') },
      };
      results.push(row);
      console.error(`${g} ${name} #${rep}: ${row.nodes} nodes (svg ${row.svg_nodes}${row.canvas ? ', canvas' : ''}), first ${first} ms (paint ${row.load.first_paint_ms}, full ${row.load.board_ms}, parse ${row.load.parse_ms}), scrub ${row.scrub_ms} ms, step ${row.step_ms_median}/${row.step_ms_p95} ms, sync ${row.sync_ms_median} ms, zoom ${row.zoom_ms_median} ms, heap ${row.heap_mb} MB`);
      await ctx.close();
    }
  } finally { await browser.close(); srv.close(); }
  // Medians over the repetitions, and canvas / svg ratios from the same run.
  const keys = ['nodes', 'svg_nodes', 'first_ms', 'scrub_ms', 'step_ms_median', 'step_ms_p95', 'sync_ms_median', 'sync_ms_p95', 'zoom_ms_median', 'heap_mb'];
  const summary = [];
  for (const g of games) for (const name of combos) {
    const rows = results.filter((r) => r.game === g && r.combo === name);
    if (!rows.length) continue;
    const s = { game: g, combo: name, flags: COMBOS[name], size: rows[0].size, players: rows[0].players, units: rows[0].units, reps: rows.length, canvas: rows[0].canvas };
    for (const k of keys) s[k] = r1(median(rows.map((r) => r[k])));
    summary.push(s);
  }
  for (const s of summary) {
    if (!s.flags.render) continue;
    const twin = summary.find((t) => t.game === s.game && !t.flags.render && JSON.stringify({ ...t.flags }) === JSON.stringify(Object.fromEntries(Object.entries(s.flags).filter(([k]) => k !== 'render'))));
    if (twin) s.vs_svg = Object.fromEntries(keys.map((k) => [k, twin[k] ? Math.round((s[k] / twin[k]) * 100) / 100 : null]));
  }
  const doc = { when: new Date().toISOString(), reps: REPS, steps: STEPS, browser: browser.version?.() ?? null, results, summary };
  writeFileSync(OUT, JSON.stringify(doc, null, 1));
  console.error(`wrote ${OUT}`);
}
await main();
