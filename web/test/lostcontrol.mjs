// "The boss loses control" in the page's engine (js/local.js, the rule is campaign.js bossLosing): in
// a campaign whose boss a hosted bot plays, the rule fires once, at the start of the boss's turn,
// and from then on the greedy bot plays the boss with no more requests to the relay; Undo to
// before it takes it back, and the same play fires it on the same day again. It never fires
// without a hosted bot. A whole game with the switch in it, won, still replays in the engine
// (libaw::runcheck) to the same win.
//   [AWBW_REPLAY_BIN=target/release/awbw-replay] node web/test/lostcontrol.mjs   (needs web/pkg; without the tool the replay check is skipped)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { LocalConn } from '../js/local.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const wasm = readFileSync(here('../pkg/libaw_wasm_bg.wasm'));
const E = await import('../pkg/libaw_wasm.js');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// A relay whose bot only ends its turns (so the player's plan below meets no resistance until the switch).
let asked = 0;
globalThis.fetch = async () => { asked += 1; return new Response(JSON.stringify({ ok: true, action: { type: 'end_turn' } }), { status: 200 }); };
async function game({ hosted = true, seed = 5 } = {}) {
  const c = await new LocalConn().open(wasm);
  if (hosted) c.hosted = { url: 'https://relay.test/practice/bot/search-ai', name: 'Search AI' };
  const seen = [];
  c.onMessage = (m) => seen.push(m);
  await c.request({ type: 'create', practice: { campaign: true, opponents: 'bot' }, luck: 'random', seed });
  await c.request({ type: 'join', game: 'plan' });
  await tick();
  const P = c.game.practice;
  const settle = async () => { for (let i = 0; i < 4000 && !c.game.over && (c.game.busy || c.game.state.current !== P.player); i++) await tick(2); await tick(5); };
  const act = (action) => c.request({ type: 'act', game: 'plan', action });
  const endTurn = async () => { await act({ type: 'end_turn' }); await settle(); };
  const switches = () => seen.filter((m) => m.type === 'lost_control');
  return { c, seen, P, act, endTurn, switches };
}

// Operation Hard Rain: two Infantry park on two megabase doors (sealed until day 10), a third waits
// below, and a Tank comes up behind them. When Sturm opens the doors the third steps on and captures
// (10 of 20), shielded on every side; the Tank rolls into the roof Artillery's reach as bait. The
// door falls next turn, so the boss loses control as its day-10 turn begins: the greedy bot plays
// Black Hole from there, its roof gun shells the Tank (worth more than a foot soldier), and on day 11
// the door falls.
const PLAN = {
  1: [[[4, 10], [4, 7], 'wait'], [[6, 10], [6, 7], 'wait'], ['build', [4, 11], 'Infantry'], ['build', [6, 11], 'Infantry']],
  2: [[[4, 7], [4, 4], 'wait'], [[6, 7], [5, 5], 'wait'], [[4, 11], [4, 8], 'wait'], [[6, 11], [6, 8], 'wait']],
  3: [[[5, 5], [5, 4], 'wait'], [[4, 8], [4, 5], 'wait'], [[6, 8], [4, 7], 'wait']],
  4: [[[4, 7], [4, 6], 'wait']],
  8: [['build', [6, 11], 'Tank']],
  9: [[[6, 11], [6, 6], 'wait']],
  10: [[[4, 4], [3, 4], 'wait'], [[4, 5], [4, 4], 'capture'], [[4, 6], [4, 5], 'wait'], [[6, 6], [5, 5], 'wait']],
  11: [[[4, 4], [4, 4], 'capture']],
};
async function playDay(g) {
  for (const step of PLAN[g.c.game.state.day] ?? []) {
    const legal = JSON.parse(E.legal(JSON.stringify(g.c.game.state))).actions.map((a) => a.action);
    const a = step[0] === 'build' ? legal.find((x) => x.type === 'build' && String(x.at) === String(step[1]) && x.unit === step[2])
      : legal.find((x) => x.type === 'move' && String(x.path[0]) === String(step[0]) && String(x.path.at(-1)) === String(step[1]) && x.then.type === step[2]);
    assert.ok(a, `day ${g.c.game.state.day}: ${JSON.stringify(step)} is legal`);
    await g.act(a);
    if (g.c.game.over) return;
  }
}

const g = await game();
while (g.c.game.state.day < 10) {
  await playDay(g);
  const n = asked;
  await g.endTurn();
  if (g.c.game.state.day > 4) assert.equal(asked - n, 1, `day ${g.c.game.state.day - 1}: the hosted bot was asked`);
  assert.equal(g.switches().length, 0, `no switch before day 10 (day ${g.c.game.state.day - 1})`);
  assert.equal(g.c.lostControl(), false);
}
assert.equal(g.c.botKind(g.P.targets), 'hosted');
// The doors' own state on day 10: Sturm has opened them (none was broken), and the roof Artillery stands.
{
  const info = (await g.c.request({ type: 'campaign', game: 'plan' })).info;
  assert.deepEqual(info.door_states.map((d) => [d.state, d.hp]), [['open', 300], ['open', 300], ['open', 300]]);
  assert.ok(Object.values(g.c.game.state.units).some((u) => u.kind === 'Artillery' && u.owner === g.P.targets && u.x === 5 && u.y === 2));
}
// Day 10: the capture leaves 10 for a full-strength Infantry; the boss's turn begins with the door about to fall.
await playDay(g);
let n = asked;
await g.endTurn();
assert.deepEqual(g.switches().map((m) => [m.day, m.why]), [[10, 'door']], 'the boss loses control as its day-10 turn begins');
// The greedy bot fired the roof Artillery, at the Tank (the bait), and the gun stayed where it was.
{
  const fired = g.seen.filter((m) => m.type === 'event' && m.by === g.P.targets && m.day === 10 && m.action?.then?.type === 'attack' && String(m.action.path[0]) === '5,2');
  assert.deepEqual(fired.map((m) => [m.action.path.length, String(m.action.then.target)]), [[1, '5,5']], 'one shot from the roof, at the Tank');
  assert.equal(Object.values(g.c.game.state.units).find((u) => u.x === 4 && u.y === 4)?.hp.hi, 100, 'the capturing Infantry was left alone');
}
assert.equal(asked - n, 0, 'the relay is not asked on the turn of the switch');
assert.equal(g.c.botKind(g.P.targets), 'engine', 'the greedy bot plays the boss now');
assert.equal(g.c.lostControl(), true);
assert.ok(!g.seen.some((m) => m.type === 'hosted' && !m.ok), 'no failure note: this is not an outage');
// The switch comes after the event that ended our turn and before the boss's first action.
{
  const i = g.seen.findIndex((m) => m.type === 'lost_control');
  assert.ok(g.seen.slice(0, i).some((m) => m.type === 'event' && m.by === g.P.player && m.day === 10 && m.ended_turn));
  assert.ok(!g.seen.slice(0, i).some((m) => m.type === 'event' && m.by === g.P.targets && m.day === 10), 'before the boss moves');
}
// Undo (our End turn and the boss's turn with it): before the switch again, the hosted bot's game.
await g.c.request({ type: 'undo', game: 'plan' });
assert.equal(g.c.game.state.day, 10);
assert.equal(g.c.lostControl(), false, 'undone to before it');
assert.equal(g.c.botKind(g.P.targets), 'hosted');
// The same play again: the same day, the same reason.
n = asked;
await g.endTurn();
assert.deepEqual(g.switches().map((m) => [m.day, m.why]), [[10, 'door'], [10, 'door']], 'the same position switches the same way');
assert.equal(asked - n, 0);
// It stays: a turn later the relay is still not asked, and nothing fires again.
if (!g.c.game.over) {
  await playDay(g);   // day 11: the door falls
  assert.equal(g.c.game.over, true, 'the door falls on day 11');
}
await tick(20);
assert.equal(g.switches().length, 2, 'once a game (twice here: undone and played again)');
assert.equal(asked - n, 0, 'no request to the relay after the switch');
const over = g.seen.find((m) => m.type === 'game_over');
assert.equal(String(over.winner), String(g.c.game.state.players.find((p) => p.id === g.P.player).team));
// The run record carries what was played, the greedy boss's turn included: the engine replays it to the same win.
const run = g.c.runRecord();
assert.equal(run.mission, 'hard-rain');
assert.equal(run.revision, 2, "the record names the mission's rules revision");
const bin = process.env.AWBW_REPLAY_BIN;
let checked = 'replay check skipped (no AWBW_REPLAY_BIN)';
if (bin) {
  const out = JSON.parse(spawnSync(bin, ['--verify-run'], { input: JSON.stringify(run), encoding: 'utf8' }).stdout);
  assert.deepEqual({ ok: out.ok, won: out.won, day: out.day }, { ok: true, won: true, day: 11 }, JSON.stringify(out));
  checked = `runcheck: ${out.actions} actions, won on day ${out.day}`;
  // The same game without its revision (a page loaded before the rules changed sends none): refused
  // by name and marked stale, never replayed into a verdict.
  const old = JSON.parse(spawnSync(bin, ['--verify-run'], { input: JSON.stringify({ mission: run.mission, log: run.log }), encoding: 'utf8' }).stdout);
  assert.equal(old.ok, false);
  assert.equal(old.stale, true);
  assert.match(old.error, /another revision of the mission's rules: the run is revision 1, the mission is now revision 2/);
}

// Without a hosted bot the rule never applies: the same kind of position (a door about to fall, the
// doors open) switches nothing; with one, it does at once.
for (const hosted of [false, true]) {
  const h = await game({ hosted });
  const s = h.c.game.state;
  s.campaign.phase = 5; s.campaign.region = null;
  h.c.game.bot.kind = h.c.botFor();   // the boss acts by now
  const door = s.buildings.find(([x, y]) => x === 4 && y === 4)[2];
  door.capture = 3;
  Object.assign(Object.values(s.units).find((u) => u.owner === h.P.player && u.kind === 'Infantry'), { x: 4, y: 4 });
  await h.endTurn();
  assert.equal(h.switches().length, hosted ? 1 : 0, hosted ? 'a hosted boss: the switch' : 'the greedy boss: no switch');
  assert.equal(h.c.lostControl(), hosted);
}
// A door the player broke open counts while the phase still keeps the doors sealed (day 6 here):
// about to fall, the boss loses control. The same position with that door whole (sealed): nothing.
for (const broken of [true, false]) {
  const h = await game();
  const s = h.c.game.state;
  s.campaign.phase = 2; s.day = 6;
  h.c.game.bot.kind = h.c.botFor();
  s.campaign.door_hp = broken ? [0, 300, 300] : [300, 300, 300];
  s.buildings.find(([x, y]) => x === 4 && y === 4)[2].capture = 3;
  Object.assign(Object.values(s.units).find((u) => u.owner === h.P.player && u.kind === 'Infantry'), { x: 4, y: 4 });
  await h.endTurn();
  assert.deepEqual(h.switches().map((m) => m.why), broken ? ['door'] : [], broken ? 'a broken door about to fall: the switch' : 'a sealed door: no switch');
}
console.log(`lostcontrol ok: the switch on day 10, once, no relay requests after it, Undo takes it back; ${checked}`);
