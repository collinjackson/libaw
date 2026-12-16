// AWBW's look for a storyboard, as settings a viewer can offer:
//
//   const art = awbwLook(sb, { animate, shoals, water });
//   new Replay(svg, sb, { data, art, hpBars, ... });
//
// animate: AWBW's animated set (units march, owned buildings flash; the browser plays the GIFs)
//   or its still one.
// shoals: 'custom' (AWBW's default: seas and shoals joined to their neighbours) or 'classic'.
//   Custom needs `water`, a table of where those tiles sit on AWBW's terrain sprite sheet:
//   {sheet: URL, width, height, tiles: {clear|rain|snow: {name: [x, y, w, h]}}}. libaw doesn't
//   ship it; a page that wants custom shoals provides one. With every tile's region in it (not
//   only the seas and shoals), rain and snow draw AWBW's weather terrain, under either shoals
//   setting: AWBW's tilesets.js lists them all (its "terrain/aw2/" set). water.mouths, the same
//   shape for AWBW's animated atlas, adds its river mouths (waterfalls; art.js awbwWaterName).
// Images load straight from AWBW. One that won't load is swapped for libaw's art (art.js).
import { AWBW_BASE, AWBW_STILL_BASE, awbwArt, awbwWaterName } from './art.js';

export function awbwLook(sb, { animate = true, shoals = 'custom', water = null, sides = false } = {}) {
  const base = animate ? AWBW_BASE : AWBW_STILL_BASE;
  const weather = sb.start.weather ?? 'C';
  if (!water) return awbwArt(sb.countries, { base, sides, weather });
  // The table's regions in every weather: rain and snow terrain comes from the sheet (art.js).
  const sheet = { url: water.sheet, width: water.width, height: water.height, weathers: water.tiles ?? {} };
  // River mouths (AWBW's waterfalls) are on its animated atlas: water.mouths, when the page has it.
  const mo = water.mouths;
  if (mo) sheet.mouths = { url: mo.sheet, width: mo.width, height: mo.height, tiles: mo.tiles ?? {}, frames: mo.frames ?? {} };
  if (shoals !== 'custom') return awbwArt(sb.countries, { base, sides, weather, sheet });
  const tiles = water.tiles?.clear ?? {};
  const w = sb.start.width, h = sb.start.height, ids = sb.start.terrain;
  const bld = new Map(sb.start.buildings.map(([x, y, b]) => [`${x},${y}`, b.terrain]));
  const idAt = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? undefined : bld.get(`${x},${y}`) ?? ids[y * w + x]);
  const at = new Map();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const m = mo && awbwWaterName(idAt, x, y, { mouths: true });
    if (m && m.startsWith('seariver') && mo.tiles?.clear?.[m]) { at.set(`${x},${y}`, m); continue; }
    const n = awbwWaterName(idAt, x, y);
    if (n && tiles[n]) at.set(`${x},${y}`, n);
  }
  return awbwArt(sb.countries, { base, sides, weather, sheet, animateWater: animate, nameAt: (id, x, y) => at.get(`${x},${y}`) ?? null });
}
