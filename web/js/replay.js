// Plays a storyboard (docs/storyboard.md) on a Board: the whole turn, or the shots a caller
// picks. Time based: renderAt(t) draws the frame at t seconds, so the page's playback and a
// headless capture (frame by frame) show the same thing. Callers can add phases of their own
// (timeline `before`) and draw them (`overlays`).
import { Board, TILE, setBox } from './board.js';
import { terrainAt, buildingsByTile, key, powerWeather } from './logic.js';
import { statesOf, applyStep, shots as allShots, timeline, segmentAt, alongPath, remapTime } from './story.js';
import { GT, ghostPlan, ghostCursor, ghostRest, unitMenu, diamond } from './ghost.js';
import { powerTargets, powerPlan } from './powanim.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);

function el(name, attrs, parent) {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.appendChild(e);
  return e;
}

/** Units whose kill gets the mushroom cloud: bomber-sized hits only. Foot soldiers and vehicles
 *  don't, except the Mega Tank (player feedback, 2026-11-20). */
/** The ghost's timings, in seconds (ghost.js). */
export const GHOST = GT;

export const HEAVY = new Set(['Bomber', 'Black Bomb', 'Battleship', 'Mega Tank']);
/** Chunky kills: a bigger fireball with extra bursts, but no cloud (the Mech's bazooka, the heavy
 *  tanks, the big guns). */
export const CHUNKY = new Set(['Mech', 'Md.Tank', 'Neotank', 'Artillery', 'Rocket', 'Rockets', 'Piperunner', 'Missile', 'Missiles', 'Carrier', 'Cruiser', 'Stealth']);

/** Guns: bullets and puffs, not shells. Their kills are a rattle of hits and puffs, with no
 *  fireball or smoke cloud (player feedback, 2026-11-20: the Anti-Air is bullets or puffs). */
export const GUNS = new Set(['Infantry', 'Recon', 'Anti-Air']);

/** How big a kill by `kind` goes up: 'heavy', 'chunky', 'plain' or 'guns'. */
export function blastSize(kind) {
  return HEAVY.has(kind) ? 'heavy' : CHUNKY.has(kind) ? 'chunky' : GUNS.has(kind) ? 'guns' : 'plain';
}

/** Which way a unit moving along path faces at fraction f of it, as AWBW turns its sprite: the
 *  way of the tile-to-tile step it's on, or, on a step up or down, of the last sideways step
 *  before it ('left' or 'right'); null when it hasn't gone sideways yet (it keeps its army's way).
 *  AWBW turns it back to its army's way when it stops. */
export function faceAlong(path, f) {
  const n = (path?.length ?? 0) - 1;
  if (n < 1) return null;
  for (let i = Math.min(n - 1, Math.max(0, Math.floor(f * n))); i >= 0; i--) {
    const dx = path[i + 1][0] - path[i][0];
    if (dx) return dx > 0 ? 'right' : 'left';
  }
  return null;
}

/** The way a unit moving along path is going at fraction f of it: 'left', 'right', 'up' or 'down',
 *  by the tile-to-tile step it's on; null before it moves. AWBW draws a moving unit with its
 *  movement sprite for that way (terrain/aw2/movement/: _mside, mirrored for left, _mup, _mdown;
 *  every unit has all three), then its standing sprite, facing its army's way, once it stops. */
export function moveAlong(path, f) {
  const n = (path?.length ?? 0) - 1;
  if (n < 1) return null;
  const i = Math.min(n - 1, Math.max(0, Math.floor(f * n)));
  const dx = path[i + 1][0] - path[i][0], dy = path[i + 1][1] - path[i][1];
  return dx ? (dx > 0 ? 'right' : 'left') : dy ? (dy > 0 ? 'down' : 'up') : null;
}

export class Replay {
  /** opts: {data: {units, terrain, tmap}, art, shots: which to play (default all, in order),
   *  camera: zoom to each shot, aspect: the camera box's height / width (0.72; 1 for a square
   *  frame that a chat's square preview shows whole), hpBars: segmented HP bars (Board), capCounts: capture points drawn on buildings (Board), dur:
   *  timeline step lengths (story.timeline), before: timeline hook (story.timeline), overlays: {phase:
   *  ({layer, box, p, seg, st, before, after, replay}) => void} to draw a caller's phases (or
   *  replace a built-in one), onShot(shot, index), safe(shot): {top, bottom}, the fractions of the
   *  frame a caller's overlays cover on that shot (a caption strip), which the camera keeps the
   *  shot's tiles out of}, follow: the camera tracks a shot's moving unit, from the path's start to
   *  its end, and frames the rest of the shot (its target, the tiles it acts on) with one tile
   *  to spare, not the whole path; zoom: the camera box's least width in tiles (11). */
  /** ghost: act out each step first, as the player's cursor and menus would (after AWBW Ghost
   *  Input by onetrickwolf; ghost.js plans it): the cursor glides to the unit, its range and the
   *  path arrow, the move, the menu at the destination with the choice pressed, then an attack's
   *  target with the damage box, an unload's cargo list and landing tiles, a build's menu, and so
   *  on. ghostEngine(wasm module) fills in what needs libaw's engine (ranges, menus, damage); without
   *  it the ghost still plays, showing less. ghostPace scales the ghost's segments (0: none), for a
   *  page that's behind; setGhostPace changes it while playing. */
  /** cloud (a property, set after construction): (state) => {visible: Set of "x,y", unseen: Set of
   *  unit ids} or null: the player to move's sight, drawn for a viewer who sees everything (a bot
   *  game played with fog): the board's fog (Board.fogStyle 'cloud') over the rest, units dimmed
   *  where that player can't see them. Not with view. */
  /** overlap: seconds between the starts of moves that may run at once (story.timeline's overlap;
   *  0, the default, plays one shot at a time). Shots then hold only briefly. Not with the ghost,
   *  which acts each move out one at a time. */
  constructor(svg, sb, { data, art = null, shots = null, camera = false, aspect = 0.72, hpBars = false, capCounts = true, dur = null, before = null, hold = null, overlays = {}, onShot = () => {}, safe = null, follow = false, zoom = 11, ghost = false, ghostPace = 1, even = false, damageBox = false, view = null, overlap = 0, render = 'svg', structures = null } = {}) {
    this.art = art;
    // Whose view to draw (game.engineView): state -> {state, visible}; null draws everything.
    this.view = view;
    // The ghost's damage box over an attack's target: off by default. It's up for a moment (the
    // cursor's hover on the target), too short to read, and holding it longer stalls every attack.
    this.showDamage = damageBox;
    this.sb = sb;
    this.data = data;
    this.board = new Board(svg, data.tmap, { art, hpBars, capCounts, even, render });
    if (structures) this.board.structures = structures;
    this.states = statesOf(sb);
    this.order = sb.start.players.map((p) => p.id);
    this.shots = shots ?? allShots(sb);
    // What the engine works out for the ghost, by step: ranges (Sets of "x,y"), the unit menu's
    // options, the damage box, landing tiles, the build menu.
    this.ghost = ghost ? { move: {}, attack: {}, menu: {}, damage: {}, drop: {}, build: {} } : null;
    this.timing = { before, dur, hold, overlap: ghost ? 0 : Math.max(0, overlap || 0) };
    this.ghostPace = ghostPace;
    this.layout();
    this.camera = camera;
    this.aspect = aspect;
    this.safe = safe;
    this.follow = follow;
    this.zoom = zoom;
    this.overlays = overlays;
    this.onShot = onShot;
    this.lastShot = null;
    // A moving unit's fading trail (0: none, up to 1), for a page playing actions fast.
    this.trail = 0;
    // Power animations (powanim.js), set by the page: powAnim (a PowerAnimator), powMode() ('off',
    // 'simple' or 'aw2'), powEngine (the wasm module, for which units a power works on).
    // playRate: the page's playback rate (faster than 2.5x plays none).
    this.powAnim = null; this.powMode = () => 'off'; this.powEngine = null; this.playRate = 1;
    this._pw = null;
  }

  /** Another storyboard on the same board (a game followed live: the same turn with more steps, or
   *  the next turn), without a new Board: the board keeps what it has drawn and redraws only what
   *  differs. A storyboard that starts where this one did and repeats its steps keeps the states
   *  (and the ghost's engine results) worked out for them. Returns the index of the first new step
   *  (0 for a different turn). shots: as the constructor's (default all). */
  load(sb, { shots = null, at = null } = {}) {
    const old = this.sb, n = old.steps.length;
    const same = sb.steps.length >= n && JSON.stringify(sb.start) === JSON.stringify(old.start)
      && sb.steps.slice(0, n).every((st, i) => JSON.stringify(st) === JSON.stringify(old.steps[i]));
    const from = same ? n : 0;
    if (same) for (let i = n; i < sb.steps.length; i++) this.states.push(applyStep(this.states[i], sb.steps[i]));
    else this.states = statesOf(sb);
    // at: where the viewer is on the timeline as the new steps come in (overlap: none starts before it).
    if (!same) this.arrival = {};
    else if (at != null) for (let i = n; i < sb.steps.length; i++) (this.arrival ??= {})[i] ??= at;
    this.sb = sb;
    this.order = sb.start.players.map((p) => p.id);
    this.shots = shots ?? allShots(sb);
    if (this.ghost && !same) this.ghost = { move: {}, attack: {}, menu: {}, damage: {}, drop: {}, build: {} };
    this.lastShot = null;
    this.layout();
    return from;
  }

  /** Lays out the timeline: the caller's phases and the ghost's (at this.ghostPace). */
  layout() {
    const { before, dur, overlap } = this.timing;
    const hold = this.timing.hold ?? (overlap ? () => 0.15 : null);
    const plan = this.ghost ? ghostPlan(this.sb, this.states, { pace: this.ghostPace, menus: this.ghost.menu }) : { pre: {}, post: {}, asks: {} };
    this.plan = plan;
    const pre = (st, i, sh) => [...(plan.pre[i] ?? []), ...((before && before(st, i, sh)) ?? [])];
    const post = (st, i) => (plan.post[i] ?? []).map((x) => ({ ...x, post: true }));
    this.tl = timeline(this.sb, this.shots, { before: pre, after: post, dur, hold, overlap, earliest: (i) => this.arrival?.[i] ?? null });
    this.duration = this.tl.duration;
    this._cam = null;
  }

  /** Change how fast the ghost acts (1: as planned, 0.5: twice as fast, 0: not at all) while
   *  playing: lays out the timeline again and returns the time in it that shows what t showed
   *  (story.remapTime), so a page that keeps its own clock carries on from there. */
  setGhostPace(pace, t = 0) {
    if (!this.ghost || pace === this.ghostPace) return t;
    const old = this.tl;
    this.ghostPace = pace;
    this.layout();
    return remapTime(old, this.tl, t);
  }

  /** The camera box for a shot: about 11 tiles wide (by 11 * aspect) around its tiles, inside
   *  the board. A tall shot widens the box to keep its shape, while the board allows. With
   *  safe(shot) covering a top or bottom part of the frame, the tiles are framed in the rest: the
   *  box grows to fit them there and may run past the board's edge by the covered part. */
  boxFor(shot, tiles = null) {
    const W = this.sb.start.width, H = this.sb.start.height;
    if (!this.camera || !shot?.focus) return [0, 0, W, H];
    const pts = tiles ?? (shot.tiles.length ? shot.tiles : [shot.focus]);
    const pad = tiles ? 3 : null;   // follow: a tile to spare each side
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const sf = this.safe?.(shot) ?? {};
    // With an area kept clear, the top tiles' tall sprites (an HQ, a mountain) count as shot too.
    const y0 = Math.min(...ys) - (sf.top || sf.bottom ? this.rise(pts.filter((p) => p[1] === Math.min(...ys))) : 0);
    const cx = (Math.min(...xs) + Math.max(...xs) + 1) / 2, cy = (y0 + Math.max(...ys) + 1) / 2;
    const top = Math.max(0, sf.top ?? 0), bottom = Math.max(0, sf.bottom ?? 0), room = Math.max(0.3, 1 - top - bottom);
    const tall = (Math.max(...ys) - y0 + (pad ?? 4)) / room;
    const w = Math.min(W, Math.max(this.zoom, Math.max(...xs) - Math.min(...xs) + (pad ?? 5), tall / this.aspect));
    const h = Math.min(top || bottom ? H / room : H, Math.max(w * this.aspect, tall));
    const x = Math.min(Math.max(0, cx - w / 2), W - w);
    // The tiles' middle at the middle of the uncovered part; the box past the board only where covered.
    const y = Math.min(Math.max(Math.min(0, y0) - top * h, cy - h * (top + room / 2)), H - h + bottom * h);
    return [x, y, w, h];
  }

  /** The board as it stands after step i - 1 (states[i]), still: no effects, the whole board.
   *  A viewer stepping through a game shows this between actions. */
  still(i) {
    const s = this.states[Math.min(Math.max(0, i), this.states.length - 1)];
    const v = this.viewed(s, s, s);
    const cl = !this.view && this.cloud ? this.cloud(s) : null;   // the same fog as renderAt's
    if (cl) v.visible = cl.visible;
    this.powAnim?.cancel(); this._pw = null;
    this.board.draw(this.pulsed(v.state), { order: this.order, mirrorOdd: true, marks: this.marks ?? {}, visible: v.visible });
    this.clearFx();
    this.lastShot = null;
  }

  /** state with the units of a player whose power is on marked to pulse (powanim.js), when power
   *  animations are on. */
  pulsed(state) {
    if (!this.powAnim || this.powMode() === 'off') return state;
    const on = new Set((state.players ?? []).filter((p) => p.power === 'Y' || p.power === 'S').map((p) => p.id));
    if (!on.size) return state;
    const units = { ...state.units };
    for (const [id, u] of Object.entries(units)) if (on.has(u.owner) && !u.moved && !u.unseen) units[id] = { ...u, pulse: true };
    return { ...state, units };
  }

  /** Power animations, as frames are drawn: a power's starts as playback enters its segment at
   *  about real time (not while scrubbing, jumping or playing faster than 2.5x); a jump (back,
   *  or ahead faster than that) stops one playing. The animation runs on its own clock: the
   *  timeline never waits for it. */
  powerWatch(seg, t) {
    const now = performance.now(), last = this._pw, a = this.powAnim;
    this._pw = { t, now, seg };
    if (!a) return;
    const mode = this.powMode();
    const dw = last ? (now - last.now) / 1000 : Infinity, dt = last ? t - last.t : 0;
    const recent = dw < 0.25;
    // Back before the power, or on by more than real time allows (a still held after it is fine).
    if (a.playing && (mode === 'off' || t < a.seg.t0 - 0.05 || (a.seg !== seg && dt > 0.3 + 2.5 * Math.min(dw, 1)))) a.cancel();
    if (mode === 'off' || seg.phase !== 'power' || seg.ghost || (last && last.seg === seg) || a.seg === seg && a.playing) return;
    if ((this.playRate ?? 1) > 2.5 || t - seg.t0 > 0.35 || (recent && dt / Math.max(dw, 1e-3) > 2.5) || (recent && dt < -0.05)) return;
    if (globalThis.document?.hidden) return;
    const plan = this.powerPlanAt(seg.step);
    if (!plan) return;
    a.seg = seg;
    a.play(plan, { mode, box: [0, 0, this.sb.start.width, this.sb.start.height], svg: this.board.svg });
  }

  /** What step i (a power) plays: its targets from the engine's board after it (powEngine), or
   *  without the engine from the storyboard's (new units, units that may act again); only units
   *  the view shows. */
  powerPlanAt(i) {
    const st = this.sb.steps[i];
    if (!st || st.type !== 'power') return null;
    const before = this.powered(i), kind = st.super ? 'S' : 'Y';
    let after = this.states[i + 1], boosted = [];
    if (this.powEngine?.power_effect) {
      try {
        const r = JSON.parse(this.powEngine.power_effect(JSON.stringify(before), st.player, kind));
        if (!r.error) { after = r.state; boosted = r.boosted ?? []; }
      } catch (e) { console.warn('power_effect', e); }
    }
    const v = this.viewed(this.states[i], this.states[i], this.states[i]);
    const cl = !this.view && this.cloud ? this.cloud(this.states[i]) : null;
    const seen = v.state.units ?? {};
    const shown = (u) => !!seen[u.id] && (!v.visible || v.visible.has(`${u.x},${u.y}`)) && !cl?.unseen?.has(Number(u.id));
    const targets = powerTargets({ before, after, player: st.player, boosted, shown });
    return powerPlan({ co: st.co, sup: !!st.super, targets, weather: !!(st.weather ?? powerWeather(st.co, kind)) });
  }

  /** What this frame shows in this.view: shown is before, after, or one of them with a unit
   *  moved along (a move, an unload). The view is worked out for that state; a unit on its way
   *  shows where it is when the viewer sees it before or after. Returns {state, visible, seen}:
   *  seen(tiles), whether any of those tiles is in sight (everything is without fog). */
  viewed(shown, before, after) {
    if (!this.view) return { state: shown, visible: null, seen: () => true };
    const base = shown === before || shown === after ? shown : shown.buildings === after.buildings ? after : before;
    const vb = this.view(base), other = base === after ? before : after;
    let state = vb.state;
    if (shown !== base) {
      const vo = this.view(other), units = { ...state.units };
      for (const [id, u] of Object.entries(shown.units)) {
        if (u === base.units[id]) continue;
        // A dived Sub or hidden Stealth shows tile by tile: beside the viewer's units, not before.
        const seen = u.dived ? this.onWay(base, id, u) : vb.state.units[id] ?? vo.state.units[id];
        if (seen) units[id] = { ...u, hp: seen.hp }; else delete units[id];
      }
      state = { ...state, units };
    }
    const vis = [vb.visible, shown === base ? null : this.view(other).visible].filter(Boolean);
    const seen = (tiles) => !vb.visible || tiles.some(([x, y]) => vis.some((v) => v.has(`${x},${y}`)));
    return { state, visible: vb.visible, seen };
  }

  /** Unit u (dived or hidden) on its way in state base, as this.view has it on the tile it is
   *  nearest to; undefined where the viewer can't see it. Worked out once a tile. */
  onWay(base, id, u) {
    const x = Math.round(u.x), y = Math.round(u.y), k = `${id},${x},${y}`;
    let m = (this._onWay ??= new WeakMap()).get(base);
    if (!m) this._onWay.set(base, m = new Map());
    if (!m.has(k)) m.set(k, { ...base, units: { ...base.units, [id]: { ...(base.units[id] ?? u), x, y } } });
    return this.view(m.get(k)).state.units[id];
  }

  /** Whether a player's view (this.view) doesn't have the unit that acts in step i as the step
   *  starts, because it is dived or hidden: nothing may point at where it comes from. */
  secret(i) {
    const st = this.sb.steps[i], id = st?.unit_id ?? st?.attacker?.unit_id, s = this.states[i];
    return !!this.view && !!s?.units[id]?.dived && !this.view(s).state.units[id];
  }

  /** An attack with only the sides this.view shows: a hidden attacker draws no shot. */
  shownFire(st, before) {
    if (!this.view) return st;
    const seen = this.view(before).state.units, side = (s) => (s && seen[s.unit_id] ? s : null);
    return { ...st, attacker: side(st.attacker), defender: side(st.defender) };
  }

  renderAt(t) {
    const at = segmentAt(this.tl, t);
    if (!at) { this.still(0); return; }
    const { seg, p } = at;
    this.powerWatch(seg, t);
    const st = this.sb.steps[seg.step];
    const before = this.states[seg.step], after = this.states[seg.step + 1];
    let state = after, fx = null, under = null, marks = this.marks ?? {}, arrow = null, trail = null;
    const overlay = this.overlays[seg.phase];
    if (seg.ghost) {
      ({ state, marks, arrow, fx } = this.ghostFrame(seg, p, st, before, after, marks));
    } else if (overlay) {
      state = before;
      fx = () => overlay({ layer: this.fxLayer, box: this.smoothBox(seg, p).map((v) => v * TILE), p, seg, st, before, after, replay: this });
    } else if (seg.phase === 'move') {
      const u0 = before.units[st.unit_id];
      if (u0) {
        const f = ease(p), [x, y] = alongPath(st.path, f);
        state = { ...before, units: { ...before.units, [st.unit_id]: { ...u0, x, y, moved: false, face: p < 1 ? faceAlong(st.path, f) : null, move: p < 1 ? moveAlong(st.path, f) : null } } };
        if (this.trail > 0 && p < 1) trail = [st.unit_id, st.path, f];
      } else state = before;
      if (this.ghost) arrow = [st.path, ease(p), 1];
    } else if (seg.phase === 'fire') {
      state = p < 0.45 ? before : after;
      fx = () => this.fireFx(this.shownFire(st, before), before, p);
    } else if (seg.phase === 'capture') {
      // A finished capture crossfades the building to its new owner's colours (with art that draws
      // tiles); otherwise the board switches halfway through.
      const fade = st.done && this.art?.tile;
      state = fade || p < 0.5 ? before : after;
      fx = () => this.captureFx(st, p);
      if (fade) under = () => this.captureFade(st, after, p);
    } else if (seg.phase === 'power') {
      state = before;
      fx = () => this.powerFx(st, p);
    } else if (seg.phase === 'build') {
      fx = () => this.flash(st.unit.x, st.unit.y, 1 - p, 'fx-build');
    } else if (seg.phase === 'unload') {
      // The cargo rolls out of the transport onto its tile.
      const t = before.units[st.transport_id], u0 = after.units[st.unit_id];
      state = after;
      if (u0 && t) {
        const f = ease(p), dx = st.to[0] - t.x;
        state = { ...after, units: { ...after.units, [st.unit_id]: { ...u0, x: t.x + dx * f, y: t.y + (st.to[1] - t.y) * f, moved: p >= 1, face: p < 1 && dx ? (dx > 0 ? 'right' : 'left') : null,
          move: p < 1 ? (dx ? (dx > 0 ? 'right' : 'left') : st.to[1] !== t.y ? (st.to[1] > t.y ? 'down' : 'up') : null) : null } } };
      }
    } else if (seg.phase === 'explode' || seg.phase === 'launch') {
      state = p < 0.35 ? before : after;
      fx = () => this.areaFx(st, before, p);
    } else if (seg.phase === 'repair') {
      const u = after.units[st.target_id];
      if (u) fx = () => { this.flash(u.x, u.y, 1 - p, 'fx-build'); if (p > 0.2) this.pop(u.x, u.y, '+', (p - 0.2) / 0.8, 'fx-cap'); };
    }
    // Overlapped moves (timeline overlap): the later shots' units already on their way, on top.
    if (this.timing.overlap && !seg.ghost) state = this.movesUnderWay(state, seg, t);
    // Units that have acted are greyed, as on AWBW; one moving keeps its colour until it stops.
    const v = this.viewed(state, before, after);
    // cloud: what the player to move can see, shown to a viewer who sees everything: a cloud over
    // the rest, and the units under it (and hidden ones) dimmed. Effects still all show.
    const cl = !this.view && this.cloud ? this.cloud(before) : null;
    if (cl) {
      v.visible = cl.visible;
      if (cl.unseen?.size) { const units = { ...v.state.units }; for (const id of cl.unseen) if (units[id]) units[id] = { ...units[id], unseen: true }; v.state = { ...v.state, units }; }
    }
    // In a player's view, what happens out of their sight draws no effects (a power shows anyway).
    if (this.view && seg.phase !== 'power' && !v.seen([...(seg.shot?.tiles ?? []), ...(seg.shot?.focus ? [seg.shot.focus] : [])])) fx = arrow = under = null;
    const secret = this.secret(seg.step);
    if (secret) { arrow = trail = null; if (seg.ghost || overlay) { fx = null; marks = this.marks ?? {}; } }
    this.board.draw(this.pulsed(v.state), { order: this.order, mirrorOdd: true, marks, visible: v.visible });
    if (this.powAnim?.playing) this.powAnim.attach(this.board.svg);
    if (arrow) this.arrow(...arrow);
    if (trail && v.seen([alongPath(trail[1], trail[2]).map(Math.round)])) this.trailFx(...trail);
    if (under) under();
    this.clearFx();   // the fx layer, then pops over it (captures, repairs: over everything)
    this.shake = 0;
    if (fx) fx();
    // No cursor over an overlay (a duel cutaway fills the frame; its brackets floated on top).
    if (this.ghost && !this.idle && !secret && !(overlay && !seg.ghost) && t < this.duration + GT.idle) { const c = this.cursorAt(t); if (c) this.cursor(c.at, c.p, c.press); }
    this.setCamera(seg, p);
    if (seg.shot !== this.lastShot) { this.lastShot = seg.shot; this.onShot(seg.shot, this.shots.indexOf(seg.shot)); }
  }

  /** state with the units of moves after seg (later in the timeline's order) that have started
   *  by t drawn where they are along their paths (at their ends once there, greyed). */
  movesUnderWay(state, seg, t) {
    const segs = this.tl.segs;
    let units = null;
    for (let i = segs.indexOf(seg) + 1; i < segs.length; i++) {
      const g = segs[i];
      if (g.phase !== 'move' || t < g.t0 || g.step <= seg.step) continue;
      const st = this.sb.steps[g.step], u0 = state.units[st.unit_id] ?? this.states[g.step].units[st.unit_id];
      if (!u0 || !st.path?.length) continue;
      const p = Math.min(1, (t - g.t0) / Math.max(1e-6, g.t1 - g.t0)), f = ease(p), [x, y] = alongPath(st.path, f);
      units ??= { ...state.units };
      units[st.unit_id] = { ...u0, x, y, moved: p >= 1, face: p < 1 ? faceAlong(st.path, f) : null, move: p < 1 ? moveAlong(st.path, f) : null };
    }
    return units ? { ...state, units } : state;
  }

  /** The board's layers for this frame's effects, emptied. */
  clearFx() {
    const L = this.board.layers;
    this.fxLayer = L.fx; this.popLayer = L.pops;   // pops after the ghost's cursor and menus, which sit on the same tile
    if (L.fx.firstChild) L.fx.replaceChildren();
    if (L.pops.firstChild) L.pops.replaceChildren();
  }

  /** The move arrow along path from fraction a to b of its length, under the units: drawn in the
   *  style of the console games' (and AWBW's): a thick bright-red path with a round tail and a
   *  wide head, its shadow down and to the right. */
  arrow(path, a, b) {
    const layer = this.board.layers?.arrows;
    if (!layer || b <= a) return;
    const n = path.length - 1, pts = [];
    pts.push(alongPath(path, a));
    for (let i = 1; i < n; i++) if (i / n > a && i / n < b) pts.push(path[i]);
    pts.push(alongPath(path, b));
    const xy = pts.map(([x, y]) => [(x + 0.5) * TILE, (y + 0.5) * TILE]);
    const head = b >= 1 && xy.length > 1;
    let ang = 0;
    if (head) {   // the line stops at the head's base, which sits on the last tile
      const [x1, y1] = xy[xy.length - 1], [x0, y0] = xy[xy.length - 2];
      ang = Math.atan2(y1 - y0, x1 - x0);
      const back = Math.min(TILE * 0.05, Math.hypot(x1 - x0, y1 - y0));
      xy[xy.length - 1] = [x1 - Math.cos(ang) * back, y1 - Math.sin(ang) * back];
    }
    const d = 'M' + xy.map((p) => p.join(' ')).join(' L');
    const w = TILE * 0.36, sh = TILE * 0.09;
    const tip = head ? (() => {
      const [x, y] = pts[pts.length - 1].map((v) => (v + 0.5) * TILE), deg = (ang * 180) / Math.PI;
      const L = TILE * 0.42, B = TILE * 0.06, W = TILE * 0.42;   // tip ahead of the centre, base just behind
      return { d: `M ${L} 0 L ${-B} ${-W} L ${-B} ${W} Z`, t: `translate(${x} ${y}) rotate(${deg})` };
    })() : null;
    const g = el('g', { class: 'fx-arrow' }, layer);
    for (const [dx, colour] of [[sh, '#5a1e0c'], [0, '#ff2c14']]) {
      const part = el('g', { transform: `translate(${dx} ${dx})` }, g);
      el('path', { d, fill: 'none', stroke: colour, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, part);
      if (tip) el('path', { d: tip.d, fill: colour, transform: tip.t }, part);
    }
  }

  /** Where the ghost's cursor is at t: one cursor for the whole turn, as a player's. It glides
   *  (in a straight line, like a mouse) from wherever it last was to each step's unit, traces a
   *  move's path with the arrow, rests on the destination while the menu is up, glides on to an
   *  attack's target (or a landing tile, ...), and waits where it stopped until the next step.
   *  {at: [x, y], p: 1, press}, or null before the first step (or with no ghost segments). */
  cursorAt(t) {
    let pos = null;
    for (const seg of this.tl.segs) {
      if (seg.t0 > t) break;
      if (!seg.ghost) continue;
      const st = this.sb.steps[seg.step], dur = seg.t1 - seg.t0, p = dur > 0 ? Math.min(1, (t - seg.t0) / dur) : 1;
      if (t < seg.t1) { const c = ghostCursor(seg, p, st, alongPath); return { at: c.at ?? pos, p: 1, press: c.press }; }
      pos = ghostRest(seg, st) ?? pos;
    }
    return pos ? { at: pos, p: 1, press: false } : null;
  }

  /** A short fading trail behind a moving unit (fraction f along its path): a few faint copies of
   *  its sprite where it just was, under the units, fainter further back. At this.trail (0 to 1). */
  trailFx(id, path, f) {
    const e = this.board._units?.get(id), layer = this.board.layers?.arrows, n = path.length - 1;
    if (!e || !layer || n < 1) return;
    for (let j = 3; j >= 1; j--) {
      const g = f - (j * 0.3) / n;   // a third of a tile apart
      if (g <= 0) continue;
      const [x, y] = alongPath(path, g);
      const c = el('g', { class: `${e.cls ?? 'unit'} fx-trail`, transform: `translate(${x * TILE} ${y * TILE})`, opacity: (this.trail * 0.3 * (4 - j) / 3).toFixed(3) }, layer);
      c.appendChild(e.spr.cloneNode(true));
    }
  }

  /** A target cursor (four corner brackets) closing in on tile [x, y]; pressed, they close tight. */
  cursor(at, p, press = false) {
    if (!at) return;
    const [x, y] = at, s = (press ? 1 : 4) + 6 * (1 - ease(Math.min(1, p / 0.6))), L = 11;
    const g = el('g', { class: 'fx-cursor', fill: 'none', stroke: '#fff', 'stroke-width': 4, 'stroke-linecap': 'square' }, this.fxLayer);
    const x0 = x * TILE - s + 3, y0 = y * TILE - s + 3, x1 = (x + 1) * TILE + s - 3, y1 = (y + 1) * TILE + s - 3;
    for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]])
      el('path', { d: `M ${cx} ${cy + dy * L} L ${cx} ${cy} L ${cx + dx * L} ${cy}`, style: 'filter: drop-shadow(0 0 2px #000)' }, g);
  }

  /** A ghost segment's frame: which board, the tiles marked, the arrow, and its menu or damage
   *  box. A unit acting keeps its colour until it's done (AWBW greys it after). A unit held down
   *  on the page (this.marks) keeps its ranges over the ghost's. */
  ghostFrame(seg, p, st, before, after, marks) {
    const g = this.ghost, i = seg.step, W = this.sb.start.width, H = this.sb.start.height;
    const keys = (ts) => new Set((ts ?? []).map(([x, y]) => `${x},${y}`));
    let state = seg.post ? after : before, arrow = null, m = {};
    if (seg.phase === 'aim') {
      m = { move: g.move[i] };
      arrow = [st.path, 0, ease(Math.min(1, Math.max(0, p - 0.15) / 0.6))];
    } else if (seg.phase === 'select') m = seg.range ? { move: g.move[i] } : {};
    else if (seg.phase === 'target') m = { attack: g.attack[i] ?? keys(st.defender ? [st.defender.at] : []) };
    else if (seg.phase === 'drop') m = { drop: g.drop[i] ?? keys(seg.tiles) };
    else if (seg.phase === 'repair') m = { repair: keys(seg.tiles) };
    else if (seg.phase === 'blast') m = { blast: new Set(seg.area) };
    else if (seg.phase === 'silo') m = { silo: diamond(ghostCursor(seg, p, st, alongPath).at.map(Math.round), seg.radius, W, H) };
    const lit = seg.post ? seg.menu?.unit : seg.lit;
    if (lit != null && state.units[lit]?.moved) state = { ...state, units: { ...state.units, [lit]: { ...state.units[lit], moved: false } } };
    const fx = () => { if (seg.menu) this.menu(seg, p); if (seg.phase === 'target' && this.showDamage) this.damageBox(seg, p); };
    return { state, marks: this.marks?.move || this.marks?.attack ? marks : m, arrow, fx };
  }

  /** A ghost menu beside its tile, kept inside the camera box: its options, the chosen one
   *  hovered, then pressed for the segment's last `press` seconds. A unit menu lists what the
   *  engine offered there when ghostEngine ran (else the plan's guess), a build menu every unit the
   *  building makes with its price (greyed when the player couldn't afford it), the cargo list the
   *  transport's load. libaw's own drawing, not AWBW's. */
  menu(seg, p) {
    const m = seg.menu, g = this.ghost, [tx, ty] = seg.at;
    let items;
    if (m.kind === 'build') items = (g.build[seg.step] ?? [{ unit: m.chosen }]).map((b) => ({ label: b.unit, kind: b.unit, cost: b.cost, off: b.off }));
    else if (m.kind === 'cargo') items = m.options.map((k, j) => ({ label: k, kind: k, id: m.ids?.[j] }));
    else items = ((!m.lone && g.menu[seg.step]) || m.options).map((label) => ({ label }));
    const ci = Math.max(0, items.findIndex((it) => (m.chosenId != null ? it.id === m.chosenId : it.label === m.chosen)));
    const MAX = 7, from = Math.max(0, Math.min(ci - 3, items.length - MAX)), shown = items.slice(from, from + MAX);
    const RH = 24, PAD = 4, icon = shown.some((it) => it.kind), cost = shown.some((it) => it.cost != null);
    const longest = Math.max(...shown.map((it) => it.label.length));
    const w = Math.round(PAD * 2 + 16 + (icon ? 24 : 0) + longest * 7.4 + (cost ? 50 : 0));
    const more = [from > 0, from + MAX < items.length];
    const h = PAD * 2 + shown.length * RH + (more[0] ? 8 : 0) + (more[1] ? 8 : 0);
    const [bx, by, bw, bh] = this.smoothBox(seg, p).map((v) => v * TILE);
    let x = (tx + 1) * TILE + 4;
    if (x + w > bx + bw - 2) x = tx * TILE - 4 - w;
    x = Math.max(bx + 2, Math.min(x, bx + bw - w - 2));
    const y = Math.max(by + 2, Math.min(ty * TILE - 2, by + bh - h - 2));
    const pressed = p > 1 - (seg.press ?? 0) / Math.max(1e-6, seg.dur);
    const G = el('g', { class: 'fx-menu', style: 'filter: drop-shadow(0 2px 4px var(--ov-drop, rgba(0,0,0,.55)))' }, this.fxLayer);
    el('rect', { class: 'ov-panel', x, y, width: w, height: h, rx: 7, fill: '#151b27', 'fill-opacity': 0.95, stroke: '#3a4458', 'stroke-width': 1 }, G);
    const arrowAt = (yy, up) => el('path', { d: up ? `M ${x + w / 2 - 5} ${yy + 6} L ${x + w / 2} ${yy + 1} L ${x + w / 2 + 5} ${yy + 6} Z`
      : `M ${x + w / 2 - 5} ${yy + 1} L ${x + w / 2} ${yy + 6} L ${x + w / 2 + 5} ${yy + 1} Z`, class: 'ov-arrow', fill: '#8a93a8' }, G);
    if (more[0]) arrowAt(y + 2, true);
    let ry = y + PAD + (more[0] ? 8 : 0);
    shown.forEach((it, j) => {
      const on = from + j === ci, dy = on && pressed ? 1 : 0;
      if (on) el('rect', { class: pressed ? 'ov-pick pressed' : 'ov-pick', x: x + 3, y: ry + 1, width: w - 6, height: RH - 2, rx: 5, fill: pressed ? '#b5821c' : '#f2b53a' }, G);
      const row = el('g', { opacity: it.off && !on ? 0.42 : 1, transform: `translate(0 ${dy})` }, G);
      let lx = x + PAD + 8;
      if (it.kind) { this.menuIcon(it.kind, m.owner ?? this.sb.player, lx - 2, ry + 2, RH - 4, row); lx += 24; }
      const tx_ = el('text', { class: on ? 'ov-pick-ink' : 'ov-ink', x: lx, y: ry + RH / 2 + 4.5, fill: on ? '#1d1606' : '#eef1f7', style: 'font: 700 13px system-ui, sans-serif' }, row);
      tx_.textContent = it.label;
      if (it.cost != null) {
        const c = el('text', { class: on ? 'ov-pick-dim' : 'ov-dim', x: x + w - PAD - 8, y: ry + RH / 2 + 4.5, fill: on ? '#3b2c00' : '#aab2c3', 'text-anchor': 'end', style: 'font: 600 12px system-ui, sans-serif; font-variant-numeric: tabular-nums' }, row);
        c.textContent = it.cost.toLocaleString('en-US');
      }
      ry += RH;
    });
    if (more[1]) arrowAt(ry, false);
  }

  /** A unit sprite in a menu row: the art set's (AWBW's, hotlinked) or libaw's own. */
  menuIcon(kind, owner, x, y, size, parent) {
    const u = { id: -1, kind, owner, x: x / TILE, y: y / TILE, hp: { lo: 100, hi: 100 }, moved: false, cargo: [] };
    const g = el('g', { class: `unit ${this.board.teamClass(owner, this.order)}` }, parent);
    const box = { x, y, size, flip: false };
    if (this.art?.unit?.(u, g, box)) return;
    el('use', { href: `#u-${kind.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`, x, y, width: size, height: size }, g);
  }

  /** The damage box over an attack's target once the cursor is on it: the damage the shot could
   *  do (lowest to highest luck), and the counterattack's, as libaw's engine works them out. */
  damageBox(seg, p) {
    const d = this.ghost.damage[seg.step];
    if (!d || !seg.to || p < (seg.glide ?? 0) / Math.max(1e-6, seg.dur)) return;
    const [tx, ty] = seg.to, [bx, by, bw, bh] = this.smoothBox(seg, p).map((v) => v * TILE);
    const range = ([a, b]) => (a === b ? `${a}%` : `${a}–${b}%`);
    const counter = d.counter && d.counter[1] > 0;
    const w = 104, h = counter ? 50 : 34;
    let y = ty * TILE - h - 8;
    if (y < by + 2) y = (ty + 1) * TILE + 8;
    y = Math.min(y, by + bh - h - 2);
    const x = Math.max(bx + 2, Math.min((tx + 0.5) * TILE - w / 2, bx + bw - w - 2));
    const G = el('g', { class: 'fx-damage', style: 'filter: drop-shadow(0 2px 4px var(--ov-drop, rgba(0,0,0,.55)))' }, this.fxLayer);
    el('rect', { class: 'ov-panel', x, y, width: w, height: h, rx: 7, fill: '#151b27', 'fill-opacity': 0.95, stroke: '#3a4458', 'stroke-width': 1 }, G);
    const line = (yy, label, value, colour, cls) => {
      el('text', { class: 'ov-dim', x: x + 9, y: yy, fill: '#aab2c3', style: 'font: 600 11px system-ui, sans-serif' }, G).textContent = label;
      el('text', { class: cls, x: x + w - 9, y: yy, fill: colour, 'text-anchor': 'end', style: 'font: 800 14px system-ui, sans-serif; font-variant-numeric: tabular-nums' }, G).textContent = value;
    };
    line(y + 22, 'Damage', range(d.dmg), '#ffd25e', 'ov-dmg');
    if (counter) line(y + 40, 'Counter', range(d.counter), '#ff8a6a', 'ov-counter');
  }

  /** Black Bomb and missile silo: a blast over the area, every unit in it hit (never killed). */
  areaFx(st, before, p) {
    const at = st.type === 'explode' ? st.at : st.target, r = st.type === 'explode' ? 3 : 2;
    if (p < 0.7) this.blast(at[0], at[1], p / 0.7, st.type === 'explode' ? 'heavy' : 'chunky');
    if (p < 0.6) for (const k of diamond(at, r, this.sb.start.width, this.sb.start.height)) {
      const [x, y] = k.split(',').map(Number);
      el('rect', { x: x * TILE + 2, y: y * TILE + 2, width: TILE - 4, height: TILE - 4, rx: 6, class: 'fx-area', opacity: 0.55 * (1 - p / 0.6) }, this.fxLayer);
    }
    if (p > 0.4 && st.damage)
      for (const u of Object.values(before.units))
        if (u.carried_by == null && Math.abs(u.x - at[0]) + Math.abs(u.y - at[1]) <= r && u.id !== st.unit_id) this.pop(u.x, u.y, `−${st.damage}`, (p - 0.4) / 0.6, 'fx-dmg');
  }

  /** Fill in what the ghost shows from libaw's engine (`m`: the wasm module, web/pkg): each
   *  moving unit's range and each shooter's targets, the unit menus' options, the damage boxes,
   *  the landing tiles of unloads and the build menus, each worked out on the board before its step
   *  (with any CO power used earlier in the turn). Errors leave the plan's guesses. relayout: lay
   *  the timeline out again with the engine's menus (a menu of Wait alone isn't opened); only
   *  before playing starts, since it moves later segments. from: skip the steps before it (their
   *  results kept from an earlier call, as load keeps them). */
  ghostEngine(m, { relayout = false, from = 0 } = {}) {
    if (!this.ghost || !m) return;
    const g = this.ghost, steps = this.sb.steps, keys = (ps) => new Set(ps.map(([x, y]) => `${x},${y}`));
    const js = [];
    const json = (i) => (js[i] ??= JSON.stringify(this.powered(i)));
    const call = (f) => { try { const r = JSON.parse(f()); return r.error ? null : r; } catch { return null; } };
    const segsOf = (i) => [...(this.plan.pre[i] ?? []), ...(this.plan.post[i] ?? [])];
    let spent = 0;
    const funds0 = this.sb.start.players.find((q) => q.id === this.sb.player)?.funds ?? Infinity;
    steps.forEach((s, i) => {
      // Steps before `from` were worked out already (load kept them): only their spending counts.
      if (i < from) { if (s.type === 'build') spent += g.build[i]?.find((b) => b.unit === s.unit.kind)?.cost ?? 0; return; }
      const segs = segsOf(i);
      // Ranges: a move's (or a unit selected in place), a shooter's targets.
      const id = s.type === 'move' ? s.unit_id : s.type === 'fire' ? s.attacker?.unit_id : segs.find((x) => x.phase === 'select' && x.range) ? segs.find((x) => x.menu?.unit != null)?.menu.unit : null;
      if (s.type === 'fire' && id != null) {
        // The targets the menu's Fire offered from where the shooter stands.
        const r = call(() => m.options(json(i), id, s.attacker.at[0], s.attacker.at[1]));
        if (r) g.attack[i] = keys(r.options.filter((o) => o.target && o.type.startsWith('attack')).map((o) => o.target));
      } else if (id != null && (s.type !== 'move' || this.states[i].units[id])) {
        const r = call(() => m.reach(json(i), id));
        if (r) g.move[i] = keys(r.moves);
      }
      // The unit menu: what the engine offers the unit where it stops.
      // (also for a move whose guessed menu was Wait alone, so not planned: the engine may know more)
      const mu = this.plan.asks?.[i] ?? segs.find((x) => x.menu?.kind === 'unit' && x.menu.unit != null && !x.menu.lone)?.menu;
      if (mu) {
        const r = call(() => m.options(json(i), mu.unit, mu.to[0], mu.to[1]));
        if (r) g.menu[i] = unitMenu(r.options, mu.chosen, { moved: mu.moved, unit: this.states[i].units[mu.unit] });
      }
      if (s.type === 'fire' && s.attacker && s.defender) {
        // Before the move that brought the attacker here, if one did.
        const prev = steps[i - 1], k = prev?.type === 'move' && prev.unit_id === s.attacker.unit_id ? i - 1 : i;
        const path = k < i ? prev.path : [s.attacker.at];
        const r = call(() => m.preview(json(k), JSON.stringify({ type: 'move', unit_id: s.attacker.unit_id, path, then: { type: 'attack', target: s.defender.at } })));
        if (r) {
          const span = (a, b) => [Math.min(a, b), Math.max(a, b)];
          g.damage[i] = { dmg: span(r.defender_hp - r.low_luck.defender_hp, r.defender_hp - r.high_luck.defender_hp),
            counter: span(r.attacker_hp - r.low_luck.attacker_hp, r.attacker_hp - r.high_luck.attacker_hp) };
        }
      }
      if (s.type === 'unload') {
        const t = this.states[i].units[s.transport_id];
        const r = t && call(() => m.options(json(i), t.id, t.x, t.y));
        if (r) g.drop[i] = keys([s.to, ...r.options.filter((o) => o.type === 'unload' && o.cargo_id === s.unit_id).map((o) => o.to)]);
      }
      if (s.type === 'build') {
        const r = call(() => m.build_menu(json(i), s.unit.x, s.unit.y));
        if (r?.units?.length) {
          const left = funds0 - spent;
          g.build[i] = r.units.map((b) => ({ ...b, off: b.unit !== s.unit.kind && b.cost > left }));
          spent += r.units.find((b) => b.unit === s.unit.kind)?.cost ?? 0;
        }
      }
    });
    if (relayout) this.layout();
  }

  /** The board before step i with the CO powers used earlier in the turn switched on. */
  powered(i) {
    const st = JSON.parse(JSON.stringify(this.states[i]));
    for (const s of this.sb.steps.slice(0, i))
      if (s.type === 'power') { const q = st.players.find((x) => x.id === s.player); if (q) q.power = s.super ? 'S' : 'Y'; }
    return st;
  }

  /** The phase playing at t ('move', 'fire', ...). */
  phaseAt(t) { return segmentAt(this.tl, t)?.seg.phase ?? null; }

  /** How far (in tiles) the tallest sprite on these tiles stands above its tile (art.overhang). */
  rise(pts) {
    const s = this.sb.start, blds = buildingsByTile(s);
    let up = 0;
    for (const [x, y] of pts) {
      if (x !== Math.round(x) || y !== Math.round(y)) continue;
      const id = terrainAt(s, x, y), d = this.board.tmap?.[id] ?? {};
      up = Math.max(up, this.art?.overhang?.(id, d, d.building ? (blds.get(key(x, y))?.owner ?? null) : null, { x: x * TILE, y: y * TILE, size: TILE }) ?? 0);
    }
    return up;
  }

  /** The camera box at this point of a segment: boxFor its shot, or with follow, around where the
   *  shot's moving unit is now and the shot's other tiles. */
  cameraBox(seg, p = 1) {
    if (seg.shot && this.secret(seg.shot.from)) return [0, 0, this.sb.start.width, this.sb.start.height];
    const sh = seg.shot, i = sh?.from, mv = this.follow && sh?.focus ? this.sb.steps[i] : null;
    if (mv?.type !== 'move' || mv.path.length < 2) return this.boxFor(sh);
    const path = mv.path, end = path[path.length - 1];
    const at = seg.step === i && seg.phase === 'move' && !seg.ghost ? alongPath(path, ease(p))
      : seg.step > i || (seg.step === i && !seg.ghost) ? end : path[0];
    const on = new Set(path.map((t) => t.join()));
    return this.boxFor(sh, [at, ...sh.tiles.filter((t) => !on.has(t.join()))]);
  }

  /** A shot's framings: its box, or with follow, its boxes along the moving unit's path. */
  shotBoxes(sh) {
    if (sh && this.secret(sh.from)) return [[0, 0, this.sb.start.width, this.sb.start.height]];
    const mv = this.follow && sh?.focus ? this.sb.steps[sh.from] : null;
    if (mv?.type !== 'move' || mv.path.length < 2) return [this.boxFor(sh)];
    const on = new Set(mv.path.map((t) => t.join())), rest = sh.tiles.filter((t) => !on.has(t.join()));
    return [0, 0.5, 1].map((f) => this.boxFor(sh, [alongPath(mv.path, f), ...rest]));
  }

  /** The box b resized to w x h about its middle, inside the board (or as far past it as b was). */
  static sized(b, w, h, W, H) {
    const [x, y, bw, bh] = b;
    const nx = Math.min(Math.max(Math.min(0, x), x + (bw - w) / 2), Math.max(W - w, x + bw - w));
    const ny = Math.min(Math.max(Math.min(0, y), y + (bh - h) / 2), Math.max(H - h, y + bh - h));
    return [nx, ny, w, h];
  }

  /** The camera plan, per shot in timeline order (2026-11-28, Collin on a recap's opening: "it
   *  starts out kind of frenetically changing the zoom and that looks broken"): a shot keeps one
   *  zoom throughout (the widest its follow boxes need); a shot whose tiles already fit the last
   *  framing holds it; a zoom within 30% of the last one is kept and the camera only pans; a zoom
   *  held under CAM_HOLD seconds isn't tightened again; and the camera eases from the last framing
   *  over CAM_EASE seconds, unless it jumps far, which cuts. {shot: {t0, w, h, fixed, from}}. */
  camPlan() {
    if (this._cam) return this._cam;
    const W = this.sb.start.width, H = this.sb.start.height, HOLD = 1.5;
    const spans = new Map();
    for (const g of this.tl.segs) {
      const s = spans.get(g.shot);
      if (s) s.t1 = g.t1; else spans.set(g.shot, { t0: g.t0, t1: g.t1 });
    }
    const plan = new Map();
    let prev = null, since = 0;
    for (const [sh, span] of spans) {
      const boxes = this.shotBoxes(sh);
      let w = Math.max(...boxes.map((b) => b[2])), h = Math.max(...boxes.map((b) => b[3]));
      let fixed = null;
      if (prev) {
        const [px, py, pw, ph] = prev.end, e = 0.25;
        // Only the shot's own tiles have to fit (its box's padding needn't).
        const need = this.boxFor(sh, null);
        const tiles = (sh?.tiles?.length ? sh.tiles : sh?.focus ? [sh.focus] : []);
        const fits = tiles.length && tiles.every(([tx, ty]) => tx >= px + 1 - e && tx + 1 <= px + pw - 1 + e && ty >= py + 1 - e && ty + 1 <= py + ph - 1 + e)
          && need[2] <= pw * 1.6 && boxes.length === 1;
        if (fits) fixed = prev.end;
        else if (Math.abs(w - prev.w) / prev.w < 0.3 || (w < prev.w && span.t0 - since < HOLD)) {
          w = Math.max(w, prev.w); h = Math.max(h, prev.h);
        }
      }
      const at = (b) => fixed ?? Replay.sized(b, w, h, W, H);
      const start = at(boxes[0]), end = at(boxes[boxes.length - 1]);
      const from = prev ? prev.end : null;
      // A far jump cuts (an ease across the map is a blur); a near one eases.
      const far = from && Math.hypot(from[0] + from[2] / 2 - (start[0] + start[2] / 2), from[1] + from[3] / 2 - (start[1] + start[3] / 2)) > 1.2 * Math.max(w, from[2]);
      if (!prev || Math.abs(w - prev.w) > 1e-6) since = span.t0;
      plan.set(sh, { t0: span.t0, ease: Math.min(0.5, 0.4 * (span.t1 - span.t0)), w, h, fixed, from: far ? null : from });
      prev = { w, h, end };
    }
    this._cam = plan;
    return plan;
  }

  /** The camera box at time t into a segment: cameraBox held to the shot's plan, eased in. */
  smoothBox(seg, p) {
    const raw = this.cameraBox(seg, p);
    if (!this.camera || !seg.shot?.focus) return raw;
    const c = this.camPlan().get(seg.shot);
    if (!c) return raw;
    const box = c.fixed ?? Replay.sized(raw, c.w, c.h, this.sb.start.width, this.sb.start.height);
    const t = seg.t0 + p * (seg.t1 - seg.t0), k = c.ease > 0 ? (t - c.t0) / c.ease : 1;
    if (!c.from || k >= 1) return box;
    const f = ease(Math.max(0, k));
    return box.map((v, i) => c.from[i] + (v - c.from[i]) * f);
  }

  setCamera(seg, p) {
    const [x, y, w, h] = this.smoothBox(seg, p);
    // A blast shakes the picture (fireFx sets this.shake, in tiles); deterministic in t.
    const s = this.shake || 0, dx = s * Math.sin(seg.t0 * 97 + (this.shakeT ?? 0) * 71), dy = s * Math.cos(seg.t0 * 53 + (this.shakeT ?? 0) * 89);
    const up = y <= 0 ? (this.board.headroom ?? 0) : 0;   // the top row's tall sprites, as in Board.draw
    const down = this.board.even && y + h >= this.sb.start.height ? (this.board.headroom ?? 0) : 0;
    setBox(this.board.svg, (x + dx) * TILE, (y + dy - up) * TILE, w * TILE, (h + up + down) * TILE);
    this.board.svg.style.aspectRatio = `${w} / ${h + up + down}`;
  }

  flash(x, y, a, cls = 'fx-hit') {
    el('circle', { cx: (x + 0.5) * TILE, cy: (y + 0.5) * TILE, r: TILE * (0.3 + 0.5 * (1 - a)), class: cls, opacity: Math.max(0, a) }, this.fxLayer);
  }

  pop(x, y, text, p, cls) {
    const rise = 18 * ease(Math.min(1, p));
    const top = -(this.board.headroom ?? 0) * TILE + 14;   // on the top row, it rises no higher than the board's edge
    const half = text.length * 5 + 4, W = this.board.state.width * TILE;   // and stays inside it at the sides
    const tx = el('text', { x: Math.min(Math.max((x + 0.5) * TILE, half), W - half), y: Math.max(top, (y + 0.62) * TILE - rise), class: cls, opacity: p < 0.85 ? 1 : (1 - p) / 0.15 }, this.popLayer ?? this.fxLayer);
    tx.textContent = text;
  }

  fireFx(st, before, p) {
    const a = st.attacker, d = st.defender;
    const guns = GUNS.has(before.units[a?.unit_id]?.kind);
    if (a && d && p < 0.45) {
      const [x0, y0] = a.at, [x1, y1] = d.at;
      // A shell. Guns (infantry, recon, anti-air) draw no projectile: the shooter shakes instead.
      if (!guns) {
        const f = p / 0.45, x = x0 + (x1 - x0) * f, y = y0 + (y1 - y0) * f;
        el('circle', { cx: (x + 0.5) * TILE, cy: (y + 0.5) * TILE, r: 4, class: 'fx-shot' }, this.fxLayer);
      }
    }
    if (a && guns && p < 0.4) this.jolt(a.unit_id, p);
    // A counterattack with guns shakes the defender a beat later.
    const au = before.units[a?.unit_id], countered = au && a.display_hp != null && a.display_hp < Math.ceil(au.hp.hi / 10);
    if (d && countered && GUNS.has(before.units[d.unit_id]?.kind) && p > 0.25 && p < 0.65) this.jolt(d.unit_id, p - 0.25);
    for (const side of [d, a]) {
      if (!side) continue;
      const u = before.units[side.unit_id];
      if (!u) continue;
      const q = side === d ? p : p - 0.25;   // the counterattack lands a beat later
      if (side.display_hp == null) {   // hidden HP (Sonja): a defender is hit, by an unknown amount
        if (side !== d) continue;    // an attacker may not have been countered at all
        if (q > 0.35 && q < 0.65) this.flash(side.at[0], side.at[1], 1 - (q - 0.35) / 0.3, 'fx-hit');
        if (q > 0.45) this.pop(side.at[0], side.at[1], '?', (q - 0.45) / 0.55, 'fx-dmg');
        continue;
      }
      const lost = Math.ceil(u.hp.hi / 10) - side.display_hp;
      if (lost <= 0) continue;
      const dead = side.display_hp <= 0;
      if (dead && q > 0.35) {
        const by = before.units[(side === d ? a : d)?.unit_id]?.kind;
        this.blast(side.at[0], side.at[1], (q - 0.35) / 0.65, blastSize(by));
      } else if (q > 0.35 && q < 0.65) this.flash(side.at[0], side.at[1], 1 - (q - 0.35) / 0.3, 'fx-hit');
      if (q > 0.45) this.pop(side.at[0], side.at[1], dead ? 'KO' : `−${lost}`, (q - 0.45) / 0.55, 'fx-dmg');
    }
  }

  /** A unit firing a gun: a quick, small shake of its sprite (q from 0, over about 0.4). */
  jolt(id, q) {
    const k = 1.6 * Math.max(0, 1 - q / 0.4);
    this.board.nudge(id, +(k * Math.sin(q * 190)).toFixed(2), +(0.5 * k * Math.cos(q * 230)).toFixed(2));
  }

  /** A unit destroyed at (x, y), r from 0 to 1, by blastSize. Every size opens with a flash,
   *  flame tongues and spark streaks, then rolls into a lumpy dark smoke billow with glowing cracks
   *  that cool. 'chunky' is bigger, with two late side bursts; 'heavy' rises into a mushroom cloud
   *  whose cap billows the same way. Shakes the camera while it lands. (`true` still means heavy.) */
  blast(x, y, r, size = 'plain') {
    if (size === true) size = 'heavy'; else if (size === false) size = 'plain';
    if (size === 'guns') return this.gunPuffs(x, y, r);
    const heavy = size === 'heavy', chunky = size === 'chunky';
    const cx = (x + 0.5) * TILE, cy = (y + 0.5) * TILE, L = this.fxLayer, k = heavy ? 1.6 : chunky ? 1.25 : 1;
    const out = (a) => 1 - (1 - a) ** 3, clamp = (a) => Math.max(0, Math.min(1, a));
    this.shake = Math.max(this.shake || 0, (heavy ? 0.35 : chunky ? 0.25 : 0.18) * Math.max(0, 1 - r / 0.35));
    this.shakeT = r;
    if (r < 0.1) el('circle', { cx, cy, r: TILE * k * (0.4 + 3 * r), class: 'fx-flashw', opacity: 1 - r / 0.1 }, L);
    if (r < 0.6) el('circle', { cx, cy, r: TILE * k * (0.3 + 2.2 * out(r / 0.6)), class: 'fx-ring', opacity: 1 - r / 0.6 }, L);
    // Debris: fixed directions, thrown out and falling.
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2 + 0.4, v = TILE * k * (0.9 + 0.35 * (i % 3)), t = Math.min(1, r / 0.7);
      if (t >= 1) continue;
      el('rect', { x: cx + Math.cos(ang) * v * t - 2.5, y: cy + Math.sin(ang) * v * t - 2.5 + TILE * 1.2 * t * t, width: 5, height: 5,
        class: 'fx-debris', opacity: 1 - t, transform: `rotate(${i * 40 + 700 * t} ${cx + Math.cos(ang) * v * t} ${cy + Math.sin(ang) * v * t + TILE * 1.2 * t * t})` }, L);
    }
    // Smoke billow (drawn first, so the fire sits in front of it): lumps that swell and drift up,
    // with ember cracks that glow, then cool. Heavy's billow is the ground skirt under the stem.
    const sm = clamp((r - 0.12) / 0.88), fadeS = r < 0.75 ? 1 : 1 - (r - 0.75) / 0.25;
    if (sm > 0) this.billow(cx, cy - TILE * (heavy ? -0.2 : 0.15 + 0.6 * sm), TILE * k * (0.35 + 0.35 * out(sm)) * (heavy ? 0.9 : 1),
      heavy ? 0.4 : 1, 1 - clamp(r / 0.6), fadeS * Math.min(1, sm * 4));
    // Flame tongues, pointing up and out, that shoot up and die back; a hot core under them.
    if (r < 0.45) {
      const n = heavy ? 9 : chunky ? 7 : 5, g = out(clamp(r / 0.15)) * (1 - clamp((r - 0.2) / 0.25));
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + ((i / (n - 1)) - 0.5) * 2.6, len = TILE * k * (0.85 + 0.6 * ((i * 5) % 3) / 2) * g, w = TILE * k * 0.13;
        const tip = (s) => [cx + Math.cos(a) * len * s, cy + Math.sin(a) * len * s];
        const nx = -Math.sin(a) * w, ny = Math.cos(a) * w, [tx, ty] = tip(1), [ix, iy] = tip(0.6);
        el('path', { d: `M ${cx + nx} ${cy + ny} Q ${(cx + tx) / 2 + nx * 1.3} ${(cy + ty) / 2 + ny * 1.3} ${tx} ${ty} Q ${(cx + tx) / 2 - nx * 1.3} ${(cy + ty) / 2 - ny * 1.3} ${cx - nx} ${cy - ny} Z`, class: 'fx-fire' }, L);
        el('path', { d: `M ${cx + nx * 0.5} ${cy + ny * 0.5} Q ${(cx + ix) / 2 + nx * 0.6} ${(cy + iy) / 2 + ny * 0.6} ${ix} ${iy} Q ${(cx + ix) / 2 - nx * 0.6} ${(cy + iy) / 2 - ny * 0.6} ${cx - nx * 0.5} ${cy - ny * 0.5} Z`, class: 'fx-core' }, L);
      }
      el('circle', { cx, cy, r: TILE * k * (0.15 + 0.22 * g), class: 'fx-fire' }, L);
      el('circle', { cx, cy, r: TILE * k * (0.08 + 0.14 * g), class: 'fx-core' }, L);
    }
    // Spark streaks flying out.
    if (r < 0.4) for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.9 * (i % 2), s = out(r / 0.4), d0 = TILE * k * (0.3 + 1.6 * s), d1 = d0 + TILE * k * 0.45 * (1 - s);
      el('line', { x1: cx + Math.cos(a) * d0, y1: cy + Math.sin(a) * d0, x2: cx + Math.cos(a) * d1, y2: cy + Math.sin(a) * d1, class: 'fx-spark', opacity: 1 - r / 0.4 }, L);
    }
    // Chunky: two smaller bursts go off a beat later, up-left and down-right of the first.
    if (chunky) for (const [dx, dy, t0] of [[-0.55, -0.35, 0.1], [0.5, 0.3, 0.2]]) {
      const s = (r - t0) / 0.35;
      if (s <= 0 || s >= 1) continue;
      const bx = cx + dx * TILE, by = cy + dy * TILE, b = out(s);
      el('circle', { cx: bx, cy: by, r: TILE * (0.15 + 0.4 * b), class: 'fx-fire', opacity: 1 - s }, L);
      el('circle', { cx: bx, cy: by, r: TILE * (0.08 + 0.2 * b), class: 'fx-core', opacity: 1 - s }, L);
    }
    if (!heavy) return;
    // Mushroom cloud: a stem and a billowing cap that rise and swell, fire cooling to smoke.
    const g = out(Math.min(1, r / 0.5)), cool = Math.min(1, r / 0.7), fade = r < 0.75 ? 1 : 1 - (r - 0.75) / 0.25;
    const top = cy - TILE * (0.4 + 1.7 * g), capW = TILE * (0.5 + 0.9 * g), capH = TILE * (0.3 + 0.45 * g);
    const grp = el('g', { opacity: fade }, L);
    el('path', { d: `M ${cx - TILE * 0.18} ${cy + TILE * 0.2} Q ${cx - TILE * 0.08} ${(cy + top) / 2} ${cx - TILE * 0.22} ${top + capH * 0.6}`
      + ` L ${cx + TILE * 0.22} ${top + capH * 0.6} Q ${cx + TILE * 0.08} ${(cy + top) / 2} ${cx + TILE * 0.18} ${cy + TILE * 0.2} Z`, class: 'fx-stem' }, grp);
    // The cap: hot orange lumps, the smoke billow fading in over them as it cools.
    this.billow(cx, top, capW, capH / capW, 0, 1, grp, 'fx-cloud');
    this.billow(cx, top, capW, capH / capW, 1 - cool, cool, grp);
  }

  /** A kill by guns at (x, y), r from 0 to 1: hit sparks rattle across the unit, then puffs
   *  pop around it one after another (a flash, then a small dark puff that drifts and fades). */
  gunPuffs(x, y, r) {
    const cx = (x + 0.5) * TILE, cy = (y + 0.5) * TILE, L = this.fxLayer;
    this.shake = Math.max(this.shake || 0, 0.1 * Math.max(0, 1 - r / 0.4));
    this.shakeT = r;
    const spots = [[0.1, -0.15], [-0.25, 0.1], [0.3, 0.2], [-0.05, -0.35], [0.2, -0.3], [-0.3, -0.2]];
    spots.forEach(([dx, dy], i) => {
      const s = (r - i * 0.07) / 0.45;
      if (s <= 0 || s >= 1) return;
      const px = cx + dx * TILE, py = cy + dy * TILE - TILE * 0.25 * s;
      if (s < 0.2) el('circle', { cx: px, cy: py, r: TILE * (0.12 + 0.6 * s), class: 'fx-core', opacity: 1 - s / 0.2 }, L);
      el('circle', { cx: px, cy: py, r: TILE * (0.13 + 0.2 * Math.sqrt(s)), class: 'fx-puff', opacity: (1 - s) * 0.9 }, L);
      // A few short sparks off each hit.
      if (s < 0.3) for (let j = 0; j < 3; j++) {
        const a = i * 1.7 + j * 2.1, d0 = TILE * 0.1, d1 = d0 + TILE * 0.28 * (1 - s / 0.3);
        el('line', { x1: px + Math.cos(a) * d0, y1: py + Math.sin(a) * d0, x2: px + Math.cos(a) * d1, y2: py + Math.sin(a) * d1, class: 'fx-spark', opacity: 1 - s / 0.3 }, L);
      }
    });
  }

  /** A lumpy smoke cloud centred at (cx, cy), `rx` wide and `squash` × as tall: a body plus a ring of
   *  lumps, with ember cracks at `glow` (0 to 1) brightness. Drawn into `parent` (the fx layer). */
  billow(cx, cy, rx, squash, glow, opacity, parent = this.fxLayer, cls = 'fx-billow') {
    if (opacity <= 0) return;
    const g = el('g', { opacity }, parent), ry = rx * squash;
    el('ellipse', { cx, cy, rx: rx * 0.85, ry: ry * 0.85, class: cls }, g);
    const n = 9, lumps = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, lr = Math.max(rx, ry) * (0.42 + 0.07 * ((i * 7) % 3)) * (i % 2 ? 0.8 : 1);
      const lx = cx + Math.cos(a) * rx * 0.7, ly = cy + Math.sin(a) * ry * 0.7;
      el('circle', { cx: lx, cy: ly, r: lr, class: cls }, g);
      lumps.push([lx, ly, lr]);
    }
    if (glow <= 0) return;
    // Embers: fire light caught in the folds, a glowing rim along the lower edge of every other lump.
    for (const [lx, ly, lr] of lumps.filter((_, i) => i % 2 === 0)) {
      const rr = lr * 0.72, a0 = 0.35, a1 = 2.4;
      el('path', { d: `M ${lx + Math.cos(a0) * rr} ${ly + Math.sin(a0) * rr} A ${rr} ${rr} 0 0 1 ${lx + Math.cos(a1) * rr} ${ly + Math.sin(a1) * rr}`,
        class: 'fx-crack', opacity: glow }, g);
    }
  }

  captureFx(st, p) {
    const [x, y] = st.at;
    if (p > 0.4) this.pop(x, y, st.done ? 'CAPTURED' : `${st.capture}`, (p - 0.4) / 0.6, st.done ? 'fx-cap done' : 'fx-cap');
  }

  /** The new owner's building fades in over the old one (in the terrain layer, so the unit
   *  capturing it stays on top), swelling a little and settling back: smoothstep for the fade,
   *  a damped sine for the swell. Not in AWBW itself; it just makes the change of hands read. */
  captureFade(st, after, p) {
    const [x, y] = st.at;
    const b = after.buildings.find(([bx, by]) => bx === x && by === y);
    const layer = this.board.layers?.under;   // over the terrain, under the unit capturing it
    const q = Math.min(1, Math.max(0, (p - 0.3) / 0.45));
    if (!b || !layer || q <= 0) return;
    const fade = q * q * (3 - 2 * q), swell = 1 + 0.16 * Math.sin(Math.PI * q) * (1 - q);
    const cx = (x + 0.5) * TILE, cy = (y + 1) * TILE;   // swell from the building's base
    const g = el('g', { opacity: fade, transform: `translate(${cx} ${cy}) scale(${swell}) translate(${-cx} ${-cy})` }, layer);
    this.art.tile(b[2].terrain, this.data.tmap[b[2].terrain], b[2].owner ?? null, g, { x: x * TILE, y: y * TILE, size: TILE });
  }

  powerFx(st, p) {
    const [vx, vy, vw, vh] = this.boxFor(null).map((v) => v * TILE);
    const a = p < 0.15 ? p / 0.15 : p > 0.85 ? (1 - p) / 0.15 : 1;
    el('rect', { x: vx, y: vy + vh * 0.38, width: vw, height: vh * 0.24, class: 'fx-power-bar', opacity: a * 0.9 }, this.fxLayer);
    const tx = el('text', { x: vx + vw / 2, y: vy + vh * 0.53, class: 'fx-power', opacity: a }, this.fxLayer);
    tx.textContent = `${st.co}: ${st.name}${st.super ? '!' : ''}`;
  }

  /** Real-time playback; returns a stop function. */
  play({ from = 0, speed = 1, loop = false, onEnd = () => {} } = {}) {
    let stopped = false;
    const t0 = performance.now() - (from / speed) * 1000;
    this.playRate = speed;
    const tick = (now) => {
      if (stopped) return;
      let t = ((now - t0) / 1000) * speed;
      if (t >= this.duration) {
        if (loop) t %= this.duration;
        else { this.renderAt(this.duration); onEnd(); return; }
      }
      this.renderAt(t);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return () => { stopped = true; };
  }
}
