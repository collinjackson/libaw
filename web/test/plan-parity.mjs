// Parity: does the planner start where the replay viewer is? For each turn of a game storyboard
// (awbw-replay --game-storyboard GAME_DIR), at the end of every shot, the engine's state
// (storyboard::advance, what Plan this turn opens) against the viewer's (story.js statesOf): units
// (kind, owner, place, shown HP, carried), buildings (owner, capture). Then the whole turn played
// and ended by the engine against the next turn's recorded start: units' shown HP, funds, owners.
//   node web/test/plan-parity.mjs GAME.json [...]      (fog games are skipped)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import init, * as E from '../pkg/libaw_wasm.js';
import { turnsOf } from '../js/game.js';
import { statesOf, shots } from '../js/story.js';

await init({ module_or_path: readFileSync(fileURLToPath(new URL('../pkg/libaw_wasm_bg.wasm', import.meta.url))) });
const J = (t) => { const v = JSON.parse(t); if (v.error) throw new Error(v.error); return v; };
const shown = (u) => (u.hp.lo <= 1 && u.hp.hi >= 100 ? '?' : Math.ceil(u.hp.hi / 10));
const unitsOf = (s) => new Map(Object.values(s.units).map((u) => [u.id, `${u.kind} p${u.owner} (${u.x},${u.y}) ${shown(u)}hp${u.carried_by != null ? ' carried' : ''}`]));
const bldOf = (s) => new Map(s.buildings.map(([x, y, b]) => [`${x},${y}`, `owner ${b.owner} cap ${b.capture}`]));
function diff(a, b, what) {
  const out = [];
  for (const [k, v] of a) if (b.get(k) !== v) out.push(`${what} ${k}: engine ${v} / ${b.has(k) ? 'viewer ' + b.get(k) : 'not in viewer'}`);
  for (const [k, v] of b) if (!a.has(k)) out.push(`${what} ${k}: viewer ${v} / not in engine`);
  return out;
}
let total = { games: 0, turns: 0, places: 0, placeBad: 0, notes: 0, ends: 0, endBad: 0, capLeft: 0 };
const examples = [];
for (const f of process.argv.slice(2)) {
  const turns = turnsOf(JSON.parse(readFileSync(f, 'utf8')));
  if (turns[0]?.start?.fog) { console.log(`${f}: fog, skipped`); continue; }
  total.games++;
  let g = { places: 0, placeBad: 0, notes: 0, ends: 0, endBad: 0, capLeft: 0 };
  turns.forEach((sb, t) => {
    total.turns++;
    const states = statesOf(sb);
    for (const sh of shots(sb)) {
      const r = J(E.plan_start(JSON.stringify(sb.start), JSON.stringify(sb.steps.slice(0, sh.to))));
      const view = states[sh.to];
      // A known viewer difference, counted apart: story.js keeps a building's capture progress after
      // the capturing unit walks off; AWBW (and the engine) reset it to 20.
      const onTile = new Set(Object.values(view.units).filter((u) => u.carried_by == null).map((u) => `${u.x},${u.y}`));
      const left = (k) => !onTile.has(k) && r.state.buildings.some(([x, y, b]) => `${x},${y}` === k && b.capture === 20);
      const bd = diff(bldOf(r.state), bldOf(view), 'building').filter((x) => { const k = x.split(' ')[1].replace(':', ''); if (left(k)) { g.capLeft++; return false; } return true; });
      const d = [...diff(unitsOf(r.state), unitsOf(view), 'unit'), ...bd];
      g.places++; g.notes += r.notes.length;
      if (d.length) { g.placeBad++; if (examples.length < 400) examples.push(`${f.split("/").pop()} turn ${t + 1} (day ${sb.day}) after step ${sh.to}: ${d.slice(0, 3).join('; ')}${r.notes.length ? ` [notes: ${r.notes.slice(0, 2).join('; ')}]` : ''}`); }
    }
    const next = turns[t + 1];
    if (!next || next.gap) return;
    const r = J(E.plan_start(JSON.stringify(sb.start), JSON.stringify(sb.steps)));
    const ended = J(E.act_luck(JSON.stringify(r.state), JSON.stringify({ type: 'end_turn' }), 'average', 0)).state;
    const funds = (s) => new Map(s.players.map((p) => [p.id, String(p.funds)]));
    const d = [...diff(unitsOf(ended), unitsOf(next.start), 'unit'), ...diff(funds(ended), funds(next.start), 'funds'), ...diff(bldOf(ended), bldOf(next.start), 'building')];
    g.ends++;
    if (d.length) { g.endBad++; if (examples.length < 400) examples.push(`${f.split("/").pop()} end of turn ${t + 1} (day ${sb.day}) vs next start: ${d.slice(0, 3).join('; ')}`); }
  });
  for (const k of Object.keys(g)) total[k] += g[k];
  console.log(`${f.split('/').pop()}: ${g.places} places, ${g.placeBad} differ from the viewer, ${g.notes} steps not replayed exactly; ${g.ends} turn ends, ${g.endBad} differ from the next start`);
}
console.log('total', JSON.stringify(total));
for (const e of examples) console.log(' -', e);
