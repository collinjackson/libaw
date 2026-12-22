// node web/test/powanim.test.mjs: CO power animations (js/powanim.js). Which units a power's
// bursts land on, from the board before and after it; the mode from the address, the saved
// choice and the reader's settings; and the plan's timing rules.
import assert from 'assert/strict';
import { powAnimMode, powerTargets, powerPlan, pulseAnimation, PULSE_WAVE, MAX_SWEEP_MS } from '../js/powanim.js';

// The mode: the address wins, then the saved choice, then simple (off with reduced motion or anim=0).
assert.equal(powAnimMode({}), 'aw2', 'AWBW art (the default board): AWBW Power Animation');
assert.equal(powAnimMode({ art: 'awbw' }), 'aw2');
assert.equal(powAnimMode({ art: 'libaw' }), 'simple', "libaw's own art: the simple drawing");
assert.equal(powAnimMode({ art: 'awbw', reduced: true }), 'off');
assert.equal(powAnimMode({ art: 'awbw', anim: false }), 'off');
assert.equal(powAnimMode({ param: 'aw2' }), 'aw2');
assert.equal(powAnimMode({ param: 'OFF', stored: 'aw2' }), 'off');
assert.equal(powAnimMode({ param: '0' }), 'off');
assert.equal(powAnimMode({ param: '1', reduced: true }), 'simple');
assert.equal(powAnimMode({ param: 'bogus', stored: 'aw2' }), 'aw2');
assert.equal(powAnimMode({ stored: 'nonsense', art: 'libaw' }), 'simple');
assert.equal(powAnimMode({ reduced: true }), 'off');
assert.equal(powAnimMode({ anim: false }), 'off');
assert.equal(powAnimMode({ stored: 'simple', reduced: true }), 'simple');   // a choice the reader made stands
assert.equal(powAnimMode({ param: new URLSearchParams('powanim=aw2').get('powanim') }), 'aw2');
assert.equal(powAnimMode({ param: new URLSearchParams('x=1').get('powanim'), reduced: true }), 'off');

const hp = (n) => ({ lo: n * 10 - 9, hi: n * 10 });
const unit = (id, owner, x, y, o = {}) => ({ id, owner, kind: 'Tank', x, y, hp: hp(10), fuel: 70, ammo: 9, moved: false, carried_by: null, ...o });
const board = (...us) => ({ units: Object.fromEntries(us.map((u) => [u.id, u])) });
const ids = (ts) => ts.map((t) => t.id);

// Drake's Tsunami: the enemy's units lose HP and fuel; his own don't change.
{
  const before = board(unit(1, 7, 0, 0), unit(2, 7, 1, 0), unit(3, 9, 5, 5, { hp: hp(1) }), unit(4, 9, 6, 5), unit(5, 9, 6, 6, { carried_by: 4 }));
  const after = board(unit(1, 7, 0, 0), unit(2, 7, 1, 0), unit(3, 9, 5, 5, { hp: hp(1), fuel: 35 }), unit(4, 9, 6, 5, { hp: hp(9), fuel: 35 }), unit(5, 9, 6, 6, { carried_by: 4, fuel: 35 }));
  const t = powerTargets({ before, after, player: 7 });
  assert.deepEqual(ids(t), [3, 4], 'damaged and fuel-drained enemies; a carried unit gets no burst');
  assert.deepEqual(t.map((x) => x.own), [false, false]);
  assert.deepEqual(t.map((x) => x.changed), [true, true]);
  assert.deepEqual([t[1].x, t[1].y], [6, 5]);
}
// Andy's Hyper Repair: healed units, plus the engine's boosted list (units at full HP too).
{
  const before = board(unit(1, 7, 0, 0, { hp: hp(4) }), unit(2, 7, 1, 0), unit(3, 9, 5, 5));
  const after = board(unit(1, 7, 0, 0, { hp: hp(6) }), unit(2, 7, 1, 0), unit(3, 9, 5, 5));
  assert.deepEqual(ids(powerTargets({ before, after, player: 7 })), [1]);
  assert.deepEqual(ids(powerTargets({ before, after, player: 7, boosted: [1, 2] })), [1, 2]);
  assert.deepEqual(powerTargets({ before, after, player: 7, boosted: [1, 2] }).map((x) => x.changed), [true, false]);
  // boosted lists the user's units only: an enemy id in it is ignored
  assert.deepEqual(ids(powerTargets({ before, after, player: 7, boosted: [3] })), [1]);
}
// Stat-only powers (Max's direct units): nothing changes on the board, so the boosted list decides.
{
  const b = board(unit(1, 7, 0, 0), unit(2, 7, 1, 0, { kind: 'Artillery' }), unit(3, 7, 2, 0, { kind: 'Infantry' }));
  assert.deepEqual(ids(powerTargets({ before: b, after: b, player: 7, boosted: [1] })), [1]);
  assert.deepEqual(powerTargets({ before: b, after: b, player: 7 }), [], 'no unit changed: none (a flash plays)');
}
// Eagle's Lightning Strike: units that had acted may act again; Sensei's spawns are new units.
{
  const before = board(unit(1, 7, 0, 0, { moved: true }), unit(2, 7, 1, 0, { moved: true, kind: 'Infantry' }), unit(3, 7, 2, 0));
  const after = board(unit(1, 7, 0, 0), unit(2, 7, 1, 0, { moved: true, kind: 'Infantry' }), unit(3, 7, 2, 0), unit(8, 7, 4, 4, { kind: 'Infantry', hp: hp(9) }));
  assert.deepEqual(ids(powerTargets({ before, after, player: 7 })), [1, 8]);
}
// Fog: units the viewer doesn't see get no burst, wherever the power reaches.
{
  const before = board(unit(1, 9, 0, 0), unit(2, 9, 8, 8));
  const after = board(unit(1, 9, 0, 0, { hp: hp(8) }), unit(2, 9, 8, 8, { hp: hp(8) }));
  const seen = new Set(['0,0']);
  assert.deepEqual(ids(powerTargets({ before, after, player: 7, shown: (u) => seen.has(`${u.x},${u.y}`) })), [1]);
}
// Hidden HP (Sonja's units: hp null in the record) that stays hidden isn't a change.
{
  const before = board(unit(1, 9, 0, 0, { hp: null }));
  assert.deepEqual(powerTargets({ before, after: board(unit(1, 9, 0, 0, { hp: null })), player: 7 }), []);
}
// Order: by unit id, as AWBW sweeps them.
{
  const before = board(unit(30, 9, 0, 0), unit(4, 9, 1, 0), unit(12, 9, 2, 0));
  const after = board(unit(30, 9, 0, 0, { hp: hp(9) }), unit(4, 9, 1, 0, { hp: hp(9) }), unit(12, 9, 2, 0, { hp: hp(9) }));
  assert.deepEqual(ids(powerTargets({ before, after, player: 7 })), [4, 12, 30]);
}

// Plans.
const T = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, x: i, y: 0, own: true }));
{
  const p = powerPlan({ co: 'Andy', targets: T(3) });
  assert.equal(p.family, 'F3');
  assert.equal(p.flashes.length, 0, 'a COP with targets: no flash');
  assert.ok(Math.abs(p.bursts[1].at - p.bursts[0].at - 100.45) < 1, 'six frames between bursts');
  assert.deepEqual(p.sounds.map((s) => s.name), ['andy_cop_a', 'andy_cop_b', 'andy_cop_a']);
}
{
  const p = powerPlan({ co: 'Andy', sup: true, targets: T(2) });
  assert.equal(p.family, 'F1');
  assert.equal(p.flashes[0].name, 'super');
  assert.ok(p.bursts[0].at > 0, 'bursts after the opening flash');
}
{
  const p = powerPlan({ co: 'Hachi', targets: [] });
  assert.deepEqual(p.flashes.map((f) => f.name), ['no_unit']);
  assert.deepEqual(p.bursts, []);
  assert.deepEqual(powerPlan({ co: 'Hachi', sup: true, targets: [] }).flashes.map((f) => f.name), ['no_unit'], 'no super flash before a no-unit flash');
}
{
  const p = powerPlan({ co: 'Olaf', targets: [], weather: true });
  assert.deepEqual(p.flashes.map((f) => f.name), ['weather']);
  assert.deepEqual(p.sounds.map((s) => s.name), ['snow_start', 'snow']);
}
{
  const p = powerPlan({ co: 'Drake', sup: true, targets: T(4), weather: true });
  assert.equal(p.overlay.name, 'drake_scop');
  assert.ok(p.bursts[0].at > 600, 'the overlay leads the bursts by 39 frames');
  const w = p.flashes.find((f) => f.name === 'weather');
  assert.ok(w.at > p.bursts.at(-1).at, 'the weather flash comes after the bursts');
  assert.ok(p.end >= w.at);
}
{
  // Missile powers: the flash, then bursts on the units hit (changed), not on ones only boosted.
  const hit = [...T(3).map((t) => ({ ...t, changed: true, own: false })), { id: 9, x: 0, y: 1, own: true, changed: false }];
  const p = powerPlan({ co: 'Sturm', sup: true, targets: hit });
  assert.deepEqual(p.flashes.map((f) => f.name), ['meteor']);
  assert.deepEqual(p.bursts.map((b) => b.id), [1, 2, 3]);
  assert.ok(p.bursts[0].at > 0, 'after the flash starts');
  const v = powerPlan({ co: 'Von Bolt', sup: true, targets: hit });
  assert.deepEqual(v.flashes.map((f) => f.name), ['vonbolt']);
  assert.ok(v.bursts[0].at > 700, "Von Bolt's bursts at the impact flash");
  assert.deepEqual(powerPlan({ co: 'Rachel', sup: true, targets: [] }).bursts, []);
  // Sonja's Counter Break: a flash only, as in AW2.
  const s = powerPlan({ co: 'Sonja', sup: true, targets: T(4) });
  assert.deepEqual(s.bursts, []);
  assert.deepEqual(s.flashes.map((f) => f.name), ['no_unit']);
  assert.deepEqual(s.sounds.map((x) => x.name), ['no_unit_sonja']);
}
{
  const p = powerPlan({ co: 'Kanbei', targets: T(60) });
  assert.ok(p.bursts.at(-1).at <= MAX_SWEEP_MS + 1, 'a big army sweeps in at most MAX_SWEEP_MS');
  assert.equal(powerPlan({ co: 'Grimm', targets: T(1) }).family, 'F7');
  assert.equal(powerPlan({ co: 'NewCO', targets: T(1) }).family, 'F2');
}
// The pulse: a 64-frame cycle that peaks at grey 198 (#C6C6C6).
{
  assert.equal(PULSE_WAVE.length, 64);
  const a = pulseAnimation();
  assert.ok(a.values.includes('rgb(198,198,198)'));
  assert.equal(a.values.split(';').length, a.keyTimes.split(';').length);
  assert.equal(a.keyTimes.split(';')[0], '0');
}
console.log('powanim: ok');
