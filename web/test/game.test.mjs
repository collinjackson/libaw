// node web/test/game.test.mjs: a whole game's helpers (web/js/game.js): the views a reader can
// pick, funds and income, and a player's view worked out by libaw's engine (web/pkg, when built:
// wasm-pack build crates/wasm --release --target web --out-dir ../../web/pkg; skipped without it).
// Navigation (Game places, stepping back and forth) is tested with the board in board.test.mjs.
import assert from 'assert/strict';
import { existsSync, readFileSync } from 'fs';
import { turnsOf, viewers, pickViewer, isTeamGame, economy, engineView, visibleSet } from '../js/game.js';

// Documents: a game storyboard, a list of turns, one turn.
const sb = { format: 'libaw-storyboard', day: 1, player: 1, steps: [] };
assert.equal(turnsOf({ format: 'libaw-game', version: 1, turns: [sb, sb] }).length, 2);
assert.equal(turnsOf([sb]).length, 1);
assert.deepEqual(turnsOf(sb), [sb]);

// Views: All, each team in a team game, each player (two seats with one name say their CO).
const team = { players: [{ id: 1, team: 'A', co: 'Andy' }, { id: 2, team: 'B', co: 'Max' }, { id: 3, team: 'A', co: 'Sami' }, { id: 4, team: 'B', co: 'Max' }] };
const names = { 1: 'ann', 2: 'bob', 3: 'cy', 4: 'bob' };
assert.ok(isTeamGame(team));
const vs = viewers(team, names, { 2: 'os', 4: 'bm' });
assert.deepEqual(vs.map((v) => v.id), ['all', 'team:A', 'team:B', '1', '2', '3', '4']);
assert.equal(vs.find((v) => v.id === 'team:B').pid, 2);
assert.deepEqual(vs.slice(3).map((v) => v.label), ['ann', 'bob (Max, OS)', 'cy', 'bob (Max, BM)']);
assert.equal(pickViewer(vs, 'team:B').id, 'team:B');
assert.equal(pickViewer(vs, 'B').id, 'team:B');
assert.equal(pickViewer(vs, '3').id, '3');
assert.equal(pickViewer(vs, 'ANN').id, '1');
assert.equal(pickViewer(vs, 'nobody').id, 'all');
assert.equal(pickViewer(vs, null).id, 'all');
const duel = { players: [{ id: 1, team: '1' }, { id: 2, team: '2' }] };
assert.ok(!isTeamGame(duel));
assert.deepEqual(viewers(duel, {}).map((v) => v.id), ['all', '1', '2']);

// Funds and income: the turn's start funds less what the player to move built (at the CO's
// price), and what each player's income properties pay (a Com Tower doesn't).
{
  const tmap = { 34: { building: 'city' }, 35: { building: 'base' }, 133: { building: 'com-tower' } };
  const start = { width: 3, height: 1, terrain: [34, 35, 133], funds_per_property: 1000,
    buildings: [[0, 0, { terrain: 34, owner: 1 }], [1, 0, { terrain: 35, owner: 1 }], [2, 0, { terrain: 133, owner: 2 }]],
    players: [{ id: 1, co: 'Colin', funds: 9000, team: '1' }, { id: 2, co: 'Sasha', funds: 5000, team: '2' }] };
  const turn = { player: 1, names: { 1: 'one' }, start, steps: [{ type: 'build', unit: { kind: 'Tank' } }] };
  const cos = { Colin: { d2d: { UnitPriceMultiplier: 0.8 } }, Sasha: { d2d: { PropertyFundIncrease: 100 } } };
  const eco = economy(turn, turn.steps, start, { units: { Tank: { cost: 7000 } }, cos, tmap });
  assert.deepEqual(eco.map((p) => [p.id, p.name, p.funds, p.income]), [[1, 'one', 3400, 2000], [2, 'Player 2', 5000, 0]]);
}

// One player on two seats (game 1548776 has two such): each seat's chip says which by CO and army.
{
  const start = { width: 1, height: 1, terrain: [1], buildings: [], players: [{ id: 1, co: 'Eagle', team: 'B' }, { id: 2, co: 'Max', team: 'A' }, { id: 3, co: 'Eagle', team: 'B' }] };
  const turn = { player: 2, names: { 1: 'ridi', 2: 'max', 3: 'ridi' }, countries: { 1: 'ge', 3: 'bh' }, start, steps: [] };
  const eco = economy(turn, [], start, { units: {}, cos: {}, tmap: {} });
  assert.deepEqual(eco.map((p) => p.name), ['ridi (Eagle, GE)', 'max', 'ridi (Eagle, BH)']);
  assert.equal(new Set(eco.map((p) => p.name)).size, 3);
}

assert.deepEqual([...visibleSet([0, 1, 2, 0], 2)], ['1,0', '0,1']);

// A player's view by the engine: an enemy's hidden Stealth out of sight is gone, an enemy
// Sonja's HP is unknown, and with fog, enemy units out of sight are gone and the fog is shaded.
const pkg = new URL('../pkg/', import.meta.url);
if (!existsSync(new URL('libaw_wasm_bg.wasm', pkg))) console.log('game: no web/pkg, engine views skipped');
else {
  const m = await import(new URL('libaw_wasm.js', pkg));
  m.initSync({ module: readFileSync(new URL('libaw_wasm_bg.wasm', pkg)) });
  const s = JSON.parse(m.start(readFileSync(new URL('../states/skirmish.json', import.meta.url), 'utf8'))).state;
  const unit = (id, owner, kind, x, y, extra = {}) => ({ id, owner, kind, x, y, hp: { lo: 100, hi: 100 }, ammo: 0, fuel: 99, cargo: [], carried_by: null, dived: false, moved: false, stunned: false, ...extra });
  s.players[1].co = 'Sonja';
  s.units = Object.fromEntries([unit(1, 101, 'Infantry', 2, 4), unit(2, 102, 'Tank', 3, 4, { hp: { lo: 61, hi: 70 } }), unit(3, 102, 'Tank', 13, 4),
    unit(4, 102, 'Stealth', 6, 4, { dived: true, fuel: 60 })].map((u) => [u.id, u]));
  s.fog = false;
  const clear = engineView(m, 101)(s);
  assert.deepEqual(Object.keys(clear.state.units).sort(), ['1', '2', '3'], 'the hidden Stealth is out of sight');
  assert.deepEqual(clear.state.units[2].hp, { lo: 1, hi: 100 }, "Sonja's HP is hidden from her enemy");
  assert.equal(clear.visible, null, 'no fog in a game without it');
  const own = engineView(m, 102)(s);
  assert.deepEqual(own.state.units[2].hp, { lo: 61, hi: 70 }, 'her own HP she sees');
  assert.ok(own.state.units[4], 'her own Stealth she sees');
  const fog = engineView(m, 101, { fog: true });
  const v = fog(s);
  assert.deepEqual(Object.keys(v.state.units).sort(), ['1', '2'], 'the far Tank is in the fog');
  assert.ok(v.visible.has('2,4') && v.visible.has('3,4') && !v.visible.has('13,4'));
  assert.equal(fog(s), v, 'a state is worked out once');
}
console.log('game ok');
