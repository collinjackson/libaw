// The campaign's words and drawings that need no engine (js/campaign.js): every boss has a face of
// our own for the speech card (inline SVG, nothing linked), notes kept for later are listed in the
// Field Orders, and the rule for the boss losing control (bossLosing) fires when it should and not before.
//   node web/test/campaign-text.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MISSIONS, bossFace, ordersHTML, bossLosing, armyValue, UNIT_COST, LOST_DAY, LOST_RATIO } from '../js/campaign.js';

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

// ---- The boss loses control (bossLosing): a fixed rule on the position at the start of the boss's turn.
{
  // Costs are the data table's (names without punctuation, as the engine's unit kinds).
  const data = JSON.parse(readFileSync(new URL('../../data/units.json', import.meta.url), 'utf8'));
  assert.deepEqual(UNIT_COST, Object.fromEntries(Object.entries(data).map(([k, v]) => [k.replace(/[^A-Za-z]/g, ''), v.cost])));
  const unit = (id, owner, kind, x, y, hp = 100, carried_by = null) => [id, { id, owner, kind, x, y, hp: { hi: hp, lo: hp }, carried_by }];
  const pos = ({ day = 12, units = [], capture = 20, owner = 2 } = {}) => ({ day, current: 2, units: Object.fromEntries(units),
    buildings: [[4, 4, { capture, owner, terrain: 1200 }], [5, 4, { capture: 20, owner: 2, terrain: 1200 }], [9, 9, { capture: 3, owner: 2, terrain: 34 }]] });
  const who = { me: 1, boss: 2, doors: [[4, 4], [5, 4]], doorsOpen: true };
  const even = [unit(1, 1, 'Tank', 1, 1), unit(2, 2, 'Tank', 8, 8)];
  assert.equal(armyValue(pos({ units: [unit(1, 1, 'Tank', 1, 1, 55), unit(2, 1, 'Infantry', 0, 0, 100, 1), unit(3, 2, 'MdTank', 5, 5)] }), 1), 7000 * 0.6 + 1000, 'cost by displayed HP, carried units too');
  // An even game: nothing.
  assert.equal(bossLosing(pos({ units: even }), who), null);
  // 1. A door about to fall: the capture begun, the unit's displayed HP covers the rest.
  assert.equal(bossLosing(pos({ capture: 10, units: [...even, unit(3, 1, 'Infantry', 4, 4)] }), who), 'door');
  assert.equal(bossLosing(pos({ capture: 7, units: [...even, unit(3, 1, 'Mech', 4, 4, 61)] }), who), 'door', '7 HP shown covers 7 left');
  assert.equal(bossLosing(pos({ capture: 13, units: [...even, unit(3, 1, 'Infantry', 4, 4, 70)] }), who), null, 'not next turn: 13 left, 7 HP');
  assert.equal(bossLosing(pos({ capture: 20, units: [...even, unit(3, 1, 'Infantry', 4, 4)] }), who), null, 'standing on a door, no capture begun');
  assert.equal(bossLosing(pos({ capture: 10, units: [...even, unit(3, 1, 'Infantry', 4, 4)] }), { ...who, doorsOpen: false }), null, 'sealed doors: never');
  assert.equal(bossLosing(pos({ capture: 10, units: [...even, unit(3, 2, 'Infantry', 4, 4)] }), who), null, "the boss's own unit on it");
  assert.equal(bossLosing(pos({ capture: 10, units: [...even, unit(3, 1, 'APC', 0, 0), unit(4, 1, 'Infantry', 4, 4, 100, 3)] }), who), null, 'a carried unit is not on the door');
  assert.equal(bossLosing(pos({ units: [...even, unit(3, 1, 'Infantry', 9, 9)] }), who), null, 'another property being captured is not a door');
  assert.equal(bossLosing(pos({ day: 2, capture: 10, units: [...even, unit(3, 1, 'Infantry', 4, 4)] }), who), 'door', 'a door about to fall counts on any day');
  // 2. Past day 8 with three times the boss's army (the doors open).
  const big = [unit(1, 1, 'MdTank', 1, 1), unit(2, 1, 'Tank', 2, 1, 50), unit(3, 2, 'Artillery', 8, 8)];   // 19,500 to 6,000
  assert.equal(bossLosing(pos({ day: LOST_DAY + 1, units: big }), who), 'army');
  assert.equal(bossLosing(pos({ day: LOST_DAY, units: big }), who), null, 'not on day 8 or before');
  assert.equal(bossLosing(pos({ day: 30, units: big }), { ...who, doorsOpen: false }), null, 'not while the doors are sealed');
  assert.equal(bossLosing(pos({ day: 30, units: [unit(1, 1, 'MdTank', 1, 1), unit(3, 2, 'Artillery', 8, 8)] }), who), null, '16,000 to 6,000 is under three times');
  assert.equal(bossLosing(pos({ day: 30, units: [unit(1, 1, 'Tank', 1, 1), unit(2, 1, 'Tank', 2, 1), unit(4, 1, 'Recon', 3, 1), unit(3, 2, 'Artillery', 8, 8)] }), who), 'army', 'exactly three times counts (18,000 to 6,000)');
  assert.equal(bossLosing(pos({ day: 30, units: [unit(1, 1, 'Infantry', 1, 1)] }), who), 'army', 'the boss has no army left');
  assert.equal(bossLosing(pos({ day: 30, units: [] }), who), null, 'no army of the player\'s: nothing');
  assert.equal(LOST_RATIO, 3);
  // The same position gives the same answer (nothing random or timed in it).
  const p = pos({ day: 30, units: big });
  assert.equal(bossLosing(p, who), bossLosing(JSON.parse(JSON.stringify(p)), who));
}
// Each boss has words for it, in the fiction, apart from the hosted bot's failure note.
for (const [id, m] of Object.entries(MISSIONS)) {
  const w = m.boss.lost;
  assert.ok(w?.line && w.after && w.news, `${id}: lost-control words`);
  for (const t of [w.line, w.after, w.news]) assert.ok(!/isn't answering|greedy|Search AI|libaw|offline/i.test(t), `${id}: not the failure note's words: ${t}`);
}
assert.notEqual(MISSIONS['hard-rain'].boss.lost.line, MISSIONS.takeover.boss.lost.line);
console.log('campaign text ok');
