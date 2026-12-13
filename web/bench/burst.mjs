// Many sprites at once: elements.html's minimal renderers (spans, spans-lt, svg) when a lot changes
// in one go, as when AWBW catches a suspended tab up by moving every unit to where it is now.
//   bursts      the board jumps from one place to another at once (50% -> 95% of the game, one
//               day of every player's turns, one turn), only the changed elements touched: ms to
//               the second frame, script + forced style/layout, main-thread ms (CDP), elements touched
//   animations  N sprites slide to new tiles over 500 ms: the units that really moved 50% -> 95%,
//               or N added sprites (50 to 2500, the board's every tile), by per-frame JS writes (raf), a CSS
//               transition on transform (css) or element.animate (waapi): frames, dropped frames,
//               longest frame gap, main-thread ms per frame
//
//   node web/bench/burst.mjs --games DIR [--game g16-50x50.json] [--out burst.json] [--reps 3]
//        [--chrome-gpu] [--cpu 4] [--md table.md]
// Headless only (--chrome-gpu: installed Chrome, headless, GPU flags). Timings never fail anything.
import { writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, serve, launch, chromium, context, median, r1 } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench/games');
const GAME = args.game ?? 'g16-50x50.json';
const REPS = Number(args.reps ?? 3);
const GPU = !!args['chrome-gpu'], CPU = Number(args.cpu ?? 1);
const OUT = args.out ?? join(GAMES, '..', `burst${GPU ? '-gpu' : ''}${CPU > 1 ? `-cpu${CPU}` : ''}.json`);
const RENDERERS = (args.renderers ?? 'spans,spans-lt,svg').split(',');
const COUNTS = ['real', 50, 150, 300, 600, 1200, 2500];
const MODES = ['raf', 'css', 'waapi'];

async function browserFor() {
  if (!GPU) return launch();
  return (await chromium()).launch({ channel: 'chrome', headless: true, args: ['--js-flags=--expose-gc', '--force-color-profile=srgb', '--enable-gpu', '--use-angle=metal', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
}

async function main() {
  const srv = await serve(GAMES);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await browserFor();
  const bursts = [], anims = [];
  try {
    for (let rep = 0; rep < REPS; rep++) for (const r of RENDERERS) {
      const ctx = await context(browser, { artLatency: 300 });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => console.error(`page error (${r}): ${e.message}`));
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Performance.enable');
      const task = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value * 1000;
      await page.goto(`${base}/web/bench/elements.html?r=${r}`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__elReady, null, { timeout: 30000 });
      // After the navigation: a new origin gets a new renderer process, which a throttle set before it misses.
      if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
      // init preloads the sprites of the last 120 actions plus these places' (start/scrub/end).
      const info = await page.evaluate((o) => window.__el.init(o), { game: `/bench-games/${GAME}`, steps: 120 });
      const at = (f) => Math.round(info.N * f);
      const i80 = at(0.8);
      let day = i80; for (let k = 0; k < 16; k++) day = await page.evaluate((i) => window.__el.turnAfter(i), day);
      const turn = await page.evaluate((i) => window.__el.turnAfter(i), i80);
      for (const [name, i, j] of [['50% -> 95%', at(0.5), at(0.95)], ['one day (16 turns)', i80, day], ['one turn', i80, turn]]) {
        await page.evaluate((i) => window.__el.build(i), i);
        await page.waitForTimeout(300);
        const t0 = await task();
        const b = await page.evaluate(([i, j]) => window.__el.burst(i, j), [i, j]);
        const row = { rep, renderer: r, burst: name, from: i, to: j, ms: r1(b.ms), sync_ms: r1(b.sync), task_ms: r1((await task()) - t0), touched: b.touched };
        bursts.push(row);
        console.error(`${r} #${rep} burst ${name}: ${row.touched} touched, ${row.ms} ms to frame, sync ${row.sync_ms} ms, main thread ${row.task_ms} ms`);
      }
      for (const mode of MODES) {
        if (r === 'spans-lt' && mode !== 'raf') continue;   // css/waapi animate transform: the same as spans
        for (const n of COUNTS) {
          const t0 = await task();
          const a = await page.evaluate((o) => window.__el.animate(o), { i: at(0.5), j: at(0.95), n, mode });
          const t = (await task()) - t0;
          const row = { rep, renderer: r, mode, n, movers: a.movers, frames: a.frames, dropped: a.dropped, max_gap_ms: r1(a.max_gap), task_ms_per_frame: r1(t / Math.max(1, a.frames)) };
          anims.push(row);
          console.error(`${r} #${rep} ${mode} ${n} (${a.movers} sprites): ${a.frames} frames, ${a.dropped} dropped, max gap ${row.max_gap_ms} ms, main thread ${row.task_ms_per_frame} ms/frame`);
        }
      }
      await ctx.close();
    }
  } finally { await browser.close(); srv.close(); }
  const med = (rows, k) => r1(median(rows.map((x) => x[k])));
  const bs = [], as = [];
  for (const name of [...new Set(bursts.map((b) => b.burst))]) for (const r of RENDERERS) {
    const rows = bursts.filter((b) => b.burst === name && b.renderer === r);
    if (rows.length) bs.push({ burst: name, renderer: r, touched: med(rows, 'touched'), ms: med(rows, 'ms'), sync_ms: med(rows, 'sync_ms'), task_ms: med(rows, 'task_ms') });
  }
  for (const mode of MODES) for (const n of COUNTS) for (const r of RENDERERS) {
    const rows = anims.filter((a) => a.mode === mode && a.n === n && a.renderer === r);
    if (rows.length) as.push({ mode, n, renderer: r, movers: med(rows, 'movers'), frames: med(rows, 'frames'), dropped: med(rows, 'dropped'), max_gap_ms: med(rows, 'max_gap_ms'), task_ms_per_frame: med(rows, 'task_ms_per_frame') });
  }
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), game: GAME, reps: REPS, chrome_gpu: GPU, cpu: CPU, browser: browser.version?.() ?? null, bursts, anims, summary: { bursts: bs, anims: as } }, null, 1));
  console.table(bs); console.table(as);
  if (args.md) {
    let md = `### Bursts (${GAME}; ${GPU ? 'headless Chrome, GPU flags' : 'headless Chromium, software'}${CPU > 1 ? `, CPU ${CPU}x slower` : ''}; median of ${REPS})\n\n| burst | renderer | elements touched | to 2nd frame (ms) | script+style+layout (ms) | main thread (ms) |\n|---|---|---:|---:|---:|---:|\n`;
    for (const b of bs) md += `| ${b.burst} | ${b.renderer} | ${b.touched} | ${b.ms} | ${b.sync_ms} | ${b.task_ms} |\n`;
    md += `\n### Catch-up animations, 500 ms\n\n| mode | sprites | renderer | frames | dropped | max gap (ms) | main thread per frame (ms) |\n|---|---|---|---:|---:|---:|---:|\n`;
    for (const a of as) md += `| ${a.mode} | ${a.n === 'real' ? `${a.movers} (real 50%->95%)` : a.movers} | ${a.renderer} | ${a.frames} | ${a.dropped} | ${a.max_gap_ms} | ${a.task_ms_per_frame} |\n`;
    writeFileSync(args.md, md);
  }
  console.error(`wrote ${OUT}`);
}
await main();
