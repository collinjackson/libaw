// The practice sandbox in the page's engine (js/local.js, practice.html) under Node: targets in
// reach on day 1, every factory builds, the targets pass, a downed wave comes back, funds top up,
// respawn each turn, and the matchup table.
//   node web/test/practice.mjs        (after wasm-pack build crates/wasm --target web --out-dir ../../web/pkg)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { LocalConn } from '../js/local.js';
import * as E from '../pkg/libaw_wasm.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const c = await new LocalConn().open(readFileSync(here('../pkg/libaw_wasm_bg.wasm')));
const seen = [];
c.onMessage = (m) => seen.push(m);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const last = (type) => seen.findLast((m) => m.type === type);
const settle = async () => { for (let i = 0; i < 20 && (c.game.busy || i < 2); i++) await tick(5); };

await c.request({ type: 'create', practice: { co: 'Andy', target_co: 'No CO', respawn: false }, luck: 'best' });
const j = await c.request({ type: 'join', game: 'plan' });
await tick();
const P = c.game.practice;
assert.equal(j.player, P.player, 'the player moves first');
let st = last('state').state;
assert.equal(st.players.find((p) => p.id === P.player).co, 'Andy');
const targets = (s) => Object.values(s.units).filter((u) => u.owner === P.targets);
const wave = targets(st).length;
assert.ok(wave >= 8, 'a mix of targets');
const legal = last('turn').legal;
const hit = new Set(legal.filter((a) => a.then?.type === 'attack').map((a) => a.then.target.join(',')));
for (const u of targets(st)) assert.ok(hit.has(`${u.x},${u.y}`), `${u.kind} in reach`);
const builds = new Set(legal.filter((a) => a.type === 'build').map((a) => a.unit));
for (const k of ['Infantry', 'Neotank', 'Fighter', 'Battleship']) assert.ok(builds.has(k), `builds ${k}`);

// Fire once, build once, end the turn: the targets pass, it's day 2 and the player's turn again.
const attack = legal.find((a) => a.then?.type === 'attack');
const pv = await c.request({ type: 'preview', game: 'plan', action: attack });
assert.ok(pv.low_luck.defender_hp >= pv.high_luck.defender_hp, 'the forecast has a luck range');
await c.request({ type: 'act', game: 'plan', action: attack });
await tick();
const tank = legal.find((a) => a.type === 'build' && a.unit === 'Tank');
await c.request({ type: 'act', game: 'plan', action: tank });
await tick();
const spent = last('state').state.players.find((p) => p.id === P.player).funds;
assert.ok(spent < 50000);
await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
await settle();
st = last('state').state;
assert.equal(st.current, P.player, 'back to the player at once');
assert.equal(st.day, 2);
assert.ok(Object.values(st.units).every((u) => !u.moved), 'units ready again');
assert.ok(st.players.find((p) => p.id === P.player).funds >= 50000, 'funds topped up');
assert.ok(seen.some((m) => m.type === 'event' && m.by === P.targets && m.action.type === 'end_turn'), 'the targets passed');

// Respawn on: next turn every target is back at full HP.
await c.request({ type: 'practice', game: 'plan', respawn: true });
await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
await settle();
st = last('state').state;
assert.equal(st.day, 3);
assert.equal(targets(st).length, wave);
assert.ok(targets(st).every((u) => u.hp.hi === 100));

// The whole wave down: it comes back at once and the game goes on.
await c.request({ type: 'reset', game: 'plan' });
await tick();
const s0 = c.game.state;
const one = targets(s0)[0];
c.game.state = { ...s0, units: Object.fromEntries(Object.entries(s0.units).filter(([, u]) => u.owner === P.player || u.id === one.id)) };
for (let i = 0; i < 6 && targets(c.game.state).length; i++) {
  await c.request({ type: 'state', game: 'plan' });
  await c.request({ type: 'legal', game: 'plan' });
  await tick();
  const a = last('turn').legal.find((x) => x.then?.type === 'attack');
  if (!a) break;
  await c.request({ type: 'act', game: 'plan', action: a });
  await tick();
  if (seen.findLast((m) => m.type === 'event')?.respawned) break;
}
assert.ok(seen.findLast((m) => m.type === 'event').respawned, 'the last target down brings the wave back');
assert.equal(targets(c.game.state).length >= wave - 1, true);
assert.ok(!seen.some((m) => m.type === 'game_over'), 'practice never ends');

// The unit chart: Tank on Tank has a luck range; Infantry can't touch a Fighter.
const m = JSON.parse(E.matchups(JSON.stringify(c.game.state), P.player, P.targets));
const [lo, hi] = m.damage.Tank.Tank;
assert.ok(lo < hi);
assert.equal(m.damage.Infantry.Fighter, undefined);
console.log(`practice ok: ${wave} targets, Tank vs Tank ${lo}-${hi}%`);
