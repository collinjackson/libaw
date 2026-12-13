// The campaign's run record (js/local.js runRecord) replays in the engine (libaw::runcheck, the
// `awbw-replay --verify-run` tool) to the same game: the page plays Hard Rain with the greedy bot
// on both sides for a few days (luck random, undo included), and the verifier must agree on the
// day it ended on and on who won.
//   AWBW_REPLAY_BIN=target/release/awbw-replay node web/test/runrecord.mjs   (needs web/pkg; skips without the tool)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { LocalConn } from '../js/local.js';

const bin = process.env.AWBW_REPLAY_BIN;
if (!bin) { console.log('runrecord: skipped (no AWBW_REPLAY_BIN)'); process.exit(0); }
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const verify = (run) => JSON.parse(spawnSync(bin, ['--verify-run'], { input: JSON.stringify(run), encoding: 'utf8' }).stdout);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const c = await new LocalConn().open(readFileSync(here('../pkg/libaw_wasm_bg.wasm')));
const seen = [];
c.onMessage = (m) => seen.push(m);
await c.request({ type: 'create', practice: { campaign: true, opponents: 'bot' }, luck: 'random', seed: 12345 });
await c.request({ type: 'join', game: 'plan' });
await tick();
const P = c.game.practice;
const E = await import('../pkg/libaw_wasm.js');
const settle = async () => { for (let i = 0; i < 600 && (c.game.busy || c.game.state.current !== P.player); i++) await tick(5); };
let undone = false;
for (let turn = 0; turn < 9 && !c.game.over; turn++) {
  // The player: the greedy bot's moves (as a stand-in for a person), the whole turn.
  for (let n = 0; n < 60 && c.game.state.current === P.player && !c.game.over; n++) {
    const a = JSON.parse(E.bot_move(JSON.stringify(c.game.state))).action;
    if (a.type === 'end_turn') break;
    await c.request({ type: 'act', game: 'plan', action: a });
  }
  if (turn === 3 && !undone) { undone = true; await c.request({ type: 'undo', game: 'plan' }); }   // an undone move leaves no trace in the record
  if (c.game.over) break;
  await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
  await settle();
}
const run = c.runRecord();
assert.equal(run.mission, 'hard-rain');
assert.ok(run.log.length > 40, `a real game: ${run.log.length} actions`);
const out = verify(run);
assert.equal(out.ok, true, JSON.stringify(out));
assert.equal(out.day, c.game.state.day, 'the verifier ends on the day the page reached');
assert.equal(out.won, c.game.over ? true : false);
// An action the player could not have made is refused.
const bent = { ...run, log: run.log.map((e, i) => (i === 0 ? [{ type: 'build', at: [0, 0], unit: 'Tank' }, e[1]] : e)) };
assert.equal(verify(bent).ok, false);
// Luck other than random can't be replayed.
await c.request({ type: 'luck', game: 'plan', luck: 'best' });
assert.equal(c.runRecord(), null);
console.log(`runrecord ok: ${run.log.length} actions, day ${out.day}, verified`);
