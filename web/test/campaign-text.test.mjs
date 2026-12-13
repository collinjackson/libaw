// The campaign's words and drawings that need no engine (js/campaign.js): every boss has a face of
// our own for the speech card (inline SVG, nothing linked), and notes kept for later are listed
// in the Field Orders.
//   node web/test/campaign-text.test.mjs
import assert from 'node:assert/strict';
import { MISSIONS, bossFace, ordersHTML } from '../js/campaign.js';

// Every mission's boss: a name, a letter badge to fall back on, and a face that is a self-contained SVG.
const faces = new Set();
for (const [id, m] of Object.entries(MISSIONS)) {
  assert.ok(m.boss.name && m.boss.badge && m.boss.style, `${id}: name, badge, style`);
  const svg = bossFace(m.boss);
  assert.match(svg, /^<svg viewBox="0 0 56 56"[^>]*aria-hidden="true"[^>]*>[\s\S]+<\/svg>$/, `${id}: a face`);
  assert.ok(!/href|url\(|<image|<script|<foreignObject|https?:/i.test(svg), `${id}: nothing linked or embedded`);
  assert.ok(svg.length < 2500, `${id}: small (${svg.length} bytes)`);
  faces.add(svg);
}
assert.equal(faces.size, Object.keys(MISSIONS).length, 'each boss has its own face');
// A boss with no drawing: no face (the page shows the letter badge).
assert.equal(bossFace({ name: 'Nobody', badge: 'N', style: 'nobody' }), '');
assert.equal(bossFace(undefined), '');

// Notes: none, no section; else folded at the foot of the orders, newest first, escaped.
const info = { mission: 'hard-rain', objectives: [], phases: [], doors_open: false };
assert.ok(!ordersHTML(info, { day: 3 }).includes('class="past notes"'));
const html = ordersHTML(info, { day: 9, notes: [{ day: 3, text: 'Search AI isn\'t answering (it is offline); libaw\'s greedy bot plays this turn.' }, { day: 8, text: 'a <b> note' }] });
assert.match(html, /<details class="past notes"><summary>2 notes<\/summary>/);
assert.ok(html.indexOf('Day 8: a &lt;b&gt; note') < html.indexOf('Day 3: Search AI isn\'t answering (it is offline)'), 'newest first, escaped');
assert.match(ordersHTML(info, { day: 3, notes: [{ day: 3, text: 'x' }] }), /<summary>1 note<\/summary>/);
console.log('campaign text ok');
