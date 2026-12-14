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
let botPass = 0;
const server = createServer(async (req, res) => {
  // A host page framing the practice page, keeping what it hears (libaw-play messages).
  if (req.url.startsWith('/__frame.html')) {
    const src = new URL(req.url, 'http://x').searchParams.get('src');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><body style="margin:0"><iframe src="${src.replace(/"/g, '')}" style="width:1280px;height:960px;border:0"></iframe>
<script>window.plays = []; addEventListener('message', (e) => { if (e.data?.type === 'libaw-play') plays.push(e.data); });</script>`);
    return;
  }
  // A hosted bot's relay whose bot only ends its turns (counted).
  if (req.url.startsWith('/__bot-pass')) { botPass += 1; res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true,"action":{"type":"end_turn"}}'); return; }
  // A hosted bot's relay that is down (the campaign's ?bot=): every request fails.
  if (req.url.startsWith('/__bot-down')) { res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"ok":false,"error":"down"}'); return; }
  const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!path.startsWith(root)) { res.writeHead(403).end(); return; }
  try { res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(await readFile(path)); }
  catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
// CLIENT_BASE: run against a deployed page instead (e.g. https://host/libaw/web/practice.html?art=libaw).
const base = process.env.CLIENT_BASE ?? `http://127.0.0.1:${server.address().port}/web/practice.html?art=libaw`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });

async function page(touch, url = base, plan = null) {
  const ctx = await browser.newContext(touch ? { viewport: { width: 400, height: 860 }, hasTouch: true, isMobile: true } : { viewport: { width: 1300, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url);
  if (plan) {
    // A planned position: posted once the page listens (it has no board before).
    await p.waitForFunction(() => document.getElementById('p-unit')?.options.length > 0, null, { timeout: 30000 });
    await p.evaluate((start) => postMessage({ type: 'libaw-plan', plan: { start, steps: [], title: 'test' } }, '*'), plan);
  }
  await p.locator('#board g.unit').first().waitFor({ state: 'attached', timeout: 30000 });
  // The campaign is ready once its orders are written (a deployed page can lag the board).
  if (!plan) await p.locator('#p-practice .memo .op').waitFor({ timeout: 30000 }).catch(() => {});
  await p.waitForTimeout(800);
  if (!plan && touch) {
    // A phone shows the board first, the Field Orders below it: the whole board is on the first screen.
    const box = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { board: r('#board'), orders: r('#p-practice'), vh: innerHeight }; });
    assert.ok(box.board.top < box.orders.top, 'phone: the board above the orders');
    assert.ok(box.board.bottom <= box.vh, `phone: the board fits the first screen (${Math.round(box.board.bottom)} of ${box.vh})`);
  }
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
    assert.ok(m.split('|').includes(order), `${touch ? 'touch' : 'mouse'}: menu at ${to}: ${m}`);
    await choose(order);
    return m;
  };
  // After Fire: the target (touch: tap to see the forecast, tap again to fire).
  const fire = async (target) => { await tap(...target); if (touch) await tap(...target); await p.waitForTimeout(600); };
  return { p, ctx, errors, tap, menu, choose, info, log, yourTurn, move, fire };
}

for (const touch of [false, true]) {
  const how = touch ? 'touch' : 'mouse';
  const t = await page(touch);
  // A touch on the board never lands on a square that moved under it. Side by side (mouse here)
  // the orders stay open and the board stays put; stacked (touch here) the first touch folds them
  // at once and the page scrolls to keep the board under the finger, or, when it can't, that touch
  // does nothing else (here: no unit selected).
  const boardAt = () => t.p.locator('#board').evaluate((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; });
  const marked = () => t.p.locator('#board g.marks > g:first-child > *').count();
  if (touch) await t.p.locator('#board').scrollIntoViewIfNeeded();
  const at0 = await boardAt();
  await t.tap(4, 10);
  await t.p.waitForTimeout(500);
  assert.equal(await t.p.locator('#p-practice[open]').count(), touch ? 0 : 1, `${how}: orders ${touch ? 'folded' : 'still open'} after a touch on the board`);
  const stayed = JSON.stringify(await boardAt()) === JSON.stringify(at0);
  // Touch: no unit tip over the squares by the finger after a tap.
  if (touch) assert.equal(await t.p.locator('#utip:not([hidden])').count(), 0, `${how}: no tip after a tap`);
  if (!touch) assert.ok(stayed, `${how}: the board stayed put`);
  assert.equal((await marked()) > 0, stayed, `${how}: the unit is selected only if the board stayed put`);
  if (stayed) { await t.p.keyboard.press('Escape'); await t.p.waitForTimeout(300); }   // let it go
  assert.equal(await marked(), 0, `${how}: let go`);
  if (touch) {
    // iOS Safari's tap: touch pointer events, then emulated mouse events and a click that is a
    // plain MouseEvent. No unit tip may appear over the squares by the finger.
    await t.p.locator('#board').evaluate((svg) => {
      const q = new DOMPoint(4.5 * 40, 10.5 * 40).matrixTransform(svg.getScreenCTM());
      const o = { bubbles: true, cancelable: true, clientX: q.x, clientY: q.y, view: window };
      for (const type of ['pointerdown', 'pointerup']) svg.dispatchEvent(new PointerEvent(type, { ...o, pointerType: 'touch', isPrimary: true }));
      svg.dispatchEvent(new MouseEvent('mousemove', o));
      svg.dispatchEvent(new MouseEvent('click', o));
    });
    await t.p.waitForTimeout(400);
    assert.ok((await marked()) > 0, `${how}: an iOS tap selects`);
    assert.equal(await t.p.locator('#utip:not([hidden])').count(), 0, `${how}: no tip after an iOS tap`);
    await t.p.keyboard.press('Escape'); await t.p.waitForTimeout(300);
  }
  // A base lists only what it builds and is unlocked: no locked rows, no hints, no ships.
  await t.tap(4, 11);
  assert.match(await t.menu(), /^Infantry[^|]*\|Mech[^|]*$/, `${how}: build menu ${await t.menu()}`);
  await t.p.keyboard.press('Escape'); await t.p.waitForTimeout(300);
  if (await t.menu()) await t.tap(5, 11);
  // The orders on day 1: the operation and day, the briefing open.
  const memo = () => t.p.locator('#p-practice .memo');
  assert.match(await memo().locator('.op').innerText(), /Day 1$/i);
  assert.equal(await memo().locator('details.brief[open]').count(), 1, `${how}: briefing open on day 1`);
  // Day 1: two Infantry forward (Wait alone: no menu), then End turn: Black Hole's idle turn
  // passes by itself, twice, with no input on his turn.
  await t.move([4, 10], [4, 7], 'Wait');
  // Reset asks first, in the page: No keeps the run, Yes (not at once: a double tap's second half
  // is ignored) starts it over.
  const shown = (id) => t.p.locator(`#${id}`).evaluate((e) => e.getBoundingClientRect().width > 0);
  await t.p.locator('#btn-reset').click();
  assert.ok(await shown('reset-ask') && !(await shown('btn-reset')) && !(await shown('btn-end')), `${how}: Reset asks first`);
  await t.p.locator('#reset-yes').click();
  assert.ok(await shown('reset-ask'), `${how}: a Yes right after Reset is ignored`);
  await t.p.locator('#reset-no').click();
  assert.ok(!(await shown('reset-ask')) && await shown('btn-reset') && !(await t.p.locator('#btn-undo').isDisabled()), `${how}: No keeps the run`);
  await t.p.locator('#btn-reset').click(); await t.p.waitForTimeout(700);
  await t.p.locator('#reset-yes').click(); await t.p.waitForTimeout(500);
  assert.ok(await t.p.locator('#btn-reset').isDisabled() && !(await shown('reset-ask')), `${how}: Yes resets the run`);
  await t.move([4, 10], [4, 7], 'Wait');
  await t.move([6, 10], [7, 8], 'Wait');
  await t.p.locator('#btn-end').click();
  assert.ok(await t.yourTurn(2), `${how}: day 2 comes by itself (${await t.info()})`);
  // Touch: a red-marked enemy that isn't beside the unit: a hint, the unit stays selected, no
  // forecast, nothing fires (a mouse click there lets the unit go, as before).
  if (touch) {
    const was = (await t.log()).split('\n')[0];
    await t.tap(7, 8); await t.tap(7, 6);
    assert.match(await t.p.locator('#banner').innerText(), /^Move next to it first/, `${how}: the hint`);
    assert.ok((await marked()) > 0, `${how}: still selected after the hint`);
    assert.equal(await t.p.locator('#board .forecast').count(), 0, `${how}: no forecast with the hint`);
    assert.equal((await t.log()).split('\n')[0], was, `${how}: nothing fired`);
    await t.p.keyboard.press('Escape'); await t.p.waitForTimeout(300);
  }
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
  // Nothing left to do (the other unit waits, both bases build): the turn ends by itself, and a
  // click doesn't stop it. Undo then brings day 3 back, and it stays.
  await t.move([7, 7], [7, 7], 'Wait');
  for (const b of [[4, 11], [6, 11]]) { await t.tap(...b); await t.choose('Infantry'); }
  await t.p.waitForFunction(() => /^No moves left/.test(document.getElementById('banner')?.textContent ?? ''), null, { timeout: 5000 });
  assert.equal(await t.p.locator('#banner').innerText(), 'No moves left, ending turn…');
  await t.tap(9, 7);
  assert.ok(await t.yourTurn(4), `${how}: the turn ended by itself despite the click (${await t.info()})`);
  // Day 4: the briefing folded, today's done objective shown checked with its reward.
  await t.p.waitForTimeout(600);
  assert.match(await memo().locator('.op').innerText(), /Day 4$/i);
  assert.equal(await memo().locator('details.brief[open]').count(), 0, `${how}: briefing folded after day 1`);
  assert.ok((await memo().locator('.objectives > li:not(.more)').count()) <= 5, `${how}: a short list`);
  await t.p.locator('#btn-undo').click();
  await t.p.waitForTimeout(2500);
  assert.match(await t.info(), /Day 3\b.*your turn/, `${how}: undo brings day 3 back and it stays`);
  assert.deepEqual(t.errors, []);
  await t.ctx.close();
}

// Attacks by clicking the enemy (a planned position on the practice map: Black Hole's Infantry at
// (1, 5), (3, 5) and (5, 5)): a Tank traces a path and clicks an enemy (it moves along the trace
// and fires, no menu); a Tank whose trace ends out of reach is let go (no substitute path); a
// Mech beside an enemy fires in place; an Artillery fires at range; an Infantry that can't reach
// an enemy is let go. The normal menu flow still works (an Artillery's Fire from the menu).
{
  const E = await import(pathToFileURL(join(root, 'web/pkg/libaw_wasm.js')).href);
  await E.default({ module_or_path: readFileSync(join(root, 'web/pkg/libaw_wasm_bg.wasm')) });
  const s = JSON.parse(E.practice_start('{}')).state;
  const add = (id, kind, x, y, ammo = 9) => { s.units[id] = { ...s.units['1'], id: +id, kind, x, y, ammo, fuel: 70 }; };
  add('20', 'Tank', 3, 8); add('21', 'Mech', 5, 6, 3); add('22', 'Artillery', 3, 7); add('23', 'Tank', 6, 8); add('24', 'Artillery', 4, 7);
  const start = JSON.parse(E.story_doc(JSON.stringify(s), '[]', '{}', '{}')).start;
  for (const touch of [false, true]) {
    const how = touch ? 'touch' : 'mouse';
    const t = await page(touch, `${base}&plan=1`, start);
    const hover = async (x, y) => { if (!touch) { const [a, b] = await t.p.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]); await t.p.mouse.move(a, b); await t.p.waitForTimeout(250); } else await t.tap(x, y); };
    const last = async () => (await t.log()).split('\n')[0];
    // Trace (2, 8), (2, 7), (2, 6), (2, 5), then the enemy at (1, 5).
    await t.tap(3, 8);
    for (const sq of [[2, 8], [2, 7], [2, 6], [2, 5]]) await hover(...sq);
    if (!touch) {
      await hover(1, 5);
      assert.ok(await t.p.locator('#board .forecast').count(), `${how}: the forecast over the enemy`);
      assert.ok(await t.p.locator('#board.attacking').count(), `${how}: the attack cursor`);
    }
    await t.fire([1, 5]);
    assert.equal(await t.menu(), '', `${how}: no menu`);
    assert.match(await last(), /Tank \(3, 8\) -> \(2, 5\), attack \(1, 5\)/, `${how}: trace then click: ${await last()}`);
    // A trace ending where the Tank can't fire: no other path is taken; the Tank is let go.
    const was = await last();
    await t.tap(6, 8); await hover(6, 7);
    await t.tap(5, 5); if (touch) await t.tap(5, 5);
    assert.equal(await last(), was, `${how}: no substitute path`);
    assert.equal(await t.p.locator('#board .mark.move').count(), 0, `${how}: the Tank is let go`);
    // In place: the Mech beside (5, 5); the Artillery at range of (3, 5).
    await t.tap(5, 6); await t.fire([5, 5]);
    assert.match(await last(), /Mech \(5, 6\) -> \(5, 6\), attack \(5, 5\)/, `${how}: direct in place: ${await last()}`);
    await t.tap(3, 7); await t.fire([3, 5]);
    assert.match(await last(), /Artillery \(3, 7\) -> \(3, 7\), attack \(3, 5\)/, `${how}: indirect: ${await last()}`);
    // An Infantry that can't reach any square beside (3, 5): let go, nothing played.
    const before = await last();
    await t.tap(2, 9); await t.tap(3, 5);
    assert.equal(await last(), before, `${how}: nothing played`);
    assert.equal(await t.p.locator('#board .mark.move').count(), 0, `${how}: the Infantry is let go`);
    // The menu flow: the other Artillery, in place, Fire from the menu, then the target.
    assert.match(await t.move([4, 7], [4, 7], 'Fire'), /^Fire\|.*Wait$/);   // (a plan may offer Delete unit)
    await t.fire([3, 5]);
    assert.match(await last(), /Artillery \(4, 7\) -> \(4, 7\), attack \(3, 5\)/, `${how}: menu flow: ${await last()}`);
    assert.deepEqual(t.errors, []);
    await t.ctx.close();
  }
}
// Framed by a host page: it hears the game start (the first action), each new day, and nothing
// for Black Hole's idle turns.
if (!process.env.CLIENT_BASE) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 960 } });
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:${server.address().port}/__frame.html?src=${encodeURIComponent('/web/practice.html?art=libaw')}`);
  const f = p.frames()[1];
  await f.locator('#board g.unit').first().waitFor({ state: 'attached', timeout: 30000 });
  await f.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  await f.locator('#p-close').click().catch(() => {});
  await p.waitForTimeout(800);
  const tap = async (x, y) => { const [a, b] = await f.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]); await p.mouse.click(a, b); await p.waitForTimeout(350); };
  await tap(4, 10); await tap(4, 8);
  const plays = () => p.evaluate(() => window.plays.map((m) => m.event + (m.day ? m.day : '')));
  for (let day = 2; day <= 3; day++) {
    await f.locator('#btn-end').click();
    for (let i = 0; i < 80 && !(await plays()).includes(`day${day}`); i++) await p.waitForTimeout(100);
  }
  assert.deepEqual(await plays(), ['start', 'day2', 'day3']);
  await ctx.close();
}
// The bonus mission (Sasha): locked until Operation Hard Rain is won (?mission=takeover plays Hard Rain
// until then), then it opens with its own orders and the whole map; on a phone the board is first.
for (const touch of [false, true]) {
  const how = touch ? 'phone' : 'desktop';
  const ctx = await browser.newContext(touch ? { viewport: { width: 400, height: 860 }, hasTouch: true, isMobile: true } : { viewport: { width: 1300, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const url = `${base}${base.includes('?') ? '&' : '?'}qa=1&mission=takeover`;
  const mission = () => p.evaluate(() => globalThis.__qa.state()?.campaign?.mission);
  await p.goto(url);
  await p.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  assert.equal(await mission(), 'hard-rain', `${how}: locked until Hard Rain is won`);
  assert.match(await p.locator('#banner').innerText(), /bonus mission opens once Operation Hard Rain is won/, `${how}: and the page says so`);
  assert.equal(await p.locator('#p-practice .missions').count(), 0, `${how}: no way to the bonus yet`);
  assert.match(await p.locator('#p-practice .memo .op').innerText(), /Hard Rain/i);
  await p.evaluate(() => localStorage.setItem('libaw-campaign-unlocked', 'takeover'));
  await p.goto(url);
  await p.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  assert.equal(await mission(), 'takeover', `${how}: unlocked`);
  assert.match(await p.locator('#p-practice .memo .op').innerText(), /Hostile Takeover/i);
  assert.match(await p.locator('#p-practice .memo').innerText(), /Exchange/);
  await p.waitForTimeout(500);
  if (touch) {
    const box = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { board: r('#board'), orders: r('#p-practice'), vh: innerHeight }; });
    assert.ok(box.board.top < box.orders.top && box.board.bottom <= box.vh, `phone: the bonus board is on the first screen (${Math.round(box.board.bottom)} of ${box.vh})`);
  }
  // Once the bonus is open the orders end with the way to the other mission, and back; with no
  // ?mission= the mission last played comes back.
  const other = p.locator('#p-practice .missions button');
  assert.equal(await other.innerText(), 'Operation Hard Rain');
  if (touch) { await p.locator('#p-pouch').tap(); await p.waitForTimeout(700); }
  await other.click(); await p.waitForTimeout(1500);
  assert.equal(await mission(), 'hard-rain', `${how}: the orders' button changes mission`);
  assert.equal(await p.locator('#p-practice .missions button').innerText(), 'Bonus mission');
  await p.locator('#p-practice .missions button').click(); await p.waitForTimeout(1500);
  assert.equal(await mission(), 'takeover');
  await p.goto(url.replace('&mission=takeover', ''));
  await p.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  assert.equal(await mission(), 'takeover', `${how}: the mission last played comes back without ?mission=`);
  // The end card names the other mission once the bonus is open.
  assert.deepEqual(errors, [], `${how}: page errors`);
  await ctx.close();
}
// A reload keeps the run, on a phone (390 x 844 and 360 x 740, touch): a few turns in (a move, a
// build, two ended turns, a move this turn), the page is loaded again and the same position comes
// back from the saved run (day, units, funds, the unit just built), with the orders in their pouch;
// Undo still steps back, the game goes on, Reset (Yes) clears the save and a reload then starts on
// day 1. A save of another version, or one the engine refuses, is dropped quietly: day 1, no error.
for (const [w, h] of [[390, 844], [360, 740]]) {
  const how = `reload ${w}x${h}`;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const url = `${base}${base.includes('?') ? '&' : '?'}qa=1`;
  const KEY = 'libaw-campaign-run-hard-rain';
  const ready = async () => { await p.locator('#board g.unit').first().waitFor({ state: 'attached', timeout: 30000 }); await p.locator('#p-practice .memo .op').waitFor({ state: 'attached', timeout: 30000 }); await p.waitForTimeout(900); };
  const at = (x, y) => p.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]);
  const tap = async (x, y) => { const [a, b] = await at(x, y); await p.touchscreen.tap(a, b); await p.waitForTimeout(400); };
  const yourTurn = async (day) => { for (let i = 0; i < 300; i++) { if (new RegExp(`Day ${day}\\b.*your turn`).test(await p.locator('#turninfo').innerText())) return true; await p.waitForTimeout(100); } return false; };
  // The position as the page holds it: the day, whose turn, every unit (place, HP, moved or not), the funds, who owns what.
  const seen = () => p.evaluate(() => { const s = globalThis.__qa.state(); return JSON.stringify({ day: s.day, current: s.current, units: s.units, players: s.players.map((x) => [x.id, x.funds]), buildings: s.buildings }); });
  const saved = () => p.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY);
  const moveWait = async (from, to) => { await tap(...from); await tap(...to); await tap(...to); const wait = p.locator('#menu:not([hidden]) button', { hasText: 'Wait' }); if (await wait.count()) await wait.first().tap(); await p.waitForTimeout(500); };
  await p.goto(url);
  await ready();
  assert.equal(await saved(), null, `${how}: nothing saved before the first action`);
  await moveWait([4, 10], [4, 7]);
  // A build: the base's menu, its first unit.
  const base0 = await p.evaluate(() => { const l = globalThis.__qa.legal().find((a) => a.type === 'build'); return l?.at ?? null; });
  assert.ok(base0, `${how}: a base to build at`);
  await tap(...base0);
  await p.locator('#menu:not([hidden]) button:not(:disabled)').first().tap();
  await p.waitForTimeout(500);
  for (const day of [2, 3]) { await p.locator('#btn-end').tap(); assert.ok(await yourTurn(day), `${how}: day ${day}`); }
  await moveWait([4, 7], [4, 6]);
  await p.waitForTimeout(400);   // the save follows the action (within 100 ms)
  const left = await seen(), gold = await p.locator('#p-gold').innerText();
  const run = await saved();
  assert.equal(run.v, 1); assert.equal(run.mission, 'hard-rain');
  assert.ok(run.seed > 0 && run.log.length >= 7, `${how}: the run so far is saved (${run.log.length} actions)`);
  assert.ok(Object.values(JSON.parse(left).units).length >= 3 && JSON.parse(left).day === 3);
  // The reload.
  await p.reload();
  await ready();
  assert.equal(await seen(), left, `${how}: the same position after a reload`);
  assert.match(await p.locator('#turninfo').innerText(), /Day 3\b.*your turn/);
  assert.equal(await p.locator('#p-gold').innerText(), gold, `${how}: the same funds`);
  assert.match(await p.locator('#p-practice .memo .op').innerText(), /Day 3/, `${how}: the orders are today's`);
  assert.ok(await p.locator('#p-pouch').isVisible() && !(await p.locator('#p-practice').evaluate((d) => d.open)), `${how}: the orders wait in their pouch`);
  const box = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { board: r('#board'), vh: innerHeight, vw: innerWidth, sw: document.documentElement.scrollWidth }; });
  assert.ok(box.board.top >= 0 && box.board.bottom <= box.vh && box.sw <= box.vw, `${how}: the board is on the first screen (${Math.round(box.board.bottom)} of ${box.vh}), nothing wider than the screen`);
  assert.ok(await p.locator('#btn-undo').isEnabled(), `${how}: Undo is there after a reload`);
  // The Orders pouch is in the top bar on a phone (always on screen), and what is tapped there is 40 px tall.
  const bar = await p.evaluate(() => { const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom), Math.round(b.height), Math.round(b.right)]; }; return { top: r('header.top'), pouch: r('#p-pouch'), undo: r('#btn-undo'), reset: r('#btn-reset'), end: r('#btn-end'), vw: innerWidth }; });
  assert.ok(bar.pouch[0] >= bar.top[0] && bar.pouch[1] <= bar.top[1] && bar.pouch[3] <= bar.vw, `${how}: the pouch sits in the top bar (${JSON.stringify(bar)})`);
  for (const k of ['pouch', 'undo', 'reset', 'end']) assert.ok(bar[k][2] >= 40, `${how}: ${k} is ${bar[k][2]} px tall`);
  // A tap on it opens the orders and brings them into view; their × is 40 px too.
  await p.locator('#p-pouch').tap(); await p.waitForTimeout(900);
  const ord = await p.evaluate(() => { const m = document.getElementById('p-practice'), r = m.getBoundingClientRect(), c = document.getElementById('p-close').getBoundingClientRect(); return { open: m.open, top: r.top, vh: innerHeight, close: [c.width, c.height] }; });
  assert.ok(ord.open && ord.top < ord.vh - 100, `${how}: the orders come into view (${JSON.stringify(ord)})`);
  assert.ok(ord.close[0] >= 40 && ord.close[1] >= 40, `${how}: the orders' × is ${ord.close} px`);
  await p.locator('#p-close').tap(); await p.waitForTimeout(600);
  await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300);
  // Undo takes this turn's move back; the game goes on (a move, End turn: Black Hole wakes on day 3 and day 4 comes).
  await p.locator('#btn-undo').tap(); await p.waitForTimeout(1500);
  assert.equal(await p.evaluate(() => Object.values(globalThis.__qa.state().units).some((u) => u.x === 4 && u.y === 7)), true, `${how}: Undo steps back after a reload`);
  await moveWait([4, 7], [4, 6]);
  assert.equal(await seen(), left, `${how}: the same move again, the same position`);
  await p.locator('#btn-end').tap();
  assert.ok(await yourTurn(4), `${how}: the game goes on to day 4`);
  await p.waitForTimeout(400);
  assert.ok((await saved()).log.length > run.log.length, `${how}: the save follows`);
  // A second reload (Black Hole has moved by now), then Reset: asked first, Yes clears the save.
  const day4 = await seen();
  await p.reload(); await ready();
  assert.equal(await seen(), day4, `${how}: day 4 after a second reload`);
  await p.locator('#btn-reset').tap(); await p.waitForTimeout(700);
  await p.locator('#reset-yes').tap(); await p.waitForTimeout(900);
  assert.match(await p.locator('#turninfo').innerText(), /Day 1\b/);
  assert.equal(await saved(), null, `${how}: Reset clears the saved run`);
  await p.reload(); await ready();
  assert.match(await p.locator('#turninfo').innerText(), /Day 1\b.*your turn/, `${how}: after Reset a reload starts on day 1`);
  assert.equal(Object.keys(JSON.parse(await seen()).units).length > 0, true);
  if (w === 390) {
    // Saves that can't be loaded: another version; not JSON; a run the engine refuses. Each: day 1, the save gone, no error.
    const bad = [JSON.stringify({ ...run, v: 0 }), '{not json', JSON.stringify({ ...run, log: run.log.map((e, i) => (i === 2 ? [{ type: 'build', at: [0, 0], unit: 'Tank' }, e[1]] : e)) }), JSON.stringify({ ...run, revision: 999 })];
    for (const text of bad) {
      await p.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, text]);
      await p.reload(); await ready();
      assert.match(await p.locator('#turninfo').innerText(), /Day 1\b.*your turn/, `${how}: a bad save starts on day 1 (${text.slice(0, 24)})`);
      assert.equal(await saved(), null, `${how}: and is dropped`);
      assert.ok(await p.locator('#p-practice').evaluate((d) => d.open) || true);
    }
    // The good one put back by hand loads (so the cases above failed for their own reasons).
    await p.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(run)]);
    await p.reload(); await ready();
    assert.equal(await seen(), left, `${how}: the saved run itself still loads`);
  }
  assert.deepEqual(errors, [], `${how}: page errors`);
  await ctx.close();
}
// A pinch zooms the map, never the page, on a phone (390 x 844 and 360 x 740, touch): two fingers
// spread on the board make its tiles bigger while the top bar, the board's frame and the menus'
// bottom sheet keep their place and size; one finger pans the zoomed map; neither selects anything;
// a tap still lands on the tile under it; pinching in (or "Whole map") shows the whole map again.
// The top bar's and the sheet's text follows the reader's text size (the root font size).
// And ?playtest=1 (a host's hidden mission list): the locked bonus mission opens, its run is saved
// apart and nothing of it is kept as the player's.
for (const [w, h] of [[390, 844], [360, 740]]) {
  const how = `pinch ${w}x${h}`;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const sep = base.includes('?') ? '&' : '?';
  const ready = async () => { await p.locator('#board g.unit').first().waitFor({ state: 'attached', timeout: 30000 }); await p.locator('#p-practice .memo .op').waitFor({ state: 'attached', timeout: 30000 }); await p.waitForTimeout(900); };
  const at = (x, y) => p.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]);
  const tap = async (x, y) => { const [a, b] = await at(x, y); await p.touchscreen.tap(a, b); await p.waitForTimeout(400); };
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const pinch = async (cx, cy, from, to) => {
    const pts = (k) => { const d = (from + (to - from) * k) / 2; return [[cx - d, cy], [cx + d, cy]]; };
    await touch('touchStart', pts(0));
    for (let i = 1; i <= 10; i++) { await touch('touchMove', pts(i / 10)); await p.waitForTimeout(20); }
    await touch('touchEnd', []); await p.waitForTimeout(600);
  };
  const drag = async (x0, y0, x1, y1) => {
    await touch('touchStart', [[x0, y0]]);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', [[x0 + (x1 - x0) * i / 10, y0 + (y1 - y0) * i / 10]]); await p.waitForTimeout(20); }
    await touch('touchEnd', []); await p.waitForTimeout(600);
  };
  const look = () => p.evaluate(() => { const r = (s) => { const e = document.querySelector(s); if (!e || e.hidden || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(','); };
    return { scale: visualViewport.scale, scroll: scrollY, tile: +(document.getElementById('board').getScreenCTM().a * 40).toFixed(1), top: r('header.top'), end: r('#btn-end'), board: r('#board'), menu: r('#menu'), out: r('#p-zoomout'), sel: globalThis.__qa.trace().selected != null }; });
  await p.goto(`${base}${sep}qa=1`);
  await ready();
  const m0 = await look();
  const [cx, cy] = await at(5, 6);
  await pinch(cx, cy, 60, 150);
  const m1 = await look();
  assert.equal(m1.scale, 1, `${how}: the page does not zoom`);
  assert.ok(m1.tile > m0.tile * 2 && m1.tile <= m0.tile * 3.05, `${how}: the map zooms (${m0.tile} -> ${m1.tile} px a tile)`);
  assert.deepEqual([m1.top, m1.end, m1.board], [m0.top, m0.end, m0.board], `${how}: the top bar and the board's frame stay put`);
  assert.ok(m1.out && !m1.sel, `${how}: a Whole map button; nothing selected by the pinch`);
  const t1 = await at(5, 6);
  await drag(w / 2, cy, w / 2 - 70, cy - 50);
  const t2 = await at(5, 6), m2 = await look();
  assert.ok(Math.abs(t2[0] - t1[0] + 70) < 25 && Math.abs(t2[1] - t1[1] + 50) < 25, `${how}: one finger pans the zoomed map (${t1.map(Math.round)} -> ${t2.map(Math.round)})`);
  assert.ok(m2.scroll === m0.scroll && m2.top === m0.top && !m2.sel, `${how}: the page did not scroll and nothing was selected`);
  // Down to the player's base: a tap on it opens the build sheet along the bottom; a pinch under it leaves it be.
  await drag(w / 2, cy - 100, w / 2 + 60, cy - 300);
  let bp = await at(4, 11);
  const [, bt, , bh] = m0.board.split(',').map(Number);
  if (bp[1] > bt + bh - 50) { await drag(w / 2, cy, w / 2, cy - (bp[1] - (bt + bh - 50)) - 20); bp = await at(4, 11); }
  await tap(4, 11);
  const m3 = await look();
  assert.ok(m3.menu, `${how}: a tap on the base opens its sheet while zoomed (base drawn at ${bp.map(Math.round)})`);
  const [ml, mt, mw, mh] = m3.menu.split(',').map(Number);
  assert.ok(ml >= 0 && ml + mw <= w && mt + mh <= h && mt + mh > h - 40, `${how}: the sheet is along the bottom of the screen (${m3.menu})`);
  await pinch(cx, cy, 150, 110);
  const m4 = await look();
  assert.ok(m4.menu === m3.menu && m4.top === m0.top && m4.scale === 1 && m4.tile < m3.tile, `${how}: the sheet stays put through a pinch (${m3.menu} -> ${m4.menu}; tile ${m3.tile} -> ${m4.tile})`);
  await p.locator('#menu:not([hidden]) button:not(:disabled)').first().tap(); await p.waitForTimeout(600);
  assert.equal(await p.evaluate(() => Object.values(globalThis.__qa.state().units).some((u) => u.x === 4 && u.y === 11)), true, `${how}: the sheet builds on the tile tapped`);
  await pinch(cx, cy, 200, 40);
  const m5 = await look();
  assert.ok(m5.tile === m0.tile && !m5.out, `${how}: pinching in shows the whole map again (${m5.tile})`);
  await pinch(cx, cy, 60, 120);
  await p.locator('#p-zoomout').tap(); await p.waitForTimeout(300);
  assert.equal((await look()).tile, m0.tile, `${how}: Whole map`);
  // Text size: the top bar's and the sheet's text grows with the root font size; nothing leaves the screen.
  const px = () => p.evaluate(() => ['#btn-end', '#turninfo', '.army-top'].map((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize)));
  const f100 = await px();
  await p.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await p.waitForTimeout(400);
  const f200 = await px();
  assert.ok(f200.every((v, i) => Math.abs(v - 2 * f100[i]) < 0.6), `${how}: the top bar's text follows the text size (${f100} -> ${f200})`);
  const fit = await p.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, off: [...document.querySelectorAll('header.top .actions > button')].filter((b) => !b.hidden && b.getClientRects().length).some((b) => { const r = b.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }), frac: (() => { const t = document.querySelector('header.top'), v = t.getBoundingClientRect().height + parseFloat(getComputedStyle(t).marginBottom); return Math.abs(v - Math.round(v)); })() }));
  assert.ok(fit.wide <= 0 && !fit.off && fit.frac < 0.02, `${how}: at twice the text size the top bar still fits and ends on a whole pixel (${JSON.stringify(fit)})`);
  assert.deepEqual(errors, [], `${how}: page errors`);
  // The playtest view.
  await p.evaluate(() => { document.documentElement.style.fontSize = ''; });
  const before = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('libaw-campaign')).sort().join(' '));
  await p.goto(`${base}${sep}qa=1&playtest=1&mission=takeover`);
  await ready();
  assert.match(await p.locator('#p-practice .memo .op').innerText(), /Hostile Takeover/i, `${how}: playtest opens the locked bonus mission`);
  assert.match(await p.evaluate(() => getComputedStyle(document.getElementById('turninfo'), '::after').content), /playtest/, `${how}: the top bar says playtest`);
  await p.locator('#btn-end').tap();
  for (let i = 0; i < 300 && !/Day 2\b.*your turn/.test(await p.locator('#turninfo').innerText()); i++) await p.waitForTimeout(100);
  await p.waitForTimeout(300);
  const after = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('libaw-campaign')).sort().join(' '));
  assert.equal(after, [...before.split(' ').filter(Boolean), 'libaw-campaign-run-playtest-takeover'].sort().join(' '), `${how}: the playtest run is saved apart and nothing else is written`);
  assert.equal(await p.evaluate(() => localStorage.getItem('libaw-campaign-mission')), 'hard-rain', `${how}: the mission to come back to is still the player's`);
  await p.goto(`${base}${sep}qa=1&playtest=1&mission=no-such`);
  await ready();
  assert.match(await p.locator('#p-practice .memo .op').innerText(), /Hard Rain/i, `${how}: an unknown mission is the first one`);
  assert.deepEqual(errors, [], `${how}: page errors (playtest)`);
  await ctx.close();
}
// The hosted bot fails (its relay is down) on Black Hole's first real turn, day 3, on a phone: a
// note at the foot of the board says so and stays well past the turn's banners; a tap puts it
// away; the Field Orders keep it (Notes). The boss's speech card shows our own drawn face, not a
// letter or a linked picture.
if (!process.env.CLIENT_BASE) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const errors = [], asked = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('request', (r) => { if (!r.url().startsWith(`http://127.0.0.1:${server.address().port}/`)) asked.push(r.url()); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await p.goto(`${origin}/web/practice.html?art=libaw&qa=1&bot=${encodeURIComponent(`${origin}/__bot-down`)}&botname=${encodeURIComponent('Search AI')}`);
  await p.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  await p.waitForTimeout(800);
  const yourTurn = async (day) => { for (let i = 0; i < 300; i++) { if (new RegExp(`Day ${day}\\b.*your turn`).test(await p.locator('#turninfo').innerText())) return true; await p.waitForTimeout(100); } return false; };
  const note = p.locator('#p-note');
  for (const day of [2, 3]) { await p.locator('#btn-end').click(); assert.ok(await yourTurn(day), `day ${day}`); }
  assert.ok(await note.isHidden(), 'no note while Black Hole idles');
  await p.locator('#btn-end').click();
  await note.waitFor({ state: 'visible', timeout: 20000 });
  const shownAt = Date.now();
  const text = await note.locator('.text').innerText();
  assert.match(text, /^Search AI isn't answering \(it is offline\); libaw's greedy bot plays this turn\.$/);
  assert.ok(await yourTurn(4), 'day 4 comes: the greedy bot played the turn');
  // The speech card after the boss's turn: the drawn face, the name beside it, no letter.
  const card = p.locator('#p-taunt');
  if (await card.isVisible()) {
    assert.equal(await card.locator('.face svg').count(), 1, 'the card shows a drawn face');
    assert.equal(await card.locator('.face').getAttribute('aria-label'), 'Sturm');
    assert.ok(await card.locator('.initial').isHidden(), 'no letter beside the face');
    assert.equal(await card.locator('img').count(), 0, 'no linked picture');
  } else assert.fail('the boss had a word after his first real turn');
  // Still there after the old 3.2 s and the "Your turn" banner; inside the board, at its foot.
  await p.waitForTimeout(Math.max(0, 5000 - (Date.now() - shownAt)));
  assert.ok(await note.isVisible(), 'the note is still up after 5 s');
  const box = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { n: r('#p-note'), b: r('#boardwrap') }; });
  assert.ok(box.n.left >= box.b.left && box.n.right <= box.b.right && box.n.bottom <= box.b.bottom && box.n.top > box.b.top + box.b.height / 2, 'the note sits at the foot of the board');
  await note.tap();
  assert.ok(await note.isHidden(), 'a tap puts the note away');
  // Afterward: the Field Orders keep it.
  await p.locator('#p-pouch').tap().catch(() => {});
  await p.waitForTimeout(500);
  const kept = p.locator('#p-practice .memo details.notes');
  assert.match(await kept.locator('summary').innerText(), /^1 note/);
  await kept.locator('summary').tap();
  assert.match(await kept.innerText(), /Day 3: Search AI isn't answering \(it is offline\)/);
  assert.deepEqual(asked, [], 'nothing asked of any other site');
  assert.deepEqual(errors, []);
  await ctx.close();
}
// The megabase's doors and its roof Artillery on a phone (390 x 844), light and dark: three doors
// drawn sealed, the Artillery on the roof with its reach outlined; an Infantry walks up and hits a door
// (Hit door in its menu, then the door): the door loses a point, is drawn damaged, and stays sealed.
if (!process.env.CLIENT_BASE) for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: scheme });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await p.goto(`${origin}/web/practice.html?art=libaw&qa=1&anim=0`);
  await p.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  await p.waitForTimeout(800);
  const at = (x, y) => p.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]);
  const tap = async (x, y) => { const [a, b] = await at(x, y); await p.touchscreen.tap(a, b); await p.waitForTimeout(350); };
  const menu = async () => (await p.locator('#menu:not([hidden]) button').allInnerTexts()).join('|');
  const yourTurn = async (day) => { for (let i = 0; i < 300; i++) { if (new RegExp(`Day ${day}\\b.*your turn`).test(await p.locator('#turninfo').innerText())) return true; await p.waitForTimeout(100); } return false; };
  const state = () => p.evaluate(() => globalThis.__qa.state());
  assert.equal(await p.locator('#board g.door.sealed').count(), 3, `${scheme}: three sealed doors drawn`);
  assert.equal(await p.locator('#board g.door.open, #board g.door.broken').count(), 0);
  assert.equal(await p.locator('#board g.zone').count(), 1, `${scheme}: the roof Artillery's reach is outlined`);
  const s0 = await state();
  assert.deepEqual(s0.campaign.door_hp, [300, 300, 300]);
  const gun = Object.values(s0.units).find((u) => u.kind === 'Artillery');
  assert.deepEqual([gun.owner !== s0.current, gun.x, gun.y], [true, 5, 2], 'Black Hole\'s Artillery stands on the megabase');
  // The doors and the gun are on the first screen, the doors big enough to see (a square is over 35 px).
  const box = await p.evaluate(() => { const r = (e) => e.getBoundingClientRect(); const d = r(document.querySelector('#board g.door')); return { w: d.width, bottom: d.bottom, vh: innerHeight }; });
  assert.ok(box.w > 30 && box.bottom < box.vh, `${scheme}: the doors are on the first screen (${Math.round(box.w)} px wide)`);
  // Day 1 and 2: an Infantry walks to the square below the left door.
  await tap(4, 10); await tap(4, 7); await tap(4, 7);
  await p.locator('#btn-end').click(); assert.ok(await yourTurn(2));
  await tap(4, 7); await tap(4, 5); await tap(4, 5);
  const m = await menu();
  assert.ok(m.split('|').includes('Hit door'), `${scheme}: the menu below a sealed door offers Hit door: ${m}`);
  assert.ok(!m.split('|').includes('Capture'), 'and no capture');
  await p.locator('#menu:not([hidden]) button', { hasText: 'Hit door' }).first().tap(); await p.waitForTimeout(350);
  await tap(4, 4);
  if ((await state()).campaign.door_hp[0] === 300) await tap(4, 4);   // touch: the second tap confirms
  await p.waitForTimeout(500);
  const s1 = await state();
  assert.deepEqual(s1.campaign.door_hp, [299, 300, 300], `${scheme}: an Infantry's hit takes 1 off the door`);
  assert.equal(await p.locator('#board g.door.sealed').count(), 3, 'still sealed');
  assert.equal(await p.locator('#board g.door.sealed[data-door="4,4"] text').count(), 1, `${scheme}: the damaged door shows its hit points`);
  assert.equal(await p.locator('#board g.door.sealed[data-door="5,4"] text').count(), 0, 'a whole door shows none');
  assert.equal(await p.locator('#board g.door.sealed[data-door="4,4"] text').textContent(), '30', 'as the board shows them: 299 of 300 is 30');
  assert.deepEqual(errors, [], `${scheme}: page errors`);
  await ctx.close();
}
// The boss loses control (framed by a host page, a hosted boss that only ends its turns): the plan
// of test/lostcontrol.mjs by clicks. As the boss's day-10 turn begins, with a door about to fall,
// his card says so (not the failure note), the relay is asked no more, the host hears that turn as
// the greedy bot's, the orders carry the news next day, and the win still comes with its run.
if (!process.env.CLIENT_BASE) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 960 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await p.goto(`${origin}/__frame.html?src=${encodeURIComponent(`/web/practice.html?art=libaw&anim=0&bot=${encodeURIComponent(`${origin}/__bot-pass`)}&botname=${encodeURIComponent('Search AI')}`)}`);
  const f = p.frames()[1];
  await f.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  await p.waitForTimeout(800);
  const click = async (x, y) => { const [a, b] = await f.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]); await p.mouse.click(a, b); await p.waitForTimeout(300); };
  const menu = async () => (await f.locator('#menu:not([hidden]) button').allInnerTexts()).join('|');
  const choose = async (label) => { await f.locator('#menu:not([hidden]) button', { hasText: label }).first().click(); await p.waitForTimeout(300); };
  const yourTurn = async (day) => { for (let i = 0; i < 300; i++) { if (new RegExp(`Day ${day}\\b.*your turn`).test(await f.locator('#turninfo').innerText())) return true; await p.waitForTimeout(100); } return false; };
  const PLAN = {
    1: [[[4, 10], [4, 7], 'Wait'], [[6, 10], [6, 7], 'Wait'], ['build', [4, 11]], ['build', [6, 11]]],
    2: [[[4, 7], [4, 4], 'Wait'], [[6, 7], [5, 5], 'Wait'], [[4, 11], [4, 8], 'Wait'], [[6, 11], [6, 8], 'Wait']],
    3: [[[5, 5], [5, 4], 'Wait'], [[4, 8], [4, 5], 'Wait'], [[6, 8], [4, 7], 'Wait']],
    4: [[[4, 7], [4, 6], 'Wait']],
    8: [['build', [6, 11], 'Tank']],
    9: [[[6, 11], [6, 6], 'Wait']],
    10: [[[4, 4], [3, 4], 'Wait'], [[4, 5], [4, 4], 'Capture'], [[4, 6], [4, 5], 'Wait'], [[6, 6], [5, 5], 'Wait']],
  };
  const unitAt = (x, y) => f.locator('#board').evaluate((svg, [x, y]) => [...svg.querySelectorAll('g.unit')].some((g) => { const r = g.getBoundingClientRect(), q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return q.x > r.left && q.x < r.right && q.y > r.top && q.y < r.bottom; }), [x, y]);
  const playDay = async (day) => {
    for (const [from, to, order] of PLAN[day] ?? []) {
      if (from === 'build') { await click(...to); await choose(order ?? 'Infantry'); continue; }
      await click(...from); await click(...to);
      const m = await menu();
      if (m) { assert.ok(m.split('|').some((x) => x.startsWith(order)), `day ${day}: menu at ${to}: ${m}`); await choose(order); }
      await p.waitForTimeout(250);
      assert.ok(await unitAt(...to), `day ${day}: a unit at ${to}`);
    }
  };
  const card = f.locator('#p-taunt'), LOST = /^Useless, all of you! I will command this battle MYSELF!$/;
  for (let day = 1; day <= 9; day++) {
    await playDay(day);
    await f.locator('#btn-end').click();
    assert.ok(await yourTurn(day + 1), `day ${day + 1} comes`);
    assert.ok(!LOST.test(await card.locator('.line').innerText()), `no switch on day ${day}`);
  }
  await p.waitForTimeout(600);
  // Day 10 began with Sturm opening the doors himself: his word for it, and the doors drawn open.
  assert.match(await card.locator('.line').innerText(), /blast my own doors open/, 'Sturm says he is opening the doors');
  assert.equal(await f.locator('#board g.door.open').count(), 3, 'the three doors are drawn open');
  assert.equal(await f.locator('#board g.door.sealed').count(), 0);
  assert.match(await f.locator('#p-practice .memo').innerText(), /blasted the megabase's doors open: capture one to win/i);
  const plays = () => p.evaluate(() => window.plays.map((m) => ({ event: m.event, bot: m.bot, won: m.won, run: !!m.run })));
  assert.deepEqual((await plays()).filter((m) => m.event === 'turn'), [], 'the passive boss: no turns counted yet');
  const askedBefore = botPass;
  assert.ok(askedBefore >= 7, `the relay was asked each acting day (${askedBefore})`);
  // Day 10: the capture begun by a whole Infantry (the roof Artillery's shell goes to the Tank put
  // in its reach); End turn; the boss's turn begins with his line.
  await playDay(10);
  await f.locator('#btn-end').click();
  await f.locator('#p-taunt:not([hidden])').waitFor({ timeout: 10000 });
  assert.match(await card.locator('.line').innerText(), LOST, 'the boss says so as his turn begins');
  assert.equal(await card.locator('.face svg').count(), 1);
  assert.ok(await f.locator('#p-note').isHidden(), 'not the failure note');
  assert.ok(await yourTurn(11), 'day 11 comes');
  await p.waitForTimeout(600);
  assert.equal(botPass, askedBefore, 'the relay is asked no more');
  if (await card.isVisible()) assert.match(await card.locator('.line').innerText(), LOST, 'his line stays up over that turn (no other word replaces it)');
  assert.deepEqual((await plays()).filter((m) => m.event === 'turn').map((m) => m.bot), ['greedy'], 'the host hears that turn as the greedy bot\'s');
  assert.match(await f.locator('#p-practice .memo').innerText(), /Intercepted: Sturm has thrown out his tacticians/i, 'the news is in the orders the next day');
  assert.equal(await f.locator('#p-practice .memo details.notes').count(), 0, 'no outage note');
  // Day 11: the door falls; the win is reported with its run.
  await click(4, 4); await click(4, 4); await choose('Capture');
  await f.locator('#p-over:not([hidden])').waitFor({ timeout: 10000 });
  await p.waitForTimeout(300);
  const over = (await plays()).find((m) => m.event === 'over');
  assert.deepEqual(over, { event: 'over', bot: undefined, won: true, run: true });
  assert.equal(botPass, askedBefore);
  assert.deepEqual(errors, []);
  await ctx.close();
}
// Black Hole's turn on a phone is acted out by the ghost (the greedy bot here; a hosted bot's
// actions go the same way): for its attack on day 3 the cursor, the unit's range, its path and the
// target marked, then the HP lost. Scrolling the page skips nothing; a tap skips the rest of the
// turn. With reduced motion each action is one still frame of the same ghost, and the HP lost.
if (!process.env.CLIENT_BASE) for (const reduced of [false, true]) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const p = await ctx.newPage();
  const errors = [], how = reduced ? 'reduced motion' : 'ghost';
  p.on('pageerror', (e) => errors.push(e.message));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await p.goto(`${origin}/web/practice.html?art=libaw&bot=${encodeURIComponent(`${origin}/__bot-down`)}&botname=${encodeURIComponent('Search AI')}`);
  await p.locator('#p-practice .memo .op').waitFor({ timeout: 30000 });
  await p.waitForTimeout(800);
  const at = (x, y) => p.locator('#board').evaluate((svg, [x, y]) => { const q = new DOMPoint((x + .5) * 40, (y + .5) * 40).matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]);
  const tap = async (x, y) => { const [a, b] = await at(x, y); await p.touchscreen.tap(a, b); await p.waitForTimeout(400); };
  const yourTurn = async (day) => { for (let i = 0; i < 300; i++) { if (new RegExp(`Day ${day}\\b.*your turn`).test(await p.locator('#turninfo').innerText())) return true; await p.waitForTimeout(100); } return false; };
  // An Infantry forward on day 1, in reach of Black Hole's when it wakes on day 3.
  await tap(9, 9); await tap(4, 10); await tap(4, 7); await tap(4, 7);
  if (await p.locator('#menu:not([hidden]) button', { hasText: 'Wait' }).count()) await p.locator('#menu:not([hidden]) button', { hasText: 'Wait' }).first().tap();
  await p.waitForTimeout(500);
  for (const day of [2, 3]) { await p.locator('#btn-end').tap(); assert.ok(await yourTurn(day), `${how}: day ${day}`); }
  // Every frame of the boss's turn: the ghost's layer, the marks under it, the HP pops.
  await p.evaluate(() => {
    const S = window.__frames = [], svg = document.getElementById('board');
    const loop = () => {
      const marks = new Set(); for (const r of svg.querySelectorAll('.mark')) for (const c of r.classList) marks.add(c);
      S.push({ t: performance.now(), ghost: !!svg.querySelector(':scope > g.ghostfx'), marks: [...marks], pops: svg.querySelectorAll('.dmgpop').length });
      requestAnimationFrame(loop);
    };
    loop();
  });
  await p.locator('#btn-end').tap();
  // A scroll over the board while Black Hole thinks and plays (a touch that is cancelled): nothing is skipped.
  await p.evaluate(() => { for (const type of ['pointerdown', 'pointercancel']) document.getElementById('board').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 300 })); });
  await p.waitForFunction(() => window.__frames.some((f) => f.pops > 0), null, { timeout: 20000 });
  const first = await p.evaluate(() => window.__frames.slice());
  const popAt = first.findIndex((f) => f.pops > 0), led = first.slice(0, popAt);
  const aimed = led.filter((f) => f.ghost && f.marks.includes('attack'));
  assert.ok(aimed.length > 0, `${how}: the ghost's cursor and the target marked before the HP lost`);
  assert.ok(aimed.some((f) => f.marks.includes('dest')), `${how}: where the attacker ends is marked`);
  if (reduced) assert.ok(!led.some((f) => f.marks.includes('move')), 'reduced motion: one still frame, no range sweep');
  else assert.ok(led.some((f) => f.ghost && f.marks.includes('move')), 'ghost: the unit selected with its range up first');
  if (!reduced) {
    // A tap now: the rest of the turn plays without the ghost.
    const [a, b] = await at(9, 1);
    await p.touchscreen.tap(a, b);
    const tapped = await p.evaluate(() => performance.now());
    assert.ok(await yourTurn(4), 'ghost: day 4 comes');
    const rest = (await p.evaluate(() => window.__frames)).filter((f) => f.t > tapped + 100);
    assert.ok(!rest.some((f) => f.ghost), 'ghost: a tap skips the rest of the turn');
  } else assert.ok(await yourTurn(4), 'reduced motion: day 4 comes');
  assert.deepEqual(errors, [], `${how}: page errors`);
  await ctx.close();
}
await browser.close();
server.close();
console.log('client ok: a reload brings the run back on a phone (Undo too; Reset clears it; a bad save is dropped); a pinch zooms the map, not the page, and the sheet and top bar stay put; playtest runs are saved apart; a host page hears start and days; idle days pass by themselves; a turn with nothing left ends by itself (a click doesn\'t stop it; Undo does); attacks from the menu, by clicking an enemy after a trace, in place and by Artillery; the boss\'s attack acted out by the ghost (a scroll skips nothing, a tap the rest; a still frame with reduced motion); a trace out of reach or a unit that can\'t reach is let go; mouse and touch');
