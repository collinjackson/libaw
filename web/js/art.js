// Art sets for the board. The default (no art set) is libaw's own placeholder art in
// assets/sprites.svg. `awbwArt` draws units and terrain with Advance Wars By Web's sprites, loaded
// from AWBW's own site at view time: libaw ships no AWBW art, only where to find it. A sprite that
// fails to load falls back to libaw's.
const SVGNS = 'http://www.w3.org/2000/svg';
// AWBW's animated set (units march, owned buildings flash); same names and sizes as the still
// aw2/ set, which has every one of them too (checked 2026-11-24).
export const AWBW_BASE = 'https://awbw.amarriner.com/terrain/ani/';
export const AWBW_STILL_BASE = 'https://awbw.amarriner.com/terrain/aw2/';
const AWBW_SITE = 'https://awbw.amarriner.com/';
// How far (in board units, a tile being 40) terrain overlaps its neighbours, to hide seams.
const BLEED = 0;   // was 0.4: the board now puts tiles on whole device pixels (board.js setBox), so none is needed
/** AWBW's corner icons for a unit's status (C, L, hidden, stunned), under terrain/. */
// A hidden unit (a dived Sub, a hidden Stealth) gets libaw's own "H" badge, not AWBW's 8-pixel
// dive icon: at half a tile it read as nothing, and a spectator of a bot game should see at a
// glance which units are hidden (2026-11-29, Collin: "visible but marked with a H").
export const AWBW_BADGES = { capture: 'aw1/capture', load: 'aw1/load', stun: 'stun' };

export const spriteId = (kind) => `u-${kind.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

/** AWBW's file name for a unit kind: lower case, spaces dropped ("Md.Tank" -> "md.tank",
 *  "Mega Tank" -> "megatank", "Anti-Air" -> "anti-air"). */
export const awbwUnitName = (kind) => kind.toLowerCase().replace(/\s+/g, '');

/** AWBW's country names by code, as its building images spell them ("os" -> "orangestar"). */
export const AWBW_COUNTRIES = {
  os: 'orangestar', bm: 'bluemoon', ge: 'greenearth', yc: 'yellowcomet', bh: 'blackhole', rf: 'redfire',
  gs: 'greysky', bd: 'browndesert', ab: 'amberblossom', js: 'jadesun', ci: 'cobaltice', pc: 'pinkcosmos',
  tg: 'tealgalaxy', pl: 'purplelightning', ar: 'acidrain', wn: 'whitenova', aa: 'azureasteroid',
  ne: 'noireclipse', sc: 'silverclaw', uw: 'umberwilds',
};

/** AWBW's country names, by code, for menus. */
export const AWBW_COUNTRY_NAMES = {
  os: 'Orange Star', bm: 'Blue Moon', ge: 'Green Earth', yc: 'Yellow Comet', bh: 'Black Hole', rf: 'Red Fire',
  gs: 'Grey Sky', bd: 'Brown Desert', ab: 'Amber Blossom', js: 'Jade Sun', ci: 'Cobalt Ice', pc: 'Pink Cosmos',
  tg: 'Teal Galaxy', pl: 'Purple Lightning', ar: 'Acid Rain', wn: 'White Nova', aa: 'Azure Asteroid',
  ne: 'Noir Eclipse', sc: 'Silver Claw', uw: 'Umber Wilds',
};

/** An army override as the viewer's ?armies= gives it: "bm,os" (each seat in turn order; a blank
 *  keeps that seat's own) or "ID:bm,ID:os" (a player id, else a 1-based seat number, then a code;
 *  the two forms mix). Unknown codes are dropped. Returns [[key, code]], key a seat index (number,
 *  0-based) for the plain form and the text before the colon for the other. */
export function parseArmies(text) {
  const out = [];
  String(text ?? '').split(',').forEach((part, i) => {
    const [a, b] = part.includes(':') ? part.split(':') : [null, part];
    const code = String(b ?? '').trim().toLowerCase();
    if (!AWBW_COUNTRIES[code]) return;
    out.push([a == null ? i : a.trim(), code]);
  });
  return out;
}

/** The override for each player of a storyboard's start ({playerId: code}), from parseArmies'
 *  entries: a key naming a player id is that player, else a 1-based seat number. */
export function armiesFor(players, entries) {
  const ids = (players ?? []).map((p) => p.id), o = {};
  for (const [k, code] of entries) {
    const id = typeof k === 'number' ? ids[k] : ids.find((x) => String(x) === k) ?? (/^\d+$/.test(k) ? ids[Number(k) - 1] : undefined);
    if (id !== undefined) o[id] = code;
  }
  return o;
}

/** A storyboard with its countries overridden (armiesFor's map); the same object when none apply. */
export function withArmies(sb, over) {
  if (!over || !Object.keys(over).length) return sb;
  return { ...sb, countries: { ...sb.countries, ...over } };
}

/** The armies param for an override map ({playerId: code}), in the plain form by seat: "bm,os",
 *  blanks for seats kept, trailing blanks cut; '' for none. */
export function armiesParam(players, over) {
  const v = (players ?? []).map((p) => over?.[p.id] ?? '');
  while (v.length && !v.at(-1)) v.pop();
  return v.join(',');
}

/** Two armies far apart in colour for a 1v1, as AWBW players pick for contrast: Orange Star and
 *  Blue Moon. */
export const HIGH_CONTRAST = ['os', 'bm'];

/** The countries whose AWBW unit sprites face left; the rest face right (read off each country's
 *  Anti-Air guns). AWBW draws them as they are, so a map's sides don't always face each other. */
export const AWBW_FACES_LEFT = new Set(['bm', 'yc', 'bh', 'rf', 'ab', 'pc', 'tg', 'ar', 'ne', 'sc']);

/** Which way an AWBW country's unit sprites face: 'left' or 'right'. */
export const awbwFacing = (code) => (AWBW_FACES_LEFT.has(code) ? 'left' : 'right');

// Tiles whose AWBW image names don't follow their terrain names: shoals, pipe seams (both are
// "Pipe Seam"; AWBW's images say which way the pipe runs) and the Teleport Tile ("teleporter").
// Checked against AWBW 2026-11-24: every other non-building name, and every country's Lab and
// Com Tower, loads. The ids 1000+ (Sea-N-E-S-W, Shoal-AN...) are the Replay Player's own and
// have no AWBW image; they fall back to libaw's tile.
const AWBW_NAMES = { 29: 'hshoal', 30: 'hshoaln', 31: 'vshoal', 32: 'vshoale', 113: 'hpipeseam', 114: 'vpipeseam',
  195: 'teleporter' };

/** How tall AWBW's terrain images stand, in pixels on a 16-pixel-wide tile, by image name, as its
 *  terrain/tilesets.js lists them ("terrain/aw2/", checked 2026-12-12): every other tile is 16
 *  tall. A few HQs are a pixel or so off (29 to 32); every one is taller than its tile, which is all
 *  the board's headroom (a whole tile, rounded up) needs to know before the images load. */
const AWBW_TALL = [[/hq$/, 31], [/(base|comtower)$/, 25], [/^missilesilo$|lab$/, 24], [/airport$/, 18], [/(city|port)$/, 22], [/^mountain$/, 21]];
export const awbwDeclaredHeight = (name) => AWBW_TALL.find(([re]) => re.test(name))?.[1] ?? 16;

/** AWBW's image name for a tile: the terrain's name in lower case without spaces ("ESRoad" ->
 *  "esroad", "Neutral City" -> "neutralcity"); a building takes its current owner's country
 *  (ownerCode), since a capture changes the owner and not the tile. d: the terrain-map entry. */
export function awbwTileName(id, d, ownerCode) {
  if (AWBW_NAMES[id]) return AWBW_NAMES[id];
  if (d?.building) {
    const country = ownerCode ? AWBW_COUNTRIES[ownerCode] : 'neutral';
    // AWBW has no neutral HQ: an HQ left with no owner (its player resigned, or was routed with 3+
    // players) becomes a neutral City (engine: awbw::owned_tile), so there's no "neutralhq.gif" to
    // ask AWBW for (the reel warms every building in every colour, neutral included).
    if (!ownerCode && d.building === 'hq') return 'neutralcity';
    return country ? `${country}${d.building.replace(/-/g, '')}` : null;
  }
  return d?.name ? d.name.toLowerCase().replace(/\s+/g, '') : null;
}

// AWBW's map renderer joins seas and shoals to their neighbours: it names each sea and shoal tile
// by what's around it ("sea<mask>", "shoal<0-80>") and draws that tile from its terrain sprite
// sheet (terrain/terrain_spritesheet.png; terrain/tilesets.js says where each name sits). Its
// default "new" shoals are the ones players call custom; the classic ones are aw2/'s GIFs.
const RIVER_TO = {   // the river ids whose water runs off the tile on that side
  n: [5, 6, 9, 10, 12, 13, 14], s: [5, 6, 7, 8, 11, 12, 14], e: [4, 6, 7, 10, 11, 13, 14], w: [4, 6, 8, 9, 11, 12, 13],
};
const isRiver = (id) => id >= 4 && id <= 14;
const WEATHER_KEY = { C: 'clear', R: 'rain', S: 'snow' };
const JOINED = /^(sea|shoal)\d+$/;   // awbwWaterName's names: drawn from the sheet in every weather
const sameCell = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1];

/** AWBW's joined name for the sea (28) or shoal (29-32) at x, y, or null for any other tile.
 *  idAt(x, y): the terrain id there (a building's own id), undefined off the map.
 *  mouths: name a river's mouth "seariver-<n|e|s|w>" (AWBW's waterfall, named by the way the water
 *  runs) instead of its "sea<mask>". AWBW draws one where a river runs into a sea tile and the rest
 *  of a 2x3 block around it is water: the sea tile, its two sides across the river's line, and the
 *  three tiles beyond (sea, reef, shoal, bridge or teleporter, or off the map). The two corners
 *  beside the river don't count. Its ground themes (Desert, Days of Ruin) never draw them. */
export function awbwWaterName(idAt, x, y, { mouths = false } = {}) {
  const id = idAt(x, y);
  if (id === 28) {
    // Eight neighbours from the top left, clockwise; a bit set where land meets this sea. A river
    // flowing in from a side wets that side's two corners instead.
    const ring = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
    const inflow = { 1: ['s', 0x05], 3: ['w', 0x14], 5: ['n', 0x50], 7: ['e', 0x41] };
    let land = 0, riverSide = false;
    ring.forEach(([dx, dy], k) => {
      const n = idAt(x + dx, y + dy) ?? 32;   // off the map counts as water
      if ((n >= 26 && n <= 33) || n === 195) return;
      if (isRiver(n) && k & 1) riverSide = true;
      if (isRiver(n) && inflow[k] && RIVER_TO[inflow[k][0]].includes(n)) land |= inflow[k][1];
      else land |= 1 << k;
    });
    // A corner only counts where neither side next to it is land.
    land &= ~(((land << 1) | (land >> 1) | (land >> 7)) & 0x55);
    // A mouth: a river on one side running in, and nothing but water on the others.
    const mouth = { 0x05: 's', 0x14: 'w', 0x50: 'n', 0x41: 'e' }[land];
    if (mouths && riverSide && mouth) return `seariver-${mouth}`;
    return `sea${land}`;
  }
  if (id >= 29 && id <= 32) {
    // Up, left, right, down, in base 3: 0 open water (or the map edge), 1 joins this shoal (shoal,
    // teleporter, a bridge or river running into it), 2 land.
    const sides = [[0, -1, 's', 26], [-1, 0, 'e', 27], [1, 0, 'w', 27], [0, 1, 'n', 26]];
    let v = 0;
    sides.forEach(([dx, dy, flow, bridge], k) => {
      const n = idAt(x + dx, y + dy);
      let t = 2;
      if (n === undefined || n === 28 || n === 33) t = 0;
      else if ((n >= 29 && n <= 32) || n === 195 || n === bridge) t = 1;
      else if (isRiver(n) && RIVER_TO[flow].includes(n)) t = 1;
      v += 3 ** k * t;
    });
    return `shoal${v}`;
  }
  return null;
}

/** countries: {playerId: AWBW country code ("os", "bm", "ci", ...)}, e.g. a storyboard's `countries`.
 *  missing: image names (as awbwTileName and `${code}${awbwUnitName(kind)}` give them) known not to
 *  load, drawn with libaw's art from the start. Without it a missing image shows the browser's
 *  broken-image icon until its error fires, which a recording can catch in a frame.
 *  src: (name) => an image URL to draw for that name instead of base's GIF, or null. A recording
 *  uses it to show one frame of an animated GIF chosen by its own clock (a browser plays GIFs by
 *  the wall clock, which a frame-by-frame recording doesn't follow).
 *  nameAt: (id, x, y) => the image name for the tile at board position x, y, or null for
 *  awbwTileName's (e.g. awbwWaterName's joined seas and shoals, with src or sheet drawing them).
 *  sheet: {url, width, height, tiles: {name: [x, y, w, h]}}: names drawn as that region of one
 *  sprite sheet image (AWBW's terrain sheet holds its joined seas and custom shoals). Drawn by
 *  clipping, so the sheet needs no CORS headers. sheet.mouths: {url, width, height, tiles:
 *  {clear|rain|snow: {name: [x, y, w, h]}}}, where the river mouths ("seariver…") sit on another
 *  sheet (AWBW's animated atlas; its first frame), and sheet.mouths.frames: {clear|rain|snow:
 *  {name: [[x, y, ms the frame ends], ...]}}, their animation. */
// sides: draw every unit facing right before the board's mirror (so the first seat faces right and
// the second left, as in the console games) instead of the way each country's sprites face on AWBW.
// weather: the weather to draw first ('C', 'R', 'S'); Board.draw calls setWeather with each
// state's. sheet.weathers: {clear|rain|snow: {name: [x, y, w, h]}}, every tile's place on the
// sheet in each weather (AWBW's terrain/tilesets.js, its "terrain/aw2/" set): in rain or snow a
// tile whose region differs from its clear one (plains, roads, rivers, and in snow nearly
// everything) is drawn from the sheet, the rest keep their GIFs.
// animateWater: step the river mouths through their frames (sheet.mouths.frames); not with src,
// whose recording keeps its own clock.
export function awbwArt(countries, { base = AWBW_BASE, missing = new Set(), src = null, nameAt = () => null, sheet = null, sides = false, weather: weather0 = 'C', animateWater = true } = {}) {
  const href = (name) => src?.(name) ?? `${base}${name}.gif`;
  let weather = weather0 || 'C';
  /** Where on the sheet to draw name from now, or null for its GIF. */
  const cellOf = (name) => {
    if (!name || src?.(name)) return null;
    // AWBW's animated water (sheet.mouths: its atlas): river mouths (awbwWaterName's "seariver…",
    // only there), joined seas and shoals, classic shoals, reefs and rivers, each with its frames.
    const mo = sheet?.mouths;
    if (mo) {
      const w = WEATHER_KEY[weather] ?? 'clear';
      const c = mo.tiles?.[w]?.[name] ?? mo.tiles?.clear?.[name];
      if (c) {
        const frames = mo.frames?.[w]?.[name] ?? mo.frames?.clear?.[name];
        return Object.assign([...c], { sheet: mo, frames: animateWater && !src ? frames : null });
      }
      if (name.startsWith('seariver')) return null;
    }
    const set = sheet?.weathers;
    if (set) {
      const c = set[WEATHER_KEY[weather] ?? 'clear']?.[name];
      if (c && (JOINED.test(name) || !sameCell(c, set.clear?.[name]))) return c;
    }
    return sheet?.tiles?.[name] ?? null;
  };
  /** A region of the sheet as one tile: an inner <svg> whose viewBox is the region, standing on
   *  the tile's bottom edge (a city or HQ is taller than wide). Drawn by clipping, so the sheet
   *  needs no CORS headers. fallback: libaw's tile to draw if the sheet won't load. */
  const sheetTile = (cell, { x, y, size }, fallback) => {
    const h = size * cell[3] / cell[2];
    const box = document.createElementNS(SVGNS, 'svg');
    for (const [k, v] of Object.entries({ x: x - BLEED, y: y + size - h - BLEED, width: size + 2 * BLEED, height: h + 2 * BLEED, viewBox: cell.join(' '), preserveAspectRatio: 'none' })) box.setAttribute(k, v);
    const img = document.createElementNS(SVGNS, 'image');
    // A mouth's frames ([x, y, ms the frame ends]): step the viewBox through them, every mouth on
    // the board in step (SMIL's clock starts with the document), as AWBW's renderer does.
    if (cell.frames?.length > 1) {
      const total = cell.frames.at(-1)[2];
      const anim = document.createElementNS(SVGNS, 'animate');
      for (const [k, v] of Object.entries({ attributeName: 'viewBox', calcMode: 'discrete', dur: `${total}ms`, repeatCount: 'indefinite',
        values: cell.frames.map(([fx, fy]) => `${fx} ${fy} ${cell[2]} ${cell[3]}`).join(';'),
        keyTimes: cell.frames.map((_, k) => (k ? cell.frames[k - 1][2] / total : 0).toFixed(4)).join(';') })) anim.setAttribute(k, v);
      box.appendChild(anim);
    }
    const sh = cell.sheet ?? sheet;   // a mouth's cell names its own sheet
    for (const [k, v] of Object.entries({ x: 0, y: 0, width: sh.width, height: sh.height, href: sh.url })) img.setAttribute(k, v);
    img.style.imageRendering = 'pixelated';
    img.addEventListener('error', () => {
      const use = document.createElementNS(SVGNS, 'use');
      for (const [k, v] of Object.entries({ href: `#t-${fallback}`, x, y, width: size, height: size })) use.setAttribute(k, v);
      box.replaceWith(use);
    }, { once: true });
    box.appendChild(img);
    return box;
  };
  const tall = new Map();   // sprite name -> height / width, once loaded
  const loads = new Map();  // sprite name -> a promise for its load (and decode), or its failure
  const load = (name) => {
    if (tall.has(name)) return null;
    if (!loads.has(name)) loads.set(name, new Promise((done) => {
      const im = new Image();
      im.onload = () => (im.decode?.() ?? Promise.resolve()).catch(() => {}).then(() => { tall.set(name, im.naturalWidth ? im.naturalHeight / im.naturalWidth : 1); done(); });
      im.onerror = () => { tall.set(name, 1); done(); };
      im.src = href(name);
    }));
    return loads.get(name);
  };
  // With src (a recording's clock picks each GIF's frame), the images drawn, so retime() can point
  // them at this moment's frame: the board keeps its images from one frame to the next.
  const live = src ? new Map() : null;
  const track = (img, name) => { if (live) { live.set(img, name); img._href = img.getAttribute('href'); } };
  return {
    name: 'awbw',
    get weather() { return weather; },
    /** Draw w's weather ('C', 'R', 'S') from now on. True when that changes how terrain looks
     *  (this art has the sheet's weather regions), so the board redraws its terrain. */
    setWeather(w) {
      w = w || 'C';
      if (w === weather) return false;
      weather = w;
      return !!sheet?.weathers;
    },
    /** Whether this art draws rain and snow itself (else the board may tint it). */
    get drawsWeather() { return !!sheet?.weathers; },
    /** Point every image drawn at what src gives for it now (Board.draw calls it each frame). */
    retime() {
      if (!live) return;
      for (const [img, name] of live) {
        if (!img.isConnected) { live.delete(img); continue; }
        const h = href(name);
        if (h !== img._href) { img.setAttribute('href', h); img._href = h; }
      }
    },
    /** Which way u's sprite faces as drawn ('left' or 'right'), with the board's mirror for its
     *  seat (flip) or without, or null when this art set has no sprite for it. libaw's own sprites
     *  face right. Without sides the art undoes the board's mirror, so flip changes nothing. */
    facing(u, flip = false) {
      const code = countries?.[u.owner];
      return code ? (sides ? (flip ? 'left' : 'right') : awbwFacing(code)) : null;
    },
    /** A moving unit, drawn as AWBW draws it: its movement sprite for the way it's going (dir:
     *  'left', 'right', 'up', 'down'; the side sprite faces right and is mirrored for left), so
     *  on screen it faces that way whatever its army or seat. false when there's none to draw
     *  (a recording's src has no movement frames; the board then turns the standing sprite). */
    moving(u, parent, { x, y, size, flip, dir }) {
      const code = countries?.[u.owner];
      if (!code || !dir || src) return false;
      const name = `${code}${awbwUnitName(u.kind).replace(/\./g, '')}_m${dir === 'left' || dir === 'right' ? 'side' : dir}`;
      if (missing.has(name)) return false;
      // The board mirrors odd seats (flip); undo that, then mirror the side sprite for left.
      const mirror = flip !== (dir === 'left');
      const g = mirror ? document.createElementNS(SVGNS, 'g') : parent;
      if (mirror) { g.setAttribute('transform', `translate(${2 * x + size} 0) scale(-1 1)`); parent.appendChild(g); }
      const img = document.createElementNS(SVGNS, 'image');
      for (const [k, v] of Object.entries({ x, y, width: size, height: size, preserveAspectRatio: 'xMidYMax meet' })) img.setAttribute(k, v);
      img.setAttribute('href', `${AWBW_SITE}terrain/aw2/movement/${code}/${name}.gif`);
      img.style.imageRendering = 'pixelated';
      // No such sprite: remember it and show the standing one.
      img.addEventListener('error', () => { missing.add(name); img.setAttribute('href', href(`${code}${awbwUnitName(u.kind)}`)); }, { once: true });
      g.appendChild(img);
      return true;
    },
    unit(u, parent, { x, y, size, flip }) {
      const code = countries?.[u.owner];
      if (!code || missing.has(`${code}${awbwUnitName(u.kind)}`)) return false;
      // As on AWBW, a country's sprites face the way they were drawn: undo the board's mirror for
      // odd seats. With sides, turn a left-facing sprite to face right and keep the board's mirror.
      const mirror = sides ? awbwFacing(code) === 'left' : flip;
      const g = mirror ? document.createElementNS(SVGNS, 'g') : parent;
      if (mirror) { g.setAttribute('transform', `translate(${2 * x + size} 0) scale(-1 1)`); parent.appendChild(g); }
      const img = document.createElementNS(SVGNS, 'image');
      for (const [k, v] of Object.entries({ x, y, width: size, height: size, preserveAspectRatio: 'xMidYMax meet' })) img.setAttribute(k, v);
      img.setAttribute('href', href(`${code}${awbwUnitName(u.kind)}`));
      img.style.imageRendering = 'pixelated';
      track(img, `${code}${awbwUnitName(u.kind)}`);
      img.addEventListener('error', () => {
        const use = document.createElementNS(SVGNS, 'use');
        for (const [k, v] of Object.entries({ href: `#${spriteId(u.kind)}`, x, y, width: size, height: size })) use.setAttribute(k, v);
        img.replaceWith(use);
      }, { once: true });
      g.appendChild(img);
      return true;
    },
    /** A unit's status badge (board.js unitStatus) with AWBW's icon, in the tile's bottom-left
     *  corner at half a tile, as AWBW draws it (its game page takes these from terrain/aw1/). */
    badge(status, parent, { x, y, size }) {
      const file = AWBW_BADGES[status];
      if (!file) return false;
      const img = document.createElementNS(SVGNS, 'image');
      const s = size / 2;
      for (const [k, v] of Object.entries({ x, y: y + size - s, width: s, height: s, href: `${AWBW_SITE}terrain/${file}.gif` })) img.setAttribute(k, v);
      img.style.imageRendering = 'pixelated';
      img.addEventListener('error', () => img.remove(), { once: true });
      parent.appendChild(img);
      return true;
    },
    /** One tile, bottom-aligned in a box two tiles tall (AWBW's buildings and mountains stand
     *  taller than a tile); rows are drawn top to bottom, so they overlap the row above. */
    /** How far (in tiles) this tile's sprite stands above its tile: AWBW's HQ, bases and
     *  mountains are taller than they are wide. Before measure() has loaded the sprite, the height
     *  AWBW declares for it (its sheet's clear region, else awbwDeclaredHeight), so a board's first
     *  frame already has the headroom the loaded images will need. */
    overhang(id, d, owner, { x, y, size }) {
      const name = this.nameFor(id, d, owner, { x, y, size });
      if (!name) return 0;
      const cell = cellOf(name);
      if (!cell && missing.has(name)) return 0;   // drawn with libaw's art
      const clear = sheet?.weathers?.clear?.[name];
      return Math.max(0, (cell ? cell[3] / cell[2] : tall.get(name) ?? (clear ? clear[3] / clear[2] : awbwDeclaredHeight(name) / 16)) - 1);
    },
    nameFor(id, d, owner, { x, y, size }) {
      return nameAt(id, Math.round(x / size), Math.round(y / size)) ?? awbwTileName(id, d, owner == null ? null : countries?.[owner]);
    },
    /** Load the sprites for these tiles ([[id, entry, owner, box]]) and units to learn their
     *  heights; resolves when all have loaded or failed, so a page can size its board before the
     *  first frame. Loading every sprite up front also keeps the animated ones in step: a browser
     *  starts each GIF's clock when it arrives, so one army's sprites loading later than the
     *  other's left their cities blinking out of time. */
    measure(tiles, units = []) {
      if (typeof Image === 'undefined') return Promise.resolve();
      const wait = new Promise((done) => setTimeout(done, 4000));   // never hold a page up for long
      const names = new Set(tiles.map(([id, d, owner, box]) => this.nameFor(id, d, owner, box)));
      for (const u of units) { const code = countries?.[u.owner]; if (code) names.add(`${code}${awbwUnitName(u.kind)}`); }
      return Promise.race([wait, Promise.all([...names].map((name) => (!name || missing.has(name) || cellOf(name) ? null : load(name))))]);
    },
    /** A promise for when u's sprite has loaded (or failed), or null when it's in already or
     *  there's none to load (libaw's art draws it): the board fades units in as theirs arrive. */
    whenLoaded(u) {
      const code = countries?.[u.owner];
      if (typeof Image === 'undefined' || !code) return null;
      const name = `${code}${awbwUnitName(u.kind)}`;
      return missing.has(name) || tall.has(name) ? null : load(name);
    },
    tile(id, d, owner, parent, { x, y, size }) {
      const name = this.nameFor(id, d, owner, { x, y, size });
      if (!name) return false;
      const cell = cellOf(name);
      if (!cell && missing.has(name)) return false;
      // AWBW's woods, mountains and buildings are drawn over a plain: their images are transparent.
      if (name !== 'plain' && !/sea|shoal|reef|river|bridge/.test(name)) {
        const pc = cellOf('plain');
        if (pc) parent.appendChild(sheetTile(pc, { x, y, size }, 'plain'));
        else {
          const under = document.createElementNS(SVGNS, 'image');
          for (const [k, v] of Object.entries({ x: x - BLEED, y: y - BLEED, width: size + 2 * BLEED, height: size + 2 * BLEED, href: href('plain'), preserveAspectRatio: 'none' })) under.setAttribute(k, v);
          under.style.imageRendering = 'pixelated';
          track(under, 'plain');
          parent.appendChild(under);
        }
      }
      if (cell) {
        parent.appendChild(sheetTile(cell, { x, y, size }, d?.base ?? (JOINED.test(name) ? 'sea' : 'plain')));
        return true;
      }
      const img = document.createElementNS(SVGNS, 'image');
      // A whole tile is drawn BLEED wider on each side (and below), so at sizes where tiles end
      // mid-pixel, neighbours overlap instead of leaving a hairline of background between them.
      for (const [k, v] of Object.entries({ x: x - BLEED, y: y - size, width: size + 2 * BLEED, height: 2 * size + BLEED, preserveAspectRatio: 'xMidYMax meet' })) img.setAttribute(k, v);
      img.setAttribute('href', href(name));
      img.style.imageRendering = 'pixelated';
      track(img, name);
      img.addEventListener('error', () => {
        const use = document.createElementNS(SVGNS, 'use');
        for (const [k, v] of Object.entries({ href: `#t-${d?.base ?? 'plain'}`, x, y, width: size, height: size })) use.setAttribute(k, v);
        img.replaceWith(use);
      }, { once: true });
      parent.appendChild(img);
      return true;
    },
  };
}
