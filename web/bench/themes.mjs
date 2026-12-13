// Light and dark: libaw's viewer in both themes, standalone and embedded as Battle Lab embeds it
// (embed=1&bg=, its board colour: #ffffff light, #0b0d11 dark). For each, a screenshot of the board
// with a tile's tip and the cursor up (libaw's own art; written to --out), a check that the map's
// tiles draw the same pixels in dark as in light (only the chrome may change), and WCAG contrast
// ratios of what's drawn over and around the board against what it sits on:
//   text on its plate (HP digits, capture counts, the tip, the weather badge): 4.5:1 for AA
//   graphics against their surroundings (HP bar segments on their bar, plates and the cursor
//   against the screen around the board, for the top row and edge tiles): 3:1 (WCAG 1.4.11)
// Colors are read from the page (computed styles), with opacity composited over what's beneath.
//
//   node web/bench/themes.mjs --games DIR [--game g2-18x18.json] [--out DIR] [--md table.md]
// Fails (exit 1) only with --strict and a ratio under its threshold.
import { mkdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs, serve, launch, context, settled } from './lib.mjs';

const args = parseArgs();
const GAMES = resolve(args.games ?? 'out/bench/games');
const GAME = args.game ?? 'g2-18x18.json';
const OUT = resolve(args.out ?? join(GAMES, '..', 'themes'));
mkdirSync(OUT, { recursive: true });
const CASES = [
  { name: 'light', flags: { theme: 'light' } },
  { name: 'dark', flags: { theme: 'dark' } },
  { name: 'embed-light', flags: { theme: 'light', embed: '1', bg: '#ffffff', power: '0' } },
  { name: 'embed-dark', flags: { theme: 'dark', embed: '1', bg: '#0b0d11', power: '0' } },
];
const BASE = { capture: '1', face: 'sides', pad: 'even', cap: 'numbers', art: 'libaw' };

// Runs in the page: colors, composited, and their contrast ratios.
function contrasts() {
  const rgba = (s) => { const m = s.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; return [m[0], m[1], m[2], m[3] ?? 1]; };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
  const svg = document.getElementById('board');
  // A probe element with the board's classes, for colors the current state may not show.
  const probe = (tag, cls, parent = svg) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag); e.setAttribute('class', cls); parent.appendChild(e);
    const cs = getComputedStyle(e), c = rgba(cs.fill); c[3] *= Number(cs.opacity) * Number(cs.fillOpacity ?? 1); e.remove(); return c;
  };
  const css = (v) => { const e = document.createElement('div'); e.style.color = `var(${v})`; document.body.appendChild(e); const c = rgba(getComputedStyle(e).color); e.remove(); return c; };
  const screen = (() => { const s = svg.closest('.screen') ?? document.body; let c = rgba(getComputedStyle(s).backgroundColor); if (c[3] === 0) c = rgba(getComputedStyle(document.body).backgroundColor); return over(c, [255, 255, 255, 1]); })();
  const WHITE = [255, 255, 255, 1], BLACK = [0, 0, 0, 1];
  // Plates are translucent: the worst of a white and a black tile beneath (on the board), and the
  // screen (the top row's plates stick out above the map).
  const worst = (fg, plate, unders) => Math.min(...unders.map((u) => ratio(fg[3] < 1 ? over(fg, over(plate, u)) : fg, over(plate, u))));
  const hpbg = probe('rect', 'hpbg'), hp = probe('text', 'hp'), capbg = probe('rect', 'capbg'), cap = probe('text', 'cap');
  const hpbar = probe('rect', 'hpbar'), seg = Object.fromEntries(['hi', 'mid', 'lo', 'off'].map((t) => [t, probe('rect', `hpseg ${t}`)]));
  const tipBg = css('--ov-bg'), tipInk = css('--ov-ink'), tipDim = css('--ov-dim');
  const ink = css('--ink');
  const out = [
    { what: 'HP digit on its plate', kind: 'text', ratio: worst(hp, hpbg, [WHITE, BLACK, screen]) },
    { what: 'capture count on its plate', kind: 'text', ratio: worst(cap, capbg, [WHITE, BLACK, screen]) },
    { what: 'tip text on the tip', kind: 'text', ratio: ratio(tipInk, over(tipBg, screen)) },
    { what: 'tip secondary text', kind: 'text', ratio: ratio(tipDim, over(tipBg, screen)) },
    { what: 'weather badge text', kind: 'text', ratio: ratio([244, 247, 251, 1], over([16, 20, 28, 0.78], screen)) },
    ...['hi', 'mid', 'lo', 'off'].map((t) => ({ what: `HP bar ${t} segment on its bar`, kind: 'graphic', ratio: worst(seg[t], hpbar, [WHITE, BLACK, screen]) })),
    { what: 'HP bar on the screen (top row)', kind: 'graphic', ratio: ratio(over(hpbar, screen), screen) },
    { what: 'HP digit plate on the screen (top row)', kind: 'graphic', ratio: ratio(over(hpbg, screen), screen) },
    { what: 'capture plate on the screen (top row)', kind: 'graphic', ratio: ratio(over(capbg, screen), screen) },
    // The cursor: a white ring with a dashed ink ring inside; the better of the two counts.
    { what: 'cursor on the screen (edge tiles)', kind: 'graphic', ratio: Math.max(ratio(WHITE, screen), ratio(over(ink, screen), screen)) },
  ];
  for (const o of out) o.pass = o.ratio >= (o.kind === 'text' ? 4.5 : 3);
  return { screen: screen.slice(0, 3).map(Math.round), checks: out };
}

async function main() {
  const srv = await serve(GAMES);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const rows = [];
  const tiles = {};
  try {
    for (const c of CASES) {
      const ctx = await context(browser, { viewport: { width: 900, height: 900 } });
      const page = await ctx.newPage();
      const q = new URLSearchParams({ ...BASE, ...c.flags, game: `/bench-games/${GAME}` });
      await page.goto(`${base}/web/replay.html?${q}`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__game?.info && window.__replay?.ready, null, { timeout: 120000, polling: 50 });
      await page.evaluate(async () => { const G = window.__game; await G.go(G.game.at(Math.round(G.game.index(G.game.last()) * 0.5))); });
      await settled(page);
      // The map's tiles alone (no cursor or tip yet), for the same-pixels check.
      const box = await page.evaluate(() => { const s = document.getElementById('board'), m = s.getScreenCTM(), st = window.__replay.board.state;
        return { x: m.e + 1, y: m.f + 1, width: st.width * 40 * m.a - 2, height: st.height * 40 * m.d - 2 }; });
      tiles[c.name] = await page.screenshot({ clip: box, animations: 'disabled' });
      // The cursor on the top-left tile, and a building's tip.
      await page.evaluate(() => { const b = window.__replay.board; b.drawCursor([0, 0]); const bl = b.state.buildings?.find(([, y]) => y > 2) ?? b.state.buildings?.[0]; if (bl) b.onTile(bl[0], bl[1]); });
      await settled(page);
      const shot = await page.locator('.screen').first().screenshot({ animations: 'disabled' });
      writeFileSync(join(OUT, `${GAME.replace(/\.json$/, '')}-${c.name}.png`), shot);
      const r = await page.evaluate(contrasts);
      rows.push({ case: c.name, ...r });
      console.error(`${c.name} (screen rgb(${r.screen})): ${r.checks.map((x) => `${x.pass ? '' : 'LOW '}${x.what} ${x.ratio}`).join('; ')}`);
      await ctx.close();
    }
    // Same tiles in every theme.
    const cmpCtx = await browser.newContext(), cmp = await cmpCtx.newPage();
    const same = {};
    // Each against its light twin (an embed fills its frame, so its scale differs from the page's).
    for (const [a, c] of [['light', CASES[1]], ['embed-light', CASES[3]]]) {
      same[`${c.name} vs ${a}`] = await cmp.evaluate(async ([a, b]) => {
        const load = (s) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = `data:image/png;base64,${s}`; });
        const [A, B] = await Promise.all([load(a), load(b)]);
        if (A.width !== B.width || A.height !== B.height) return { size: [`${A.width}x${A.height}`, `${B.width}x${B.height}`] };
        const px = (im) => { const k = new OffscreenCanvas(im.width, im.height), g = k.getContext('2d'); g.drawImage(im, 0, 0); return g.getImageData(0, 0, im.width, im.height).data; };
        const pa = px(A), pb = px(B); let d = 0;
        for (let i = 0; i < pa.length; i += 4) if (pa[i] !== pb[i] || pa[i + 1] !== pb[i + 1] || pa[i + 2] !== pb[i + 2]) d++;
        return { same_pct: Math.round((1 - d / (pa.length / 4)) * 1e5) / 1e3 };
      }, [tiles[a].toString('base64'), tiles[c.name].toString('base64')]);
    }
    console.error(`map tiles: ${JSON.stringify(same)}`);
    await cmpCtx.close();
    writeFileSync(join(OUT, 'themes.json'), JSON.stringify({ game: GAME, rows, same_tiles: same }, null, 1));
    if (args.md) {
      const whats = rows[0].checks.map((x) => x.what);
      let md = `### Light and dark (${GAME}): contrast of what's drawn over and around the board (WCAG: text 4.5, graphics 3)\n\n| | ${rows.map((r) => `${r.case} (rgb ${r.screen.join(',')})`).join(' | ')} |\n|---|${rows.map(() => '---:').join('|')}|\n`;
      for (const w of whats) md += `| ${w} | ${rows.map((r) => { const x = r.checks.find((y) => y.what === w); return `${x.ratio}${x.pass ? '' : ' **low**'}`; }).join(' | ')} |\n`;
      md += `\nMap tiles, same pixels: ${Object.entries(same).map(([k, v]) => `${k} ${v.same_pct ?? JSON.stringify(v)}%`).join(', ')}.\n`;
      writeFileSync(args.md, md);
    }
    if (args.strict && rows.some((r) => r.checks.some((x) => !x.pass))) process.exitCode = 1;
  } finally { await browser.close(); srv.close(); }
}
await main();
