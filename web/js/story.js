// Pure helpers over a storyboard (docs/storyboard.md): apply its steps to the board, group them
// into shots, and lay out a timeline a viewer can render at any time t (so a headless capture
// gets the same frames as the page). No DOM. Choosing which shots to show is the caller's.

import { powerWeather } from './logic.js';

// Each CO's stars to the CO Power and the Super, and a star's charge: power_base in crates/engine/src/co.rs.
const STAR = 90000;
export const POWER_STARS = { Adder: [2, 5], Andy: [3, 6], Grimm: [3, 6], Grit: [3, 6], Jake: [3, 6], Javier: [3, 6], Jess: [3, 6], Kindle: [3, 6], Max: [3, 6], Nell: [3, 6], Rachel: [3, 6],
  Drake: [4, 7], Lash: [4, 7], Eagle: [3, 9], Hawke: [5, 9], Koal: [3, 5], Sonja: [3, 5], Olaf: [3, 7], Jugger: [3, 7], Sami: [3, 8], Sasha: [2, 6], VonBolt: [10, 10],
  Colin: [2, 6], Sensei: [2, 6], Flak: [3, 6], Hachi: [3, 5], Kanbei: [4, 7], Sturm: [6, 10] };

const clone = (x) => JSON.parse(JSON.stringify(x));
const bkey = (x, y) => `${x},${y}`;

/** The board after one step (a new object; the input is left alone). Steps for units the
 *  record doesn't show (fog) are skipped. */
export function applyStep(state, step) {
  const s = clone(state);
  const units = s.units;
  const drop = (id) => {
    const u = units[id];
    if (!u) return;
    for (const c of u.cargo ?? []) delete units[c];
    delete units[id];
  };
  switch (step.type) {
    case 'move': {
      const u = units[step.unit_id];
      if (u) { const [x, y] = step.path[step.path.length - 1]; Object.assign(u, { x, y, moved: true }); }
      break;
    }
    case 'fire':
      for (const side of [step.attacker, step.defender]) {
        if (!side || !units[side.unit_id]) continue;
        // display_hp is null when the record hides HP (Sonja): the unit lives on, HP unknown.
        if (side.display_hp != null && side.display_hp <= 0) drop(side.unit_id);
        else units[side.unit_id].hp = side.hp;
      }
      // The attacker is done (greyed), also when it fired without moving first (Artillery, a unit
      // that stayed put): a 'move' step marks only units that moved.
      if (step.attacker && units[step.attacker.unit_id]) units[step.attacker.unit_id].moved = true;
      break;
    case 'capture': {
      const b = s.buildings.find(([x, y]) => x === step.at[0] && y === step.at[1]);
      if (b) {
        b[2].capture = step.done ? 20 : step.capture;
        if (step.done && step.new_owner != null) b[2].owner = Number(step.new_owner);
      }
      // The capturing unit is done, also when it kept capturing without moving.
      const who = Object.values(units).find((u) => u.carried_by == null && u.x === step.at[0] && u.y === step.at[1]);
      if (who) who.moved = true;
      break;
    }
    case 'build': units[step.unit.id] = clone(step.unit); break;
    // Eagle's super power (Lightning Strike) lets his units that aren't foot soldiers act again.
    case 'power': {
      // The power is on for the rest of the turn, and a weather power (Olaf, Drake) sets the
      // weather: the step's own (newer storyboards), or the CO's.
      const p = s.players?.find((q) => q.id === step.player);
      if (p) {
        p.power = step.super ? 'S' : 'Y';
        // It costs its stars, and the next one costs a fifth of the base more, up to three times the base (spend_power, crates/engine/src/sim.rs).
        if (p.meter != null) p.meter = Math.max(0, p.meter - ((step.super ? p.scop_cost : p.cop_cost) || 0));
        const [a, b] = POWER_STARS[String(p.co).replace(/\W/g, '')] ?? [];
        if (a && p.cop_cost < 3 * a * STAR) { p.cop_cost += a * STAR / 5; p.scop_cost += b * STAR / 5; }
      }
      const w = step.weather ?? powerWeather(step.co, step.super ? 'S' : 'Y');
      if (w) s.weather = w;
      for (const u of step.spawned ?? []) units[u.id] = clone(u);   // units the power created (Sensei's Copter Command)
      if (step.super && step.co === 'Eagle')
        for (const u of Object.values(units)) if (u.owner === step.player && !['Infantry', 'Mech'].includes(u.kind)) u.moved = false;
      break;
    }
    case 'join': drop(step.from); units[step.into] = clone(step.unit); break;
    case 'load': {
      const u = units[step.unit_id], t = units[step.transport_id];
      if (u) Object.assign(u, { carried_by: step.transport_id, moved: true });
      if (t && !(t.cargo ??= []).includes(step.unit_id)) t.cargo.push(step.unit_id);
      break;
    }
    case 'unload': {
      const u = units[step.unit_id], t = units[step.transport_id];
      if (t) t.cargo = (t.cargo ?? []).filter((c) => c !== step.unit_id);
      if (u) Object.assign(u, { x: step.to[0], y: step.to[1], carried_by: null, moved: true });
      break;
    }
    case 'hide': case 'unhide':
      if (units[step.unit_id]) Object.assign(units[step.unit_id], { dived: step.type === 'hide', moved: true });
      break;
    case 'delete': drop(step.unit_id); break;
    case 'repair': {
      const u = units[step.target_id];
      if (u && step.display_hp != null) u.hp = { lo: Math.max(1, step.display_hp * 10 - 9), hi: step.display_hp * 10 };
      if (units[step.unit_id]) units[step.unit_id].moved = true;
      break;
    }
    // Area damage that never kills: Black Bomb (3 tiles round the bomb, which goes) and a silo
    // (2 tiles round its target, the launcher's silo left empty).
    case 'explode': case 'launch': {
      const [cx, cy] = step.type === 'explode' ? step.at : step.target, r = step.type === 'explode' ? 3 : 2;
      if (step.type === 'explode') drop(step.unit_id);
      else {
        const b = s.buildings.find(([x, y]) => x === step.silo[0] && y === step.silo[1]);
        if (b) b[2].terrain = 112;   // Missile Silo Empty
        const who = Object.values(units).find((u) => u.carried_by == null && u.x === step.silo[0] && u.y === step.silo[1]);
        if (who) who.moved = true;
      }
      const d = (step.damage ?? 0) * 10;
      for (const u of Object.values(units))
        if (u.carried_by == null && Math.abs(u.x - cx) + Math.abs(u.y - cy) <= r)
          u.hp = { lo: Math.max(1, u.hp.lo - d), hi: Math.max(1, u.hp.hi - d) };
      break;
    }
    default: break;
  }
  return s;
}

/** Every state along the way: states[i] is the board before step i; states[n] after the last. */
export function statesOf(sb) {
  const out = [sb.start];
  for (const st of sb.steps) out.push(applyStep(out[out.length - 1], st));
  return out;
}

/** Shots: a unit's move with what it did there (FOLLOW: fire, capture, join, ...), or one other step on its
 *  own. Each shot: {from, to (exclusive), kind, focus: [x, y] or null, player, tiles}. */
export function shots(sb) {
  const out = [];
  const steps = sb.steps;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    if (st.type === 'end') continue;
    let j = i + 1;
    // A capture records no unit: it follows the move only where that move ended (2026-11-27: a Com
    // Tower captured by a unit that hadn't moved fell into a Black Boat's move elsewhere).
    const end = st.type === 'move' ? st.path[st.path.length - 1] : null;
    const mine = (n) => n.type !== 'capture' || (end && n.at?.[0] === end[0] && n.at?.[1] === end[1]);
    if (st.type === 'move' && j < steps.length && FOLLOW.has(steps[j].type) && mine(steps[j])) j++;
    const last = steps[j - 1];
    let focus = null;
    const tiles = [];
    if (st.type === 'move') { tiles.push(...st.path); focus = st.path[st.path.length - 1]; }
    if (last.type === 'fire') {
      for (const side of [last.attacker, last.defender]) if (side) tiles.push(side.at);
      focus = last.defender?.at ?? focus;
    } else if (last.type === 'capture') {
      tiles.push(last.at); focus = last.at;
    } else if (last.type === 'build') {
      tiles.push([last.unit.x, last.unit.y]); focus = [last.unit.x, last.unit.y];
    } else if (last.type === 'unload' || last.type === 'explode' || last.type === 'launch') {
      const at = last.to ?? last.at ?? last.target;
      tiles.push(at); focus = at;
      if (last.silo) tiles.push(last.silo);
    }
    out.push({ from: i, to: j, kind: last.type, focus, player: sb.player, tiles });
    i = j - 1;
  }
  return out;
}

/** Steps that finish the move before them (one shot): what the unit did where it stopped. */
export const FOLLOW = new Set(['fire', 'capture', 'join', 'load', 'unload', 'supply', 'hide', 'unhide', 'explode', 'launch', 'repair', 'delete']);

export const DUR = { tile: 0.14, fire: 1.1, capture: 0.9, power: 1.6, build: 0.5, join: 0.5, unload: 0.35, explode: 1.2, launch: 1.2, repair: 0.5, other: 0.2, hold: 0.6 };

/** A timeline over the chosen shots (all of them for a full replay): segments
 *  {t0, t1, step index, phase, shot} where phase is 'move' | 'fire' | 'capture' | 'power' |
 *  'build' | 'join' | 'hold' | 'other'. Steps between chosen shots are applied as a cut (no time).
 *  before(step, i, shot) -> [{phase, dur}]: extra segments a caller plays ahead of a step (its
 *  own phases, drawn by the viewer's overlays); a segment's other fields are kept on it.
 *  after(step, i, shot): the same, played right after the step. dur(step) -> seconds or null: a caller's length for
 *  a step (e.g. longer for a kill), else DUR's. hold(shot) -> seconds or null: the pause after a shot.
 *  overlap: seconds (> 0) between the starts of shots whose moves may run at once, as fast-paced
 *  videos of a turn show it: a shot led by a move starts that long after the one before it (also a
 *  move), unless its tiles (path and targets) meet those of a shot still running, when it waits
 *  for that one. Whatever follows a move (an attack, a capture, the hold) still waits for every
 *  earlier shot to end, so actions never overlap. Segments stay in shot order (a viewer draws the
 *  earliest unfinished one, with the other moves under way on top: Replay.renderAt), and their
 *  times may then overlap. Shots with a caller's extra segments are never overlapped.
 *  earliest(i) -> seconds or null (overlap only): no shot starting at step i begins before then (a
 *  game followed live: a step that came in at t never starts in the past). */
export function timeline(sb, chosen, { before = null, after = null, dur = null, hold = null, overlap = 0, earliest = null } = {}) {
  if (overlap > 0) return overlapped(sb, chosen, { before, after, dur, hold, lag: overlap, earliest });
  const segs = [];
  let t = 0;
  for (const sh of chosen) {
    for (let i = sh.from; i < sh.to; i++) {
      const st = sb.steps[i];
      const extra = (xs) => {
        for (const x of xs ?? []) {
          segs.push({ ...x, t0: t, t1: t + x.dur, step: i, phase: x.phase, shot: sh });
          t += x.dur;
        }
      };
      extra(before?.(st, i, sh));
      const d = dur?.(st) ?? (st.type === 'move' ? Math.max(1, st.path.length - 1) * DUR.tile : (DUR[st.type] ?? DUR.other));
      segs.push({ t0: t, t1: t + d, step: i, phase: st.type, shot: sh });
      t += d;
      extra(after?.(st, i, sh));
    }
    const h = hold?.(sh) ?? DUR.hold;   // the pause on the shot's end (hold: e.g. long enough to read its caption)
    segs.push({ t0: t, t1: t + h, step: sh.to - 1, phase: 'hold', shot: sh });
    t += h;
  }
  return { segs, duration: t };
}

// timeline's overlap layout: each shot's segments are laid out on their own (from 0), then placed.
function overlapped(sb, chosen, { before, after, dur, hold, lag, earliest }) {
  const segs = [], open = [];   // open: shots placed so far, {tiles, end}
  let end = 0, lastStart = null, lastMoveLed = false;
  const key = ([x, y]) => `${x},${y}`;
  for (const sh of chosen) {
    const own = [];
    let t = 0, extras = false;
    for (let i = sh.from; i < sh.to; i++) {
      const st = sb.steps[i];
      const extra = (xs) => { for (const x of xs ?? []) { extras = true; own.push({ ...x, t0: t, t1: t + x.dur, step: i, phase: x.phase, shot: sh }); t += x.dur; } };
      extra(before?.(st, i, sh));
      const d = dur?.(st) ?? (st.type === 'move' ? Math.max(1, st.path.length - 1) * DUR.tile : (DUR[st.type] ?? DUR.other));
      own.push({ t0: t, t1: t + d, step: i, phase: st.type, shot: sh });
      t += d;
      extra(after?.(st, i, sh));
    }
    const h = hold?.(sh) ?? DUR.hold;
    own.push({ t0: t, t1: t + h, step: sh.to - 1, phase: 'hold', shot: sh });
    const first = sb.steps[sh.from];
    const moveLed = !extras && first?.type === 'move' && own[0].phase === 'move';
    const tiles = new Set([...(sh.tiles ?? []), ...(first?.path ?? [])].map(key));
    let start = end;
    if (moveLed && lastMoveLed && lastStart != null) {
      start = lastStart + lag;
      for (const o of open) if (o.end > start && [...tiles].some((k) => o.tiles.has(k))) start = Math.max(start, o.end);
      start = Math.min(start, end);
    }
    start = Math.max(start, earliest?.(sh.from) ?? 0);
    // The move at start; what follows it once every earlier shot is over (a lone move's hold at once).
    const mv = own[0], rest = own.slice(1);
    let shotEnd;
    if (moveLed) {
      segs.push({ ...mv, t0: start, t1: start + (mv.t1 - mv.t0) });
      let t2 = start + (mv.t1 - mv.t0);
      if (rest.some((g) => g.phase !== 'hold')) t2 = Math.max(t2, end);
      for (const g of rest) { segs.push({ ...g, t0: t2, t1: t2 + (g.t1 - g.t0) }); t2 += g.t1 - g.t0; }
      shotEnd = t2;
    } else {
      for (const g of own) segs.push({ ...g, t0: g.t0 + start, t1: g.t1 + start });
      shotEnd = start + t;
      shotEnd += h;
    }
    open.push({ tiles, end: shotEnd });
    end = Math.max(end, shotEnd);
    lastStart = start; lastMoveLed = moveLed;
  }
  return { segs, duration: end };
}

/** The time in timeline `to` that shows what `from` shows at t: the same segment (by step, phase
 *  and its place among that step's segments of the phase) at the same fraction; when that
 *  segment is gone from `to`, the start of the next one that's still there. Past the end, the
 *  same time past `to`'s end. For a viewer whose timeline changes while it plays. */
export function remapTime(from, to, t) {
  const id = (segs) => {
    const n = new Map();
    return segs.map((g) => { const k = `${g.step}|${g.phase}`, c = n.get(k) ?? 0; n.set(k, c + 1); return `${k}|${c}`; });
  };
  const a = id(from.segs), b = new Map(id(to.segs).map((k, i) => [k, to.segs[i]]));
  if (t >= from.duration) return to.duration + (t - from.duration);
  let i = from.segs.findIndex((g) => t < g.t1);
  if (i < 0) i = from.segs.length - 1;
  const g = from.segs[i], h = b.get(a[i]);
  if (h) return h.t0 + (h.t1 - h.t0) * Math.min(1, Math.max(0, (t - g.t0) / Math.max(1e-9, g.t1 - g.t0)));
  for (let j = i + 1; j < a.length; j++) if (b.has(a[j])) return b.get(a[j]).t0;
  return to.duration;
}

/** The segment at time t and how far through it (0..1). */
export function segmentAt(tl, t) {
  if (!tl.segs.length) return null;
  const seg = tl.segs.find((s) => t < s.t1) ?? tl.segs[tl.segs.length - 1];
  const p = Math.min(1, Math.max(0, (t - seg.t0) / Math.max(1e-6, seg.t1 - seg.t0)));
  return { seg, p };
}

/** Where a moving unit is at progress p along its path (tile units, fractional). */
export function alongPath(path, p) {
  if (path.length < 2) return path[0];
  const f = p * (path.length - 1);
  const i = Math.min(path.length - 2, Math.floor(f));
  const r = f - i;
  return [path[i][0] + (path[i + 1][0] - path[i][0]) * r, path[i][1] + (path[i + 1][1] - path[i][1]) * r];
}

export { bkey };
