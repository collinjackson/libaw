// Draws a libaw state as one SVG, using the symbols in assets/sprites.svg (inlined into the
// page once). Team colours come from CSS classes .p0 .. .p7 on each unit/building group, by
// the player's place in turn order; neutral buildings get .pn.
import { key, displayHp, hpUnknown, unitsByTile, buildingsByTile, terrainAt, weatherNow } from './logic.js';
import { CanvasLayer, canvasSupported } from './canvas.js';
import { pulseAnimation } from './powanim.js';

export const TILE = 40;

// A unit's HP, in pixels of a 16-pixel tile like the sprites: 6 by 6, with a black edge of one pixel around it, in the tile's bottom-right quarter.
const DIGITS = {
  1: '..##.. .###.. ..##.. ..##.. ..##.. .####.', 2: '.####. ##..## ...##. ..##.. .##... ######', 3: '#####. ....## ..###. ....## ....## #####.',
  4: '...##. ..###. .#.##. ###### ...##. ...##.', 5: '###### ##.... #####. ....## ....## #####.', 6: '.####. ##.... #####. ##..## ##..## .####.',
  7: '###### ....## ...##. ..##.. ..##.. ..##..', 8: '.####. ##..## .####. ##..## ##..## .####.', 9: '.####. ##..## ##..## .##### ....## .####.',
  '?': '.####. ##..## ...##. ..##.. ...... ..##..',
};
const _hpPaths = new Map();
/** [the edge's path, the digit's path] of an HP digit or "?", placed in a tile. */
export function hpPaths(c) {
  if (!_hpPaths.has(c)) {
    const rows = DIGITS[c].split(' '), px = TILE / 16, lit = (x, y) => rows[y]?.[x] === '#';
    const near = (x, y) => [-1, 0, 1].some((i) => [-1, 0, 1].some((j) => lit(x + i, y + j)));
    const path = (on) => { let d = ''; for (let y = -1; y < 7; y++) for (let x = -1; x < 7; x++) { const at = x; while (x < 7 && on(x, y)) x++; if (x > at) d += `M${(at + 9) * px} ${(y + 9) * px}h${(x - at) * px}v${px}h${(at - x) * px}z`; } return d; };
    _hpPaths.set(c, [path(near), path(lit)]);
  }
  return _hpPaths.get(c);
}
const SVGNS = 'http://www.w3.org/2000/svg';

// brightness(.78) saturate(.9): dimmed, but still its army's colour.
const MOVED_MATRIX = (() => {
  const v = 0.9, b = 0.78, r = 0.213, g = 0.715, bl = 0.072;
  const m = [[r + (1 - r) * v, g - g * v, bl - bl * v], [r - r * v, g + (1 - g) * v, bl - bl * v], [r - r * v, g - g * v, bl + (1 - bl) * v]];
  return m.map((row) => [...row.map((x) => +(x * b).toFixed(4)), 0, 0].join(' ')).concat('0 0 0 1 0').join(' ');
})();
function el(name, attrs = {}, parent) {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function use(id, x, y, parent, extra = {}) {
  return el('use', { href: `#${id}`, x: x * TILE, y: y * TILE, width: TILE, height: TILE, ...extra }, parent);
}

/** A unit's status badge, or null: 'capture' (infantry or mech on a building it is
 *  capturing), 'load' (carrying cargo), 'hide' (a dived sub or hidden stealth), 'stun'. */
export const BADGE_LETTER = { capture: 'C', load: 'L', hide: 'H', stun: 'S' };
export function unitStatus(u, b) {
  if (b && b.capture < 20 && b.owner !== u.owner && (u.kind === 'Infantry' || u.kind === 'Mech')) return 'capture';
  if (u.cargo?.length) return 'load';
  if (u.dived) return 'hide';
  if (u.stunned) return 'stun';
  return null;
}

/** Keeps layer's children (map's entries' groups) in the order of ids: removes the ones gone and
 *  adds the new ones where they go, moving no node that is already in its place (a moved
 *  <image> can restart its GIF). Returns ids. */
export function place(layer, map, ids, prev) {
  if (ids.length === prev.length && ids.every((id, i) => id === prev[i])) return prev;
  const keep = new Set(ids);
  for (const [id, e] of map) if (!keep.has(id)) { e.g.remove(); map.delete(id); }
  let at = layer.firstChild;
  for (const id of ids) {
    const g = map.get(id).g;
    if (g === at) at = at.nextSibling;
    else layer.insertBefore(g, at);
  }
  return ids;
}

const mark = (n) => globalThis.performance?.mark?.(`libaw:${n}`);

/** A page recorded frame by frame (web/capture.mjs adds ?capture=1): nothing may move by the clock. */
const isCapture = () => /[?&]capture=1/.test(globalThis.location?.search ?? '') || !!globalThis.document?.body?.classList?.contains('capture');

/** The units' first appearance with art that loads images (AWBW's): each unit shows as soon as
 *  its sprite is in, and every unit drawn with the same sprite fades in together when it arrives
 *  (UNITS_FADE ms, ease-out), its HP bar with it. Only the board's first draw on an SVG element: a
 *  later Board on it (a live game's next turn), a scrub, a step or a redraw never fades. No fade
 *  (still progressive) with reduced motion or on a capture (unless the Board's unitsFade is set). */
export const UNITS_FADE = 120;
const SHOWN = new WeakSet();
const unitsSig = (state) => Object.entries(state.units ?? {}).map(([id, u]) => `${id}:${u.x},${u.y},${u.hp}`).join('|');

/** The headroom each board SVG has had for its map (see Board.draw). */
const HEADROOM = new WeakMap();

/** Pictures of libaw's own structures (Board.structures), by kind: our own art (web/assets). */
const STRUCTURE_ART = { megabase: new URL('../assets/megabase.svg', import.meta.url).href };

/** Sets the board's viewBox to show at least (x, y, w, h), at a scale where a tile is a whole
 *  number of device pixels and the tiles' edges fall on pixel edges. At any other scale each
 *  tile's anti-aliased edges let the background through as hairline seams between rows and
 *  columns. The box is centered and grows by under a tile pixel each way; it is kept again
 *  when the element is resized (and given as is when the element has no size yet). */
const BOXES = new WeakMap();
export function setBox(svg, x, y, w, h) {
  BOXES.set(svg, [x, y, w, h]);
  if (!RESIZES.has(svg) && typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => { const b = BOXES.get(svg); if (b) applyBox(svg, ...b); });
    ro.observe(svg); RESIZES.set(svg, ro);
  }
  applyBox(svg, x, y, w, h);
}
const RESIZES = new WeakMap();
function applyBox(svg, x, y, w, h) {
  const r = svg.getBoundingClientRect?.(), d = globalThis.devicePixelRatio || 1;
  let box = [x, y, w, h];
  if (r && r.width > 0 && r.height > 0 && w > 0 && h > 0) {
    const t = Math.floor(Math.min(r.width / w, r.height / h) * d * TILE);   // device px a tile
    if (t >= 2) {
      const s = t / TILE, W = (r.width * d) / s, H = (r.height * d) / s;
      // Where user x = 0 lands, in device px: (0 - X) * s + left; made whole.
      const left = r.left * d, top = r.top * d;
      const X = -(Math.round((W / 2 - x - w / 2) * s + left) - left) / s;
      const Y = -(Math.round((H / 2 - y - h / 2) * s + top) - top) / s;
      box = [X, Y, W, H];
    }
  }
  const v = box.join(" ");
  if (svg.getAttribute('viewBox') !== v) svg.setAttribute('viewBox', v);
}

/** A megabase door's state over the megabase's picture (see Board.drawStructures): our own
 *  drawing, in 4-unit pixels like the megabase. The lintel light and the corner badge stay in
 *  view with a unit standing in the doorway. */
const DOOR = { steel: '#5b5468', dark: '#2f2a3a', black: '#0b0910', edge: '#16111c', warn: '#ffcc33', red: '#ff3d3d', go: '#58e06a', floor: '#3b3547', ember: '#ff8a3d' };
export function drawDoor(d, parent) {
  const g = el('g', { class: `door ${d.state}`, 'data-door': `${d.x},${d.y}`, 'shape-rendering': 'crispEdges' }, parent);
  const X = d.x * TILE, Y = d.y * TILE;
  const r = (x, y, w, h, fill) => el('rect', { x: X + x, y: Y + y, width: w, height: h, fill }, g);
  r(4, 4, 32, 36, DOOR.edge);
  if (d.state === 'sealed') {
    // A shut steel shutter behind two hazard bars and a lock; the light over it is red.
    r(8, 8, 24, 32, DOOR.steel);
    for (const y of [12, 20, 28, 36]) r(8, y, 24, 2, DOOR.dark);
    for (const y of [14, 28]) {
      r(4, y, 32, 6, DOOR.edge);
      for (let x = 4; x < 36; x += 8) r(x, y + 1, 4, 4, DOOR.warn);
    }
    r(16, 19, 8, 10, DOOR.warn); r(18, 16, 4, 4, DOOR.warn); r(19, 17, 2, 2, DOOR.steel); r(19, 22, 2, 4, DOOR.edge);
    r(12, 4, 16, 4, DOOR.red);
    // Damage: cracks spreading from the lock as its hit points fall.
    const lost = d.max ? 1 - d.hp / d.max : 0;
    const cracks = [[10, 9, 2, 6], [12, 13, 2, 2], [26, 30, 2, 8], [24, 34, 2, 2], [22, 9, 4, 2], [26, 10, 2, 5], [9, 32, 5, 2], [12, 34, 2, 4]];
    for (const c of cracks.slice(0, Math.ceil(lost * cracks.length))) r(...c, DOOR.black);
  } else {
    // Open: a dark doorway with a lit floor. Opened by its owner the shutter is rolled up under a
    // green light; broken in, what is left of the shutter hangs torn over rubble, the light dead.
    r(8, 8, 24, 32, DOOR.black);
    r(8, 34, 24, 6, DOOR.floor);
    if (d.state === 'broken') {
      for (const [x, h] of [[8, 10], [12, 6], [16, 12], [20, 4], [24, 8], [28, 12]]) r(x, 8, 4, h, DOOR.steel);
      for (const [x, y] of [[8, 36], [14, 34], [26, 36], [30, 32]]) r(x, y, 4, 4, DOOR.steel);
      r(12, 16, 2, 2, DOOR.ember); r(26, 22, 2, 2, DOOR.ember);
      r(12, 4, 16, 4, DOOR.dark);
    } else {
      r(8, 8, 24, 4, DOOR.steel); r(8, 12, 24, 2, DOOR.dark);
      r(12, 4, 16, 4, DOOR.go);
      for (const [x, y, w] of [[18, 24, 4], [16, 26, 8], [14, 28, 12]]) r(x, y, w, 2, DOOR.go);   // an arrow in
    }
  }
  // The corner badge: a sealed door's hit points once it has been hit (as a unit's, out of 10).
  if (d.state === 'sealed' && d.max && d.hp < d.max) {
    el('rect', { x: X + 1, y: Y + 1, width: 16, height: 12, rx: 3, class: 'capbg' }, g);
    el('text', { x: X + 9, y: Y + 10.5, class: 'cap' }, g).textContent = Math.max(1, Math.ceil(d.hp / 10));
  }
  return g;
}
/** The outline of a set of squares (dashed red, with a label over its top edge). */
export function drawZone(zone, parent) {
  const g = el('g', { class: 'zone' }, parent);
  const has = new Set(zone.tiles.map(([x, y]) => key(x, y)));
  let path = '';
  for (const [x, y] of zone.tiles) {
    const [l, t, rr, b] = [x * TILE, y * TILE, (x + 1) * TILE, (y + 1) * TILE];
    if (!has.has(key(x, y - 1))) path += `M${l} ${t}H${rr}`;
    if (!has.has(key(x, y + 1))) path += `M${l} ${b}H${rr}`;
    if (!has.has(key(x - 1, y))) path += `M${l} ${t}V${b}`;
    if (!has.has(key(x + 1, y))) path += `M${rr} ${t}V${b}`;
  }
  el('path', { d: path, fill: 'none', stroke: '#16111c', 'stroke-width': 4, 'stroke-linecap': 'square', opacity: 0.55 }, g);
  el('path', { d: path, fill: 'none', stroke: '#ff5a4a', 'stroke-width': 2, 'stroke-dasharray': '6 5', 'stroke-linecap': 'butt' }, g);
  return g;
}

export class Board {
  /** art: optional art set (web/js/art.js), {unit(u, parent, box), tile(id, entry, owner, parent,
   *  box)}, each -> true when it drew; without one, or when it declines, libaw's own art is used. */
  /** opts: capCounts: a building's capture points left drawn on it (otherwise the capturing unit's
   *  C badge marks it, as AWBW does). art (an art set), hpBars: a damaged unit's HP as ten segments above it (a recording
   *  nobody can hover; easier to read than the corner number) instead of the number. */
  /** even: the same margin below the bottom row as the headroom above the top one, so the board
   *  sits centred in a frame instead of low. */
  /** weatherBadge: the weather, when not clear, in the board's top-right corner ("Snow · Olaf"
   *  for a power's). Default: on, except on a capture (?capture=1: a reel has its own captions)
   *  unless the svg has a data-weather-badge attribute. weatherMotion: libaw's own art animates its
   *  rain and snow (true, false, or null: unless the viewer prefers reduced motion or the page is
   *  a capture, whose frames follow renderAt(t), not the clock). */
  /** render: 'canvas' draws the terrain and the fog each on one <canvas> (web/js/canvas.js)
   *  instead of an element or more per tile; 'svg' (the default), or a browser without canvas,
   *  draws them as SVG. Units, HP bars, marks, the cursor and effects are SVG either way. */
  constructor(svg, terrainMap, { art = null, hpBars = false, capCounts = true, even = false, weatherBadge = null, weatherMotion = null, render = 'svg' } = {}) {
    this.svg = svg;
    this.canvas = render === 'canvas' && canvasSupported();
    this.weatherBadge = weatherBadge ?? (!isCapture() || !!svg.hasAttribute?.('data-weather-badge'));
    this.weatherMotion = weatherMotion;
    this.headroom = HEADROOM.get(svg)?.h ?? 0;   // until the first draw: the size this element already has
    this.even = even;
    this.hpBars = hpBars;
    this.capCounts = capCounts;
    this.tmap = terrainMap;
    this.art = art;
    this.onTile = () => {};
    this.onHover = () => {};
    this.abort = new AbortController();
    const signal = this.abort.signal;
    svg.addEventListener('click', (e) => { const t = this.tileOf(e); if (t) this.onTile(t[0], t[1], e); }, { signal });
    svg.addEventListener('mousemove', (e) => {
      const t = this.tileOf(e);
      const k = t && key(t[0], t[1]);
      if (k !== this.hoverKey) { this.hoverKey = k; this.hoverTile = t; this.onHover(t); this.drawCursor(t); }
    }, { signal });
    svg.addEventListener('mouseleave', () => { this.hoverKey = null; this.hoverTile = null; this.onHover(null); this.drawCursor(null); }, { signal });
  }

  /** Stop listening on the svg (before another Board takes it over). */
  destroy() { this.abort.abort(); this.tlayer?.destroy(); this.flayer?.destroy(); }

  /** Switch between 'svg' and 'canvas' in place: the next draw builds the layers again from the
   *  state it's given (a page redraws its current moment). True when the mode changed. */
  setRender(render) {
    const c = render === 'canvas' && canvasSupported();
    if (c === this.canvas) return false;
    this.canvas = c;
    return true;
  }

  tileOf(e) {
    if (!this.state) return null;
    // Through the SVG's own transform, so a board letterboxed to fit the window (CSS max-height
    // with the viewBox's aspect kept) still maps clicks to the right tile.
    const m = this.svg.getScreenCTM();
    if (!m) return null;
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const x = Math.floor(q.x / TILE), y = Math.floor(q.y / TILE);
    return x >= 0 && y >= 0 && x < this.state.width && y < this.state.height ? [x, y] : null;
  }

  /** The colour class of owner's units and buildings: .pn (neutral), Board.teams' (an army override
   *  with libaw's art: {playerId: 'c-bm'}, style.css .c-*), else .p0 .. .p7 by place in turn order. */
  teamClass(owner, order = this.order ?? []) {
    return owner == null ? 'pn' : this.teams?.[owner] ?? `p${Math.max(0, order.indexOf(owner)) % 8}`;
  }

  /** order: player ids in turn order (colour index). marks: {move: Set, attack: Set, pick: Set}.
   *  Incremental: the board's layers stay between draws and only what changed is touched. The
   *  terrain is drawn once per map (a building redrawn when its owner, capture or tile changes);
   *  units are kept by id, moved by their transform, and a sprite is only drawn again when the
   *  unit's kind, owner or facing changes, so an animated GIF keeps playing across moves. */
  draw(state, { order = [], visible = null, marks = {}, selected = null, mirrorOdd = true } = {}) {
    this.state = state;
    this.order = order;
    const s = this.svg;
    // Headroom above the top row, for sprites that stand taller than their tile and HP bars.
    // Kept for the map: never smaller than any state of it has needed, so a damaged unit stepping
    // on or off the top row (or a capture changing a building's height) can't resize the board.
    // Kept on the SVG element, which outlives this Board: a page that swaps in a new storyboard
    // (a new Replay and Board on the same element, every turn of a live game) keeps the size.
    const mapKey = `${state.width}x${state.height}`, kept = HEADROOM.get(s);
    this.headroom = Math.max(kept?.map === mapKey ? kept.h : 0, this.headroomFor(state));
    HEADROOM.set(s, { map: mapKey, h: this.headroom });
    const head = this.headroom;
    const foot = this.even ? head : 0;
    // Board.view ({x, y, w, h} in tiles): the camera on part of the map (a campaign's area in play);
    // the rest is veiled. Board.zoomView animates it.
    const V = this.view ?? { x: 0, y: 0, w: state.width, h: state.height };
    this._foot = foot;
    if (!this._zooming) {
      // Board.zoom (setZoom): a closer look at part of this box; gone when the box itself changes.
      const full = [V.x * TILE, (V.y - head) * TILE, V.w * TILE, (V.h + head + foot) * TILE];
      if (this.zoom && this._zoomOf !== full.join(' ')) this.zoom = null;
      this._full = full;
      setBox(s, ...(this.zoom ?? full));
      s.style.aspectRatio = `${V.w} / ${V.h + head + foot}`;
    }
    const cls = (owner) => this.teamClass(owner, order);
    // Anything that changes every tile's drawing starts the board afresh.
    const look = [mapKey, this.tmap, this.art, this.hpBars, this.capCounts, order.join(','), this.canvas, JSON.stringify(this.teams ?? null)];
    let L = this.layers;
    // Weather: the art learns it first. A change redraws the terrain (AWBW's rain and snow tiles,
    // libaw's snow), never the units.
    const wx = state.weather || 'C';
    let wxRedraw = false;
    if (wx !== this._wx) { wxRedraw = this._wx !== undefined; this._wx = wx; if (this.art?.setWeather) this.art.setWeather(wx); }
    if (!L || L.defs.parentNode !== s || look.some((v, i) => v !== this._look[i])) {
      this._look = look;
      L = this.build(state, cls);
    } else if (wxRedraw && (!this.art || this.art.drawsWeather)) this.drawTerrain(state, cls);
    else if (state.terrain !== this._tref || state.buildings !== this._bref) this.updateTerrain(state, cls);
    this.drawWeather(state);
    // Fog: shade what this player can't see.
    if (visible !== this._vis || visible?.size !== this._visN) {
      this._vis = visible; this._visN = visible?.size;
      L.fogsrc.replaceChildren();
      this.flayer?.dirty();
      if (visible)
        for (let y = 0; y < state.height; y++)
          for (let x = 0; x < state.width; x++) if (!visible.has(key(x, y))) use(this.fogStyle === 'cloud' ? 'o-cloud' : 'o-fog', x, y, L.fogsrc);
      // A cloud (fogStyle 'cloud'): soft-edged grey over what's out of sight, units drawn on top.
      if (this.fogStyle === 'cloud') L.fog.setAttribute('filter', 'url(#libaw-cloud)');
      else L.fog.removeAttribute('filter');
    }
    // Highlights (redrawn when a different set is passed; the caller's arrows are cleared).
    const mk = Object.entries(marks).map(([k, v]) => [k, v, v?.size]);
    const was = this._marks ?? [];
    if (mk.length !== was.length || mk.some(([k, v, n], i) => k !== was[i][0] || v !== was[i][1] || n !== was[i][2])) {
      this._marks = mk;
      L.markTiles.replaceChildren();
      for (const [kind, set] of mk)
        for (const k of set ?? []) {
          const [x, y] = k.split(',').map(Number);
          el('rect', { x: x * TILE + 1, y: y * TILE + 1, width: TILE - 2, height: TILE - 2, rx: 6, class: `mark ${kind}` }, L.markTiles);
        }
    }
    if (L.arrows.firstChild) L.arrows.replaceChildren();
    if (L.under.firstChild) L.under.replaceChildren();
    this.arriving(state);
    this.drawStructures();
    this.drawVeil(state);
    this.drawUnits(state, { order, selected, mirrorOdd, cls });
    if (this._arrive) { this._arrive.open = false; if (!this._arrive.groups.size) this.arrived(); }
    this.art?.retime?.();
    this._cls = cls;
    if (this.canvas) {
      const box = [0, -head * TILE, state.width * TILE, (state.height + head) * TILE];
      this.tlayer.place(...box); this.flayer.place(...box);
      this.tlayer.flush(); this.flayer.flush();
    }
  }

  /** The units' first appearance (see UNITS_FADE), from Board.draw: the SVG's first draw opens
   *  it (drawUnits then groups each unit by the sprite it waits for); a draw of another moment
   *  while sprites are still on their way ends it, and they show as they arrive, unfaded. */
  arriving(state) {
    const a = this._arrive;
    if (a) { if (a.groups.size && unitsSig(state) !== a.sig) this.arrived(); return; }
    if (SHOWN.has(this.svg)) return;
    SHOWN.add(this.svg);
    if (!this.art?.whenLoaded) { mark('units'); return; }
    // unitsFade: true for a page with capture=1 that isn't being recorded (a host's embed without
    // controls); false never fades. Reduced motion never does.
    const fade = !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches && (this.unitsFade ?? !isCapture());
    this._arrive = { open: true, fade, sig: unitsSig(state), groups: new Map(), ids: new Map() };
  }

  /** In drawUnits, while the first draw is open: unit e (u) waits for its sprite, if not in yet. */
  waitSprite(u, e) {
    const a = this._arrive, p = this.art.whenLoaded(u);
    if (!p) return;
    let grp = a.groups.get(p);
    if (!grp) {
      a.groups.set(p, (grp = new Set()));
      p.then(() => {
        if (this._arrive !== a || !a.groups.delete(p)) return;
        for (const id of grp) {
          a.ids.delete(id);
          for (const g of [this._units.get(id)?.g, this._bars.get(id)?.g]) {
            if (!g || !a.fade) continue;
            g.style.removeProperty('opacity');
            if (g.isConnected) g.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: UNITS_FADE, easing: 'ease-out' });
          }
        }
        if (!a.groups.size) this.arrived();
      });
    }
    grp.add(u.id); a.ids.set(u.id, grp);
    if (a.fade) e.g.style.opacity = '0';
  }

  /** The first appearance is over: whatever still waits shows now (its sprite pops in on arrival). */
  arrived() {
    const a = this._arrive;
    if (!a) return;
    this._arrive = null;
    if (a.fade) for (const id of a.ids.keys()) for (const g of [this._units.get(id)?.g, this._bars.get(id)?.g]) g?.style.removeProperty('opacity');
    mark('units');
  }

  /** The tile at x, y drawn alone into parent, as the board draws it (a tooltip's icon). */
  drawTileAlone(state, x, y, parent) {
    const id = terrainAt(state, x, y), b = buildingsByTile(state).get(key(x, y));
    // With the board's weather on it (snow and rain recolor the terrain layer with a filter).
    const f = this.layers?.terrain?.getAttribute('filter');
    const g = el('g', f ? { filter: f } : {}, parent);
    this.drawTile(state, x, y, id, b, g, this._cls ?? (() => 'pn'));
  }

  /** The layers, from the bottom: terrain, `under` (a caller's drawing over the terrain, below
   *  everything else), fog, marks (tiles, then a caller's arrows), units, HP bars, the cursor, and
   *  two for a caller's effects (fx, then pops over them). The caller's layers are its own to clear. */
  build(state, cls) {
    const s = this.svg;
    this.tlayer?.destroy(); this.flayer?.destroy();
    if (this._arrive) this.arrived();   // new unit elements: none of them waits to fade in
    s.replaceChildren();
    // Units that have acted are dimmed with an SVG filter: Safari (and so every iPhone browser)
    // ignores CSS filter functions such as brightness() on SVG elements.
    const defs = el('defs', {}, s);
    const cdef = el('filter', { id: 'libaw-cloud', x: '-5%', y: '-5%', width: '110%', height: '110%' }, defs);
    el('feGaussianBlur', { stdDeviation: 5 }, cdef);
    const fdef = el('filter', { id: 'libaw-moved', 'color-interpolation-filters': 'sRGB' }, defs);
    el('feColorMatrix', { type: 'matrix', values: MOVED_MATRIX }, fdef);
    // A powered player's units (u.pulse, powanim.js): their dark outlines pulse grey, every unit
    // in step (one filter, one clock). Outlines: AWBW's sprites' are near black, libaw's --ink.
    const k = (127.5 / (this.art ? 40 : 130)).toFixed(3), pa = pulseAnimation();
    const pdef = el('filter', { id: 'libaw-pulse', 'color-interpolation-filters': 'sRGB', x: 0, y: 0, width: '100%', height: '100%' }, defs);
    el('feColorMatrix', { in: 'SourceGraphic', type: 'matrix', values: `0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -${k} -${k} -${k} 0 1`, result: 'dark' }, pdef);
    const ft = el('feComponentTransfer', { in: 'dark', result: 'bin' }, pdef);
    el('feFuncA', { type: 'discrete', tableValues: '0 1' }, ft);
    el('feComposite', { in: 'bin', in2: 'SourceAlpha', operator: 'in', result: 'mask' }, pdef);
    const flood = el('feFlood', { 'flood-color': 'rgb(0,0,0)', result: 'grey' }, pdef);
    el('animate', { attributeName: 'flood-color', values: pa.values, keyTimes: pa.keyTimes, dur: pa.dur, calcMode: 'discrete', repeatCount: 'indefinite' }, flood);
    el('feComposite', { in: 'grey', in2: 'mask', operator: 'in', result: 'outline' }, pdef);
    const fm = el('feMerge', {}, pdef);
    el('feMergeNode', { in: 'SourceGraphic' }, fm); el('feMergeNode', { in: 'outline' }, fm);
    const L = { defs };
    L.terrain = el('g', { class: 'terrain', id: 'board-terrain' }, s);   // (the tooltip's tile icons show parts of it)
    // render=canvas: the terrain is drawn into a group off the page and painted on a canvas here.
    this.tlayer = this.canvas ? new CanvasLayer(L.terrain, s, { pixelated: !!this.art, tile: TILE }) : null;
    L.tsrc = this.tlayer?.src ?? L.terrain;
    L.under = el('g', { class: 'terrain-fx' }, s);
    L.weather = el('g', { class: 'weather', 'pointer-events': 'none' }, s);   // libaw's rain and snow over the terrain
    L.fog = el('g', { class: 'fog' }, s);
    this.flayer = this.canvas ? new CanvasLayer(L.fog, s, { tile: TILE }) : null;
    L.fogsrc = this.flayer?.src ?? L.fog;
    L.marks = el('g', { class: 'marks' }, s);
    L.markTiles = el('g', {}, L.marks);
    L.arrows = el('g', {}, L.marks);
    L.units = el('g', { class: 'units' }, s);   // HP bars stick out above the tile, so they go in a layer over every unit
    L.hp = el('g', { class: 'hpbars' }, s);
    L.cursor = el('g', { class: 'cursor' }, s);
    L.fx = el('g', { class: 'fx' }, s);
    L.pops = el('g', { class: 'fx-pops' }, s);
    L.badge = el('g', { class: 'weather-badge' }, s);
    this.layers = L;
    this._wxSig = null; this._wxDefs = new Map();
    this.cursorLayer = L.cursor;
    this._units = new Map(); this._bars = new Map(); this._ids = []; this._barIds = [];
    this._marks = null; this._vis = undefined; this._visN = undefined;
    this.drawTerrain(state, cls);
    if (this.hoverTile) this.drawCursor(this.hoverTile);   // a redraw keeps the cursor
    return L;
  }

  /** Every tile; a building's (or any tile the state lists a building on) in a group of its own,
   *  so it can be drawn again alone. */
  drawTerrain(state, cls) {
    const L = this.layers, W = state.width;
    L.tsrc.replaceChildren();
    this.tlayer?.dirty();
    this._tref = state.terrain; this._bref = state.buildings;
    this._tids = new Int32Array(W * state.height);
    this._blds = new Map();
    const blds = buildingsByTile(state);
    for (let y = 0; y < state.height; y++) {
      for (let x = 0; x < W; x++) {
        const id = terrainAt(state, x, y), k = key(x, y), b = blds.get(k), d = this.tmap[id] ?? { base: 'plain' };
        this._tids[y * W + x] = id;
        if (d.building || b) {
          const g = el('g', { 'data-k': k }, L.tsrc);
          this._blds.set(k, { g, x, y, sig: this.tileSig(id, d, b) });
          this.drawTile(state, x, y, id, b, g, cls);
        } else this.drawTile(state, x, y, id, b, L.tsrc, cls);
      }
    }
  }

  tileSig(id, d, b) {
    return `${id}|${d.building ? (b?.owner ?? '') : ''}|${this.capCounts && b && b.capture < 20 ? b.capture : ''}`;
  }

  /** A new state of the same map: redraw the buildings that changed hands, capture points or tile
   *  (an emptied silo); any other tile changing redraws the whole terrain (its neighbours join it). */
  updateTerrain(state, cls) {
    this._tref = state.terrain; this._bref = state.buildings;
    const W = state.width;
    for (let y = 0; y < state.height; y++)
      for (let x = 0; x < W; x++) {
        const id = terrainAt(state, x, y);
        if (id !== this._tids[y * W + x]) {
          if (!this._blds.has(key(x, y))) return this.drawTerrain(state, cls);
          this._tids[y * W + x] = id;
        }
      }
    const blds = buildingsByTile(state);
    for (const [k, t] of this._blds) {
      const id = this._tids[t.y * W + t.x], b = blds.get(k), sig = this.tileSig(id, this.tmap[id] ?? {}, b);
      if (sig === t.sig) continue;
      t.sig = sig;
      t.g.replaceChildren();
      // On a canvas: only this tile again, with what stands above it (tall sprites).
      this.tlayer?.dirty({ x: (t.x - 1) * TILE, y: (t.y - 2) * TILE, w: 3 * TILE, h: 3 * TILE });
      this.drawTile(state, t.x, t.y, id, b, t.g, cls);
    }
  }

  /** One tile into parent: the art's, or libaw's own (base, shoal edges, road and river arms, the
   *  building in its owner's colours), with its capture points. */
  drawTile(state, x, y, id, b, parent, cls) {
    // Under a structure (libaw's megabase): plain ground, the structure's picture goes over it.
    if (this.structureAt(x, y)) { id = 1; b = null; }
    const name = (tx, ty) => (this.structureAt(tx, ty) ? { base: 'plain' } : this.tmap[terrainAt(state, tx, ty)] ?? { base: 'plain' });
    const d = name(x, y);
    if (this.art?.tile?.(id, d, d.building ? (b?.owner ?? null) : null, parent, { x: x * TILE, y: y * TILE, size: TILE })) {
      if (this.capCounts && d.building && b && b.capture < 20) {
        const g = el('g', { class: 'bld' }, parent);
        el('rect', { x: x * TILE + TILE - 17, y: y * TILE + 1, width: 16, height: 12, rx: 3, class: 'capbg' }, g);
        el('text', { x: x * TILE + TILE - 9, y: y * TILE + 10.5, class: 'cap' }, g).textContent = b.capture;
      }
      return;
    }
    const isWaterish = (tx, ty) => tx >= 0 && ty >= 0 && tx < state.width && ty < state.height &&
      ['sea', 'reef', 'bridge-h', 'bridge-v'].includes(name(tx, ty).base);
    const joins = (tx, ty, kind) => {
      if (tx < 0 || ty < 0 || tx >= state.width || ty >= state.height) return false;
      const n = name(tx, ty);
      if (n.kind === kind) return true;
      if (kind === 'road' && n.base?.startsWith('bridge')) return true;
      return false;
    };
    use(`t-${d.base ?? 'plain'}`, x, y, parent);
    // Snow lies on land (roads, rivers and buildings are drawn over it).
    if (this._wx === 'S' && ['plain', 'wood', 'mountain'].includes(d.base ?? 'plain')) use('o-snow', x, y, parent);
    if (d.base === 'shoal') {
      for (const [side, dx, dy] of [['n', 0, -1], ['e', 1, 0], ['s', 0, 1], ['w', -1, 0]])
        if (isWaterish(x + dx, y + dy)) use(`t-shoal-${side}`, x, y, parent);
    }
    if (d.kind) {
      use(`t-${d.kind}-c`, x, y, parent);
      // Arms toward neighbours of the same kind (the id's own directions as a fallback).
      for (const [side, dx, dy] of [['n', 0, -1], ['e', 1, 0], ['s', 0, 1], ['w', -1, 0]])
        if (joins(x + dx, y + dy, d.kind) || (d.arms?.includes(side) && !this.anyNeighbourKind(state, x, y, d.kind)))
          use(`t-${d.kind}-${side}`, x, y, parent);
    }
    if (d.building) {
      const g = el('g', { class: `bld ${cls(b?.owner ?? null)}` }, parent);
      use(`t-bld-${d.building}`, x, y, g);
      if (this.capCounts && b && b.capture < 20) {
        el('rect', { x: x * TILE + TILE - 17, y: y * TILE + 1, width: 16, height: 12, rx: 3, class: 'capbg' }, g);
        el('text', { x: x * TILE + TILE - 9, y: y * TILE + 10.5, class: 'cap' }, g).textContent = b.capture;
      }
    }
  }

  /** The structure (libaw's own multi-tile terrain, e.g. the practice map's megabase) covering
   *  tile (x, y), or null. Board.structures: [{kind, x, y, w, h}], set by the page. */
  structureAt(x, y) {
    for (const t of this.structures ?? []) if (x >= t.x && y >= t.y && x < t.x + t.w && y < t.y + t.h) return t;
    return null;
  }

  /** Each structure's picture over its tiles, in libaw's art under either art set (AWBW has none):
   *  our own pixel art, standing a little over its top row. */
  /** Covers the tiles outside Board.view (the page's background over them), over the terrain and
   *  under everything else. */
  drawVeil(state) {
    const L = this.layers;
    if (!L) return;
    const V = this.view, sig = V ? `${state.width}x${state.height}:${V.x},${V.y},${V.w},${V.h}` : '';
    if (L.veil && L.veil.parentNode === this.svg && this._vsig === sig) return;
    this._vsig = sig;
    L.veil?.remove();
    L.veil = null;
    if (!V) return;
    L.veil = el('g', { class: 'veil', 'pointer-events': 'none' });
    (L.structures ?? L.terrain).after(L.veil);
    const W = state.width * TILE, H = state.height * TILE, pad = 40 * TILE;
    const [x0, y0, x1, y1] = [V.x * TILE, V.y * TILE, (V.x + V.w) * TILE, (V.y + V.h) * TILE];
    for (const [x, y, w, h] of [[-pad, -pad, W + 2 * pad, y0 + pad + 1], [-pad, y1 - 1, W + 2 * pad, H - y1 + pad + 1], [-pad, y0, x0 + pad, y1 - y0], [x1, y0, W - x1 + pad, y1 - y0]])
      if (w > 0 && h > 0) el('rect', { x, y, width: w, height: h }, L.veil);
  }

  /** Moves the camera to `to` ({x, y, w, h} in tiles; null: the whole map) over `ms`, the veil
   *  fading as it goes (at once with ms 0). */
  /** The box the board shows unzoomed ([x, y, w, h] in the drawing's units), once drawn. */
  fullBox() { return this._full ? [...this._full] : null; }
  /** A closer look: the part [x, y, w, h] of fullBox() fills the element (a caller's pinch and pan);
   *  null: the whole board again. The element keeps its size; a part outside the box is cut back
   *  into it. Lasts until the board's own box changes (another map, Board.view, zoomView). */
  setZoom(box) {
    const F = this._full;
    if (!F || this._zooming) return;
    if (box && box[2] < F[2] - 0.5) {
      const w = Math.min(F[2], Math.max(1, box[2])), h = w * F[3] / F[2];
      const x = Math.min(F[0] + F[2] - w, Math.max(F[0], box[0])), y = Math.min(F[1] + F[3] - h, Math.max(F[1], box[1]));
      this.zoom = [x, y, w, h]; this._zoomOf = F.join(' ');
    } else this.zoom = null;
    setBox(this.svg, ...(this.zoom ?? F));
  }

  zoomView(to, ms = 1200) {
    this.zoom = null;
    const st = this.state;
    if (!st) { this.view = to; return Promise.resolve(); }
    const all = { x: 0, y: 0, w: st.width, h: st.height };
    const from = this.view ?? all, end = to ?? all;
    const head = this.headroom ?? 0, foot = this._foot ?? 0;
    const apply = (b) => {
      setBox(this.svg, b.x * TILE, (b.y - head) * TILE, b.w * TILE, (b.h + head + foot) * TILE);
      this.svg.style.aspectRatio = `${b.w} / ${b.h + head + foot}`;
    };
    const finish = () => { this._zooming = false; this.view = to; apply(end); if (this.layers?.veil) this.layers.veil.style.opacity = ''; this.drawVeil(st); };
    if (!ms || typeof requestAnimationFrame === 'undefined') { finish(); return Promise.resolve(); }
    this._zooming = true;
    const t0 = performance.now(), ease = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
    return new Promise((done) => {
      const frame = (now) => {
        const k = Math.min(1, (now - t0) / ms), f = ease(k);
        apply({ x: from.x + (end.x - from.x) * f, y: from.y + (end.y - from.y) * f, w: from.w + (end.w - from.w) * f, h: from.h + (end.h - from.h) * f });
        if (this.layers?.veil && !to) this.layers.veil.style.opacity = String(1 - f);
        if (k < 1) requestAnimationFrame(frame); else { finish(); done(); }
      };
      requestAnimationFrame(frame);
    });
  }

  /** Each structure's picture, then what the page says about it now (libaw's own drawings under
   *  either art set): Board.doors, a megabase's doors ([{x, y, state: 'sealed' | 'open' | 'broken',
   *  hp, max, capture}]: a sealed door is a shut, barred shutter with its hit points once damaged;
   *  an open one a lit doorway; a broken one a torn shutter), and Board.zone ({tiles: [[x, y]],
   *  label}): squares outlined as under fire (a mission's roof gun). */
  drawStructures() {
    const L = this.layers;
    if (!L) return;
    const sig = JSON.stringify([this.structures ?? [], this.doors ?? [], this.zone ?? null]);
    if (L.structures && L.structures.parentNode === this.svg && this._ssig === sig) return;
    this._ssig = sig;
    L.structures?.remove();
    L.structures = el('g', { class: 'structures', 'pointer-events': 'none' });
    L.terrain.after(L.structures);
    for (const t of this.structures ?? []) {
      const href = STRUCTURE_ART[t.kind];
      if (!href) continue;
      // The art is 30 x 46 pixels of 4 units: 3 tiles wide, 4 tall, 24 units above the top row.
      el('image', { href, x: t.x * TILE, y: t.y * TILE - 24 * (t.h / 4), width: t.w * TILE, height: t.h * TILE + 24 * (t.h / 4),
        preserveAspectRatio: 'none', style: 'image-rendering: pixelated' }, L.structures);
    }
    for (const d of this.doors ?? []) drawDoor(d, L.structures);
    if (this.zone?.tiles?.length) drawZone(this.zone, L.structures);
  }

  /** The weather's look, redrawn only when it changes: for libaw's own art, a tint over the terrain
   *  (cooler and darker in rain, paler in snow) and falling rain or snow; the badge if asked for. */
  drawWeather(state) {
    const L = this.layers, w = weatherNow(state), own = !this.art;
    const motion = this.weatherMotion ?? !(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches || isCapture());
    const head = this.headroom * TILE, W = state.width * TILE, H = state.height * TILE;
    const sig = [w.code, w.by, own, motion, this.weatherBadge, state.width, state.height, head].join('|');
    if (sig === this._wxSig) return;
    this._wxSig = sig;
    L.weather.replaceChildren();
    L.badge.replaceChildren();
    if (L.terrain.getAttribute('filter')) L.terrain.removeAttribute('filter');
    if (w.code !== 'R' && w.code !== 'S') return;
    if (own) {
      const id = `libaw-wx-${w.code}`;
      let pat = this._wxDefs.get(id);
      if (!pat) {
        // Colour matrices: rain darkens and cools; snow lifts every colour toward a blue-white.
        const values = w.code === 'R'
          ? '.74 .03 .03 0 0  .02 .78 .05 0 0  .03 .06 .86 0 .05  0 0 0 1 0'
          : '.62 .16 .06 0 .17  .06 .72 .06 0 .17  .06 .10 .68 0 .21  0 0 0 1 0';
        el('feColorMatrix', { type: 'matrix', values }, el('filter', { id, 'color-interpolation-filters': 'sRGB' }, L.defs));
        // Falling rain or snow: one tile of streaks or specks, repeated.
        pat = el('pattern', { id: `${id}-fall`, width: 80, height: 80, patternUnits: 'userSpaceOnUse' }, L.defs);
        if (w.code === 'R')
          for (const [x, y] of [[8, 4], [30, 22], [52, 8], [70, 34], [18, 46], [44, 58], [64, 66], [4, 70]])
            el('line', { x1: x, y1: y, x2: x - 3, y2: y + 12, stroke: '#dbe8f7', 'stroke-width': 1.3, 'stroke-linecap': 'round', opacity: 0.55 }, pat);
        else
          for (const [x, y, r] of [[10, 8, 1.8], [34, 20, 1.3], [58, 6, 2], [72, 30, 1.4], [20, 42, 1.6], [46, 52, 2.1], [66, 64, 1.3], [6, 68, 1.5], [40, 76, 1.2]])
            el('circle', { cx: x, cy: y, r, fill: '#ffffff', opacity: 0.8 }, pat);
        this._wxDefs.set(id, pat);
      }
      L.terrain.setAttribute('filter', `url(#${id})`);
      for (const a of [...pat.childNodes]) if (a.tagName === 'animateTransform') a.remove();
      if (motion) el('animateTransform', { attributeName: 'patternTransform', type: 'translate', from: '0 0',
        to: w.code === 'R' ? '-20 80' : '10 80', dur: w.code === 'R' ? '0.7s' : '7s', repeatCount: 'indefinite' }, pat);
      el('rect', { x: 0, y: -head, width: W, height: H + head, fill: `url(#${id}-fall)` }, L.weather);
    }
    if (this.weatherBadge) {
      const co = w.by != null ? state.players?.find((p) => p.id === w.by)?.co : null;
      const label = co ? `${w.name} · ${co}` : w.name;
      const g = el('g', { class: `wx-badge wx-${w.code}` }, L.badge);
      const bw = 16 + label.length * 7.4, bx = W - bw - 6, by = -head + 6;
      el('rect', { x: bx, y: by, width: bw, height: 22, rx: 11, fill: 'rgba(16, 20, 28, .78)', stroke: 'rgba(255, 255, 255, .35)' }, g);
      el('text', { x: bx + bw / 2, y: by + 15.5, fill: '#f4f7fb', 'font-size': 13, 'font-weight': 700, 'font-family': 'system-ui, sans-serif',
        'text-anchor': 'middle' }, g).textContent = label;
      el('title', {}, g).textContent = co ? `${w.name}: ${co}'s power, until their next turn` : `${w.name}: the game's weather`;
    }
  }

  /** Which way u's sprite faces as drawn for its seat ('left' or 'right'): the art's, else libaw's
   *  own sprites (drawn facing right, mirrored for odd seats). */
  facing(u, flip) {
    return this.art?.facing?.(u, flip) ?? (flip ? 'left' : 'right');
  }

  /** The units, kept by id: each a group placed by its transform, holding its sprite (drawn at the
   *  origin) and its corner marks (HP, status badge), each redrawn only when what it shows changes. */
  drawUnits(state, { order, selected, mirrorOdd, cls }) {
    const L = this.layers, blds = buildingsByTile(state);
    const ids = [], barIds = [];
    for (const u of unitsByTile(state).values()) {
      ids.push(u.id);
      let e = this._units.get(u.id);
      if (!e) {
        const g = el('g', { 'data-id': u.id });
        e = { g, spr: el('g', {}, g), deco: el('g', {}, g) };
        this._units.set(u.id, e);
      }
      const c = `unit ${cls(u.owner)}${u.moved ? ' moved' : ''}${u.unseen ? ' unseen' : ''}${u.pulse && !u.moved ? ' pulse' : ''}${selected === u.id ? ' selected' : ''}`;
      if (e.cls !== c) e.g.setAttribute('class', (e.cls = c));
      e.x = u.x * TILE; e.y = u.y * TILE;
      const tr = `translate(${e.x} ${e.y})`;
      if (e.tr !== tr) e.g.setAttribute('transform', (e.tr = tr));
      const flip = mirrorOdd && order.indexOf(u.owner) % 2 === 1;
      // A unit on the move faces the way it goes (u.face: 'left' or 'right', set by the replay for
      // the frame), as AWBW turns its sprite; otherwise it faces its army's way.
      // With AWBW art, u.move picks its movement sprite (up and down too); without, the standing
      // sprite turns to u.face.
      const move = u.move && this.art?.moving ? u.move : null;
      const turn = !move && !!u.face && u.face !== this.facing(u, flip);
      const ssig = `${u.kind}|${u.owner}|${flip}|${turn}|${move}`;
      if (e.ssig !== ssig) {
        e.ssig = ssig;
        e.spr.replaceChildren();
        const sid = `u-${u.kind.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
        const mir = (parent) => el('g', { transform: `translate(${TILE} 0) scale(-1 1)` }, parent);
        const outer = turn ? mir(e.spr) : e.spr;
        const at = flip ? mir(outer) : outer;
        if (!(move && this.art.moving(u, at, { x: 0, y: 0, size: TILE, flip, dir: move }))
            && !this.art?.unit?.(u, at, { x: 0, y: 0, size: TILE, flip })) use(sid, 0, 0, at);
        else if (this._arrive?.open) this.waitSprite(u, e);
      }
      const hp = displayHp(u), unknown = hpUnknown(u);
      // One status badge in the bottom-left corner, as AWBW shows it: capturing, loaded, hidden
      // (a dived sub or hidden stealth), stunned.
      const status = unitStatus(u, blds.get(key(u.x, u.y)));
      const corner = this.hpBars ? '' : unknown ? '?' : hp < 10 ? hp : '';
      const dsig = `${corner}|${status ?? ''}`;
      if (e.dsig !== dsig) {
        e.dsig = dsig;
        e.deco.replaceChildren();
        if (corner !== '') {
          const n = el('g', { class: unknown ? 'hpnum hp-unknown' : 'hpnum', 'data-hp': corner, 'shape-rendering': 'crispEdges' }, e.deco), [edge, ink] = hpPaths(corner);
          el('path', { d: edge, class: 'hpedge', fill: '#000' }, n);
          el('path', { d: ink, class: 'hpink', fill: '#fff' }, n);
        }
        if (status) {
          const box = { x: 0, y: 0, size: TILE };
          if (!this.art?.badge?.(status, e.deco, box)) {
            const bs = Math.round(TILE * 0.42), bx = 1, by = TILE - bs - 1;
            const b = el('g', { class: `ubadge ${status}` }, e.deco);
            // Colours as attributes too, so the badge reads on a page without libaw's style.css
            // (Battle Lab's): style.css's .ubadge rules still win where it's loaded.
            el('rect', { x: bx, y: by, width: bs, height: bs, rx: 2, fill: '#f5a641', stroke: '#1f2430', 'stroke-width': 1.5 }, b);
            el('text', { x: bx + bs / 2, y: by + bs * 0.78, fill: '#1f2430', 'font-size': Math.round(bs * 0.95), 'font-weight': 800,
              'font-family': 'system-ui, sans-serif', 'text-anchor': 'middle' }, b).textContent = BADGE_LETTER[status];
          }
        }
      }
      // HP bars: ten segments across the top of the tile, coloured by how hurt the unit is (an
      // empty bar with a "?" for hidden HP).
      if (this.hpBars && (unknown || hp < 10)) {
        barIds.push(u.id);
        let h = this._bars.get(u.id);
        if (!h) {
          h = { g: el('g', { 'data-id': u.id }) }; this._bars.set(u.id, h);
          if (this._arrive?.fade && this._arrive.ids.has(u.id)) h.g.style.opacity = '0';   // shows with its unit
        }
        const hc = `hp-of ${cls(u.owner)}`;
        if (h.cls !== hc) h.g.setAttribute('class', (h.cls = hc));
        if (h.tr !== tr) h.g.setAttribute('transform', (h.tr = tr));
        const hsig = unknown ? '?' : hp;
        if (h.sig !== hsig) {
          h.sig = hsig;
          h.g.replaceChildren();
          el('rect', { x: 1, y: -4, width: TILE - 2, height: 13, rx: 2, class: 'hpbar' }, h.g);
          if (unknown) el('text', { x: TILE / 2, y: 6, class: 'hp hp-unknown' }, h.g).textContent = '?';
          else {
            const tone = hp >= 7 ? 'hi' : hp >= 4 ? 'mid' : 'lo', sw = (TILE - 4) / 10;
            for (let i = 0; i < 10; i++)
              el('rect', { x: 2 + i * sw + 0.5, y: -2, width: sw - 1, height: 9, class: i < hp ? `hpseg ${tone}` : 'hpseg off' }, h.g);
          }
        }
      }
    }
    this._ids = place(L.units, this._units, ids, this._ids);
    this._barIds = place(L.hp, this._bars, barIds, this._barIds ?? []);
  }

  /** Shift a unit's drawing by (dx, dy) board units for this frame (a gun's recoil); the next draw
   *  puts it back. */
  nudge(id, dx, dy) {
    const e = this._units?.get(id);
    if (!e) return;
    e.g.setAttribute('transform', `translate(${e.x + dx} ${e.y + dy})`);
    e.tr = null;
  }

  /** Let the art learn how tall the top row's sprites are, in each of these states (a capture
   *  can change a building's sprite), so the first frame drawn already has its headroom. */
  measureArt(states) {
    if (!this.art?.measure) return Promise.resolve();
    // Every tile's sprite on every row (the first state's whole board, then each state's buildings,
    // whose owners change), and every unit's: all loaded before the first frame.
    const tiles = [], units = [];
    states.forEach((state, i) => {
      const blds = buildingsByTile(state);
      for (let y = 0; y < state.height; y++) for (let x = 0; x < state.width; x++) {
        const id = terrainAt(state, x, y), d = this.tmap[id] ?? {};
        if (i && !d.building) continue;
        const b = blds.get(key(x, y));
        tiles.push([id, d, d.building ? (b?.owner ?? null) : null, { x: x * TILE, y: y * TILE, size: TILE }]);
      }
      for (const u of unitsByTile(state).values()) units.push(u);
    });
    return this.art.measure(tiles, units);
  }

  /** How far (in tiles) the top row's drawing reaches above the board, rounded up to a whole
   *  tile: a fraction would set every row off the pixel grid, and seams show between rows. */
  headroomFor(state) {
    let up = 0;
    const blds = buildingsByTile(state);
    for (let x = 0; x < state.width; x++) {
      const d = this.tmap[terrainAt(state, x, 0)] ?? {};
      const b = blds.get(key(x, 0));
      up = Math.max(up, this.art?.overhang?.(terrainAt(state, x, 0), d, d.building ? (b?.owner ?? null) : null, { x: x * TILE, y: 0, size: TILE }) ?? 0);
    }
    for (const t of this.structures ?? []) if (t.y === 0) up = Math.max(up, (24 * (t.h / 4)) / TILE);
    // HP bars: always room for one on the top row, whether or not a damaged unit is there now.
    if (this.hpBars) up = Math.max(up, 4 / TILE);
    return Math.ceil(up);
  }

  anyNeighbourKind(state, x, y, kind) {
    return [[0, -1], [1, 0], [0, 1], [-1, 0]].some(([dx, dy]) => {
      const nx = x + dx, ny = y + dy;
      return nx >= 0 && ny >= 0 && nx < state.width && ny < state.height && this.tmap[terrainAt(state, nx, ny)]?.kind === kind;
    });
  }

  drawCursor(t) {
    if (!this.cursorLayer) return;
    this.cursorLayer.replaceChildren();
    if (t) use('o-cursor', t[0], t[1], this.cursorLayer);
  }
}
