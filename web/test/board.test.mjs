// node web/test/board.test.mjs: Board.draw is incremental. Units are kept by id (a move only
// changes a transform; a sprite is drawn again only when its unit's kind, owner or facing changes),
// terrain is drawn once per map (a building again only when it changes hands), and the layers stay.
// A small stand-in for the DOM: just what board.js uses.
import assert from 'assert/strict';

class Node {
  constructor(tag) { this.tagName = tag; this.attrs = {}; this.childNodes = []; this.parentNode = null; this.style = {}; this.text = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    c.remove();
    const i = ref ? this.childNodes.indexOf(ref) : this.childNodes.length;
    this.childNodes.splice(i, 0, c); c.parentNode = this;
    return c;
  }
  remove() { if (this.parentNode) { const p = this.parentNode; p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; } }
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
assert.equal(unitG(5).all((n) => n.tagName === 'text')[0].text, '7');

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
