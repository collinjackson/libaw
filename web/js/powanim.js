// CO Power and Super CO Power animations for the replay viewer (replay.html): a burst on each
// unit the power works on, one after another, white screen flashes (a power that changes no
// unit, a weather change, a super's opening), a scrolling overlay for Drake, Hawke, Olaf's super
// and Kindle's power, and while a power is on, the outlines of its player's units pulse (units
// that have acted don't).
//
// Modes (powAnimMode): 'off'; 'simple', libaw's own drawing (rings, rays and flashes, no
// images; the default on libaw's art); 'aw2' ("AWBW Power Animation" in menus, the default on
// AWBW's art), Advance Wars 2's art and sounds, loaded at view time from agm's sprite
// repository (AW2_BASE): libaw stores none of it. An image that won't load or has the wrong size
// falls back to the simple drawing for that effect alone.
//
// Which units a power works on is libaw's own (powerTargets): the units the engine's board after
// the power differs on (HP, fuel, ammo, new units, units that may act again), and the user's
// units the engine says the power works on (co::power_boosts, through the wasm power_effect).
//
// The burst families and which CO uses which, the frame timings, the flash curves, the
// overlays' fade and drift, the pulse wave and the sounds' timing are adapted from
// "AWBW Power Animation" by agm (Jargon on AWBW), https://github.com/agmccar/AWBW-Power-Animation:
//
//   MIT License
//
//   Copyright (c) 2026 Jargon
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this
//   software and associated documentation files (the "Software"), to deal in the Software
//   without restriction, including without limitation the rights to use, copy, modify, merge,
//   publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons
//   to whom the Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or
//   substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
//   INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
//   PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE
//   FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
//   DEALINGS IN THE SOFTWARE.

export const POWANIM_MODES = ['off', 'simple', 'aw2'];
/** localStorage key of the reader's choice (replay.html's Power animations menu). */
export const POWANIM_KEY = 'libaw-powanim';
/** Where the AW2 art and sounds load from: bursts/F1.png .. F11.png, overlays/NAME.png, sfx/NAME.ogg. */
export const AW2_BASE = 'https://raw.githubusercontent.com/agmccar/AWBW-Power-Animation-Sprites/main/';
export const AW2_CREDIT = { text: "Animations by agm's AWBW Power Animation", url: 'https://github.com/agmccar/AWBW-Power-Animation' };

/** The mode to play: the address's (&powanim=off|simple|aw2), else the reader's saved choice,
 *  else aw2 on AWBW's art (art 'awbw') and simple on libaw's, or off with prefers-reduced-motion
 *  or the board's Animate off (anim=0). */
export function powAnimMode({ param = null, stored = null, reduced = false, anim = true, art = 'awbw' } = {}) {
  const ok = (v) => {
    const s = String(v ?? '').toLowerCase();
    return s === '0' ? 'off' : s === '1' ? 'simple' : POWANIM_MODES.includes(s) ? s : null;
  };
  return ok(param) ?? ok(stored) ?? (reduced || !anim ? 'off' : art === 'awbw' ? 'aw2' : 'simple');
}

const FRAME_MS = 1000 / 59.7275;   // one GBA frame
const f2ms = (f) => f * FRAME_MS;

// Burst families: frame size (GBA pixels), frames, frames between one unit's burst and the next.
// manifest.json in the sprite repository can override them (loadAw2).
const fam = (w, frames, stagger) => ({ w, frames, stagger });
export const FAMILIES = {
  F1: fam(96, 36, 6), F2: fam(64, 28, 6), F3: fam(64, 28, 6), F4: fam(64, 28, 6), F5: fam(64, 28, 6), F6: fam(64, 28, 6),
  F7: fam(64, 28, 6), F8: fam(64, 28, 6), F9: fam(64, 27, 5), F10: fam(64, 23, 5), F11: fam(64, 27, 6),
};
// Each CO power's burst look (every super uses F1). A CO not listed borrows F2.
const COP_FAMILY = {
  Andy: 'F3', Max: 'F6', Sami: 'F8', Nell: 'F7', Kanbei: 'F2', Sensei: 'F9', Flak: 'F2', Adder: 'F2', Grit: 'F4', Eagle: 'F11',
  Drake: 'F10', Jess: 'F5', Lash: 'F3', Hawke: 'F10', Grimm: 'F7', Jake: 'F7', Javier: 'F7', Jugger: 'F2', Kindle: 'F10', Koal: 'F2', Rachel: 'F7',
};
const OVERLAY = { 'Drake Y': 'drake_cop', 'Drake S': 'drake_scop', 'Hawke Y': 'hawke_cop', 'Hawke S': 'hawke_scop', 'Olaf S': 'olaf_scop', 'Kindle Y': 'kindle_cop' };
// The simple drawing's overlay colours (its own, no image): base and streaks.
const OVERLAY_TINT = {
  drake_cop: ['#2850c0', '#96beff'], drake_scop: ['#20c070', '#aaffd2'], hawke_cop: ['#707890', '#ebebff'],
  hawke_scop: ['#783c20', '#ffbe3c'], olaf_scop: ['#70d0e0', '#f0ffff'], kindle_cop: ['#802848', '#ffaa78'],
};
// Missile powers: their flash, then a burst on each unit the missiles hit (an HP change on the
// board; a boost alone doesn't count), starting this many frames into the flash (its impact).
const MISSILES = { 'Sturm Y': ['meteor', 4], 'Sturm S': ['meteor', 4], 'VonBolt S': ['vonbolt', 45], 'Rachel S': ['no_unit', 16] };
// Powers that show a flash only, whatever they work on (as Advance Wars 2 shows them).
const FLASH_ONLY = new Set(['Sonja S']);

// Flash curves: brightness 0..16 a frame.
const rep = (vals, n) => vals.flatMap((v) => Array(n).fill(v));
const range = (a, b) => { const r = []; for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? 1 : -1) r.push(v); return r; };
export const FLASHES = {
  no_unit: [...range(1, 16), 16, 16, 16, ...rep(range(15, 1), 4)],     // 79 f
  weather: [...rep(range(1, 16), 2), ...rep(range(15, 1), 4)],        // 92 f, full white at frame 30
  meteor: rep(range(15, 1), 4),                                        // 60 f
  vonbolt: [6, 12, 16, 16, 10, 4, ...rep([0], 8), 6, 12, 16, 16, 10, 4, ...rep([0], 22), 10, 16, ...rep([16], 6), ...rep(range(15, 1), 2)],
  super: [4, 8, 12, 16, 16, 14, 12, 10, 8, 6, 5, 4, 3, 2, 1],         // a super's short opening flash (libaw's)
};
const WEATHER_PEAK_F = 30, NO_UNIT_PEAK_F = 15, VONBOLT_IMPACT_F = 43;
const WEATHER_AFTER_BURSTS_F = 11;
// Overlays: opacity /16 up a step every 3 frames to 10, held, then down; the texture drifts 10 px
// left and 12 px down a frame; the bursts start 39 frames in; the fade out 9 frames after the last burst starts.
const OVERLAY_IN = [0, 0, ...rep(range(1, 9), 3), 10], OVERLAY_OUT = [...rep(range(9, 1), 3), 0];
const OVERLAY_DX = -10, OVERLAY_DY = 12, OVERLAY_LEAD_F = 39, OVERLAY_OUT_AFTER_F = 9, OVERLAY_PX = 256;
/** The outline pulse: grey level (of 31) a frame, a 64-frame (1.07 s) triangle, peaking at #C6C6C6. */
export const PULSE_WAVE = [...rep([0], 8), ...rep([3, 7, 10, 14, 17, 21], 4), ...rep([24], 8), ...rep([21, 17, 14, 10, 7, 3], 4)];
export const PULSE_MS = PULSE_WAVE.length * FRAME_MS;
/** The whole sweep of bursts fits in this many ms (a big army's stagger shrinks to fit). */
export const MAX_SWEEP_MS = 2500;

// Sounds (aw2 only): by CO, most in pairs (_a, _b) that take turns from burst to burst.
const COP_SOUNDS = {
  Andy: 'andy_cop', Sensei: 'andy_cop', Sami: 'sami_cop', Lash: 'sami_cop', Max: 'max_cop', Flak: 'max_cop', Hawke: 'max_cop',
  Jess: 'jess_cop', Eagle: 'jess_cop', Kanbei: 'kanbei_cop', Nell: 'nell_cop', Drake: 'drake_cop',
  Grimm: 'nell_cop', Jake: 'nell_cop', Javier: 'nell_cop', Rachel: 'nell_cop', Jugger: 'max_cop', Kindle: 'max_cop',
};
const BLACK_HOLE = new Set(['Adder', 'Flak', 'Hawke', 'Lash', 'Jugger', 'Kindle', 'Koal']);
const SINGLE_SOUNDS = { 'Adder Y': ['andy_cop_b', 1], 'Koal Y': ['andy_cop_b', 1], 'Grit Y': ['grit_cop', 2], 'Drake S': ['drake_cop_a', 2] };
const MISSILE_BOOM_MS = f2ms(15);

const coKey = (co) => String(co ?? '').replace(/\s+/g, '');
const hpSig = (u) => (u.hp && typeof u.hp === 'object' ? `${u.hp.lo}/${u.hp.hi}` : String(u.hp ?? ''));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The units a power works on, as it goes off: every unit on the board after it (not carried)
 *  that's new, or whose HP, fuel or ammo changed, or that had acted and may act again; and the
 *  user's units in `boosted` (ids: the power works on them without changing them, the engine's
 *  co::power_boosts). shown(u): whether the viewer sees that unit (fog); unseen ones are left out.
 *  Returns [{id, x, y, own, changed}] in unit id order (AWBW's order), where each stands before
 *  the power; changed: the board shows a change (not only a boost). */
export function powerTargets({ before, after, player, boosted = [], shown = () => true }) {
  const boost = new Set([...boosted].map(Number)), out = [];
  for (const u of Object.values(after?.units ?? {})) {
    if (!u || u.carried_by != null) continue;
    const b = before?.units?.[u.id];
    const changed = !b || hpSig(b) !== hpSig(u)
      || (num(b.fuel) != null && num(u.fuel) != null && b.fuel !== u.fuel)
      || (num(b.ammo) != null && num(u.ammo) != null && b.ammo !== u.ammo)
      || (b.moved === true && u.moved === false);
    if (!changed && !(boost.has(Number(u.id)) && u.owner === player)) continue;
    const at = b && b.carried_by == null ? b : u;
    if (!shown(at)) continue;
    out.push({ id: Number(u.id), x: at.x, y: at.y, own: u.owner === player, changed });
  }
  return out.sort((a, b) => a.id - b.id);
}

/** What plays and when (ms from the start), for a power: {co, kind ('Y'|'S'), family, bursts:
 *  [{id, x, y, at}], flashes: [{name, at}], overlay: {name, at, out} | null, sounds: [{name, at,
 *  until}], end}. targets: powerTargets'. weather: the power changes the weather. */
export function powerPlan({ co, sup = false, targets = [], weather = false, maxSweep = MAX_SWEEP_MS }) {
  const kind = sup ? 'S' : 'Y', key = `${coKey(co)} ${kind}`;
  const plan = { co: coKey(co), kind, family: null, bursts: [], flashes: [], overlay: null, sounds: [], end: 0 };
  const missile = MISSILES[key];
  if (missile) {
    plan.flashes.push({ name: missile[0], at: 0 });
    const hit = targets.filter((t) => t.changed !== false), f = sup ? 'F1' : 'F10';
    if (hit.length) {
      plan.family = f;
      const stagger = Math.min(f2ms(FAMILIES[f].stagger), hit.length > 1 ? maxSweep / (hit.length - 1) : Infinity);
      hit.forEach((t, i) => plan.bursts.push({ id: t.id, x: t.x, y: t.y, at: f2ms(missile[1]) + i * stagger }));
    }
  } else if (FLASH_ONLY.has(key)) {
    plan.flashes.push({ name: 'no_unit', at: 0 });
  } else {
    const family = sup ? 'F1' : COP_FAMILY[plan.co] ?? 'F2', f = FAMILIES[family];
    const ov = OVERLAY[key] ?? null;
    let t0 = 0;
    if (sup && !ov) { plan.flashes.push({ name: 'super', at: 0 }); t0 = f2ms(8); }
    if (ov) t0 = f2ms(OVERLAY_LEAD_F);
    if (targets.length) {
      plan.family = family;
      const stagger = Math.min(f2ms(f.stagger), targets.length > 1 ? maxSweep / (targets.length - 1) : Infinity);
      targets.forEach((t, i) => plan.bursts.push({ id: t.id, x: t.x, y: t.y, at: t0 + i * stagger }));
      const lastStart = t0 + (targets.length - 1) * stagger, lastEnd = lastStart + f2ms(f.frames);
      if (ov) plan.overlay = { name: ov, at: 0, out: lastStart + f2ms(OVERLAY_OUT_AFTER_F) };
      if (weather) plan.flashes.push({ name: 'weather', at: lastEnd + f2ms(WEATHER_AFTER_BURSTS_F) });
    } else if (ov) {
      plan.overlay = { name: ov, at: 0, out: f2ms(OVERLAY_LEAD_F + OVERLAY_OUT_AFTER_F) };
      if (weather) plan.flashes.push({ name: 'weather', at: plan.overlay.out + f2ms(OVERLAY_OUT.length) });
    } else if (weather) {
      plan.flashes.push({ name: 'weather', at: 0 });
    } else {
      plan.flashes = plan.flashes.filter((x) => x.name !== 'super');
      plan.flashes.push({ name: 'no_unit', at: 0 });
    }
  }
  plan.sounds = planSounds(plan);
  const ends = [
    ...plan.bursts.map((b) => b.at + f2ms(FAMILIES[plan.family].frames)),
    ...plan.flashes.map((x) => x.at + f2ms(FLASHES[x.name].length)),
    plan.overlay ? plan.overlay.out + f2ms(OVERLAY_OUT.length) : 0,
  ];
  plan.end = Math.max(0, ...ends);
  return plan;
}

function planSounds(plan) {
  const { co, kind } = plan, key = `${co} ${kind}`;
  const out = [];
  const single = SINGLE_SOUNDS[key];
  const set = kind === 'S' ? (BLACK_HOLE.has(co) ? 'scop_bh' : 'scop') : COP_SOUNDS[co] ?? null;
  if (single) {
    const heard = plan.bursts.filter((b, i) => (i + 1) % single[1] === 0 || plan.bursts.length === 1);
    heard.forEach((b, i) => out.push({ name: single[0], at: b.at, until: heard[i + 1]?.at ?? null }));
  } else if (set) {
    plan.bursts.forEach((b, i) => out.push({ name: set + (i % 2 ? '_b' : '_a'), at: b.at, until: plan.bursts[i + 2]?.at ?? null }));
  }
  for (const f of plan.flashes) {
    if (f.name === 'no_unit') {
      const peak = f.at + f2ms(NO_UNIT_PEAK_F);
      if (co === 'Rachel') out.push({ name: 'missile_hit', at: Math.max(0, peak - MISSILE_BOOM_MS), until: null });
      else if (co === 'Sasha') out.push({ name: 'snow', at: peak, until: null });
      else out.push({ name: co === 'Sonja' ? 'no_unit_sonja' : 'no_unit', at: f.at, until: null });
    } else if (f.name === 'weather') {
      if (co === 'Olaf' && kind === 'Y') out.push({ name: 'snow_start', at: f.at, until: null });
      out.push({ name: co === 'Olaf' ? 'snow' : 'rain', at: f.at + f2ms(WEATHER_PEAK_F), until: null });
    } else if (f.name === 'meteor') out.push({ name: 'meteor', at: f.at, until: null });
    else if (f.name === 'vonbolt') out.push({ name: 'missile_hit', at: Math.max(0, f.at + f2ms(VONBOLT_IMPACT_F) - MISSILE_BOOM_MS), until: null });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The AW2 art: each image checked once (its size against the family's), failures remembered.
const aw2 = { base: AW2_BASE, images: new Map(), manifest: null };
function aw2Image(path, w, h) {
  if (!aw2.images.has(path)) {
    const e = { ok: null, url: aw2.base + path };
    aw2.images.set(path, e);
    if (typeof Image === 'function') {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => { e.ok = img.naturalWidth === w() && img.naturalHeight === h(); };
      img.onerror = () => { e.ok = false; };
      img.src = e.url;
    } else e.ok = false;
  }
  return aw2.images.get(path);
}
const burstImage = (family) => aw2Image(`bursts/${family}.png`, () => FAMILIES[family].w * FAMILIES[family].frames, () => FAMILIES[family].w);
const overlayImage = (name) => aw2Image(`overlays/${name}.png`, () => OVERLAY_PX, () => OVERLAY_PX);
/** Start loading the AW2 art (the manifest's geometry first, then every sheet), once. */
export function loadAw2() {
  if (aw2.manifest) return aw2.manifest;
  aw2.manifest = (typeof fetch === 'function' ? fetch(aw2.base + 'manifest.json').then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null))
    .then((m) => {
      for (const [k, f] of Object.entries(m?.families ?? {})) {
        const F = FAMILIES[k];
        if (!F || !f) continue;
        if (f.frame_w > 0 && f.frame_w === f.frame_h) F.w = f.frame_w;
        if (f.frames > 0) F.frames = f.frames;
        if (f.stagger_frames > 0) F.stagger = f.stagger_frames;
      }
    }).catch(() => null)
    .then(() => { for (const k of Object.keys(FAMILIES)) burstImage(k); for (const k of Object.keys(OVERLAY_TINT)) overlayImage(k); });
  return aw2.manifest;
}
/** The URL of an AW2 sound. */
export const aw2Sound = (name) => `${aw2.base}sfx/${name}.ogg`;

// ---------------------------------------------------------------------------------------------
// Drawing: one SVG group over the board, in board units (tile px), driven by requestAnimationFrame.
const SVGNS = 'http://www.w3.org/2000/svg';
function el(name, attrs, parent) {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
let uid = 0;

/** Plays power plans over a Board. play(plan, {mode, box}) starts one (cutting any still
 *  playing); cancel() stops it. The page drives nothing: it runs on its own clock. */
export class PowerAnimator {
  constructor({ tile = 40, onSounds = () => {}, onStop = () => {} } = {}) {
    this.tile = tile; this.onSounds = onSounds; this.onStop = onStop;
    this.layer = null; this.raf = 0; this.items = []; this.t0 = 0; this.plan = null;
  }

  get playing() { return !!this.plan; }

  /** The group, kept on top of svg (a board that builds its layers again drops it: put it back). */
  attach(svg) {
    if (!this.layer) this.layer = el('g', { class: 'powanim', 'pointer-events': 'none' });
    if (this.layer.parentNode !== svg || svg.lastChild !== this.layer) svg.appendChild(this.layer);
  }

  cancel() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    const was = this.plan;
    this.plan = null; this.items = [];
    this.layer?.replaceChildren();
    if (was) this.onStop();
  }

  /** box: [x, y, w, h] in tiles, what the flashes and overlays cover (the whole board). */
  play(plan, { mode = 'simple', box = [0, 0, 20, 20], svg = null } = {}) {
    this.cancel();
    if (!plan || mode === 'off') return;
    if (svg) this.attach(svg);
    if (!this.layer) return;
    const T = this.tile, px = T / 16;   // a GBA pixel in board units
    const [bx, by, bw, bh] = box.map((v) => v * T);
    const cover = { x: bx - T, y: by - 3 * T, width: bw + 2 * T, height: bh + 4 * T };
    const art = mode === 'aw2';
    if (art) loadAw2();
    const items = [];
    if (plan.overlay) {
      const o = plan.overlay, img = art ? overlayImage(o.name) : null, id = `libaw-pa-ov${++uid}`;
      const size = OVERLAY_PX * px;
      const defs = el('defs', {}, this.layer);
      const pat = el('pattern', { id, patternUnits: 'userSpaceOnUse', width: size, height: size }, defs);
      if (img?.ok) el('image', { href: img.url, width: size, height: size, preserveAspectRatio: 'none', style: 'image-rendering:pixelated' }, pat);
      else {   // libaw's own: the colour with diagonal streaks
        const [base, streak] = OVERLAY_TINT[o.name] ?? ['#888', '#fff'];
        el('rect', { width: size, height: size, fill: base }, pat);
        for (let k = -8; k <= 8; k++) el('path', { d: `M ${k * size / 8} ${size} L ${k * size / 8 + size} 0`, stroke: streak, 'stroke-width': size / 120, 'stroke-opacity': 0.55 }, pat);
      }
      const rect = el('rect', { ...cover, fill: `url(#${id})`, opacity: 0 }, this.layer);
      const hold = Math.max(0, Math.round((o.out - o.at) / FRAME_MS) - OVERLAY_IN.length);
      const curve = [...OVERLAY_IN, ...Array(hold).fill(10), ...OVERLAY_OUT];
      items.push({ at: o.at, dur: f2ms(curve.length), draw: (ms) => {
        const f = Math.min(curve.length - 1, Math.floor(ms / FRAME_MS));
        rect.setAttribute('opacity', curve[f] / 16);
        pat.setAttribute('patternTransform', `translate(${((OVERLAY_DX * f * px) % size).toFixed(2)} ${((OVERLAY_DY * f * px) % size).toFixed(2)})`);
      }, hide: () => rect.setAttribute('opacity', 0) });
    }
    for (const b of plan.bursts) {
      const F = FAMILIES[plan.family], dur = f2ms(F.frames);
      const cx = (b.x + 0.5) * T, cy = (b.y + 0.5) * T;
      const img = art ? burstImage(plan.family) : null;
      if (img?.ok) {
        const w = F.w * px;
        const box2 = el('svg', { x: cx - w / 2, y: cy - w / 2, width: w, height: w, viewBox: `0 0 ${F.w} ${F.w}`, overflow: 'hidden', visibility: 'hidden' }, this.layer);
        el('image', { href: img.url, width: F.w * F.frames, height: F.w, preserveAspectRatio: 'none', style: 'image-rendering:pixelated' }, box2);
        items.push({ at: b.at, dur, draw: (ms) => {
          const f = Math.min(F.frames - 1, Math.floor(ms / FRAME_MS));
          box2.setAttribute('viewBox', `${f * F.w} 0 ${F.w} ${F.w}`); box2.setAttribute('visibility', 'visible');
        }, hide: () => box2.setAttribute('visibility', 'hidden') });
      } else items.push(simpleBurst(this.layer, cx, cy, T, plan.kind === 'S', b.at, dur));
    }
    for (const f of plan.flashes) {
      const curve = FLASHES[f.name];
      const rect = el('rect', { ...cover, fill: '#fff', opacity: 0 }, this.layer);
      items.push({ at: f.at, dur: f2ms(curve.length), draw: (ms) => rect.setAttribute('opacity', curve[Math.min(curve.length - 1, Math.floor(ms / FRAME_MS))] / 16),
        hide: () => rect.setAttribute('opacity', 0) });
    }
    this.plan = plan; this.items = items;
    if (art && plan.sounds.length) this.onSounds(plan.sounds.map((s) => ({ url: aw2Sound(s.name), at: s.at / 1000, until: s.until == null ? null : s.until / 1000 })));
    this.t0 = performance.now();
    const tick = (now) => {
      if (this.plan !== plan) return;
      const ms = now - this.t0;
      for (const it of this.items) {
        const k = ms - it.at;
        if (k >= 0 && k < it.dur) { it.draw(k); it.on = true; } else if (it.on) { it.hide(); it.on = false; }
      }
      if (ms > plan.end + 50) { this.plan = null; this.items = []; this.layer.replaceChildren(); this.raf = 0; return; }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
}

/** libaw's own burst: a ring closing on the unit, then rays flying out of it and a glow fading. */
function simpleBurst(layer, cx, cy, T, sup, at, dur) {
  const g = el('g', { transform: `translate(${cx} ${cy})`, visibility: 'hidden' }, layer);
  const tone = sup ? '#bfe3ff' : '#ffd34d', edge = sup ? '#ffffff' : '#ffb020';
  const glow = el('circle', { r: T * 0.5, fill: tone, opacity: 0 }, g);
  const ring = el('circle', { r: T * 1.6, fill: 'none', stroke: edge, 'stroke-width': T * 0.12, opacity: 0 }, g);
  const n = sup ? 8 : 6, rays = [];
  for (let i = 0; i < n; i++) rays.push(el('line', { x1: 0, y1: 0, x2: 0, y2: 0, stroke: tone, 'stroke-width': T * 0.09, 'stroke-linecap': 'round', opacity: 0 }, g));
  return { at, dur, draw: (ms) => {
    const p = ms / dur;
    g.setAttribute('visibility', 'visible');
    const close = Math.min(1, p / 0.5);   // the ring closes in over the first half
    ring.setAttribute('r', (T * (1.6 - 1.25 * close * close)).toFixed(1));
    ring.setAttribute('opacity', (p < 0.5 ? Math.min(1, p * 5) : Math.max(0, 1 - (p - 0.5) * 4)).toFixed(2));
    glow.setAttribute('opacity', (p < 0.45 ? 0 : 0.7 * (1 - (p - 0.45) / 0.55)).toFixed(2));
    const q = Math.max(0, (p - 0.45) / 0.55), r0 = T * (0.25 + 0.9 * q), r1 = T * (0.45 + 1.3 * q);
    rays.forEach((ln, i) => {
      const a = (i / n) * Math.PI * 2 + (sup ? 0 : Math.PI / n);
      ln.setAttribute('x1', (Math.cos(a) * r0).toFixed(1)); ln.setAttribute('y1', (Math.sin(a) * r0).toFixed(1));
      ln.setAttribute('x2', (Math.cos(a) * r1).toFixed(1)); ln.setAttribute('y2', (Math.sin(a) * r1).toFixed(1));
      ln.setAttribute('opacity', q > 0 ? (1 - q).toFixed(2) : 0);
    });
  }, hide: () => g.setAttribute('visibility', 'hidden') };
}

/** The pulse filter's flood colours over one cycle, for an SVG <animate> (values, keyTimes). */
export function pulseAnimation() {
  const steps = [];
  PULSE_WAVE.forEach((lv, i) => { if (!i || lv !== PULSE_WAVE[i - 1]) steps.push([i / PULSE_WAVE.length, lv]); });
  const grey = (lv) => { const v = (lv << 3) | (lv >> 2); return `rgb(${v},${v},${v})`; };
  return { values: steps.map(([, lv]) => grey(lv)).join(';'), keyTimes: steps.map(([k]) => +k.toFixed(4)).join(';'), dur: `${(PULSE_MS / 1000).toFixed(4)}s` };
}
