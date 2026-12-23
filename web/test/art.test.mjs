// node web/test/art.test.mjs: AWBW image names for tiles, and which way units face.
import assert from 'assert/strict';
import { awbwTileName, awbwFacing, awbwArt, awbwWaterName } from '../js/art.js';

assert.equal(awbwTileName(1, { name: 'Plain' }), 'plain');
assert.equal(awbwTileName(18, { name: 'ESRoad', kind: 'road' }), 'esroad');
assert.equal(awbwTileName(113, { name: 'Pipe Seam' }), 'hpipeseam');   // AWBW has no pipeseam.gif
assert.equal(awbwTileName(114, { name: 'Pipe Seam' }), 'vpipeseam');
assert.equal(awbwTileName(112, { name: 'Missile Silo Empty' }), 'missilesiloempty');
assert.equal(awbwTileName(30, { name: 'Shoal' }), 'hshoaln');
assert.equal(awbwTileName(195, { name: 'Teleport Tile' }), 'teleporter');   // AWBW has no teleporttile.gif
// A known-missing image goes straight to libaw's art (no document needed: nothing is drawn).
{
  const art = awbwArt({ 1: 'os' }, { missing: new Set(['teleporter', 'osmegatank']) });
  assert.equal(art.tile(195, { name: 'Teleport Tile' }, null, null, { x: 0, y: 0, size: 16 }), false);
  assert.equal(art.unit({ owner: 1, kind: 'Mega Tank' }, null, { x: 0, y: 0, size: 16 }), false);
}
assert.equal(awbwTileName(34, { name: 'Neutral City', building: 'city' }, null), 'neutralcity');
// A captured tower takes its new owner's colours, whatever the tile id says.
assert.equal(awbwTileName(133, { name: 'Neutral Com Tower', building: 'com-tower' }, 'bh'), 'blackholecomtower');
assert.equal(awbwTileName(42, { name: 'Orange Star HQ', building: 'hq' }, 'os'), 'orangestarhq');
assert.equal(awbwTileName(34, { building: 'city' }, 'zz'), null);
// Orange Star faces right and Blue Moon left, as on AWBW's own board.
assert.equal(awbwFacing('os'), 'right');
assert.equal(awbwFacing('bm'), 'left');
const art = awbwArt({ 1: 'ge', 2: 'yc' });
assert.equal(art.facing({ owner: 1 }), 'right');
assert.equal(art.facing({ owner: 2 }), 'left');
assert.equal(art.facing({ owner: 3 }), null);
// Drawn for a mirrored seat: AWBW's way still (the art undoes the mirror); with sides, mirrored.
assert.equal(art.facing({ owner: 2 }, true), 'left');
assert.equal(awbwArt({ 1: 'ge', 2: 'yc' }, { sides: true }).facing({ owner: 2 }, true), 'left');
assert.equal(awbwArt({ 1: 'ge', 2: 'yc' }, { sides: true }).facing({ owner: 1 }, false), 'right');
console.log('art ok');

// Joined seas and shoals, AWBW's names. A map:  P = plain (1), S = sea (28), H = shoal (29).
{
  const grid = ['PPPP', 'PHHP', 'SSSS', 'SSSS'];
  const ids = { P: 1, S: 28, H: 29 };
  const idAt = (x, y) => (grid[y]?.[x] ? ids[grid[y][x]] : undefined);
  assert.equal(awbwWaterName(idAt, 0, 0), null);
  assert.equal(awbwWaterName(idAt, 1, 3), 'sea0');        // open sea all round (the edge is water)
  // Shoal at (1,1): up land 2, left land 2, right shoal 1, down sea 0 -> 2 + 2*3 + 1*9 + 0 = 17.
  assert.equal(awbwWaterName(idAt, 1, 1), 'shoal17');
  // Sea at (0,2): left is off the map (water), up is plain (bit 1), up-right is shoal (water).
  assert.equal(awbwWaterName(idAt, 0, 2), 'sea2');
  // Sea at (3,2): up plain (bit 1), up-left shoal (water), up-right off map; corners cleared by sides.
  assert.equal(awbwWaterName(idAt, 3, 2), 'sea2');
}
// River mouths (AWBW's waterfalls): a river running into a sea tile whose 2x3 block is otherwise
// water. R = a vertical river (5), r = a horizontal one (4), P = plain, S = sea.
{
  const at = (grid) => (x, y) => (grid[y]?.[x] ? { P: 1, S: 28, H: 29, R: 5, r: 4 }[grid[y][x]] : undefined);
  const open = at(['PRP', 'SSS', 'SSS']);      // the corners beside the river may be land
  assert.equal(awbwWaterName(open, 1, 1, { mouths: true }), 'seariver-s');
  assert.equal(awbwWaterName(open, 1, 1), 'sea5');           // without mouths: the joined sea as before
  assert.equal(awbwWaterName(at(['PRP', 'SSS', 'SSP']), 1, 1, { mouths: true }), 'sea21');  // land at a far corner: the coast, no waterfall
  assert.equal(awbwWaterName(at(['PRP', 'PSS', 'SSS']), 1, 1, { mouths: true }).startsWith('sea'), true);
  assert.notEqual(awbwWaterName(at(['PRP', 'PSS', 'SSS']), 1, 1, { mouths: true }), 'seariver-s');  // land beside it
  assert.equal(awbwWaterName(at(['PrP', 'SSS', 'SSS']), 1, 1, { mouths: true }).startsWith('seariver'), false);   // a river running past: not into it
  assert.equal(awbwWaterName(at(['R', 'S']), 0, 1, { mouths: true }), 'seariver-s');          // off the map counts as water
  assert.equal(awbwWaterName(at(['SSS', 'SSr']), 1, 1, { mouths: true }), 'seariver-w');      // from the east, running west
}
// A name in the sheet's table is drawn as that region of the sheet: an inner <svg> whose viewBox
// is the tile's rectangle, holding the whole sheet image (no CORS needed; nothing is read back).
{
  const made = [];
  const node = (tag) => { const n = { tag, attrs: {}, kids: [], style: {}, setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(c) { this.kids.push(c); }, addEventListener() {}, replaceWith() {} }; made.push(n); return n; };
  globalThis.document = { createElementNS: (_, tag) => node(tag) };
  const sheet = { url: 'https://example.test/sheet.png', width: 64, height: 48, tiles: { sea0: [32, 16, 16, 16] } };
  const art = awbwArt({}, { sheet, nameAt: () => 'sea0' });
  const parent = node('g');
  assert.equal(art.tile(28, { name: 'Sea' }, null, parent, { x: 32, y: 48, size: 16 }), true);
  const [box] = parent.kids;
  assert.equal(box.tag, 'svg');
  // Exactly the tile (the board puts tiles on whole device pixels, so no overlap is needed).
  assert.deepEqual([box.attrs.x, box.attrs.y, box.attrs.width, box.attrs.viewBox], ['32', '48', '16', '32 16 16 16']);
  assert.deepEqual([box.kids[0].tag, box.kids[0].attrs.href, box.kids[0].attrs.width], ['image', sheet.url, '64']);
  delete globalThis.document;
}
console.log('art sheet ok');
// Unit status badges: capturing beats loaded beats hidden beats stunned; AWBW's icons for each.
{
  const { unitStatus } = await import('../js/board.js');
  const inf = { kind: 'Infantry', owner: 1 };
  assert.equal(unitStatus(inf, { capture: 12, owner: 2 }), 'capture');
  assert.equal(unitStatus(inf, { capture: 12, owner: null }), 'capture');
  assert.equal(unitStatus(inf, { capture: 20, owner: 2 }), null);           // not started
  assert.equal(unitStatus(inf, { capture: 12, owner: 1 }), null);           // its own building
  assert.equal(unitStatus({ kind: 'Tank', owner: 1 }, { capture: 12, owner: 2 }), null);
  assert.equal(unitStatus({ kind: 'APC', owner: 1, cargo: [7] }, null), 'load');
  assert.equal(unitStatus({ kind: 'Sub', owner: 1, dived: true }, null), 'hide');
  assert.equal(unitStatus({ kind: 'Tank', owner: 1, stunned: true }, null), 'stun');
  const made = [];
  globalThis.document = { createElementNS: (_, tag) => { const n = { tag, attrs: {}, style: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, addEventListener() {} }; made.push(n); return n; } };
  const kids = [];
  assert.equal(awbwArt({}).badge('load', { appendChild: (c) => kids.push(c) }, { x: 40, y: 80, size: 40 }), true);
  assert.deepEqual([kids[0].attrs.href, kids[0].attrs.x, kids[0].attrs.y, kids[0].attrs.width],
    ['https://awbw.amarriner.com/terrain/aw1/load.gif', '40', '100', '20']);
  // A hidden unit gets libaw's own "H" (the board's letter badge), not AWBW's dive icon.
  assert.equal(awbwArt({}).badge('hide', { appendChild: (c) => kids.push(c) }, { x: 40, y: 80, size: 40 }), false);
  delete globalThis.document;
}
console.log('art badges ok');
// Overhang: a sprite taller than wide stands above its tile, once measured; sheet tiles never do.
{
  const loaded = [];
  globalThis.Image = class { set src(u) { loaded.push(u); this.naturalWidth = 16; this.naturalHeight = u.includes('hq') ? 31 : 16; queueMicrotask(() => this.onload()); } };
  const art = awbwArt({ 1: 'os' });
  const hq = [42, { building: 'hq' }, 1, { x: 0, y: 0, size: 40 }];
  // Before loading, the height AWBW declares (so the first frame already has its headroom).
  assert.equal(art.overhang(...hq), 15 / 16);
  assert.equal(art.overhang(2, { name: 'Mountain' }, null, { x: 0, y: 0, size: 40 }), 5 / 16);
  assert.equal(art.overhang(1, { name: 'Plain' }, null, { x: 40, y: 0, size: 40 }), 0);
  const u = { kind: 'Tank', owner: 1 }, wait = art.whenLoaded(u);
  assert.ok(wait instanceof Promise);
  assert.equal(art.whenLoaded(u), wait);                   // one load per sprite
  await art.measure([hq, [1, { name: 'Plain' }, null, { x: 40, y: 0, size: 40 }]], [u]);
  assert.equal(art.whenLoaded(u), null);                   // in now
  assert.equal(art.overhang(...hq), 15 / 16);
  assert.equal(art.overhang(1, { name: 'Plain' }, null, { x: 40, y: 0, size: 40 }), 0);
  assert.equal(new Set(loaded).size, loaded.length);       // nothing asked for twice
  // A sprite known not to load is drawn with libaw's art: no overhang.
  assert.equal(awbwArt({ 1: 'os' }, { missing: new Set(['orangestarhq']) }).overhang(...hq), 0);
  delete globalThis.Image;
}
console.log('art overhang ok');

// Army overrides (?armies=): by seat, by player id or seat number, unknown codes dropped.
{
  const { parseArmies, armiesFor, withArmies, armiesParam } = await import('../js/art.js');
  const players = [{ id: 701 }, { id: 702 }, { id: 703 }];
  assert.deepEqual(parseArmies('bm,OS'), [[0, 'bm'], [1, 'os']]);
  assert.deepEqual(parseArmies(',os'), [[1, 'os']]);
  assert.deepEqual(parseArmies('zz,'), []);
  assert.deepEqual(parseArmies(''), []);
  assert.deepEqual(armiesFor(players, parseArmies('bm,,ge')), { 701: 'bm', 703: 'ge' });
  assert.deepEqual(armiesFor(players, parseArmies('702:bh')), { 702: 'bh' });
  assert.deepEqual(armiesFor(players, parseArmies('1:ge,3:yc')), { 701: 'ge', 703: 'yc' });   // seat numbers
  assert.deepEqual(armiesFor(players, parseArmies('9:ge,bm,bm,bm,bm')), { 702: 'bm', 703: 'bm' });   // no seat 9, no 4th seat
  const sb = { countries: { 701: 'os', 702: 'os' }, start: { players } };
  assert.deepEqual(withArmies(sb, { 702: 'bm' }).countries, { 701: 'os', 702: 'bm' });
  assert.equal(sb.countries[702], 'os');   // not changed in place
  assert.equal(withArmies(sb, {}), sb);
  assert.equal(armiesParam(players, { 702: 'bm' }), ',bm');
  assert.equal(armiesParam(players, { 701: 'os', 703: 'ge' }), 'os,,ge');
  assert.equal(armiesParam(players, {}), '');
  // A round trip: the menu's param gives back the same override.
  assert.deepEqual(armiesFor(players, parseArmies(armiesParam(players, { 703: 'pc' }))), { 703: 'pc' });
}
