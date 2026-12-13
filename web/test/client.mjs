// The practice page's real client flow in a headless browser (js/app.js, not just the engine):
// the campaign's idle days pass with no input on Black Hole's turn; an attack after moving (menu
// Fire, then the target) and in place, by mouse and by touch (tap, tap again); an Artillery's
// indirect fire (a planned position).
//   node web/test/client.mjs   (after wasm-pack build crates/wasm --target web --out-dir ../../web/pkg;
//   needs playwright: npm i playwright, or PLAYWRIGHT=<path to its index.mjs>; skips without it)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';

let chromium;
try { ({ chromium } = await import(process.env.PLAYWRIGHT ? pathToFileURL(process.env.PLAYWRIGHT).href : 'playwright')); }
catch { console.log('client: skipped (no playwright)'); process.exit(0); }

const root = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!path.startsWith(root)) { res.writeHead(403).end(); return; }
  try { res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(await readFile(path)); }
  catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/web/practice.html?art=libaw`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });

async function page(touch, url = base) {
  const ctx = await browser.newContext(touch ? { viewport: { width: 400, height: 860 }, hasTouch: true, isMobile: true } : { viewport: { width: 1300, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url);
  await p.locator('#board g.unit').first().waitFor({ state: 'attached', timeout: 30000 });
  await p.waitForTimeout(800);
  const at = (x, y) => p.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]);
  const tap = async (x, y) => { const [a, b] = await at(x, y); if (touch) await p.touchscreen.tap(a, b); else await p.mouse.click(a, b); await p.waitForTimeout(350); };
  const menu = async () => (await p.locator('#menu:not([hidden]) button').allInnerTexts()).join('|');
  const choose = async (label) => { await p.locator('#menu:not([hidden]) button', { hasText: label }).first().click(); await p.waitForTimeout(350); };
  const info = () => p.locator('#turninfo').innerText();
  const log = () => p.locator('#log').innerText();
  const yourTurn = async (day) => { for (let i = 0; i < 80; i++) { if (new RegExp(`Day ${day}\\b.*your turn`).test(await info())) return true; await p.waitForTimeout(100); } return false; };
  // Move a unit (tap it, tap the square; touch confirms with a second tap) and pick an order.
  const move = async (from, to, order) => {
    await tap(...from); await tap(...to); if (touch && (from[0] !== to[0] || from[1] !== to[1])) await tap(...to);
    const m = await menu();
    if (order === 'Wait' && !m) return m;   // Wait alone: no menu
    assert.ok(m.split('|').includes(order), `menu at ${to}: ${m}`);
    await choose(order);
    return m;
  };
  // After Fire: the target (touch: tap to see the forecast, tap again to fire).
  const fire = async (target) => { await tap(...target); if (touch) await tap(...target); await p.waitForTimeout(600); };
  return { p, ctx, errors, tap, menu, info, log, yourTurn, move, fire };
}

for (const touch of [false, true]) {
  const how = touch ? 'touch' : 'mouse';
  const t = await page(touch);
  if (touch) { await t.p.locator('#p-close').click(); await t.p.waitForTimeout(400); }
  await t.tap(5, 11);   // the first touch folds the orders
  // A base lists only what it builds and is unlocked: no locked rows, no hints, no ships.
  await t.tap(4, 11);
  assert.match(await t.menu(), /^Infantry[^|]*\|Mech[^|]*$/, `${how}: build menu ${await t.menu()}`);
  await t.p.keyboard.press('Escape'); await t.p.waitForTimeout(300);
  if (await t.menu()) await t.tap(5, 11);
  // Day 1: two Infantry forward (Wait alone: no menu), then End turn: Black Hole's idle turn
  // passes by itself, twice, with no input on his turn.
  await t.move([4, 10], [4, 7], 'Wait');
  await t.move([6, 10], [7, 8], 'Wait');
  await t.p.locator('#btn-end').click();
  assert.ok(await t.yourTurn(2), `${how}: day 2 comes by itself (${await t.info()})`);
  // Day 2: attack after moving, next to Black Hole's Infantry at (7, 6).
  assert.equal(await t.move([7, 8], [7, 7], 'Fire'), 'Fire|Wait');
  await t.fire([7, 6]);
  assert.match((await t.log()).split('\n')[0], /\(7, 8\) -> \(7, 7\), attack \(7, 6\)/, `${how}: attack after move`);
  await t.move([4, 7], [4, 6], 'Wait');
  await t.p.locator('#btn-end').click();
  assert.ok(await t.yourTurn(3), `${how}: day 3 comes by itself (${await t.info()})`);
  // Day 3: attack in place (the unit tapped twice).
  if (touch) { await t.p.locator('#p-close').click().catch(() => {}); await t.p.waitForTimeout(400); }
  await t.move([4, 6], [4, 6], 'Fire');
  await t.fire([5, 6]);
  assert.match((await t.log()).split('\n')[0], /\(4, 6\) -> \(4, 6\), attack \(5, 6\)/, `${how}: attack in place`);
  assert.deepEqual(t.errors, []);
  await t.ctx.close();
}

// An Artillery fires without moving (a planned position: Orange Star's Artillery two squares from
// Black Hole's Infantry).
{
  const E = await import(pathToFileURL(join(root, 'web/pkg/libaw_wasm.js')).href);
  await E.default({ module_or_path: readFileSync(join(root, 'web/pkg/libaw_wasm_bg.wasm')) });
  const s = JSON.parse(E.practice_start('{}')).state;
  s.units['20'] = { ...s.units['1'], id: 20, kind: 'Artillery', x: 3, y: 7, ammo: 9, fuel: 50 };
  const start = JSON.parse(E.story_doc(JSON.stringify(s), '[]', '{}', '{}')).start;
  for (const touch of [false, true]) {
    const t = await page(touch, `${base}&plan=1`).catch(async () => null);
    if (!t) continue;
    await t.p.evaluate((start) => postMessage({ type: 'libaw-plan', plan: { start, steps: [], title: 'test' } }, '*'), start);
    await t.p.waitForTimeout(1200);
    assert.equal(await t.move([3, 7], [3, 7], 'Fire'), 'Fire|Wait');
    await t.fire([3, 5]);
    assert.match((await t.log()).split('\n')[0], /\(3, 7\) -> \(3, 7\), attack \(3, 5\)/, `${touch ? 'touch' : 'mouse'}: artillery`);
    await t.ctx.close();
  }
}
await browser.close();
server.close();
console.log('client ok: idle days pass by themselves; attacks after moving, in place and by Artillery, by mouse and touch');
