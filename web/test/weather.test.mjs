// node web/test/weather.test.mjs: weather on the board. A change of weather (a power, the turn
// passing) redraws the terrain in the new weather's art and leaves every unit's drawing alone:
// AWBW's art swaps to its rain or snow tiles from the terrain sheet, libaw's own lays snow and a
// tint. Storyboard power steps set the weather.
import assert from 'assert/strict';

class Node {
  constructor(tag) { this.tagName = tag; this.attrs = {}; this.childNodes = []; this.parentNode = null; this.style = {}; this.text = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    c.remove();
    const i = ref ? this.childNodes.indexOf(ref) : this.childNodes.length;
    this.childNodes.splice(i, 0, c); c.parentNode = this;
    return c;
  }
  remove() { if (this.parentNode) { const p = this.parentNode; p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; } }
  after(n) { const p = this.parentNode; if (p) { const next = this.nextSibling; p.insertBefore(n, next === n ? n.nextSibling : next); } }
  replaceWith(n) { const p = this.parentNode; if (p) { p.insertBefore(n, this); this.remove(); } }
  replaceChildren(...cs) { for (const c of [...this.childNodes]) c.remove(); for (const c of cs) this.appendChild(c); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) + 1] ?? null : null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n.root === true; }
  set textContent(t) { this.text = String(t); }
  get textContent() { return this.text; }
  addEventListener() {}
  all(pred, out = []) { for (const c of this.childNodes) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
}
globalThis.document = { createElementNS: (ns, tag) => new Node(tag) };

const { Board } = await import('../js/board.js');
const { awbwArt } = await import('../js/art.js');
const { applyStep } = await import('../js/story.js');
const { weatherNow } = await import('../js/logic.js');

// A 3x2 map: plains, a wood at (1,0), a city at (2,0).
const tmap = { 1: { base: 'plain', name: 'Plain' }, 3: { base: 'wood', name: 'Wood' }, 34: { base: 'plain', building: 'city' } };
const state = (weather, extra = {}) => ({
  width: 3, height: 2, terrain: [1, 3, 34, 1, 1, 1], weather,
  buildings: [[2, 0, { terrain: 34, owner: null, capture: 20 }]],
  units: { 5: { id: 5, x: 0, y: 0, hp: { lo: 100, hi: 100 }, moved: false, cargo: [], owner: 1, kind: 'Tank' },
           7: { id: 7, x: 1, y: 1, hp: { lo: 100, hi: 100 }, moved: false, cargo: [], owner: 2, kind: 'Infantry' } },
  players: [{ id: 1, co: 'Olaf', power: 'N' }, { id: 2, co: 'Andy', power: 'N' }], current: 1, ...extra,
});
const order = [1, 2];
const hrefs = (b) => b.layers.terrain.all((n) => n.tagName === 'image').map((n) => n.attrs.href);
const boxes = (b) => b.layers.terrain.all((n) => n.tagName === 'svg').map((n) => n.attrs.viewBox);
const unitNodes = (b) => b.layers.units.all(() => true);

// AWBW art with the sheet's regions in each weather (as AWBW's tilesets.js lists them): rain
// changes the plain, snow the plain, the wood and the city; the clear regions are the GIFs'.
const weathers = {
  clear: { plain: [0, 0, 16, 16], wood: [16, 0, 16, 16], neutralcity: [32, 0, 16, 22] },
  rain: { plain: [0, 40, 16, 16], wood: [16, 0, 16, 16], neutralcity: [32, 0, 16, 22] },
  snow: { plain: [0, 80, 16, 16], wood: [16, 80, 16, 16], neutralcity: [32, 80, 16, 22] },
};
{
  const svg = new Node('svg'); svg.root = true;
  const art = awbwArt({ 1: 'os', 2: 'bm' }, { sheet: { url: 'sheet.png', width: 512, height: 512, weathers } });
  const b = new Board(svg, tmap, { art });
  b.draw(state('C'), { order });
  // Clear: every tile from AWBW's GIFs, no sheet.
  assert.deepEqual(boxes(b), []);
  assert.ok(hrefs(b).some((h) => h.endsWith('/plain.gif')) && hrefs(b).some((h) => h.endsWith('/wood.gif')));
  const units = unitNodes(b), terrainLayer = b.layers.terrain;
  const unitImages = b.layers.units.all((n) => n.tagName === 'image');
  assert.equal(unitImages.length, 2);

  // Snow (Olaf's power): the terrain is the sheet's snow regions; the units are the same nodes.
  b.draw(state('S', { players: [{ id: 1, co: 'Olaf', power: 'Y' }, { id: 2, co: 'Andy', power: 'N' }] }), { order });
  assert.equal(b.layers.terrain, terrainLayer);
  assert.ok(!hrefs(b).some((h) => h.endsWith('.gif')), `no clear GIFs left: ${hrefs(b)}`);
  assert.ok(boxes(b).includes('0 80 16 16') && boxes(b).includes('16 80 16 16') && boxes(b).includes('32 80 16 22'), boxes(b).join());
  assert.deepEqual(unitNodes(b), units, 'units untouched by the weather');
  for (const img of unitImages) assert.ok(img.isConnected);
  // The tall city region stands on its tile, reaching above it.
  const city = b.layers.terrain.all((n) => n.tagName === 'svg' && n.attrs.viewBox === '32 80 16 22')[0];
  assert.ok(Number(city.attrs.height) > 40);

  // Rain: only the plain differs from clear; the wood and the city are their GIFs again.
  b.draw(state('R'), { order });
  assert.ok(boxes(b).includes('0 40 16 16'));
  assert.ok(hrefs(b).some((h) => h.endsWith('/wood.gif')) && hrefs(b).some((h) => h.endsWith('/neutralcity.gif')));
  assert.deepEqual(unitNodes(b), units);

  // The same weather again: nothing redrawn.
  const before = b.layers.terrain.all(() => true);
  b.draw(state('R'), { order });
  assert.deepEqual(b.layers.terrain.all(() => true), before);
  b.draw(state('C'), { order });
  assert.deepEqual(boxes(b), []);
}

// libaw's own art: snow on the land tiles and a tint; rain a tint; clear neither. Units stay.
{
  const svg = new Node('svg'); svg.root = true;
  const b = new Board(svg, tmap, { weatherMotion: false, weatherBadge: true });
  b.draw(state('C'), { order });
  const units = unitNodes(b);
  const snow = () => b.layers.terrain.all((n) => n.tagName === 'use' && n.attrs.href === '#o-snow').length;
  assert.equal(snow(), 0);
  assert.equal(b.layers.terrain.getAttribute('filter'), null);
  assert.equal(b.layers.badge.childNodes.length, 0, 'no badge in clear weather');
  const olaf = state('S', { players: [{ id: 1, co: 'Olaf', power: 'S' }, { id: 2, co: 'Andy', power: 'N' }] });
  b.draw(olaf, { order });
  assert.equal(snow(), 6, 'snow on every land tile');
  assert.equal(b.layers.terrain.getAttribute('filter'), 'url(#libaw-wx-S)');
  assert.equal(b.layers.weather.childNodes.length, 1, 'falling snow');
  assert.equal(b.layers.badge.all((n) => n.tagName === 'text')[0].textContent, 'Snow · Olaf');
  assert.equal(b.layers.badge.all((n) => n.tagName === 'animateTransform').length, 0);
  assert.deepEqual(unitNodes(b), units);
  b.draw(state('R'), { order });
  assert.equal(snow(), 0);
  assert.equal(b.layers.terrain.getAttribute('filter'), 'url(#libaw-wx-R)');
  assert.equal(b.layers.badge.all((n) => n.tagName === 'text')[0].textContent, 'Rain', "the game's own rain: no CO named");
  // Motion off: the rain stands still (a capture draws the same frame at the same t).
  assert.equal(b.layers.defs.all((n) => n.tagName === 'animateTransform').length, 0);
  b.weatherMotion = true;
  b.draw(state('R', { current: 2 }), { order });
  b.draw(state('R'), { order });
  assert.deepEqual(unitNodes(b), units);
}

// Storyboards: a power step sets the weather and the power; weatherNow names whose it is.
{
  const s0 = state('C');
  const s1 = applyStep(s0, { type: 'power', player: 1, co: 'Olaf', name: 'Blizzard', super: false });
  assert.equal(s1.weather, 'S');
  assert.deepEqual(weatherNow(s1), { code: 'S', name: 'Snow', by: 1 });
  const s2 = applyStep({ ...s0, players: [{ id: 1, co: 'Drake', power: 'N' }, { id: 2, co: 'Andy', power: 'N' }] },
    { type: 'power', player: 1, co: 'Drake', name: 'Typhoon', super: true, weather: 'R' });
  assert.equal(s2.weather, 'R');
  assert.equal(weatherNow(s2).by, 1);
  // Drake's CO power sets no weather.
  assert.equal(applyStep(s0, { type: 'power', player: 1, co: 'Drake', name: 'Tsunami', super: false }).weather, 'C');
  assert.deepEqual(weatherNow(state('S')), { code: 'S', name: 'Snow', by: null });
}
console.log('weather: ok');
