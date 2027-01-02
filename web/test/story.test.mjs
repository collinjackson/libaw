// node web/test/story.test.mjs: the storyboard helpers on a small made-up turn.
import assert from 'assert/strict';
import * as S from '../js/story.js';

const unit = (id, owner, kind, x, y, hi = 100) => ({ id, owner, kind, x, y, hp: { lo: hi - 9, hi }, fuel: 99, ammo: 9, moved: false, carried_by: null, cargo: [], dived: false });
const sb = {
  format: 'libaw-storyboard', version: 1, day: 3, player: 1, names: { 1: 'Red', 2: 'Blue' },
  start: { width: 8, height: 6, terrain: Array(48).fill(1), players: [{ id: 1 }, { id: 2 }],
    buildings: [[5, 5, { terrain: 34, owner: null, capture: 20 }]],
    units: { 7: unit(7, 1, 'Tank', 1, 1), 8: unit(8, 2, 'Infantry', 3, 1), 9: unit(9, 1, 'Infantry', 5, 4) } },
  steps: [
    { type: 'move', unit_id: 7, path: [[1, 1], [2, 1]] },
    { type: 'fire', attacker: { unit_id: 7, at: [2, 1], hp: { lo: 91, hi: 100 }, display_hp: 10 }, defender: { unit_id: 8, at: [3, 1], hp: { lo: 0, hi: 0 }, display_hp: 0 } },
    { type: 'move', unit_id: 9, path: [[5, 4], [5, 5]] },
    { type: 'capture', at: [5, 5], capture: 10, done: false, new_owner: null },
    { type: 'build', unit: unit(10, 1, 'Mech', 0, 0) },
    { type: 'end', next: 2 },
  ],
};

const st = S.statesOf(sb);
assert.equal(st.length, sb.steps.length + 1);
assert.deepEqual([st[1].units[7].x, st[1].units[7].y], [2, 1]);
assert.equal(st[2].units[8], undefined, 'a 0 HP defender is gone');
assert.equal(st[4].buildings[0][2].capture, 10);
assert.equal(st[5].units[10].kind, 'Mech');
assert.equal(sb.start.units[7].x, 1, 'applyStep leaves its input alone');

const shots = S.shots(sb);
assert.deepEqual(shots.map((s) => s.kind), ['fire', 'capture', 'build']);
assert.deepEqual(shots[0].focus, [3, 1], 'a fight is framed on the defender');
const hl = [shots[0], shots[1]];
const tl = S.timeline(sb, hl);
assert.ok(tl.duration > 2 && tl.duration < 5);
assert.equal(S.segmentAt(tl, 0).seg.phase, 'move');
assert.equal(S.segmentAt(tl, tl.duration).seg.phase, 'hold');
assert.deepEqual(S.alongPath([[0, 0], [2, 0], [2, 2]], 0.5), [2, 0]);
// A caller's own phase ahead of a fight.
const extra = S.timeline(sb, hl, { before: (st) => (st.type === 'fire' ? [{ phase: 'cutaway', dur: 1 }] : []) });
assert.equal(extra.duration, tl.duration + 1);
assert.equal(extra.segs.find((s) => s.phase === 'cutaway').step, 1);
// Hidden HP (Sonja, seen by her opponent): the record gives "?", so display_hp is null. The unit
// stays on the board with its HP unknown, whether it attacked or was hit.
const hidden = { ...sb, steps: [
  { type: 'fire', attacker: { unit_id: 8, at: [3, 1], hp: { lo: 1, hi: 100 }, display_hp: null },
    defender: { unit_id: 7, at: [1, 1], hp: { lo: 1, hi: 100 }, display_hp: null } },
] };
const hs = S.statesOf(hidden);
assert.ok(hs[1].units[8], 'a hidden-HP attacker is not removed');
assert.ok(hs[1].units[7], 'a hidden-HP defender is not removed');
assert.deepEqual(hs[1].units[7].hp, { lo: 1, hi: 100 });
console.log('story ok');

// A unit that has acted stays marked (the board greys it); Eagle's super power readies his
// non-foot units again.
{
  const st = S.statesOf(sb);
  assert.equal(st[1].units[7].moved, true);
  const after = S.applyStep(st[1], { type: 'power', player: 1, co: 'Eagle', name: 'Lightning Strike', super: true });
  assert.equal(after.units[7].moved, false);
  const cop = S.applyStep(st[1], { type: 'power', player: 1, co: 'Eagle', name: 'Lightning Drive', super: false });
  // A power takes its cost from the meter at once, and the next one costs a fifth more: a full Kindle keeps 2.5 of 3 stars after her CO Power.
  const full = (o) => ({ ...st[1], players: [{ id: 1, co: 'Kindle', power: 'N', meter: 540000, cop_cost: 270000, scop_cost: 540000, ...o }] }), use = (from, sup = false) => S.applyStep(from, { type: 'power', player: 1, co: 'Kindle', super: sup }).players[0];
  assert.deepEqual(use(full()), { id: 1, co: 'Kindle', power: 'Y', meter: 270000, cop_cost: 324000, scop_cost: 648000 });
  assert.deepEqual([use(full(), true).meter, use(full(), true).power], [0, 'S']);
  assert.equal(use(full({ cop_cost: 810000, scop_cost: 1620000, meter: 1620000 })).cop_cost, 810000);
  assert.equal(cop.units[7].moved, true);
}
console.log('moved flags ok');

// A capture elsewhere (by a unit that didn't move) is its own shot, not the move before it.
{
  const steps = [
    { type: 'move', unit_id: 1, path: [[0, 0], [1, 0]] },
    { type: 'capture', at: [5, 5], capture: 10, done: false },
    { type: 'move', unit_id: 2, path: [[2, 2], [3, 2]] },
    { type: 'capture', at: [3, 2], capture: 10, done: false },
  ];
  assert.deepEqual(S.shots({ player: 1, steps }).map((s) => [s.from, s.to]), [[0, 1], [1, 2], [2, 4]]);
}

{  // overlap: moves of independent units run at once; what follows a move waits for every earlier shot
  const u = (id, x, y) => unit(id, 1, 'Infantry', x, y);
  const ob = { ...sb, start: { ...sb.start, units: { 1: u(1, 0, 0), 2: u(2, 0, 2), 3: u(3, 0, 4), 4: unit(4, 2, 'Infantry', 3, 4) } },
    steps: [
      { type: 'move', unit_id: 1, path: [[0, 0], [1, 0], [2, 0]] },
      { type: 'move', unit_id: 2, path: [[0, 2], [1, 2], [2, 2]] },
      { type: 'move', unit_id: 3, path: [[0, 4], [1, 4], [2, 4]] },
      { type: 'fire', attacker: { unit_id: 3, at: [2, 4], hp: { lo: 91, hi: 100 }, display_hp: 10 }, defender: { unit_id: 4, at: [3, 4], hp: { lo: 40, hi: 50 }, display_hp: 5 } },
      { type: 'move', unit_id: 2, path: [[2, 2], [2, 3]] },   // the same tiles as an earlier shot: waits
      { type: 'end', next: 2 },
    ] };
  const sh = S.shots(ob), seq = S.timeline(ob, sh), ov = S.timeline(ob, sh, { overlap: 0.1, hold: () => 0.1 });
  const mv = (tl, step) => tl.segs.find((g) => g.step === step && g.phase === 'move');
  assert.equal(mv(ov, 1).t0, 0.1, 'the second move starts 0.1 s after the first');
  assert.equal(mv(ov, 2).t0, 0.2);
  const end1 = Math.max(...ov.segs.filter((g) => g.step <= 1).map((g) => g.t1));
  assert.ok(ov.segs.find((g) => g.phase === 'fire').t0 >= end1 - 1e-9, 'the attack waits for the moves before it');
  assert.ok(mv(ov, 4).t0 >= Math.max(...ov.segs.filter((g) => g.step === 1).map((g) => g.t1)) - 1e-9, 'a shot on an earlier one\'s tiles waits for it');
  assert.ok(ov.duration < seq.duration, 'shorter than one at a time');
  assert.deepEqual(ov.segs.map((g) => g.step), [...ov.segs.map((g) => g.step)].sort((a, b) => a - b), 'segments stay in shot order');
}
console.log('story overlap ok');
{  // overlap with earliest: a step that came in later never starts before it came in
  const u = (id, x, y) => unit(id, 1, 'Infantry', x, y);
  const ob = { ...sb, start: { ...sb.start, units: { 1: u(1, 0, 0), 2: u(2, 0, 2) } },
    steps: [{ type: 'move', unit_id: 1, path: [[0, 0], [1, 0]] }, { type: 'move', unit_id: 2, path: [[0, 2], [1, 2]] }] };
  const tl = S.timeline(ob, S.shots(ob), { overlap: 0.1, earliest: (i) => (i === 1 ? 0.5 : null) });
  assert.equal(tl.segs.find((g) => g.step === 1 && g.phase === 'move').t0, 0.5);
}
console.log('story earliest ok');

// A power that puts units on the board (Sensei's Copter Command) lists them, so the steps that
// move and fire them find their owner (the reel once read "Player undefined's Infantry").
const spawn = { ...sb, steps: [{ type: 'power', player: 1, co: 'Sensei', name: 'CO Power', super: false, spawned: [unit(30, 1, 'Infantry', 4, 4)] },
  { type: 'move', unit_id: 30, path: [[4, 4], [4, 3]] }] };
assert.equal(S.statesOf(spawn)[2].units[30].owner, 1);
assert.equal(sb.start.units[30], undefined);
console.log('story spawned ok');
// A unit that acts without moving first is done (greyed) too: an Artillery firing in place, an
// Infantry continuing a capture. The defender, which only counterattacked, isn't.
const still = { ...sb, start: { ...sb.start, units: { ...sb.start.units, 9: unit(9, 1, 'Infantry', 5, 5), 11: unit(11, 1, 'Artillery', 1, 3), 12: unit(12, 2, 'Tank', 3, 3) } }, steps: [
  { type: 'fire', attacker: { unit_id: 11, at: [1, 3], hp: { lo: 91, hi: 100 }, display_hp: 10 }, defender: { unit_id: 12, at: [3, 3], hp: { lo: 41, hi: 50 }, display_hp: 5 } },
  { type: 'capture', at: [5, 5], capture: 10, done: false, new_owner: null },
] };
const ss = S.statesOf(still);
assert.equal(ss[1].units[11].moved, true, 'an Artillery that fired in place is done');
assert.equal(ss[1].units[12].moved, false, 'the defender is not');
assert.equal(ss[2].units[9].moved, true, 'an Infantry continuing a capture is done');
