// A board layer drawn on one <canvas> instead of thousands of SVG elements (?render=canvas).
//
// The board still builds the layer's drawing as SVG elements, the same calls as ever (so both art
// sets, snow, buildings in their owner's colours and capture counts need nothing new), but into a
// group that is never attached to the page. This paints that group onto a canvas, which sits in
// the live SVG in a <foreignObject> covering the board, so it scales and zooms with everything
// else. The page holds one element where it held one or more per tile.
//
// What it paints: <g> (with a transform, and a team class .p0 .. .p7 / .pn / .c-os ... whose colours the
// sprites read), <use> of the page's sprite symbols, <image> (AWBW's art: drawn from an Image, so
// no CORS is needed; animated GIFs show their first frame), nested <svg> regions of a sprite sheet,
// and the capture counts' <rect> and <text>. Anything else is skipped.
const SVGNS = 'http://www.w3.org/2000/svg';
const XHTML = 'http://www.w3.org/1999/xhtml';
const TEAM = /\b(p\d+|pn|c-[a-z]{2})\b/;   // a seat's palette, neutral, or an overriding army's (Board.teams)
const MAX_PX = 4096;   // the canvas's longest side, in device pixels

/** Whether this browser can draw a layer on a canvas (else the board keeps SVG). */
export function canvasSupported(doc = globalThis.document) {
  try {
    if (!doc?.createElementNS || typeof globalThis.Image === 'undefined') return false;
    const c = doc.createElementNS(XHTML, 'canvas');
    return !!c.getContext?.('2d');
  } catch { return false; }
}

const num = (e, k, d = 0) => { const v = e.getAttribute(k); return v == null || v === '' ? d : Number(v); };
const hrefOf = (e) => e.getAttribute('href') ?? e.getAttribute('xlink:href') ?? '';

/** Applies an SVG transform attribute (translate, scale, matrix: what the board writes). */
function applyTransform(ctx, t) {
  if (!t) return;
  for (const [, fn, a] of t.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const v = a.trim().split(/[\s,]+/).map(Number);
    if (fn === 'translate') ctx.translate(v[0] || 0, v[1] || 0);
    else if (fn === 'scale') ctx.scale(v[0], v.length > 1 ? v[1] : v[0]);
    else if (fn === 'matrix' && v.length === 6) ctx.transform(...v);
  }
}

export class CanvasLayer {
  /** live: the board's layer group (stays in the page, holds the canvas). host: the page's
   *  root SVG (to read the team colours and the capture counts' styles from). */
  constructor(live, host, { pixelated = false, tile = 40 } = {}) {
    this.tile = tile;
    this.live = live;
    this.host = host;
    this.src = document.createElementNS(SVGNS, 'g');   // the drawing, never attached
    this.fo = document.createElementNS(SVGNS, 'foreignObject');
    this.fo.setAttribute('pointer-events', 'none');
    this.canvas = document.createElementNS(XHTML, 'canvas');
    // Easy to find in the inspector: <canvas class="libaw-canvas" data-layer="terrain"> (or fog).
    this.canvas.className = 'libaw-canvas';
    const layer = live.id || live.getAttribute('class');
    if (layer) this.canvas.dataset.layer = layer;
    this.canvas.style.cssText = `display:block;width:100%;height:100%;${pixelated ? 'image-rendering:pixelated;' : ''}`;
    this.fo.appendChild(this.canvas);
    live.replaceChildren(this.fo);
    this.ctx = this.canvas.getContext('2d');
    this.images = new Map();    // href -> Image
    this.symbols = new Map();   // symbol id | team colours -> Image
    this.any = new Map();       // symbol id | team colours -> the last loaded Image of it, any size
    this.teams = new Map();     // team class -> {--team, ...}
    this.styles = new Map();    // class -> computed style of a probe
    this.box = null;
    this.isDirty = true;
    this.rects = null;          // what changed since the last paint (board units), or null: all of it
    this.pending = 0;
    this.raf = 0;
    this.watchers = [];
  }

  /** Stop watching the page (the board switches back to SVG or is replaced). */
  destroy() {
    for (const w of this.watchers) w.disconnect();
    this.watchers = [];
    if (this.raf) (globalThis.cancelAnimationFrame ?? clearTimeout)(this.raf);
    this.raf = 0;
  }

  /** The layer's whole extent, in board units: x, y (the top, above row 0 for tall sprites), w, h.
   *  The canvas covers only the part of it on screen, at the screen's own pixel size, so it is as
   *  sharp as SVG at any zoom and never bigger than the window. */
  place(x, y, w, h) {
    const key = `${x},${y},${w},${h}`;
    if (key !== this.boxKey) { this.boxKey = key; this.box = { x, y, w, h }; this.dirty(); }
    if (!this.watchers.length && typeof MutationObserver !== 'undefined') {
      // A zoom or pan changes the root's viewBox, a resize its size: paint the new view (the board
      // sets the same viewBox again on every draw: that's no change).
      const again = () => { if (this.viewSig() !== this.painted) { this.dirty(); this.later(); } };
      const mo = new MutationObserver(again);
      mo.observe(this.host, { attributes: true, attributeFilter: ['viewBox'] });
      this.watchers.push(mo);
      if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(again); ro.observe(this.host); this.watchers.push(ro); }
    }
  }

  /** What of the layer is on screen: {x, y, w, h} in board units, and px, device pixels per unit. */
  view() {
    const b = this.box, r = this.host.getBoundingClientRect?.();
    const vb = (this.host.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    if (!r || !(r.width > 0) || vb.length !== 4 || !(vb[2] > 0)) return null;
    const [vx, vy, vw, vh] = vb;
    const k = Math.min(r.width / vw, r.height / vh);   // xMidYMid meet
    const ux = vx - (r.width / k - vw) / 2, uy = vy - (r.height / k - vh) / 2;
    const dpr = globalThis.devicePixelRatio || 1;
    let px = k * dpr;
    let x0 = Math.max(b.x, ux), y0 = Math.max(b.y, uy);
    const x1 = Math.min(b.x + b.w, ux + r.width / k), y1 = Math.min(b.y + b.h, uy + r.height / k);
    if (!(x1 > x0 && y1 > y0)) return null;
    // Start on a whole device pixel of the screen (the root's own offset included), so the
    // canvas's pixels sit on the screen's and nothing is resampled.
    const sx = r.left * dpr + (x0 - ux) * px, sy = r.top * dpr + (y0 - uy) * px;
    x0 -= (sx - Math.floor(sx)) / px; y0 -= (sy - Math.floor(sy)) / px;
    let cw = Math.ceil((x1 - x0) * px), ch = Math.ceil((y1 - y0) * px);
    if (Math.max(cw, ch) > MAX_PX) { const f = MAX_PX / Math.max(cw, ch); px *= f; cw = Math.ceil(cw * f); ch = Math.ceil(ch * f); }
    return { x: x0, y: y0, w: cw / px, h: ch / px, px, cw, ch };
  }

  /** What the view depends on: the root's viewBox and place on screen. */
  viewSig() {
    const r = this.host.getBoundingClientRect?.();
    return `${this.host.getAttribute('viewBox')}|${r?.left},${r?.top},${r?.width},${r?.height}|${globalThis.devicePixelRatio}`;
  }

  /** Something changed: in rect ({x, y, w, h}, board units) only, or everywhere. */
  dirty(rect) {
    if (!rect) this.rects = null;
    else if (!this.isDirty || this.rects) (this.rects ??= []).push(rect);
    this.isDirty = true;
  }

  /** Paint now if anything changed since the last paint. */
  flush() { if (this.isDirty) this.paint(); }

  /** A paint once the images still loading have come in (several at once: one paint). */
  later() {
    if (this.raf) return;
    this.raf = (globalThis.requestAnimationFrame ?? ((f) => setTimeout(f, 16)))(() => { this.raf = 0; this.paint(); });
  }

  paint() {
    const rects = this.rects;
    this.isDirty = false; this.rects = null;
    if (!this.box) return;
    const sig = this.viewSig();
    const v = sig === this.painted && this.v ? this.v : this.view();
    if (!v) { this.fo.setAttribute('width', 0); this.painted = null; return; }
    const { ctx } = this;
    if (sig !== this.painted || v !== this.v || !rects || this.pending) {
      // The whole view (also while images are still coming in: each arrival paints them all).
      this.painted = sig; this.v = v;
      for (const [k, val] of Object.entries({ x: v.x, y: v.y, width: v.w, height: v.h })) this.fo.setAttribute(k, val);
      if (this.canvas.width !== v.cw) this.canvas.width = v.cw;
      if (this.canvas.height !== v.ch) this.canvas.height = v.ch;
      this.scale = v.px;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, v.cw, v.ch);
      ctx.setTransform(v.px, 0, 0, v.px, -v.x * v.px, -v.y * v.px);
      ctx.imageSmoothingEnabled = false;
      this.walk(this.src, null);
      return;
    }
    // Only where something changed: cleared on whole device pixels, and everything that reaches
    // into it drawn again in order (a tall sprite from the row below included).
    const px = v.px;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rects) { x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
    const X0 = Math.floor((x0 - v.x) * px), Y0 = Math.floor((y0 - v.y) * px), X1 = Math.ceil((x1 - v.x) * px), Y1 = Math.ceil((y1 - v.y) * px);
    if (X1 <= 0 || Y1 <= 0 || X0 >= v.cw || Y0 >= v.ch) return;
    const R = { x: v.x + X0 / px, y: v.y + Y0 / px, x1: v.x + X1 / px, y1: v.y + Y1 / px };
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath(); ctx.rect(X0, Y0, X1 - X0, Y1 - Y0); ctx.clip();
    ctx.clearRect(X0, Y0, X1 - X0, Y1 - Y0);
    ctx.setTransform(px, 0, 0, px, -v.x * px, -v.y * px);
    ctx.imageSmoothingEnabled = false;
    for (const e of this.src.childNodes) {
      const b = this.bbox(e);
      if (b && (b.x >= R.x1 || b.y >= R.y1 || b.x + b.w <= R.x || b.y + b.h <= R.y)) continue;
      this.walkOne(e, null);
    }
    ctx.restore();
  }

  /** Where a top-level element of the drawing can reach (board units), or null: anywhere. */
  bbox(e) {
    const T = this.tile;
    if (e.tagName === 'g') {
      const k = e.getAttribute('data-k');
      if (!k) return null;
      const [x, y] = k.split(',').map(Number);
      return { x: (x - 1) * T, y: (y - 2) * T, w: 3 * T, h: 3 * T };   // a building and what stands above it
    }
    if (!e.hasAttribute?.('width')) return null;
    const w = num(e, 'width'), h = num(e, 'height');
    return { x: num(e, 'x') - 2, y: num(e, 'y') - 2, w: w + 4, h: h + 4 };
  }

  walkOne(e, team) {
    const box = { childNodes: [e] };
    this.walk(box, team);
  }

  walk(node, team) {
    for (const e of node.childNodes) {
      const tag = e.tagName;
      if (!tag) continue;
      const cls = e.getAttribute('class') ?? '';
      const t = TEAM.exec(cls)?.[1] ?? team;
      if (tag === 'g') {
        const tr = e.getAttribute('transform');
        const op = e.getAttribute('opacity');
        if (tr || op) { this.ctx.save(); applyTransform(this.ctx, tr); if (op) this.ctx.globalAlpha *= Number(op); this.walk(e, t); this.ctx.restore(); }
        else this.walk(e, t);
      } else if (tag === 'use') this.use(e, t);
      else if (tag === 'image') this.image(e, hrefOf(e), num(e, 'x'), num(e, 'y'), num(e, 'width'), num(e, 'height'), e.getAttribute('preserveAspectRatio'));
      else if (tag === 'svg') this.region(e, t);
      else if (tag === 'rect') this.rect(e, cls);
      else if (tag === 'text') this.text(e, cls);
    }
  }

  /** A loaded Image for href, or null (asks for a paint when it arrives). */
  loaded(href, make) {
    let im = this.images.get(href);
    if (!im) {
      im = new Image();
      this.images.set(href, im);
      this.pending++;
      const done = () => { this.pending--; this.later(); };
      im.onload = done; im.onerror = done;
      make ? make(im) : (im.src = href);
    }
    return im.complete && im.naturalWidth ? im : null;
  }

  /** (x, y, w, h) moved to the nearest whole device pixels, under the canvas's current
   *  transform (a scale and a shift): sprites drawn with smoothing off at a fractional place or
   *  size leave a column or row of a tile unpainted (a crack) or doubled. */
  snap(x, y, w, h) {
    const t = this.ctx.getTransform();
    if (t.b || t.c || !t.a || !t.d) return [x, y, w, h];
    const X0 = Math.round(t.a * x + t.e), Y0 = Math.round(t.d * y + t.f);
    const X1 = Math.round(t.a * (x + w) + t.e), Y1 = Math.round(t.d * (y + h) + t.f);
    return [(X0 - t.e) / t.a, (Y0 - t.f) / t.d, (X1 - X0) / t.a, (Y1 - Y0) / t.d];
  }

  image(e, href, x, y, w, h, par) {
    const im = href && this.loaded(href);
    if (!im) return;
    const nw = im.naturalWidth, nh = im.naturalHeight;
    if (par === 'none') return this.ctx.drawImage(im, ...this.snap(x, y, w, h));
    // xMidYMid meet unless told otherwise (AWBW's tall sprites: xMidYMax, standing on the tile).
    const s = Math.min(w / nw, h / nh), dw = nw * s, dh = nh * s;
    const ay = /YMax/.test(par ?? '') ? h - dh : /YMin/.test(par ?? '') ? 0 : (h - dh) / 2;
    const ax = /xMax/.test(par ?? '') ? w - dw : /xMin/.test(par ?? '') ? 0 : (w - dw) / 2;
    this.ctx.drawImage(im, ...this.snap(x + ax, y + ay, dw, dh));
  }

  /** A nested <svg x y width height viewBox>: a region of a sheet, clipped to its box. */
  region(e, team) {
    const [vx, vy, vw, vh] = (e.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    const x = num(e, 'x'), y = num(e, 'y'), w = num(e, 'width'), h = num(e, 'height');
    if (!(vw > 0 && vh > 0 && w > 0 && h > 0)) return;
    const { ctx } = this;
    // The usual case, one image (a sprite sheet) under it: drawn from just that cell of the sheet,
    // so no neighboring cell's pixels can bleed in at the edges, on whole device pixels.
    const kids = [...e.children];
    if (kids.length === 1 && kids[0].localName === 'image') {
      const k = kids[0], im = this.loaded(hrefOf(k));
      const ix = num(k, 'x'), iy = num(k, 'y'), iw = num(k, 'width'), ih = num(k, 'height');
      if (im && iw > 0 && ih > 0 && (k.getAttribute('preserveAspectRatio') ?? 'none') === 'none') {
        const fx = im.naturalWidth / iw, fy = im.naturalHeight / ih;
        ctx.drawImage(im, (vx - ix) * fx, (vy - iy) * fy, vw * fx, vh * fy, ...this.snap(x, y, w, h));
        return;
      }
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.translate(x, y); ctx.scale(w / vw, h / vh); ctx.translate(-vx, -vy);
    this.walk(e, team);
    ctx.restore();
  }

  /** The team colours a class gives the sprites (read from the page's CSS, so a theme's own
   *  army colours are what's drawn). */
  colours(team) {
    if (!team) return null;
    let c = this.teams.get(team);
    if (!c) {
      const probe = document.createElementNS(SVGNS, 'g');
      probe.setAttribute('class', team);
      this.host.appendChild(probe);
      const cs = getComputedStyle(probe);
      c = {};
      for (const k of ['--team', '--team-dark', '--team-light', '--ink']) { const v = cs.getPropertyValue(k).trim(); if (v) c[k] = v; }
      probe.remove();
      this.teams.set(team, c);
    }
    return c;
  }

  use(e, team) {
    const id = hrefOf(e).replace(/^#/, '');
    const sym = id && document.getElementById(id);
    if (!sym) return;
    const x = num(e, 'x'), y = num(e, 'y'), w = num(e, 'width', 40), h = num(e, 'height', 40);
    const c = this.colours(team);
    const base = `${id}|${c ? Object.values(c).join(',') : ''}`;
    const key = `${base}|${Math.round(w * this.scale)}x${Math.round(h * this.scale)}`;
    let im = this.symbols.get(key);
    if (!im) {
      // The symbol as an image of its own, its colour variables filled in.
      const vb = sym.getAttribute('viewBox') ?? `0 0 ${w} ${h}`;
      let body = sym.innerHTML;
      body = body.replace(/var\((--[\w-]+)(?:,\s*([^)]+))?\)/g, (m, k, d) => c?.[k] ?? d ?? m);
      const px = (v) => Math.max(1, Math.round(v * this.scale));
      const svg = `<svg xmlns="${SVGNS}" width="${px(w)}" height="${px(h)}" viewBox="${vb}" preserveAspectRatio="${sym.getAttribute('preserveAspectRatio') ?? 'xMidYMid meet'}">${body}</svg>`;
      im = new Image();
      this.symbols.set(key, im);
      this.pending++;
      const got = im;
      im.onload = () => { this.pending--; this.any.set(base, got); this.later(); };
      im.onerror = () => { this.pending--; this.later(); };
      im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }
    // At a new zoom, until its own size has loaded: the symbol at the size it had (no gap).
    const show = im.complete && im.naturalWidth ? im : this.any.get(base);
    if (!show) return;
    // libaw's sprites are vectors: drawn smoothed, as SVG draws them (AWBW's pixel art isn't).
    const { ctx } = this, was = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(show, x, y, w, h);
    ctx.imageSmoothingEnabled = was;
  }

  style(cls) {
    let s = this.styles.get(cls);
    if (!s) {
      const probe = document.createElementNS(SVGNS, 'text');
      probe.setAttribute('class', cls);
      this.host.appendChild(probe);
      const cs = getComputedStyle(probe);
      s = { fill: cs.fill, opacity: Number(cs.opacity) || 1, font: `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, anchor: cs.textAnchor };
      probe.remove();
      this.styles.set(cls, s);
    }
    return s;
  }

  rect(e, cls) {
    const s = cls ? this.style(cls) : null;
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = e.getAttribute('fill') ?? s?.fill ?? '#000';
    ctx.globalAlpha *= Number(e.getAttribute('opacity') ?? s?.opacity ?? 1);
    const x = num(e, 'x'), y = num(e, 'y'), w = num(e, 'width'), h = num(e, 'height'), r = num(e, 'rx');
    ctx.beginPath();
    if (r && ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.restore();
  }

  text(e, cls) {
    const s = cls ? this.style(cls) : null;
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = e.getAttribute('fill') ?? s?.fill ?? '#000';
    if (s?.font) ctx.font = s.font;
    const a = e.getAttribute('text-anchor') ?? s?.anchor;
    ctx.textAlign = a === 'middle' ? 'center' : a === 'end' ? 'right' : 'left';
    ctx.fillText(e.textContent, num(e, 'x'), num(e, 'y'));
    ctx.restore();
  }
}
