// A campaign run comes back from its record (js/local.js `restore`, what the page does after a
// reload): Hard Rain played for a few days with the greedy bot on both sides (luck random, an undo
// included), then the record's seed and log played again in a new game give the very same position,
// the same steps for Undo, and a game that goes on from there. A record the engine refuses throws.
//   node web/test/restore.mjs   (needs web/pkg: wasm-pack build crates/wasm --target web --out-dir ../../web/pkg)
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { LocalConn } from '../js/local.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if (!existsSync(here('../pkg/libaw_wasm_bg.wasm'))) { console.log('restore: skipped (no web/pkg)'); process.exit(0); }
const wasm = readFileSync(here('../pkg/libaw_wasm_bg.wasm'));
const E = await import('../pkg/libaw_wasm.js');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const settle = async (c) => { for (let i = 0; i < 600 && (c.game.busy || c.game.state.current !== c.game.practice.player); i++) await tick(5); };
async function start(seed) {
  const c = await new LocalConn().open(wasm);
  c.seen = [];
  c.onMessage = (m) => c.seen.push(m);
  await c.request({ type: 'create', practice: { campaign: true, opponents: 'bot' }, luck: 'random', ...(seed ? { seed } : {}) });
  return c;
}
/** The player's turn by the greedy bot (a stand-in for a person), up to `most` actions, without ending it. */
async function playTurn(c, most = 60) {
  for (let n = 0; n < most && c.game.state.current === c.game.practice.player && !c.game.over; n++) {
    const a = JSON.parse(E.bot_move(JSON.stringify(c.game.state))).action;
    if (a.type === 'end_turn') break;
    await c.request({ type: 'act', game: 'plan', action: a });
  }
}
const endTurn = async (c) => { await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } }); await settle(c); };

const a = await start(4242);
await a.request({ type: 'join', game: 'plan' });
for (let turn = 0; turn < 7; turn++) {
  await playTurn(a);
  if (turn === 2) await a.request({ type: 'undo', game: 'plan' });   // an undone move is not in the record
  await endTurn(a);
}
await playTurn(a, 2);   // mid-turn: two actions into day 8
const run = a.runRecord();
assert.ok(run.log.length > 30, `a real game: ${run.log.length} actions`);
assert.equal(a.game.state.day, 8);

// The same record in a new game: the same position, to the byte.
const saved = JSON.parse(JSON.stringify({ seed: a.game.seed, log: run.log }));   // as it comes back from localStorage
const b = await start(saved.seed);
const r = await b.request({ type: 'restore', game: 'plan', log: saved.log });
await tick(5);
assert.equal(r.type, 'restored');
assert.equal(JSON.stringify(b.game.state), JSON.stringify(a.game.state), 'the restored position is the one left');
assert.deepEqual(b.runRecord(), run, 'and its record is the same run');
assert.equal(JSON.stringify(JSON.parse(E.practice_campaign(JSON.stringify(b.game.state)))), JSON.stringify(JSON.parse(E.practice_campaign(JSON.stringify(a.game.state)))), 'phases, objectives and unlocks too');
assert.ok(b.seen.some((m) => m.type === 'state' && m.state === b.game.state), 'the page is sent the restored state');
assert.ok(!b.seen.some((m) => m.type === 'event'), 'none of the replayed actions is announced again');
// Undo steps back as it would have: one step an action of the player's (the bot's turn with the End turn before it).
assert.equal(r.undo.length, b.game.history.length);
assert.equal(r.undo.flat().length, run.log.length);
assert.equal(b.game.history.length, a.game.history.length, 'as many Undo steps as before');
for (let i = 0; i < 3; i++) { await a.request({ type: 'undo', game: 'plan' }); await b.request({ type: 'undo', game: 'plan' }); }
assert.equal(JSON.stringify(b.game.state), JSON.stringify(a.game.state), 'Undo three times: the same earlier position (back across the bot\'s turn)');
assert.equal(b.game.state.day, 7);
// The game goes on from the restored position.
await playTurn(b); await endTurn(b);
assert.equal(b.game.state.day, 8);
assert.ok(b.runRecord().log.length > 0);

// An earlier position of the game has its own record (what the page saves is what it has shown).
const c = await start(77);
await c.request({ type: 'join', game: 'plan' });
await playTurn(c, 1);
const early = c.game.state, earlyRun = c.runRecord();
await playTurn(c); await endTurn(c);
assert.deepEqual(c.runRecord(early), earlyRun);
assert.equal(c.runRecord(c.game.start).log.length, 0, 'the start: nothing to save');

// A record that isn't this game's (an action the engine refuses) throws; so does a game already begun.
const d = await start(saved.seed);
const bent = saved.log.map((e, i) => (i === 3 ? [{ type: 'build', at: [0, 0], unit: 'Tank' }, e[1]] : e));
await assert.rejects(d.request({ type: 'restore', game: 'plan', log: bent }));
await assert.rejects(b.request({ type: 'restore', game: 'plan', log: saved.log }), /at its start/);
// A finished game comes back finished (the end card is shown again).
const f = await start(9);
await f.request({ type: 'join', game: 'plan' });
for (let i = 0; i < 12 && !f.game.over; i++) await endTurn(f);   // only End turn: Black Hole takes the HQ
if (f.game.over) {
  const g = await start(f.game.seed);
  await g.request({ type: 'restore', game: 'plan', log: JSON.parse(JSON.stringify(f.runRecord().log)) });
  await tick(5);
  assert.equal(g.game.over, true);
  assert.ok(g.seen.some((m) => m.type === 'game_over' && m.day === f.game.state.day), 'the end is announced again');
  assert.equal(JSON.stringify(g.game.state), JSON.stringify(f.game.state));
}
console.log(`restore ok: ${run.log.length} actions to day 8 came back to the same position, Undo steps included${f.game.over ? `; a game lost on day ${f.game.state.day} comes back over` : ''}`);
