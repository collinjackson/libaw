// node web/test/board.test.mjs: Board.draw is incremental. Units are kept by id (a move only
// changes a transform; a sprite is drawn again only when its unit's kind, owner or facing changes),
// terrain is drawn once per map (a building again only when it changes hands), and the layers stay.
// A small stand-in for the DOM: just what board.js uses.
import assert from 'assert/strict';

class Node {
  constructor(tag) { this.tagName = tag; this.attrs = {}; this.childNodes = []; this.parentNode = null; this.style = {}; this.text = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    c.remove();
    const i = ref ? this.childNodes.indexOf(ref) : this.childNodes.length;
    this.childNodes.splice(i, 0, c); c.parentNode = this;
    return c;
  }
  remove() { if (this.parentNode) { const p = this.parentNode; p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; } }
  after(n) { const p = this.parentNode; if (p) { const next = this.nextSibling; p.insertBefore(n, next === n ? n.nextSibling : next); } }
  replaceChildren(...cs) { for (const c of [...this.childNodes]) c.remove(); for (const c of cs) this.appendChild(c); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) + 1] ?? null : null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n.root === true; }
  set textContent(t) { this.text = String(t); }
  get textContent() { return this.text; }
  addEventListener() {}
  all(pred, out = []) { for (const c of this.childNodes) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
}
let created = 0;
globalThis.document = { createElementNS: (ns, tag) => { created++; return new Node(tag); } };

const { Board, TILE } = await import('../js/board.js');
const svg = new Node('svg'); svg.root = true;
// A 3x2 map: plains, a city at (2,0).
const tmap = { 1: { base: 'plain' }, 34: { base: 'plain', building: 'city' } };
const state = (units, owner = null) => ({
  width: 3, height: 2, terrain: [1, 1, 34, 1, 1, 1],
  buildings: [[2, 0, { terrain: 34, owner, capture: 20 }]],
  units: Object.fromEntries(units.map((u) => [u.id, { hp: { lo: 100, hi: 100 }, moved: false, cargo: [], owner: 1, kind: 'Tank', ...u }])),
  players: [{ id: 1 }, { id: 2 }],
});
const b = new Board(svg, tmap);
const order = [1, 2];
b.draw(state([{ id: 5, x: 0, y: 0 }, { id: 7, x: 1, y: 1, owner: 2 }]), { order });
const unitG = (id) => b.layers.units.childNodes.find((g) => g.attrs['data-id'] === String(id));
const sprite = (id) => unitG(id).all((n) => n.tagName === 'use')[0];
const terrainNodes = b.layers.terrain.all(() => true);
const s5 = sprite(5), layers = { ...b.layers };
assert.equal(unitG(5).attrs.transform, 'translate(0 0)');
assert.equal(unitG(7).attrs.transform, `translate(${TILE} ${TILE})`);

// A move: same nodes, a new transform; nothing else made.
created = 0;
b.draw(state([{ id: 5, x: 0.5, y: 0 }, { id: 7, x: 1, y: 1, owner: 2 }]), { order });
assert.equal(created, 0);
assert.equal(sprite(5), s5);
assert.equal(unitG(5).attrs.transform, `translate(${TILE / 2} 0)`);
for (const k of Object.keys(layers)) assert.equal(b.layers[k], layers[k]);
assert.deepEqual(b.layers.terrain.all(() => true), terrainNodes);

// Damage and acting: the sprite stays; the HP number is drawn; the class says moved.
b.draw(state([{ id: 5, x: 1, y: 0, moved: true, hp: { lo: 61, hi: 70 } }, { id: 7, x: 1, y: 1, owner: 2 }]), { order });
assert.equal(sprite(5), s5);
assert.equal(unitG(5).attrs.class, 'unit p0 moved');
assert.equal(unitG(5).all((n) => n.attrs['data-hp'])[0].attrs['data-hp'], '7');

// A Sub dives: it stays drawn, with an "H" badge in place (coloured without style.css); the sprite
// isn't made again, and surfacing takes the badge off.
const subs = (dived) => state([{ id: 5, x: 1, y: 0, moved: true, hp: { lo: 61, hi: 70 } }, { id: 7, x: 1, y: 1, owner: 2 }, { id: 9, x: 2, y: 1, kind: 'Sub', dived }]);
b.draw(subs(false), { order });
const sub = sprite(9);
b.draw(subs(true), { order });
assert.equal(sprite(9), sub);
const badge = unitG(9).all((n) => n.attrs.class === 'ubadge hide')[0];
assert.ok(badge, 'a dived Sub has a hide badge');
assert.equal(badge.all((n) => n.tagName === 'text')[0].text, 'H');
assert.ok(badge.all((n) => n.tagName === 'rect')[0].attrs.fill, 'the badge has its own colours');
b.draw(subs(false), { order });
assert.equal(unitG(9).all((n) => n.attrs.class === 'ubadge hide').length, 0);

// A unit gone, one built (between the others, by id): only those change, in id order.
created = 0;
b.draw(state([{ id: 5, x: 1, y: 0 }, { id: 6, x: 0, y: 1, kind: 'Infantry' }]), { order });
assert.deepEqual(b.layers.units.childNodes.map((g) => g.attrs['data-id']), ['5', '6']);
assert.equal(sprite(5), s5);
assert.ok(created > 0 && created < 10, `made ${created} nodes for one new unit`);

// A capture changes only that building's group.
const city = b.layers.terrain.childNodes.find((g) => g.attrs['data-k'] === '2,0');
const plain = b.layers.terrain.childNodes[0];
b.draw(state([{ id: 5, x: 1, y: 0 }, { id: 6, x: 0, y: 1, kind: 'Infantry' }], 2), { order });
assert.equal(b.layers.terrain.childNodes[0], plain);
assert.equal(b.layers.terrain.childNodes.find((g) => g.attrs['data-k'] === '2,0'), city);
assert.match(city.all((n) => n.attrs.class?.startsWith('bld'))[0].attrs.class, /p1/);

// A gun's recoil (nudge) lasts one frame.
b.nudge(5, 1, 0);
assert.equal(unitG(5).attrs.transform, `translate(${TILE + 1} 0)`);
b.draw(state([{ id: 5, x: 1, y: 0 }, { id: 6, x: 0, y: 1, kind: 'Infantry' }], 2), { order });
assert.equal(unitG(5).attrs.transform, `translate(${TILE} 0)`);

// New art (or another map) starts afresh.
b.art = { unit: () => false, tile: () => false };
b.draw(state([{ id: 5, x: 1, y: 0 }]), { order });
assert.notEqual(sprite(5), s5);
console.log('board ok');

// A whole game in the replay viewer: stepping back and forth through a game (Game places, drawn
// still by Replay on one Board) reaches the same board each time, and a player's view (fog) hides
// what they can't see and an enemy Sonja's HP.
{
  const { Replay } = await import('../js/replay.js');
  const { Game } = await import('../js/game.js');
  const svg2 = new Node('svg'); svg2.root = true;
  const players = [{ id: 1, team: '1', funds: 1000 }, { id: 2, team: '2', funds: 1000 }];
  const start = (units) => ({ ...state(units), players, current: 1 });
  const turn = (day, player, units, steps) => ({ format: 'libaw-storyboard', version: 1, day, player, names: { 1: 'One', 2: 'Two' }, start: start(units), steps });
  const turns = [
    turn(1, 1, [{ id: 5, x: 0, y: 0 }], [
      { type: 'move', unit_id: 5, path: [[0, 0], [1, 0]] },
      { type: 'build', unit: { id: 6, x: 2, y: 0, kind: 'Infantry', owner: 1, hp: { lo: 100, hi: 100 }, moved: true, cargo: [] } },
      { type: 'end', next: 2 }]),
    turn(1, 2, [{ id: 5, x: 1, y: 0 }, { id: 6, x: 2, y: 0, kind: 'Infantry' }, { id: 7, x: 0, y: 1, owner: 2 }], [
      { type: 'move', unit_id: 7, path: [[0, 1], [1, 1]] },
      { type: 'fire', attacker: { unit_id: 7, at: [1, 1], hp: { lo: 100, hi: 100 }, display_hp: 10 }, defender: { unit_id: 5, at: [1, 0], hp: { lo: 41, hi: 50 }, display_hp: 5 } },
      { type: 'end', next: 1 }]),
    ...Array.from({ length: 6 }, (_, i) => turn(2 + i, 1 + (i % 2), [{ id: 5, x: i % 3, y: 0 }], [{ type: 'move', unit_id: 5, path: [[i % 3, 0], [i % 3, 1]] }, { type: 'end', next: 2 - (i % 2) }])),
  ];
  const game = new Game(turns);
  assert.equal(game.size(0), 2);
  assert.equal(game.total, turns.reduce((n, _, t) => n + game.size(t) + 1, 0));
  for (let i = 0; i < game.total; i++) assert.equal(game.index(game.at(i)), i);
  assert.deepEqual(game.next({ turn: 0, k: 2 }), { turn: 1, k: 0 });
  assert.deepEqual(game.prev({ turn: 1, k: 0 }), { turn: 0, k: 2 });
  assert.deepEqual(game.nextTurn({ turn: 0, k: 1 }), { turn: 1, k: 0 });
  assert.deepEqual(game.prevTurn({ turn: 1, k: 1 }), { turn: 1, k: 0 });
  assert.deepEqual(game.prevTurn({ turn: 1, k: 0 }), { turn: 0, k: 0 });
  assert.deepEqual(game.last(), { turn: turns.length - 1, k: 1 });
  assert.deepEqual(game.fromQuery('2', '1'), { turn: 1, k: 1 });
  assert.deepEqual(game.prev(game.first()), game.first());
  assert.deepEqual(game.next(game.last()), game.last());
  // A game still being played: the last turn grows, then a new turn follows; places before stay.
  {
    const live = new Game(turns.slice(0, 2).map((t, i) => (i === 1 ? { ...t, steps: t.steps.slice(0, 1) } : t)));
    const s0 = live.states(0), total0 = live.total;
    live.update([live.turns[0], turns[1]]);
    assert.equal(live.size(1), game.size(1));
    assert.equal(live.total, total0 + game.size(1) - 1);
    assert.equal(live.states(0), s0, 'an unchanged turn keeps its states');
    live.update(turns.slice(0, 3));
    assert.equal(live.turns.length, 3);
    assert.deepEqual(live.last(), { turn: 2, k: game.size(2) });
    assert.equal(live.index({ turn: 2, k: 0 }), game.index({ turn: 2, k: 0 }));
  }
  // A live board that starts with no steps (a game announced before its first move) grows in place.
  {
    const r0 = new Replay(new Node('svg'), { ...turns[0], steps: [] }, { data: { tmap } });
    assert.equal(r0.load(turns[0], { at: 0 }), 0);
    assert.equal(r0.sb.steps.length, turns[0].steps.length);
  }
  // The board at each place, drawn by a Replay that loads each turn as it gets there.
  const rp = new Replay(svg2, turns[0], { data: { tmap } });
  let shown = 0;
  const drawn = (p) => {
    if (p.turn !== shown) { rp.load(turns[p.turn]); shown = p.turn; }
    rp.still(game.stepIndex(p.turn, p.k));
    return JSON.stringify([rp.board.state.units, rp.board.layers.units.childNodes.map((g) => [g.attrs['data-id'], g.attrs.transform, g.attrs.class, g.all(() => true).map((n) => n.text + (n.attrs['data-hp'] ?? '')).join('')])]);
  };
  const fwd = [];
  for (let p = game.first(), i = 0; i < game.total; i++, p = game.next(p)) {
    fwd.push(drawn(p));
    assert.equal(JSON.stringify(game.stateAt(p).units), JSON.stringify(rp.board.state.units));
  }
  for (let p = game.last(), i = game.total - 1; i >= 0; i--, p = game.prev(p)) assert.equal(drawn(p), fwd[i], `place ${i} back`);
  for (const i of [5, 0, game.total - 1, 3, 3, 1]) assert.equal(drawn(game.at(i)), fwd[i], `jump to place ${i}`);
  // The hit unit shows 5 HP after the attack, and 10 before it.
  assert.match(drawn({ turn: 1, k: 1 }), /"5",[^\]]*"5"\]/);
  // A view: player 2 sees only around their unit (a stand-in for the engine's view), and player
  // 1's HP as unknown (as for an enemy Sonja's units).
  const vis = new Set(['0,1', '1,1', '1,0']);
  rp.view = (s) => ({ state: { ...s, units: Object.fromEntries(Object.entries(s.units).filter(([, u]) => vis.has(`${Math.round(u.x)},${Math.round(u.y)}`)).map(([id, u]) => [id, u.owner === 1 ? { ...u, hp: { lo: 1, hi: 100 } } : u])) }, visible: vis });
  drawn({ turn: 1, k: 1 });
  assert.deepEqual(rp.board.layers.units.childNodes.map((g) => g.attrs['data-id']), ['5', '7'], 'the Infantry out of sight is gone');
  assert.equal(rp.board.layers.fog.childNodes.length, 6 - vis.size, 'fog over the tiles not seen');
  assert.equal(rp.board.layers.units.childNodes[0].all((n) => n.attrs['data-hp'])[0].attrs['data-hp'], '?', "the enemy's HP is unknown");
  // Mid-move: the moving unit shows when the viewer sees it before or after the move.
  rp.renderAt(rp.tl.segs[0].t0 + (rp.tl.segs[0].t1 - rp.tl.segs[0].t0) / 2);
  assert.ok(rp.board.layers.units.childNodes.some((g) => g.attrs['data-id'] === '7'));
  rp.view = null;
  assert.equal(drawn({ turn: 1, k: 1 }), fwd[game.index({ turn: 1, k: 1 })], 'All again: everything');
  assert.equal(rp.board.layers.fog.childNodes.length, 0);
}
console.log('game navigation and views ok');

// Facing on the move (as AWBW turns a moving sprite): the way of the step the unit is on, an up
// or down step keeping the last sideways one; none before any (its army's way), and back after.
{
  const { faceAlong } = await import('../js/replay.js');
  const path = [[2, 2], [2, 1], [1, 1], [1, 0], [2, 0]];
  assert.equal(faceAlong(path, 0.1), null, 'up first: its own way');
  assert.equal(faceAlong(path, 0.3), 'left');
  assert.equal(faceAlong(path, 0.6), 'left', 'up again: still left');
  assert.equal(faceAlong(path, 0.9), 'right');
  assert.equal(faceAlong([[0, 0]], 0.5), null);
  // The board turns the sprite only when the facing differs from the way it's drawn for its seat.
  const fb = new Board(new Node('svg'), tmap);
  const one = (u) => ({ ...state([]), units: { 3: { id: 3, x: 0, y: 0, hp: { lo: 100, hi: 100 }, moved: false, cargo: [], owner: 1, kind: 'Tank', ...u } } });
  const turned = () => fb.layers.units.childNodes[0].all((n) => /scale\(-1 1\)/.test(n.attrs.transform ?? '')).length;
  fb.draw(one({}), { order });
  assert.equal(turned(), 0);
  fb.draw(one({ face: 'right' }), { order });
  assert.equal(turned(), 0, 'seat 1 already faces right');
  fb.draw(one({ face: 'left' }), { order });
  assert.equal(turned(), 1, 'moving left: turned');
  fb.draw(one({ owner: 2 }), { order });
  assert.equal(turned(), 1, 'seat 2: mirrored');
  fb.draw(one({ owner: 2, face: 'right' }), { order });
  assert.equal(turned(), 2, 'seat 2 moving right: mirrored and turned');
  // With AWBW art a moving unit is drawn with its movement sprite for the step's way, up and
  // down included (terrain/aw2/movement/); without, u.move is ignored.
  const { moveAlong } = await import('../js/replay.js');
  assert.equal(moveAlong(path, 0.1), 'up');
  assert.equal(moveAlong(path, 0.3), 'left');
  assert.equal(moveAlong(path, 0.9), 'right');
  assert.equal(moveAlong([[1, 1], [1, 2]], 0.5), 'down');
  assert.equal(moveAlong([[0, 0]], 0.5), null);
  fb.draw(one({ move: 'up', face: null }), { order });
  assert.equal(turned(), 0, 'no AWBW art: move ignored');
  const calls = [];
  fb.art = { facing: () => 'right', unit: () => true, moving: (u, at, o) => { calls.push(o.dir); return true; } };
  fb.draw(one({ move: 'down', face: 'left' }), { order });
  assert.deepEqual(calls, ['down'], 'movement sprite drawn, not the turned standing one');
  assert.equal(turned(), 0);
  fb.art = null;
  console.log('facing ok');
}

// An army override with libaw's art (Board.teams): that player's units and buildings take the
// army's class (style.css .c-*) instead of their seat's; the others keep theirs.
{
  const t = new Board(new Node('svg'), tmap);
  t.teams = { 2: 'c-bm' };
  t.draw(state([{ id: 5, x: 0, y: 0 }, { id: 7, x: 1, y: 1, owner: 2 }], 2), { order: [1, 2] });
  const g = (id) => t.layers.units.childNodes.find((n) => n.attrs['data-id'] === String(id));
  assert.equal(g(5).attrs.class, 'unit p0');
  assert.equal(g(7).attrs.class, 'unit c-bm');
  assert.equal(t.teamClass(2), 'c-bm');
  assert.equal(t.teamClass(1), 'p0');
  assert.equal(t.teamClass(null), 'pn');
  assert.ok(t.layers.terrain.all((n) => n.attrs.class?.includes('c-bm')).length, 'the city owned by 2 in its override colour');
  console.log('board army override ok');
}

// A dived Sub attacks in a player's view (AWBW, game-1405721: the attacked side sees it arrive beside
// its ship and fire, everyone else sees only the ship hit): it shows only beside that player's units,
// nothing points at where it came from, and with its target sunk it is gone again.
{
  const { Replay } = await import('../js/replay.js');
  const sea = (units) => ({ width: 6, height: 1, terrain: [1, 1, 1, 1, 1, 1], buildings: [], players: [{ id: 1 }, { id: 2 }, { id: 3 }],
    units: Object.fromEntries(units.map((u) => [u.id, { hp: { lo: 91, hi: 100 }, moved: false, cargo: [], carried_by: null, dived: false, y: 0, ...u }])) });
  // The rule by itself (the engine's is fog::concealed): gone unless one of the viewer's units is beside it.
  const viewOf = (pid) => (s) => ({ visible: null, state: { ...s, units: Object.fromEntries(Object.entries(s.units).filter(([, u]) => !u.dived || u.owner === pid
    || Object.values(s.units).some((o) => o.owner === pid && Math.abs(o.x - u.x) + Math.abs(o.y - u.y) <= 1))) } });
  const doc = (left) => ({ player: 2, start: sea([{ id: 1, owner: 1, kind: 'Lander', x: 0 }, { id: 2, owner: 2, kind: 'Sub', x: 5, dived: true }, { id: 3, owner: 3, kind: 'Lander', x: 3, y: 5 }]), steps: [
    { type: 'move', unit_id: 2, path: [[5, 0], [4, 0], [3, 0], [2, 0], [1, 0]] },
    { type: 'fire', attacker: { unit_id: 2, at: [1, 0], hp: { lo: 91, hi: 100 }, display_hp: 10 }, defender: { unit_id: 1, at: [0, 0], hp: { lo: left * 10, hi: left * 10 }, display_hp: left } }] });
  /** The tiles the Sub is drawn at over the whole turn, the shots drawn, and whether it's there at the end. */
  const watch = (pid, left, opts = {}) => {
    const el = new Node('svg'); el.root = true;
    const rp = new Replay(el, doc(left), { data: { units: {}, terrain: {}, tmap }, ...opts });
    rp.view = pid && viewOf(pid);
    const at = new Set(), N = 200; let shots = 0;
    const sub = () => rp.board.layers.units.childNodes.find((g) => g.attrs['data-id'] === '2');
    for (let i = 0; i <= N; i++) {
      rp.renderAt((rp.duration * i) / N);
      const g = sub();
      if (g) at.add(Math.round(Number(/translate\(([-\d.]+)/.exec(g.attrs.transform)[1]) / TILE));
      shots += rp.board.layers.fx.all((n) => n.attrs.class === 'fx-shot').length;
    }
    return { at: [...at].sort(), shots, end: !!sub(), rp };
  };
  const all = watch(null, 5);
  assert.deepEqual(all.at, [1, 2, 3, 4, 5], 'no view: the whole way, as before');
  assert.ok(all.shots > 0 && all.end);
  const hit = watch(1, 5), sunk = watch(1, 0), other = watch(3, 5), own = watch(2, 5);
  assert.deepEqual(hit.at, [1], 'the attacked side sees it only beside its ship');
  assert.ok(hit.shots > 0 && hit.end, 'and sees it fire; its ship afloat, it stays in sight');
  assert.deepEqual(sunk.at, [1]);
  assert.ok(sunk.shots > 0 && !sunk.end, 'its ship sunk, the Sub is out of sight again');
  assert.deepEqual([other.at, other.shots, other.end], [[], 0, false], 'a third player sees no Sub and no shot');
  assert.deepEqual(own.at, all.at, 'its own side sees all of it');
  const cam = watch(1, 5, { camera: true, follow: true }).rp, seg = cam.tl.segs.find((g) => g.phase === 'move');
  assert.deepEqual(cam.cameraBox(seg, 0), [0, 0, 6, 1], 'the camera does not point at its start');
  console.log('dived attacker ok');
}
