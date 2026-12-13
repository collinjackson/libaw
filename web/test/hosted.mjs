// A hosted bot (Search AI through a relay) as Black Hole in the page's engine (js/local.js): its
// answers are played; offline or an error, libaw's greedy bot plays that turn and a note says so.
//   node web/test/hosted.mjs        (after wasm-pack build crates/wasm --target web --out-dir ../../web/pkg)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { LocalConn } from '../js/local.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const wasm = readFileSync(here('../pkg/libaw_wasm_bg.wasm'));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function game(fetchImpl, opts = {}) {
  globalThis.fetch = fetchImpl;
  const c = await new LocalConn().open(wasm);
  c.hosted = { url: 'https://relay.test/practice/bot/search-ai', name: 'Search AI' };
  Object.assign(c, opts);
  game.conn = c;
  const seen = [];
  c.onMessage = (m) => seen.push(m);
  await c.request({ type: 'create', practice: {}, luck: 'best' });   // the free game: Black Hole acts from day 1
  await c.request({ type: 'join', game: 'plan' });
  await tick();
  assert.equal(c.game.bot.kind, 'hosted');
  await c.request({ type: 'act', game: 'plan', action: { type: 'end_turn' } });
  for (let i = 0; i < 400 && (c.game.busy || c.game.state.current !== c.game.practice.player); i++) await tick(10);
  return { c, seen };
}

// Answers: the request is act v1 with a turn file, and its end_turn is played.
let body = null;
let { seen } = await game(async (url, init) => {
  body = JSON.parse(init.body);
  return new Response(JSON.stringify({ ok: true, action: { type: 'end_turn' }, ms: 5 }), { status: 200 });
});
assert.ok(body.state.gameState.terrain && body.game.startsWith('practice-') && body.think_ms > 0);
assert.ok(seen.some((m) => m.type === 'hosted' && m.ok));
assert.ok(!seen.some((m) => m.type === 'hosted' && !m.ok));

// Offline: the greedy bot plays the turn, with one note.
({ seen } = await game(async () => { throw new TypeError('Failed to fetch'); }));
const notes = seen.filter((m) => m.type === 'hosted' && !m.ok);
assert.equal(notes.length, 1);
assert.match(notes[0].note, /Search AI isn't answering .*greedy bot plays this turn/);
assert.ok(seen.filter((m) => m.type === 'event' && m.by !== 1 && m.action.type !== 'end_turn').length > 0, 'the greedy bot moved');

// An error status: the same.
({ seen } = await game(async () => new Response(JSON.stringify({ ok: false, error: 'Search AI took too long' }), { status: 504 })));
assert.equal(seen.filter((m) => m.type === 'hosted' && !m.ok).length, 1);
// Slow answers (each in time, the turn too long in all): past the turn's budget the greedy bot
// finishes the turn, with one note; the turn never hangs.
let asked = 0;
const { seen: seen2, c: conn } = await game(async () => {
  const conn = game.conn;
  asked += 1;
  await tick(30);
  return new Response(JSON.stringify({ ok: true, action: conn.engineMove(conn.game) }), { status: 200 });
}, { hostedTurnMs: 50 });
const slow = seen2.filter((m) => m.type === 'hosted' && !m.ok);
assert.equal(slow.length, 1);
assert.match(slow[0].note, /ran long/);
assert.ok(asked >= 1 && asked <= 3, `asked ${asked} times`);
assert.equal(conn.game.state.current, conn.game.practice.player, 'the turn came back');
console.log('hosted ok: answers played, offline and errors fall back to the greedy bot with a note');
