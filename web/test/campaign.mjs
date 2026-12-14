// The practice campaign in the page's engine (js/local.js): Black Hole idles on days 1-2, Orange
// Star builds only Infantry and Mechs (the rest locked, with what unlocks them), a silo launch pays
// +2,000 G, the orders' objectives, and day 3's new orders with Black Hole on the move.
//   node web/test/campaign.mjs        (after wasm-pack build crates/wasm --target web --out-dir ../../web/pkg)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { LocalConn, hostedBanned } from '../js/local.js';
import { ordersHTML, overText, PAR, taunt, missionOf, MISSIONS } from '../js/campaign.js';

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
assert.match(html, /Launch a silo <span class="rw">\+2,000 G<\/span>/);
assert.match(html, /sealed: break one open, or wait until Sturm comes/);
assert.match(html, /Operation Hard Rain &middot; Day 1/);
assert.match(html, /<details class="brief" open>/, 'the briefing is open on day 1');
assert.match(ordersHTML(info, { day: 2 }), /<details class="brief">/, 'and folded after');
assert.match(ordersHTML(info, { day: 2, brief: true }), /<details class="brief" open>/, 'unless the player opened it');
// The doors are the player's to discover: the briefing says nothing about holding them.
assert.doesNotMatch(html.replace(/<li class="final">.*?<\/li>/s, ''), /door/i, 'no door hint up front');
// The Artillery on the megabase's roof is named in the briefing (its reach is outlined on the board).
assert.match(html, /The Artillery on the megabase's roof shells what stands 2 or 3 squares from it/);
{
  // Done objectives: shown checked with the reward on the day they're done, then counted in
  // "N completed"; news shows on its day only; at most MAX_SHOWN lines open.
  const o = (id, extra = {}) => ({ id, text: `Goal ${id}`, reward: 1000 * id, shown: true, done: false, ...extra });
  const fake = { ...info, objectives: [o(1, { done: true }), o(2), o(3), o(4), o(5), o(6)] };
  const today = ordersHTML(fake, { day: 4, wired: { 1: true }, doneDay: { 1: 4 }, news: [{ text: 'Fresh news', day: 4, key: 'x' }, { text: 'Old news', day: 3, key: 'y' }] });
  assert.match(today, /\u2611<\/span> Goal 1 <b>\+1,000 G \u2713<\/b>/);
  assert.match(today, /Fresh news/); assert.doesNotMatch(today, /Old news/);
  assert.match(today, /<summary>2 more<\/summary>/, 'three open objectives shown, two behind "more"');
  const newest = ordersHTML({ ...info, objectives: [o(2), o(3), o(4), o(5, { phase: 3 })] }, { day: 6 });
  assert.ok(newest.indexOf('Goal 5') < newest.indexOf('Goal 2'), 'the newest objectives come first');
  const later = ordersHTML(fake, { day: 5, wired: { 1: true }, doneDay: { 1: 4 } });
  assert.doesNotMatch(later, /Goal 1 <b>/); assert.match(later, /<summary>1 completed<\/summary>/);
  assert.doesNotMatch(later, /Fresh news/);
}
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
  assert.equal(evs.filter((m) => m.campaign.events.includes('landing')).length, 1, 'the landing happens once');
  const landing = info.events.find((e) => e.id === 'landing');
  assert.ok(evs.some((m) => m.campaign.events.includes('landing')), 'the landing happens');
  const ev1 = evs.find((m) => m.campaign.events.includes('landing'));
  assert.deepEqual(ev1.campaign.arrived.map((a) => a[0]), ['Lander', 'Infantry'], 'the page is told where they arrive');
  assert.match(landing.news, /^Landing party!/);
  info = (await c.request({ type: 'campaign', game: 'plan' })).info;
  const html = ordersHTML(info, { news: [{ text: landing.news, day: 4, key: 'e1' }], day: 4 });
  assert.ok(html.includes(landing.news.slice(0, 20)));
}
// A hosted bot is told what it may not build: everything outside the mover's quotas.
{
  const b = hostedBanned({ current: 2, banned: ['Missile'], quotas: [{ player: 1, builds: ['Tank'] }, { player: 2, builds: ['Infantry'] }, { player: 2, at: [[1, 1]], builds: ['Lander'] }] });
  assert.ok(!b.includes('Infantry') && !b.includes('Lander') && b.includes('Tank') && b.includes('Missile'));
  assert.deepEqual(hostedBanned({ current: 2, banned: ['Missile'], quotas: [] }), ['Missile']);
}
{
  // The end card: days are the score, against par; nothing about time.
  assert.deepEqual(overText({ won: true, day: 12 }), { title: `Victory on day 12 · par ${PAR}`, body: 'The megabase is ours.' });
  assert.match(overText({ won: true, day: 11, best: 12 }).body, /new best \(it was day 12\)/);
  assert.match(overText({ won: true, day: 14, best: 12 }).body, /Your best: day 12/);
  assert.equal(overText({ won: false, day: 9 }).title, 'Sturm held out');
  assert.match(overText({ won: false, day: 9 }).body, /day 9/);
  for (const t of [overText({ won: true, day: 12, best: 11 }), overText({ won: false, day: 5 })]) assert.doesNotMatch(t.title + t.body, /minute|second|hour|time/i);
}
console.log('campaign ok: idle days 1-2, locked builds, launch +2,000 G, day-3 orders, an event once');

// The bonus mission (Sasha): its own orders, boss and map; the same engine.
{
  const b = await new LocalConn().open(readFileSync(here('../pkg/libaw_wasm_bg.wasm')));
  await b.request({ type: 'create', practice: { campaign: true, mission: 'takeover' }, luck: 'best' });
  await b.request({ type: 'join', game: 'plan' });
  const bi = (await b.request({ type: 'campaign', game: 'plan' })).info;
  assert.equal(bi.mission, 'takeover');
  assert.equal(bi.region, null, 'the whole map is in play');
  assert.deepEqual(b.game.structures.map((t) => t.kind), ['megabase']);
  const text = ordersHTML(bi);
  assert.match(text, /Operation Hostile Takeover &middot; Day 1/);
  assert.match(text, /Capture the Exchange/);
  assert.match(text, /sealed: break one open, or wait until the Exchange falls/);
  assert.doesNotMatch(text, /Sturm|silo/i, 'the bonus mission has its own words');
  assert.doesNotMatch(ordersHTML(info), /Exchange/, 'and Hard Rain is unchanged');
  assert.equal(missionOf('takeover').boss.name, 'Sasha');
  assert.equal(missionOf('nonsense').boss.name, 'Sturm');
  // Sasha's words come from the turn: a lost property, shells fired at her, her builds, margins over tanks.
  const start = { units: { 1: { owner: 2, kind: 'Tank', hp: { hi: 100 } }, 2: { owner: 1, kind: 'Infantry', hp: { hi: 100 } } } };
  const ours = { start, steps: [{ type: 'capture', done: true }] };
  assert.equal(taunt({ mission: 'takeover', phase: 2, bh: { day: 5, start, steps: [] }, mine: ours, me: 1, him: 2 }), 'A minor write-down. I’ll acquire it back at a discount.');
  const shot = { start, steps: [{ type: 'fire', attacker: { unit_id: 2 }, defender: { unit_id: 1, hp: { hi: 60 }, display_hp: 6 } }] };
  assert.match(taunt({ mission: 'takeover', phase: 2, bh: { day: 5, start, steps: [] }, mine: shot, me: 1, him: 2 }), /dividends|rounding error/);
  const killed = { start, steps: [{ type: 'fire', attacker: { unit_id: 1 }, defender: { unit_id: 2, hp: { hi: 0 }, display_hp: 0 }, }] };
  assert.match(taunt({ mission: 'takeover', phase: 2, bh: { day: 5, start, steps: killed.steps }, me: 1, him: 2 }), /margins|Write it off/);
  assert.equal(taunt({ mission: 'takeover', phase: 1, bh: { day: 3, start, steps: [] }, me: 1, him: 2 }), null);
  // The end card.
  assert.deepEqual(overText({ won: true, day: 13, mission: 'takeover' }), { title: `Victory on day 13 · par ${MISSIONS.takeover.par}`, body: 'The vault is ours.' });
  assert.match(overText({ won: false, day: 7, mission: 'takeover' }).title, /Sasha held out/);
  // The bonus mission plays: Sasha's accounts open on day 3, War Bonds on day 4 (the orders say so).
  const seenB = [];
  b.onMessage = (m) => seenB.push(m);
  for (let i = 0; i < 4; i++) {
    await b.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
    for (let n = 0; n < 600 && (b.game.busy || b.game.state.current !== b.game.practice.player); n++) await tick(5);
  }
  assert.equal(b.game.state.day, 5);
  const bonds = seenB.filter((m) => m.type === 'event' && m.campaign?.phase != null).map((m) => m.campaign.phase);
  assert.deepEqual(bonds, [1, 2], 'phase 1 on day 3, War Bonds on day 4');
  assert.match((await b.request({ type: 'campaign', game: 'plan' })).info.phases[2].news, /War Bonds/);
  console.log('bonus mission ok');
}
