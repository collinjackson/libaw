// Planning one turn in the page's engine (js/local.js plan mode, practice.html?plan=1) under Node:
// the turn's start with steps already played (storyboard::advance), the player to move acts, others
// pass or the greedy bot replies, undo/redo step by step (a bot's whole turn is one step), the plan log.
//   node web/test/plan.mjs        (after wasm-pack build crates/wasm --target web --out-dir ../../web/pkg)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { LocalConn } from '../js/local.js';
import * as E from '../pkg/libaw_wasm.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const c = await new LocalConn().open(readFileSync(here('../pkg/libaw_wasm_bg.wasm')));
const seen = [];
c.onMessage = (m) => seen.push(m);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const last = (type) => seen.findLast((m) => m.type === type);
const settle = async () => { for (let i = 0; i < 200 && (c.game.busy || i < 2); i++) await tick(20); };

// A turn start (the practice map stands in for a recorded game's) and one step already played:
// the Tank moved and fired, as a storyboard records it.
const start = JSON.parse(E.practice_start(JSON.stringify({ co: 'Andy', target_co: 'Max' }))).state;
const tankAt = Object.values(start.units).find((u) => u.kind === 'Tank' && u.owner === 1);
const fire = { type: 'move', unit_id: tankAt.id, path: [[5, 4], [6, 4], [7, 4]], then: { type: 'attack', target: [8, 4] } };
const after = JSON.parse(E.act_luck(JSON.stringify(start), JSON.stringify(fire), 'random', 99)).state;
const shown = (id) => Math.ceil((after.units[id]?.hp.hi ?? 0) / 10);
const steps = [{ type: 'move', unit_id: tankAt.id, path: fire.path, trapped: false },
  { type: 'fire', attacker: { unit_id: tankAt.id, at: [7, 4], display_hp: shown(tankAt.id) }, defender: { unit_id: 9, at: [8, 4], display_hp: shown(9) } }];
await c.request({ type: 'create', luck: 'average', plan: { start, steps, names: { 1: 'alice', 2: 'bob' }, countries: { 1: 'os', 2: 'bm' } } });
await c.request({ type: 'join', game: 'plan' });
await tick();
let st = last('state').state;
const tank = st.units[tankAt.id], target = st.units[9];
assert.deepEqual([tank.x, tank.y, tank.moved], [7, 4, true], 'the step already played is on the board');
assert.equal(Math.ceil(tank.hp.hi / 10), shown(tankAt.id));
assert.equal(Math.ceil(target.hp.hi / 10), shown(9), 'with the recorded result');
assert.deepEqual(c.game.notes, []);
assert.equal(st.players.find((p) => p.id === 1).name, 'alice');

// Plan: an attack (with its forecast in the log), a build; undo, redo.
const legal = last('turn').legal;
const attack = legal.find((a) => a.then?.type === 'attack' && a.unit_id !== tankAt.id);
await c.request({ type: 'act', game: 'plan', action: attack });
const build = last('turn') && (await (async () => { await tick(); return last('turn').legal.find((a) => a.type === 'build'); })());
await c.request({ type: 'act', game: 'plan', action: build });
await tick();
let lines = c.planLines();
assert.equal(lines.length, 2);
assert.ok(lines[0].expect && lines[0].result, 'an attack carries its forecast and roll');
await c.request({ type: 'undo', game: 'plan' });
assert.equal(c.planLines().length, 1);
assert.ok(c.canRedo);
await c.request({ type: 'redo', game: 'plan' });
assert.equal(c.planLines().length, 2);
assert.ok(!c.canRedo);

// End turn with opponents passing: back to alice on day 2 with income paid.
const funds = c.game.state.players[0].funds;
await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
await settle();
st = last('state').state;
assert.equal(st.current, 1);
assert.equal(st.day, 2);
assert.ok(st.players[0].funds > funds, 'income');

// The greedy bot replies instead: its moves are in the log as replies; one undo takes them all back.
await c.request({ type: 'reset', game: 'plan' });
await c.request({ type: 'opponents', game: 'plan', opponents: 'bot' });
await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
await settle();
st = c.game.state;
assert.equal(st.current, 1, "the bot ended its turn");
const replies = c.planLines().filter((l) => l.reply);
assert.ok(replies.length > 0, 'the bot did something');
await c.request({ type: 'undo', game: 'plan' });
assert.equal(c.game.state.day, 1);
assert.equal(c.planLines().filter((l) => l.reply).length, 0, 'undo takes the whole reply back');
console.log(`plan ok: ${lines.length} planned actions, the bot replied with ${replies.length}`);
