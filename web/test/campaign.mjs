// The practice campaign in the page's engine (js/local.js): Black Hole idles on days 1-2, Orange
// Star builds only Infantry and Mechs (the rest locked, with what unlocks them), a silo launch pays
// +2,000 G, the orders' objectives, and day 3's new orders with Black Hole on the move.
//   node web/test/campaign.mjs        (after wasm-pack build crates/wasm --target web --out-dir ../../web/pkg)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { LocalConn } from '../js/local.js';
import { ordersHTML, taunt } from '../js/campaign.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const c = await new LocalConn().open(readFileSync(here('../pkg/libaw_wasm_bg.wasm')));
const seen = [];
c.onMessage = (m) => seen.push(m);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const last = (type) => seen.findLast((m) => m.type === type);
const endTurn = async () => {
  await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
  for (let i = 0; i < 400 && (c.game.busy || c.game.state.current !== P.player); i++) await tick(10);
};

await c.request({ type: 'create', practice: { campaign: true }, luck: 'best' });
await c.request({ type: 'join', game: 'plan' });
await tick();
const P = c.game.practice;
assert.ok(P.campaign);
let info = (await c.request({ type: 'campaign', game: 'plan' })).info;
assert.equal(info.phase, 0);
assert.equal(info.acts, false);
assert.equal(c.game.state.players.find((p) => p.id === P.player).funds, 8000);
const builds = new Set(last('turn').legal.filter((a) => a.type === 'build').map((a) => a.unit));
assert.deepEqual([...builds].sort(), ['Infantry', 'Mech']);
const menu = await c.request({ type: 'build_menu', game: 'plan', at: [4, 11] });
assert.deepEqual(menu.units.map((u) => u.unit), ['Infantry', 'Mech'], 'only what the base builds and is unlocked');
assert.equal(menu.locked, undefined, 'locked units are never listed');
// The orders list the first objectives with their rewards; the door is the final one, sealed.
const html = ordersHTML(info);
assert.match(html, /Launch a silo &mdash; <b>\+2,000 G<\/b>/);
assert.match(html, /sealed until Sturm arrives/);
// A launch pays.
const launch = last('turn').legal.find((a) => a.then?.type === 'launch' && a.then.target.join(',') === '5,6');
await c.request({ type: 'act', game: 'plan', action: launch });
await tick();
assert.deepEqual(last('event').campaign.completed, [[1, 2000]]);
assert.equal(c.game.state.players.find((p) => p.id === P.player).funds, 10000);
// Days 1 and 2: Black Hole passes.
await endTurn();
assert.equal(c.game.state.day, 2);
assert.ok(seen.filter((m) => m.type === 'event' && m.by === P.targets).every((m) => m.action.type === 'end_turn'));
const bh1 = seen.find((m) => m.type === 'turn_steps' && m.player === P.targets);
assert.match(taunt({ phase: 0, bh: bh1, me: P.player, him: P.targets }), /statues/);
await endTurn();
// Day 3: new orders, Black Hole acts.
assert.equal(c.game.state.day, 3);
const ev = seen.findLast((m) => m.type === 'event' && m.campaign?.phase != null);
assert.equal(ev.campaign.phase, 1);
info = (await c.request({ type: 'campaign', game: 'plan' })).info;
assert.equal(info.acts, true);
assert.equal(c.game.bot.kind, 'engine');
assert.match(info.phases[1].line, /Black Hole advances/);
assert.ok(info.objectives.find((o) => o.text === 'Survive to day 4').shown);
// Events: hidden until they happen; the page gets their news and an objective joins the orders.
assert.ok(info.events.length >= 1 && info.events.every((e) => e.news && e.line));
const late = info.objectives.filter((o) => !o.shown && o.phase <= 1);
assert.deepEqual(late, [], 'nothing hidden but later phases and events');
{
  // Jump to after the reveal with the harbor's port taken (a planned position): the next turn of
  // ours brings the event.
  const s = c.game.state;
  s.campaign.phase = 3; s.campaign.region = null;
  const port = s.buildings.find(([x, y]) => x === 7 && y === 14);
  port[2].owner = P.player;
  await endTurn();
  const evs = seen.filter((m) => m.type === 'event' && m.campaign?.events?.length);
  assert.equal(evs.length, 1, 'the event happens once');
  assert.deepEqual(evs[0].campaign.events, [info.events[0].id]);
  info = (await c.request({ type: 'campaign', game: 'plan' })).info;
  const html = ordersHTML(info, { news: [{ text: info.events[0].news, day: 4, key: 'e1' }] });
  assert.ok(html.includes(info.events[0].news.slice(0, 20)));
}
console.log('campaign ok: idle days 1-2, locked builds, launch +2,000 G, day-3 orders, an event once');
