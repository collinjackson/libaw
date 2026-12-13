// The practice game in the page's engine (js/local.js, practice.html) under Node: Orange Star
// against Sturm's Black Hole, a silo launch on day 1, a build, the megabase's free units on Black
// Hole's first turn, the greedy bot's turn, income, and the matchup table.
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

await c.request({ type: 'create', practice: {}, luck: 'best' });
const j = await c.request({ type: 'join', game: 'plan' });
await tick();
const P = c.game.practice;
assert.equal(j.player, P.player, 'Orange Star moves first');
let st = last('state').state;
assert.equal(st.players.find((p) => p.id === P.targets).co, 'Sturm', "Sturm commands Black Hole");
assert.equal(st.players.find((p) => p.id === P.player).funds, 15000);
assert.deepEqual(c.game.structures.map((t) => t.kind), ['megabase']);
const targets = (s) => Object.values(s.units).filter((u) => u.owner === P.targets);
const wave = targets(st).length;
const legal = last('turn').legal;
const builds = new Set(legal.filter((a) => a.type === 'build').map((a) => a.unit));
for (const k of ['Infantry', 'Tank', 'Artillery']) assert.ok(builds.has(k), `builds ${k}`);
// Day 1: an Infantry reaches a loaded silo and launches it at Black Hole's outposts.
const launch = legal.find((a) => a.then?.type === 'launch' && a.then.target.join(',') === '3,5');
assert.ok(launch, 'a silo launch on day 1');
await c.request({ type: 'act', game: 'plan', action: launch });
await tick();
st = last('state').state;
assert.ok(targets(st).every((u) => u.hp.hi <= 70), 'the blast hits all three outposts');
const tank = last('turn').legal.find((a) => a.type === 'build' && a.unit === 'Tank');
await c.request({ type: 'act', game: 'plan', action: tank });
await tick();
assert.equal(last('state').state.players.find((p) => p.id === P.player).funds, 8000);
// End turn: the megabase builds its free units, the greedy bot plays Black Hole, then day 2.
await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
for (let i = 0; i < 200 && (c.game.busy || c.game.state.current !== P.player); i++) await tick(20);
st = last('state').state;
assert.equal(st.current, P.player, 'back to Orange Star');
assert.equal(st.day, 2);
assert.ok(seen.some((m) => m.type === 'event' && m.built?.join(',') === 'Tank,B-Copter,Tank'), 'the megabase built');
assert.ok(targets(st).length >= wave + 3);
// Each turn comes back as a storyboard (the page's instant replay): ours with the launch and the build.
const reels = seen.filter((m) => m.type === 'reel');
assert.ok(reels.length >= 2, 'a reel for each side');
assert.ok(reels[0].doc.steps.some((x) => x.type === 'launch') && reels[0].doc.steps.some((x) => x.type === 'build'));
assert.equal(reels[0].doc.start.day, 1);
assert.equal(st.players.find((p) => p.id === P.player).funds, 8000 + 3000, 'income from the HQ and two bases');

// The unit chart: Tank on Tank has a luck range; Infantry can't touch a Fighter.
const m = JSON.parse(E.matchups(JSON.stringify(c.game.state), P.player, P.targets));
const [lo, hi] = m.damage.Tank.Tank;
assert.ok(lo < hi);
assert.equal(m.damage.Infantry.Fighter, undefined);
console.log(`practice ok: silo launch, megabase built, Tank vs Sturm's Tank ${lo}-${hi}%`);
