// The benchmark's results as a CSV, a markdown summary (for a CI job summary) and charts (SVG,
// and PNG when Playwright is there), from bench.mjs's results.json and goldens.mjs's goldens.json.
//
//   node web/bench/report.mjs --results out/bench/results.json [--goldens out/bench/goldens/goldens.json]
//                             [--out out/bench/report] [--png]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, launch } from './lib.mjs';

const args = parseArgs();
const R = JSON.parse(readFileSync(resolve(args.results ?? 'out/bench/results.json'), 'utf8'));
const OUT = resolve(args.out ?? 'out/bench/report');
mkdirSync(OUT, { recursive: true });
const S = R.summary;

// CSV: every repetition, and the medians.
const cols = ['game', 'combo', 'size', 'players', 'units', 'nodes', 'svg_nodes', 'first_ms', 'scrub_ms', 'step_ms_median', 'step_ms_p95', 'sync_ms_median', 'sync_ms_p95', 'zoom_ms_median', 'heap_mb'];
const val = (r, c) => (c === 'task_ms' ? r.per_step?.task_ms : r[c]) ?? '';
const csv = (rows, extra = []) => [[...cols, ...extra].join(','), ...rows.map((r) => [...cols, ...extra].map((c) => JSON.stringify(val(r, c))).join(','))].join('\n') + '\n';
writeFileSync(join(OUT, 'results.csv'), csv(R.results, ['rep', 'task_ms']));
writeFileSync(join(OUT, 'summary.csv'), csv(S));

// Per step work: the median of the reps' per-step task time (Chrome's own count of main-thread work).
const task = (g, c) => { const v = R.results.filter((r) => r.game === g && r.combo === c).map((r) => r.per_step?.task_ms).filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };

// Markdown.
const games = [...new Set(S.map((s) => s.game))];
const fmt = (x) => (x == null ? '' : typeof x === 'number' ? (Math.abs(x) >= 100 ? Math.round(x).toLocaleString('en-US') : String(x)) : x);
let md = `## Board rendering benchmark\n\n${R.reps} runs per case (medians), ${R.steps} steps each; Chromium, 1440x900, devicePixelRatio 1.\n`;
md += '`nodes`: DOM elements in the viewer page (`svg`: inside the board). `first`: load to first board. `scrub`: the first jump to 90% of the game, at once, until drawn (AWBW stand-in sprites each take 300 ms to arrive). `step`: one action forward until the next frame (frame-quantized), `work`: main-thread time per step (Chrome\'s TaskDuration). `zoom`: one zoom step to the next frame.\n\n';
for (const g of games) {
  const rows = S.filter((s) => s.game === g);
  md += `### ${g.replace(/\.json$/, '')} (${rows[0].size}, ${rows[0].players} players, ${rows[0].units} units at the end of the range)\n\n`;
  md += '| flags | nodes | svg nodes | first ms | scrub ms | step ms (median / p95) | work ms/step | zoom ms | heap MB | canvas vs svg: nodes / first / work / heap |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---|\n';
  for (const s of rows) {
    const tw = task(g, s.combo);
    const twin = s.flags.render ? rows.find((t) => !t.flags.render && JSON.stringify(t.flags) === JSON.stringify(Object.fromEntries(Object.entries(s.flags).filter(([k]) => k !== 'render')))) : null;
    const tr = twin ? task(g, twin.combo) : null;
    const ratio = s.vs_svg ? `${s.vs_svg.nodes} / ${s.vs_svg.first_ms} / ${tr ? (tw / tr).toFixed(2) : ''} / ${s.vs_svg.heap_mb}` : '';
    md += `| ${s.combo} | ${fmt(s.nodes)} | ${fmt(s.svg_nodes)} | ${fmt(s.first_ms)} | ${fmt(s.scrub_ms)} | ${s.step_ms_median} / ${s.step_ms_p95} | ${tw ?? ''} | ${s.zoom_ms_median} | ${s.heap_mb} | ${ratio} |\n`;
  }
  md += '\n';
}
if (args.goldens && existsSync(args.goldens)) {
  const G = JSON.parse(readFileSync(args.goldens, 'utf8'));
  const pass = G.rows.filter((r) => r.pass).length;
  const main = G.rows.filter((r) => !r.view), views = G.rows.filter((r) => r.view);
  const cr = (c) => c ? `svg ${c.svg.cols.length + c.svg.rows.length}, canvas ${c.canvas.cols.length + c.canvas.rows.length}` : 'none';
  md += `## Goldens: canvas vs SVG, pixel by pixel\n\n${pass}/${G.rows.length} cases pass. A case passes when at most ${G.max_off * 100}% of its pixels differ by more than ${G.tol}/255 in any channel (5% with AWBW art, whose pixel art scaled by a non-whole factor picks slightly different source pixels in SVG and canvas), neither renderer has a crack (a line where tiles meet pulled toward the background), and SVG matches its saved golden (${G.gold_max_off * 100}% over ${G.gold_tol}).\n\n`;
  md += '| case | day | weather | units (moved) | exact % | > tol % | mean diff | max diff | cracks | SVG vs golden | switched in place | pass |\n|---|---:|---|---:|---:|---:|---:|---:|---|---|---|---|\n';
  for (const r of main) md += `| ${r.id} | ${r.day} | ${r.weather} | ${r.units} (${r.moved}) | ${r.exact} | ${r.off_pct} | ${r.mean} | ${r.max} | ${cr(r.cracks)} | ${typeof r.golden === 'object' ? `${r.golden.exact}% exact, max ${r.golden.max}` : r.golden ?? ''} | ${r.toggle ? `svg→canvas→svg ${r.toggle.svg_canvas_svg_exact}% exact; svg→canvas ${r.toggle.to_canvas_exact}% of canvas` : ''} | ${r.pass ? 'yes' : '**no**'} |\n`;
  if (views.length) {
    md += `\n### Cracks across window sizes, devicePixelRatio and zoom\n\nEach case at turn 50%; it fails on a crack in either renderer.\n\n| case | view | exact % | > tol % | cracks (lines) | pass |\n|---|---|---:|---:|---|---|\n`;
    for (const r of views) md += `| ${r.game.replace(/\.json$/, "")}-${r.variant} | ${r.view.w}x${r.view.h} @${r.view.dpr}${r.view.zoom ? ` zoom ${r.view.zoom}` : ''} | ${r.exact} | ${r.off_pct} | ${cr(r.cracks)} | ${r.pass ? 'yes' : '**no**'} |\n`;
  }
  md += '\n';
}
writeFileSync(join(OUT, 'summary.md'), md);

// Charts: grouped horizontal bars, one group per flag set (without render), SVG vs canvas.
const BLUE = '#257de0', ORANGE = '#f47230', INK = '#191919', INK2 = '#666666', GRID = '#e5e5e5';
function chart(file, title, unit, metric) {
  const groups = [];
  for (const g of games) for (const s of S.filter((x) => x.game === g && !x.flags.render)) {
    const c = S.find((x) => x.game === g && x.flags.render && JSON.stringify(Object.fromEntries(Object.entries(x.flags).filter(([k]) => k !== 'render'))) === JSON.stringify(s.flags));
    groups.push({ label: `${g.replace(/\.json$/, '')} · ${s.combo.replace(/^svg-?/, '') || 'libaw art'}`, svg: metric(s), canvas: c ? metric(c) : null });
  }
  // Round ticks: the axis ends at a nice step above the largest value.
  const top0 = Math.max(1, ...groups.flatMap((x) => [x.svg ?? 0, x.canvas ?? 0]));
  const mag = 10 ** Math.floor(Math.log10(top0 / 4)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((st) => st * 4 >= top0);
  const max = step * 4;
  const L = 250, W = 760, bh = 12, gap = 2, gh = 2 * bh + gap + 14, top = 56, H = top + groups.length * gh + 30;
  const xs = (v) => L + (v / max) * (W - L - 70);
  const ticks = Array.from({ length: 5 }, (_, i) => (max * i) / 4);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">`;
  s += `<rect width="${W}" height="${H}" fill="#ffffff"/><text x="16" y="24" font-size="15" font-weight="600" fill="${INK}">${title}</text>`;
  s += `<rect x="16" y="36" width="10" height="10" rx="2" fill="${BLUE}"/><text x="31" y="45" font-size="12" fill="${INK2}">SVG (default)</text>`;
  s += `<rect x="126" y="36" width="10" height="10" rx="2" fill="${ORANGE}"/><text x="141" y="45" font-size="12" fill="${INK2}">render=canvas</text>`;
  for (const t of ticks) s += `<line x1="${xs(t)}" x2="${xs(t)}" y1="${top - 4}" y2="${H - 26}" stroke="${GRID}"/><text x="${xs(t)}" y="${H - 10}" font-size="11" fill="${INK2}" text-anchor="middle">${fmt(Math.round(t * 10) / 10)}${unit}</text>`;
  groups.forEach((g, i) => {
    const y = top + i * gh;
    s += `<text x="${L - 8}" y="${y + bh + 4}" font-size="12" fill="${INK}" text-anchor="end">${g.label}</text>`;
    [[g.svg, BLUE, 'SVG'], [g.canvas, ORANGE, 'canvas']].forEach(([v, col, name], j) => {
      if (v == null) return;
      const yy = y + j * (bh + gap), w = Math.max(1, xs(v) - L);
      s += `<g><title>${g.label}, ${name}: ${fmt(v)}${unit}</title><path d="M${L} ${yy}h${w - 4}a4 4 0 0 1 4 4v${bh - 8}a4 4 0 0 1 -4 4h-${w - 4}z" fill="${col}"/></g>`;
      s += `<text x="${L + w + 4}" y="${yy + bh - 2}" font-size="11" fill="${INK2}">${fmt(v)}</text>`;
    });
  });
  s += `<line x1="${L}" x2="${L}" y1="${top - 4}" y2="${H - 26}" stroke="${INK2}"/></svg>`;
  writeFileSync(join(OUT, file), s);
  return file;
}
const charts = [
  chart('nodes.svg', 'DOM elements in the viewer page', '', (s) => s.nodes),
  chart('first.svg', 'Load to first board (ms)', ' ms', (s) => s.first_ms),
  chart('work.svg', 'Main-thread work per step (ms)', ' ms', (s) => task(s.game, s.combo)),
  chart('heap.svg', 'JS heap after the step run (MB)', ' MB', (s) => s.heap_mb),
  chart('zoom.svg', 'One zoom step to the next frame (ms)', ' ms', (s) => s.zoom_ms_median),
];
if (args.png) {
  const browser = await launch();
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  for (const f of charts) {
    await page.setContent(`<body style="margin:0">${readFileSync(join(OUT, f), 'utf8')}</body>`);
    await page.locator('svg').screenshot({ path: join(OUT, f.replace(/\.svg$/, '.png')) });
  }
  await browser.close();
}
console.error(`wrote ${OUT}: results.csv, summary.csv, summary.md, ${charts.join(', ')}${args.png ? ' (+ png)' : ''}`);
