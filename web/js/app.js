// The libaw web client: lobby, board, play. Talks to libaw-server over the socket API
// (docs/socket-api.md). Static files only; serve the repo root (web/play_searchbot.sh does) so
// the page can read ../data/*.json and the bundled states.
import { Conn } from './net.js';
import { LocalConn } from './local.js';
import { Board, TILE } from './board.js';
import { awbwArt, AWBW_BASE, AWBW_STILL_BASE } from './art.js';
import { awbwLook } from './look.js';
import * as L from './logic.js';
import { ordersHTML, overText, taunt, unlockNews, BONUS, MISSIONS, missionOf, bossFace, doorStates, roofGun } from './campaign.js';
import { GT, hopTime, turnPace, unitMenu } from './ghost.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// ?qa=1: a read-only view of the game for automated playthroughs (they still play by clicks and taps).
if (params.get('qa') === '1') {
  const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  globalThis.__qa = { state: () => copy(ui.state), legal: () => copy(ui.legal), me: () => ui.me, myTurn: () => isMyTurn(), over: () => copy(ui.over), busy: () => !!ui.conn?.game?.busy,
    trace: () => copy({ ...trace, selected: ui.selected, aim: !!ui.aim, pending: !!ui.pending, mode: ui.mode?.kind ?? null }) };
}
// planner.html: the engine runs in the page (js/local.js) and one seat plays every side.
const PLANNER = document.body.dataset.planner === '1';
// practice.html: the planner on the engine's practice sandbox (libaw::practice), the targets' side passing.
const PRACTICE = document.body.dataset.practice === '1';
// practice.html?plan=1: plan one turn of a recorded game (a host posts the turn: libaw-plan below).
const PLAN = PRACTICE && params.get('plan') === '1';
// practice.html?map=…: practice on a map the host page posts (libaw-map below), not the sandbox's.
const HOSTMAP = PRACTICE && !PLAN && params.has('map');

// A deployed planner names its own data dir and positions (data-data, window.PLANNER_STATES).
const DATA = document.body.dataset.data || '../data/';
const STATES = window.PLANNER_STATES ?? [
  { label: 'Skirmish (original map, day 1)', path: 'states/skirmish.json' },
  { label: 'Test state: game 1755106, day 5', path: '../docs/eval-harness/test-states/game-1755106-turn-008-D5-pid4204600.json' },
  { label: 'Test state: game 1755654, day 11', path: '../docs/eval-harness/test-states/game-1755654-turn-020-D11-pid4205798.json' },
  { label: 'Test state: game 1729758, day 22', path: '../docs/eval-harness/test-states/game-1729758-turn-042-D22-pid4151012.json' },
];

const ui = {
  conn: null, game: null, me: null, spectator: false, info: null, state: null, legal: [], turnPlayer: null,
  selected: null, threat: null, pending: null, mode: null, // pending: practice's chosen square {x, y, acts} (AWBW's menu step); // threat: an enemy's reach, tapped in practice; mode: {kind: 'pick', actions, tiles} for a second pick (fire, unload, ...)
  data: { units: {}, terrain: {}, tmap: {} }, over: null,
};

// ---------- setup ----------
async function loadData() {
  const [units, terrain, tmap, sprites] = await Promise.all([
    fetch(`${DATA}units.json`).then((r) => r.json()),
    fetch(`${DATA}terrain.json`).then((r) => r.json()),
    fetch('assets/terrain-map.json').then((r) => r.json()),
    fetch('assets/sprites.svg').then((r) => r.text()),
  ]);
  $('sprites').innerHTML = sprites;
  Object.assign(ui.data, { units, terrain, tmap });
}

const board = { b: null };

function setupTheme() {
  if (!$('btn-theme')) return;   // practice.html: js/theme.js (?theme=, a host's postMessage)
  const saved = safeGet('libaw:theme');
  if (saved) document.documentElement.dataset.theme = saved;
  $('btn-theme').onclick = () => {
    const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    safeSet('libaw:theme', next);
  };
}
function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
function safeDel(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } }

// ---------- log ----------
function log(text, cls = '') {
  const li = document.createElement('li');
  li.textContent = text;
  if (cls) li.className = cls;
  $('log').prepend(li);
  while ($('log').children.length > 200) $('log').lastChild.remove();
}

// ---------- connection + lobby ----------
async function connect() {
  ui.conn?.close();
  const url = $('server').value.trim();
  $('connstatus').textContent = 'connecting…';
  try {
    ui.conn = await new Conn(url).open();
  } catch (e) {
    $('connstatus').textContent = e.message;
    return false;
  }
  ui.conn.onMessage = onMessage;
  ui.conn.onClose = () => { $('connstatus').textContent = 'disconnected'; setTurnInfo('disconnected'); };
  const w = await ui.conn.request({ type: 'hello', name: 'libaw-web' });
  $('connstatus').textContent = `${w.server} ${w.version ?? ''} · protocol ${w.protocol}`;
  $('lobby-in').hidden = false;
  await refreshGames();
  return true;
}

async function refreshGames() {
  const { games } = await ui.conn.request({ type: 'list' });
  const box = $('games');
  box.replaceChildren();
  if (!games.length) box.innerHTML = '<div class="muted">No games yet.</div>';
  for (const g of games) {
    const d = document.createElement('div');
    d.className = 'game';
    d.innerHTML = `<div><b>${esc(g.game)}</b> · day ${g.day}${g.over ? ' · over' : ''}${g.fog ? ' · fog' : ''}</div>`;
    const row = document.createElement('div');
    row.className = 'row';
    g.players.forEach((p, i) => {
      const b = document.createElement('button');
      b.textContent = p.taken ? `${p.co} (${p.name || 'taken'})` : `Play ${p.co}`;
      b.disabled = p.taken && !tokenFor(g.game, i);
      b.className = `p${i}`;
      b.onclick = () => join(g.game, i);
      row.append(b);
    });
    const s = document.createElement('button');
    s.textContent = 'Watch';
    s.onclick = () => spectate(g.game);
    row.append(s);
    d.append(row);
    box.append(d);
  }
}

async function createGame() {
  const st = STATES[Number($('newstate').value)];
  const turn = await fetch(st.path).then((r) => r.json());
  try {
    const c = await ui.conn.request({ type: 'create', turn, max_days: Number($('newdays').value) || 0,
      fog: $('newfog').checked, powers: $('newpowers').checked, weather: $('newweather')?.value || 'clear' });
    safeSet(spectateKey(c.game), c.spectator_key);   // only the creator can watch a running game
    log(`created ${c.game}`);
    await refreshGames();
  } catch (e) { log(`create: ${e.message}`, 'err'); }
}

const tokenKey = (game, seat) => `libaw:${$('server').value.trim()}:${game}:${seat}`;
const tokenFor = (game, seat) => safeGet(tokenKey(game, seat));
const spectateKey = (game) => `libaw:${$('server').value.trim()}:${game}:spectate`;

async function join(game, seat) {
  resetGame();
  try {
    const token = tokenFor(game, seat);
    const j = await ui.conn.request({ type: 'join', game, seat, ...(token ? { token } : {}) });
    Object.assign(ui, { game, me: j.player, spectator: false, info: j.info });
    safeSet(tokenKey(game, seat), j.token);
    history.replaceState(null, '', `?server=${encodeURIComponent($('server').value.trim())}&game=${encodeURIComponent(game)}&seat=${seat}`);
    log(`joined ${game} as player ${j.player}`);
  } catch (e) { log(`join: ${e.message}`, 'err'); }
}

async function spectate(game) {
  resetGame();
  try {
    const key = safeGet(spectateKey(game));
    const j = await ui.conn.request({ type: 'spectate', game, ...(key ? { key } : {}) });
    Object.assign(ui, { game, me: null, spectator: true, info: j.info });
    history.replaceState(null, '', `?server=${encodeURIComponent($('server').value.trim())}&game=${encodeURIComponent(game)}&spectate=1`);
    log(`watching ${game}`);
  } catch (e) { log(`spectate: ${e.message}`, 'err'); }
}

function resetGame() {
  if (ui.game && ui.conn) ui.conn.send({ type: 'leave', game: ui.game });
  Object.assign(ui, { game: null, me: null, state: null, legal: [], selected: null, mode: null, over: null, turnPlayer: null });
  closeMenu();
}

// ---------- server messages ----------
function onMessage(m) {
  if (m.game && m.game !== ui.game) return;
  if (PRACTICE) saveRun();   // the campaign's run, as far as the page has shown it (after this message)
  switch (m.type) {
    case 'state':
      if (PLANNER) ui.me = m.state.current;
      ui.state = m.state;
      ui.income = m.income ?? null;   // per player id, from the server (engine rule, CO bonus included)
      ui.previews = new Map();   // damage previews hold for one state only
      if (m.state.current !== ui.me) { ui.legal = []; ui.selected = null; ui.mode = null; closeMenu(); }
      render();
      break;
    case 'turn':
      ui.legal = m.legal;
      ui.turnPlayer = m.player;
      render();
      autoEnd();
      break;
    case 'event': {
      if (PRACTICE) { practiceEvent(m); break; }
      const who = m.by === ui.me && !PLANNER ? 'You' : playerName(m.by);
      log(`Day ${m.day} · ${who}: ${m.label ?? L.describe(m.action, ui.state)}`, m.by === ui.me ? 'me' : '');
      if (m.ended_turn) { const nx = nextPlayer(m.by); banner(nx === ui.me ? 'Your turn' : `${playerName(nx)}'s turn`); }
      break;
    }
    case 'hosted':
      // A hosted bot's answer (latency in the log) or its fallback note (once a turn).
      if (m.ok) play.hostedOk = true;
      if (m.ok) log(`${m.name}: ${m.ms} ms`, 'muted');
      else { log(m.note, 'err'); if (!m.quiet) showNote(m.note, ui.state?.day); }
      break;
    case 'lost_control':
      if (campaignOn() && m.game === ui.game) lostControl(m);
      break;
    case 'turn_steps':
      if (campaignOn() && m.game === ui.game) campaignTurn(m);
      break;
    case 'game_over': {
      ui.over = m;
      // The winner is a team id; name its players (a 1v1 team is one player).
      const side = (ui.state?.players ?? []).filter((p) => String(p.team ?? p.id) === String(m.winner)).map((p) => playerName(p.id));
      const won = m.winner == null ? 'No winner' : `${side.length ? side.join(' & ') : `Team ${m.winner}`} ${side.length > 1 ? 'win' : 'wins'}`;
      log(`Game over: ${won} (${m.reason.replace('_', ' ')}), day ${m.day}`);
      if (campaignOn()) { hideTaunt(); hideNote(); showOver(m); const won = String(m.winner) === String(ui.state?.players?.find((p) => p.id === ui.me)?.team ?? ui.me); hostPlay({ event: 'over', won, day: m.day, ...(play.restored ? { restored: true } : {}), ...(won ? { run: ui.conn.runRecord?.() ?? null } : {}) }); }
      else banner(`Game over · ${won}`, 0);
      render();
      break;
    }
    case 'bot_done':
      render();
      break;
    case 'error':
      if (m.id == null) log(`error: ${m.message}`, 'err');
      break;
  }
}

function playerName(id) {
  const p = ui.info?.players?.find((q) => q.id === id);
  if (!p) return `player ${id}`;
  const name = p.name || 'Player ' + (p.seat + 1);
  // The campaign: Sturm commands Black Hole throughout (his CO bonuses, if any, are in the
  // players panel in plain words), and the player's army has no CO to name.
  if (campaignOn()) return id === ui.me ? name : `${missionOf(missionId()).boss.name} · ${name}`;
  return `${name} (${p.co})`;
}
function nextPlayer(id) {
  const ps = ui.state?.players ?? [];
  const i = ps.findIndex((p) => p.id === id);
  return ps[(i + 1) % ps.length]?.id;
}

// ---------- rendering ----------
function order() { return (ui.state?.players ?? []).map((p) => p.id); }

/** Every indirect unit's range, {kind: [min, max]} (data/units.json's). */
function indirectRanges() {
  return (indirectRanges.v ??= Object.fromEntries(Object.entries(ui.data?.units ?? {}).filter(([, u]) => (u.range?.[0] ?? 1) > 1).map(([k, u]) => [k, u.range])));
}
function render() {
  const s = ui.state;
  $('empty').hidden = !!s;
  $('board').hidden = !s;
  if (!s) return;
  if (PRACTICE) queueMicrotask(zoomMark);   // the board lets a zoom go when its own box changes
  const marks = {};
  if (ui.selected != null) {
    const dests = L.movesByDest(ui.legal, ui.selected);
    marks.move = new Set(dests.keys());
    marks.attack = new Set(L.attackTargets(ui.legal, ui.selected).keys());
  }
  if (ui.selected == null && ui.threat) { marks.move = ui.threat.moves; marks.attack = ui.threat.attack; }
  if (PRACTICE && ui.pending) {
    // AWBW's step after choosing a square: the path there and the square, no ranges.
    const a = [...ui.pending.acts].sort((p, q) => p.path.length - q.path.length)[0];
    delete marks.move; delete marks.attack;
    marks.path = new Set(a.path.slice(0, -1).map(([px, py]) => L.key(px, py)));
    marks.dest = new Set([L.key(ui.pending.x, ui.pending.y)]);
  }
  if (ui.mode?.kind === 'pick') marks.pick = new Set(ui.mode.tiles.keys());
  // A silo's missile: the blast (everything within two squares) around the tile under the cursor.
  if (ui.mode?.kind === 'pick' && ui.mode.blastAt) {
    const [bx, by] = ui.mode.blastAt, blast = new Set();
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
      if (Math.abs(dx) + Math.abs(dy) <= 2 && bx + dx >= 0 && by + dy >= 0 && bx + dx < s.width && by + dy < s.height) blast.add(L.key(bx + dx, by + dy));
    marks.blast = blast;
  }
  const visible = s.fog && ui.me != null
    ? L.visibleTiles(s, ui.me, ui.data.units, (t) => ui.data.terrain[t]?.name) : null;
  // A campaign's megabase: each door as it is now (sealed, damaged, open, broken), and the squares
  // its roof gun reaches, outlined while it stands.
  const cinfo = campaignOn() ? camp.info : null;
  board.b.doors = cinfo ? doorStates(s, cinfo) : [];
  const gun = cinfo ? roofGun(s, cinfo, indirectRanges()) : null;
  board.b.zone = gun ? { tiles: gun.tiles } : null;
  board.b.draw(s, { order: order(), visible, marks, selected: ui.selected ?? ui.threat?.id ?? null });
  $('board').classList.toggle('tracing', ui.selected != null && !ui.pending && !ui.mode);
  if (trace.unit !== ui.selected) traceReset(ui.selected);
  drawTrace();
  if (PRACTICE && $('p-gold')) { const me = s.players.find((p) => p.id === ui.me); if (me) $('p-gold').textContent = me.funds.toLocaleString(); }
  renderPlayers();
  const myTurn = isMyTurn();
  const cur = s.players.find((p) => p.id === s.current);
  setTurnInfo(`<b>Day ${s.day}</b> · ${myTurn ? '<b>your turn</b>' : `${esc(playerName(s.current))} to move`}${cur && !ui.conn?.game?.practice ? ` · ${esc(cur.co)}` : ''}${ui.spectator ? ' · watching' : ''}${ui.over ? ' · <b>game over</b>' : ''}`);
  $('btn-end').disabled = !myTurn;
  $('btn-resign').disabled = !(ui.game && ui.me != null && !ui.over);
  if (PLANNER) {
    const busy = !!ui.conn?.game?.busy;
    $('btn-undo').disabled = busy || !ui.conn?.canUndo;
    $('btn-reset').disabled = busy || !ui.conn?.canUndo;
    if ($('btn-redo')) $('btn-redo').disabled = busy || !ui.conn?.canRedo;
    if (PLAN) planSummary();
    if (busy) setTurnInfo(`<b>Day ${s.day}</b> · ${esc(playerName(s.current))} ${ui.conn.botKind?.(s.current) === 'pass' ? 'passes' : ui.conn?.game?.practice ? 'is thinking…' : '(greedy bot) is thinking…'}`);
  }
  const pw = L.powersNow(ui.legal);
  $('btn-power').disabled = !myTurn || !pw.some((a) => a.power === 'Y');
  $('btn-super').disabled = !myTurn || !pw.some((a) => a.power === 'S');
}

function isMyTurn() {
  return !ui.over && ui.me != null && ui.state?.current === ui.me && ui.legal.length > 0;
}

function setTurnInfo(html) { $('turninfo').innerHTML = html; }

function renderPlayers() {
  const s = ui.state;
  $('players-card').hidden = false;
  $('info-card').hidden = PRACTICE && !PLAN;   // practice: a small tooltip by the unit instead (unitTip)
  $('gametitle').textContent = PRACTICE ? 'Players' : `Game ${ui.game}`;
  const box = $('players');
  box.replaceChildren();
  s.players.forEach((p, i) => {
    const d = document.createElement('div');
    d.className = `player p${i % 8}${p.id === s.current ? ' current' : ''}`;
    const funds = p.funds == null || (s.fog && p.id !== ui.me && ui.me != null) ? '?' : `${Number(p.funds).toLocaleString()} G`;
    const pw = p.power === 'Y' ? '<span class="badge on">COP</span>' : p.power === 'S' ? '<span class="badge on">SCOP</span>' : '';
    const props = s.buildings.filter(([, , b]) => b.owner === p.id).length;
    const units = Object.values(s.units).filter((u) => u.owner === p.id).length;
    const scop = p.scop_cost || 0, cop = p.cop_cost || 0, meter = p.meter || 0;
    const coNote = campaignOn() && p.id !== ui.me ? ` · ${p.co && p.co !== 'No CO' ? `${esc(p.co)}'s own CO bonuses, no powers` : 'no CO bonuses or powers'}` : '';
    d.innerHTML = `<span class="sw"></span><span class="nm">${esc(playerName(p.id))}${p.id === ui.me ? ' <span class="badge">you</span>' : ''}${pw}${p.eliminated ? ' <span class="badge">out</span>' : ''}</span><span class="funds">${funds}</span>
      <span class="sub">${props} properties${ui.income?.[p.id] != null ? ` · +${Number(ui.income[p.id]).toLocaleString()} G/day` : ''} · ${units} units · army ${L.armyValue(s, p.id, ui.data.units).toLocaleString()} G${s.fog && p.id !== ui.me ? ' (seen)' : ''}${coNote}${s.powers ? ` · meter ${meter.toLocaleString()}${scop ? ' / ' + scop.toLocaleString() : ''}` : ''}</span>
      ${s.powers && scop ? `<span class="meter"><i style="width:${Math.min(100, (100 * meter) / scop)}%"></i>${cop ? `<b style="left:${(100 * cop) / scop}%"></b>` : ''}</span>` : ''}`;
    box.append(d);
  });
  // The weather, and whose power set it (it lasts until their next turn).
  const wx = L.weatherNow(s), by = wx.by != null ? s.players.find((p) => p.id === wx.by) : null;
  const why = by ? ` (${by.co}'s power, until ${playerName(by.id)}'s next turn)` : s.weather_setting === 'random' ? ' (random weather)' : '';
  $('weather').textContent = `Weather: ${wx.name}${why}${s.fog ? ' · Fog of war' : ''}${s.powers ? ' · CO powers on' : ''}`;
}

/** Practice's compact info, by the unit under the cursor or held: name, HP, the terrain's defense. */
function unitTip(t) {
  let tip = $('utip');
  const s = ui.state;
  const u = t && s ? L.unitsByTile(s).get(L.key(t[0], t[1])) : null;
  if (!u || !PRACTICE || PLAN) { if (tip) tip.hidden = true; return; }
  if (!tip) { tip = document.createElement('div'); tip.id = 'utip'; tip.className = 'utip'; tip.setAttribute('role', 'status'); document.body.append(tip); }
  const ter = ui.data.terrain[s.terrain[t[1] * s.width + t[0]]] ?? {};
  const hp = L.hpUnknown(u) ? '?' : L.displayHp(u);
  tip.innerHTML = `<b>${esc(u.kind)}</b> <span>${esc(playerName(u.owner))}</span><br>HP ${hp}/10 · ${esc(L.terrainName(ter.name))} ${'★'.repeat(ter.defense ?? 0) || '–'}`;
  tip.hidden = false;
  const r = new DOMPoint((t[0] + 0.5) * TILE, t[1] * TILE).matrixTransform($('board').getScreenCTM());
  const w = tip.offsetWidth, h = tip.offsetHeight;
  if (pointerKind !== 'mouse') {
    // Touch: docked at the screen's edge away from the finger, never over the board near it.
    tip.style.left = `${Math.round((innerWidth - w) / 2)}px`;
    tip.style.top = `${r.y > innerHeight / 2 ? 8 : innerHeight - h - 8}px`;
    return;
  }
  tip.style.left = `${Math.round(Math.min(Math.max(4, r.x - w / 2), innerWidth - w - 4))}px`;
  tip.style.top = `${Math.round(r.y - h - 10 < 4 ? r.y + TILE + 6 : r.y - h - 10)}px`;
}

function showInfo(t) {
  // Touch: no hover tip (a tap's emulated mousemove would put it over the squares near the finger);
  // holding a unit shows it, docked to the screen's far edge.
  unitTip(pointerKind === 'mouse' ? t : null);
  hoverForecast(t);
  if (pointerKind === 'mouse' && t && ui.selected != null && !ui.pending && !ui.mode) traceTo(t);
  const s = ui.state;
  if (t && ui.mode?.kind === 'pick') {
    const acts = ui.mode.tiles.get(L.key(t[0], t[1]));
    const at = acts?.some((a) => a.then?.type === 'launch') ? t : null;
    if (String(at) !== String(ui.mode.blastAt ?? null)) { ui.mode.blastAt = at; render(); }
  }
  if (!s || !t) { $('info').innerHTML = 'Hover a tile.'; return; }
  const [x, y] = t;
  const tid = L.terrainAt(s, x, y);
  const ter = ui.data.terrain[tid] ?? { name: `terrain ${tid}` };
  const b = L.buildingsByTile(s).get(L.key(x, y));
  const u = L.unitsByTile(s).get(L.key(x, y));
  let html = `<div class="title">${esc(L.terrainName(ter.name))} <span class="muted">(${x}, ${y})</span></div><div class="kv"><span>Defense</span><span>${'★'.repeat(ter.defense ?? 0) || '–'}</span>`;
  if (b) html += `<span>Owner</span><span>${b.owner == null ? 'neutral' : esc(playerName(b.owner))}</span><span>Capture</span><span>${b.capture} / 20</span>`;
  const door = campaignOn() && camp.info ? doorStates(s, camp.info).find((d) => d.x === x && d.y === y) : null;
  if (door) html += `<span>Door</span><span>${door.state === 'sealed' ? `sealed${door.max ? ` · HP ${Math.max(1, Math.ceil(door.hp / 10))} / ${Math.ceil(door.max / 10)}` : ''}` : door.state === 'broken' ? 'broken open' : 'open'}</span>`;
  html += '</div>';
  if (u) {
    const info = ui.data.units[u.kind] ?? {};
    html += `<div class="title" style="margin-top:8px">${esc(u.kind)} <span class="muted">· ${esc(playerName(u.owner))}</span></div><div class="kv">
      <span>HP</span><span>${L.hpUnknown(u) ? '?' : L.displayHp(u)} / 10 <span class="muted">(${u.hp.lo === u.hp.hi ? u.hp.hi : u.hp.lo + '–' + u.hp.hi})</span></span>
      <span>Fuel</span><span>${u.fuel} / ${info.fuel ?? '?'}</span>
      <span>Ammo</span><span>${info.ammo ? `${u.ammo} / ${info.ammo}` : '–'}</span>
      <span>Move</span><span>${info.move ?? '?'} · ${info.move_type ?? ''}</span>
      <span>Range</span><span>${info.range ? (info.range[0] === info.range[1] ? info.range[0] : info.range.join('–')) : '?'}</span>
      <span>Vision</span><span>${info.vision ?? '?'}</span>
      ${u.cargo?.length ? `<span>Carrying</span><span>${u.cargo.map((c) => esc(s.units[c]?.kind ?? c)).join(', ')}</span>` : ''}
      ${u.moved ? '<span>Status</span><span>moved</span>' : ''}</div>`;
  }
  $('info').innerHTML = html;
  hoverPreview(x, y);
}

/** AWBW shows the damage % while the cursor is on a target: with a unit selected and this tile
 * one of its targets, ask the server's `preview` for the shortest-path attack (once per state)
 * and add the range to the tile panel, if the cursor is still there when it answers. */
async function hoverPreview(x, y) {
  if (ui.selected == null || !isMyTurn() || !ui.conn) return;
  const k = L.key(x, y);
  const acts = (ui.mode?.kind === 'pick' ? ui.mode.tiles.get(k)?.filter((a) => a.then?.type === 'attack') : null) ?? L.attackTargets(ui.legal, ui.selected).get(k);
  if (!acts?.length) return;
  if (!acts) return;
  const a = [...acts].sort((p, q) => p.path.length - q.path.length)[0];
  const ck = `${ui.selected}:${k}:${ui.pending ? L.key(ui.pending.x, ui.pending.y) : ''}`;
  ui.previews ??= new Map();
  if (!ui.previews.has(ck)) {
    ui.previews.set(ck, ui.conn.request({ type: 'preview', game: ui.game, action: a })
      .then((p) => (p.type === 'preview' ? L.damageLabel(p) : null)).catch(() => null));
  }
  const label = await ui.previews.get(ck);
  if (label && board.b.hoverKey === k) {
    $('info').insertAdjacentHTML('afterbegin', `<div class="title preview">Attack: ${esc(label)}</div>`);
    if (!ui.aim && ui.noForecast !== k) showForecast(x, y, label);
  }
}

// ---------- path tracing ----------
// As on AWBW, the unit takes the path you trace: hover (mouse) or drag (touch) from the selected
// unit through reachable squares, or tap squares one by one as waypoints (touch). Backtracking
// onto the path cuts it there; a step the unit can't afford (movement or fuel) falls back to the
// engine's cheapest path to that square, and tracing goes on from there; a jump fills in the
// shortest way between. The engine checks each path (path_check) and plays the move along it.
const trace = { unit: null, path: [], cost: 0, limit: 0, seq: 0 };
const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
function traceReset(unitId = null) {
  const u = unitId != null ? ui.state?.units?.[unitId] : null;
  Object.assign(trace, { unit: u ? unitId : null, path: u ? [[u.x, u.y]] : [], cost: 0, limit: 0 });
  trace.seq += 1;
  const b = $('p-clearpath'); if (b) b.hidden = true;
}
function traceEnd() { return trace.path.at(-1); }
// The shortest way between two squares through squares the unit can reach (a jump's filler).
function traceLeg(from, to, reach) {
  const prev = new Map([[L.key(...from), null]]), q = [from];
  while (q.length) {
    const c = q.shift();
    if (same(c, to)) break;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = [c[0] + dx, c[1] + dy], k = L.key(...n);
      if (!prev.has(k) && reach.has(k)) { prev.set(k, c); q.push(n); }
    }
  }
  if (!prev.has(L.key(...to))) return null;
  const leg = [];
  for (let c = to; c && !same(c, from); c = prev.get(L.key(...c))) leg.unshift(c);
  return leg;
}
async function traceTo(t) {
  if (ui.selected == null || !t || !isMyTurn()) return;
  if (trace.unit !== ui.selected) traceReset(ui.selected);
  const dests = L.movesByDest(ui.legal, ui.selected), k = L.key(...t);
  const u = ui.state.units[ui.selected];
  if (!dests.has(k) && !same(t, [u.x, u.y])) return;
  const at = trace.path.findIndex((p) => same(p, t));
  let cand;
  if (at >= 0) cand = trace.path.slice(0, at + 1);
  else {
    const reach = new Set([...dests.keys(), L.key(u.x, u.y)]);
    const leg = traceLeg(traceEnd(), t, reach);
    cand = leg ? trace.path.concat(leg) : null;
  }
  const seq = ++trace.seq;
  const check = async (path) => { try { return await ui.conn.request({ type: 'path_check', game: ui.game, unit_id: ui.selected, path }); } catch { return null; } };
  let r = cand ? await check(cand) : null;
  if (seq !== trace.seq) return;
  if (!r?.ok) {
    // Too long (or blocked): the engine's cheapest path to the square, and on from there.
    const best = [...(dests.get(k) ?? [])].sort((a, b) => a.path.length - b.path.length)[0];
    cand = best ? best.path.map((p) => [...p]) : [[u.x, u.y]];
    r = await check(cand);
    if (seq !== trace.seq) return;
  }
  Object.assign(trace, { path: cand, cost: r?.cost ?? 0, limit: r?.limit ?? 0 });
  const b = $('p-clearpath'); if (b) b.hidden = pointerKind === 'mouse' || trace.path.length < 2;
  drawTrace();
}
// The arrow along the traced path, and the movement left by its head.
function drawTrace() {
  const g = board.b?.layers?.arrows;
  if (!g) return;
  g.querySelector('.trace')?.remove();
  if (ui.selected == null || trace.unit !== ui.selected || trace.path.length < 2 || ui.pending || ui.mode) return;
  const NS = 'http://www.w3.org/2000/svg', T = TILE;
  const grp = document.createElementNS(NS, 'g');
  grp.setAttribute('class', 'trace'); grp.setAttribute('pointer-events', 'none');
  const pts = trace.path.map(([x, y]) => `${(x + 0.5) * T},${(y + 0.5) * T}`).join(' ');
  for (const [cls, w] of [['edge', 13], ['line', 7]]) {
    const pl = document.createElementNS(NS, 'polyline');
    pl.setAttribute('points', pts); pl.setAttribute('class', cls); pl.setAttribute('stroke-width', w);
    grp.append(pl);
  }
  const [hx, hy] = traceEnd(), [px, py] = trace.path.at(-2);
  const ang = Math.atan2(hy - py, hx - px) * 180 / Math.PI;
  const head = document.createElementNS(NS, 'path');
  head.setAttribute('d', 'M 10 0 L -6 -9 L -6 9 Z');
  head.setAttribute('class', 'head');
  head.setAttribute('transform', `translate(${(hx + 0.5) * T},${(hy + 0.5) * T}) rotate(${ang})`);
  grp.append(head);
  const left = document.createElementNS(NS, 'text');
  left.setAttribute('x', (hx + 0.5) * T); left.setAttribute('y', hy * T - 3);
  left.setAttribute('class', 'left');
  left.textContent = `${Math.max(0, trace.limit - trace.cost)} left`;
  grp.append(left);
  g.append(grp);
}
// The moves to a square with the traced path when it ends there.
function withTrace(acts, k) {
  if (trace.unit !== ui.selected || trace.path.length < 2 || L.key(...traceEnd()) !== k) return acts;
  return acts.map((a) => ({ ...a, path: trace.path.map((p) => [...p]) }));
}
// Touch: drag from the selected unit to trace; letting go commits the move.
function setupTraceDrag() {
  const svg = $('board');
  let drag = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || ui.selected == null || ui.pending || ui.mode) return;
    const t = board.b.tileOf(e), u = ui.state?.units?.[ui.selected];
    if (t && u && same(t, [u.x, u.y])) { drag = { moved: false }; zoomer.tracing = true; }
  });
  svg.addEventListener('pointercancel', () => { drag = null; zoomer.tracing = false; });
  svg.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerType === 'mouse' || zoomBusy()) return;
    const t = board.b.tileOf(e);
    if (!t || same(t, traceEnd())) return;
    drag.moved = true;
    clearTimeout(hold.timer);
    traceTo(t);
  });
  svg.addEventListener('pointerup', async (e) => {
    const d = drag; drag = null; zoomer.tracing = false;
    if (!d?.moved || e.pointerType === 'mouse' || zoomBusy()) return;
    hold.swallow = true; setTimeout(() => { hold.swallow = false; }, 400);
    const end = traceEnd(), dests = L.movesByDest(ui.legal, ui.selected), k = end && L.key(...end);
    if (k && dests.has(k) && trace.path.length > 1) openMoveMenu(withTrace(dests.get(k), k), end[0], end[1]);
  });
}

// ---------- practice: pinch to zoom the map ----------
// The page itself never zooms (practice.html: touch-action), so the top bar and the menus' bottom
// sheet stay where they are at their own size (text size follows the device's setting instead).
// Two fingers on the board zoom the map, up to 3x, around the point between them and pan it; one
// finger pans a zoomed map (a unit dragged along its path still traces); pinching in or "Whole
// map" goes back. The board's own viewBox does it (Board.setZoom), no CSS transform, so a tap
// lands on the tile under the finger in any browser.
const zoomer = { busy: false, until: 0, tracing: false };
const zoomBusy = () => zoomer.busy || performance.now() < zoomer.until;
function zoomMark() {
  const on = !!board.b?.zoom;
  $('boardwrap')?.classList.toggle('zoomed', on);
  if ($('p-zoomout')) $('p-zoomout').hidden = !on;
}
function setupBoardZoom() {
  const wrap = $('boardwrap'), svg = $('board');
  if (!wrap || !svg) return;
  const MAX = 3;
  let g = null, raf = 0, want = null;
  const full = () => board.b?.fullBox?.() ?? null;
  const width = () => (board.b.zoom ?? full())[2];
  const user = (cx, cy) => { const q = new DOMPoint(cx, cy).matrixTransform(svg.getScreenCTM().inverse()); return [q.x, q.y]; };
  // The box of width w that puts the map's point u under the screen point (cx, cy).
  const place = (u, cx, cy, w) => { const F = full(), r = svg.getBoundingClientRect(), h = w * F[3] / F[2]; return [u[0] - ((cx - r.left) / r.width) * w, u[1] - ((cy - r.top) / r.height) * h, w, h]; };
  const flush = () => { cancelAnimationFrame(raf); raf = 0; if (!want) return; const b = want; want = null; board.b.setZoom(b[2] < full()[2] * 0.985 ? b : null); zoomMark(); };
  const put = (box) => { want = box; if (!raf) raf = requestAnimationFrame(flush); };
  const mid = (t) => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;
  const begin = () => { zoomer.busy = true; clearTimeout(hold.timer); };
  const end = () => {
    flush();
    if (zoomer.busy) { zoomer.busy = false; zoomer.until = performance.now() + 400; hold.swallow = true; setTimeout(() => { hold.swallow = false; }, 400); }
    g = null;
  };
  wrap.addEventListener('touchstart', (e) => {
    if (!full() || !ui.state || !svg.contains(e.target)) return;
    if (e.touches.length === 2) { const m = mid(e.touches); g = { kind: 'pinch', d0: dist(e.touches), w0: width(), u: user(m[0], m[1]) }; begin(); }
    else if (e.touches.length === 1 && board.b.zoom) { const t = e.touches[0]; g = { kind: 'maybe', x0: t.clientX, y0: t.clientY, w: width(), u: user(t.clientX, t.clientY) }; }
    else g = null;
  }, { passive: true });
  wrap.addEventListener('touchmove', (e) => {
    if (!g) return;
    if (g.kind === 'pinch' && e.touches.length >= 2) {
      e.preventDefault();
      const F = full(), m = mid(e.touches);
      put(place(g.u, m[0], m[1], Math.min(F[2], Math.max(F[2] / MAX, g.w0 * g.d0 / dist(e.touches)))));
    } else if (e.touches.length === 1 && g.kind !== 'pinch') {
      if (zoomer.tracing && g.kind === 'maybe') { g = null; return; }   // a unit dragged along its path
      const t = e.touches[0];
      e.preventDefault();
      if (g.kind === 'maybe') { if (Math.hypot(t.clientX - g.x0, t.clientY - g.y0) < 10) return; g.kind = 'pan'; begin(); }
      put(place(g.u, t.clientX, t.clientY, g.w));
    }
  }, { passive: false });
  const lift = (e) => {
    if (!g) return;
    // One finger left after a pinch: it pans on.
    if (g.kind === 'pinch' && e.touches.length === 1 && e.type === 'touchend') { flush(); const t = e.touches[0]; g = board.b.zoom ? { kind: 'pan', w: width(), u: user(t.clientX, t.clientY) } : { kind: 'done' }; return; }
    if (e.touches.length === 0 || e.type === 'touchcancel') end();
  };
  wrap.addEventListener('touchend', lift);
  wrap.addEventListener('touchcancel', lift);
  // Safari's own pinch events: never the page.
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault());
  $('p-zoomout')?.addEventListener('click', () => { board.b.setZoom(null); zoomMark(); });
  addEventListener('resize', () => { if (board.b?.zoom) { board.b.setZoom(null); zoomMark(); } });
}

// ---------- play ----------
function onTile(x, y, e) {
  if (!ui.state) return;
  const k = L.key(x, y);
  ui.noForecast = null;
  if (PRACTICE) { showInfo([x, y]); ui.threat = null; if (touchy(e)) unitTip(null); }
  if (ui.aim && ui.aim.x === x && ui.aim.y === y) { const a = ui.aim.a; ui.aim = null; act(a); return; }
  if (ui.aim) { ui.aim = null; clearForecast(); closeMenu(); }
  if (ui.mode?.kind === 'pick') {
    const acts = ui.mode.tiles.get(k);
    if (acts) { chooseAmong(acts, x, y, e); return; }
    if (PRACTICE) { ui.aim = null; clearForecast(); stepBack(); return; }
    ui.mode = null; render(); return;
  }
  if (PRACTICE && ui.pending && !$('menu').hidden) { stepBack(); return; }
  closeMenu();
  if (!isMyTurn()) { ui.selected = null; render(); return; }
  const unit = L.unitsByTile(ui.state).get(k);
  if (ui.selected != null) {
    const dests = L.movesByDest(ui.legal, ui.selected);
    if (dests.has(k)) {
      // Touch: a square that isn't the traced path's end is a waypoint (the path extends to it, or
      // is cut back to it); its end tapped again is the move. A mouse clicks where it traced.
      if (e?.pointerType && e.pointerType !== 'mouse' && trace.unit === ui.selected && !same([x, y], traceEnd())) { traceTo([x, y]); return; }
      if (e?.pointerType && e.pointerType !== 'mouse' && trace.unit !== ui.selected) { traceReset(ui.selected); if (!same([x, y], traceEnd())) { traceTo([x, y]); return; } }
      openMoveMenu(withTrace(dests.get(k), k), x, y);
      return;
    }
    // An enemy the unit can hit from the traced path's end (or from where it stands, nothing
    // traced): move along the trace and fire at once; the click is the order (touch: the first tap
    // shows the forecast, the second fires). Otherwise the unit is let go.
    if (unit && unit.owner !== ui.me) {
      const a = attackOn(x, y);
      if (a) { if (!e?.pointerType || e.pointerType === 'mouse') act(a); else confirmFire(a, x, y); return; }
      // Touch: a red-marked enemy it can't hit from here (not beside it, or not from the traced
      // path's end): the unit stays selected and a hint says what to do; no forecast, nothing fires.
      const marked = PRACTICE && !PLAN && touchy(e) ? L.attackTargets(ui.legal, ui.selected).get(k) : null;
      if (marked?.length) {
        ui.noForecast = k; clearForecast();
        banner(marked.every((m) => m.path.length === 1) ? 'This unit fires from where it stands: clear the path first.' : 'Move next to it first, then tap it.', 2600);
        return;
      }
      ui.selected = null; traceReset(); if (PRACTICE) practiceChart(unit.kind); render(); return;
    }
  }
  if (unit && PRACTICE) practiceChart(unit.kind);
  if (unit && unit.owner === ui.me && L.movableUnits(ui.legal).has(unit.id)) {
    ui.selected = ui.selected === unit.id ? null : unit.id;
    traceReset(ui.selected);
    render();
    return;
  }
  // A unit that can't act now (the enemy's, or one of yours that has moved): its info only; hold
  // it to see its ranges.
  if (unit && PRACTICE) { ui.selected = null; ui.threat = null; render(); return; }
  ui.selected = null;
  const builds = L.buildsAt(ui.legal, x, y);
  if (builds.length) { openBuildMenu(builds, x, y); render(); return; }
  render();
}

/** The selected unit's attack on the enemy at (x, y), or null: along the traced path when it can
 *  fire from its end; with no path traced, from where it stands (an enemy beside it, or in an
 *  indirect unit's range). Never another path than the one traced. */
function attackOn(x, y) {
  const sel = ui.selected;
  if (sel == null || !ui.state?.units?.[sel]) return null;
  const acts = ui.legal.filter((a) => a.type === 'move' && a.unit_id === sel && a.then?.type === 'attack' && same(a.then.target, [x, y]));
  if (!acts.length) return null;
  const u = ui.state.units[sel], traced = trace.unit === sel && trace.path.length > 0;
  const end = traced ? traceEnd() : [u.x, u.y], stop = (a) => a.path[a.path.length - 1];
  const exact = acts.find((a) => same(stop(a), end));
  if (!exact) return null;
  return traced && trace.path.length > 1 ? { ...exact, path: trace.path.map((p) => [...p]) } : exact;
}

/** Several legal actions point at one picked tile (e.g. firing from different squares). With a
 *  mouse the click is the order (the forecast or blast already showed under the cursor); a tap
 *  aims first (confirmFire) and a second tap on the same tile fires. */
function chooseAmong(acts, x, y, e) {
  const mouse = e?.pointerType === 'mouse';
  const pick = (a) => (mouse && ['attack', 'launch'].includes(a.then?.type) ? act(a) : confirmFire(a, x, y));
  if (acts.length === 1) { pick(acts[0]); return; }
  // Prefer the shortest path (fire from where it stands when it can), else let the player choose.
  const short = [...acts].sort((a, b) => a.path.length - b.path.length);
  // Practice fires from the nearest square (move first to choose another, as on AWBW).
  if (PRACTICE || short[0].path.length === 1 || short.length <= 1) { pick(short[0]); return; }
  ui.mode = null;
  openMenu(x, y, short.map((a) => ({ label: `From ${a.path[a.path.length - 1].join(',')}`, run: () => confirmFire(a, x, y) })), 'Fire from');
}

/** An attack shows its damage range first (the server's `preview`: the move played on a copy at
 * the lowest and highest luck); anything else, or a preview that fails, goes straight through. */
/** A target tapped (touch): aimed, no menu. An attack shows its damage forecast on the target (as
 *  AWBW shows the % by the cursor), a missile its blast; tapping the same tile again fires, another
 *  target moves the aim, Escape, a right-click or a tap off the targets steps back. */
async function confirmFire(a, x, y) {
  if (!['attack', 'launch'].includes(a.then?.type)) { act(a); return; }
  closeMenu();
  ui.aim = { a, x, y };
  if (a.then.type === 'launch') {
    if (ui.mode?.kind === 'pick') ui.mode.blastAt = [x, y];
    render();
    if (PRACTICE && !PLAN) banner('Tap again to launch, or another square to aim there.', 2600);
    return;
  }
  hoverKey = null;
  try {
    const p = await ui.conn.request({ type: 'preview', game: ui.game, action: a });
    if (p.type === 'preview' && ui.aim?.a === a) showForecast(x, y, L.damageLabel(p));
  } catch { /* an older server without preview: fire without it */ }
}

// With a mouse, the forecast follows the cursor over each target after Fire (a click there fires).
let hoverKey = null, pointerKind = 'mouse';
// A touch, not a mouse, for the unit tip: the event's own pointer type, else the last pointer seen
// (a tap's click isn't a PointerEvent in every browser, and its emulated mouse events aren't a mouse).
const touchy = (e) => (e?.pointerType || pointerKind) !== 'mouse';
addEventListener('pointermove', (e) => { pointerKind = e.pointerType; }, { passive: true });
addEventListener('pointerdown', (e) => { pointerKind = e.pointerType; }, { passive: true });
async function hoverForecast(t) {
  if (pointerKind !== 'mouse' || ui.aim) return;
  const k = t ? L.key(t[0], t[1]) : null;
  const acts = k && ui.mode?.kind === 'pick' ? ui.mode.tiles.get(k) : null;
  let a = acts && [...acts].sort((p, q) => p.path.length - q.path.length)[0];
  // Choosing a move: an enemy the unit could hit from the traced path's end (or from where it
  // stands, nothing traced) shows the forecast and the attack cursor; the arrow stays as traced.
  const foe = k && !ui.mode && !ui.pending && ui.selected != null && L.unitsByTile(ui.state).get(k);
  const hit = foe && foe.owner !== ui.me ? attackOn(t[0], t[1]) : null;
  $('board').classList.toggle('attacking', !!hit);
  if (hit) a = hit;
  const want = a?.then?.type === 'attack' ? k : null;
  if (want === hoverKey) return;
  hoverKey = want;
  clearForecast();
  if (!want) return;
  try {
    const p = await ui.conn.request({ type: 'preview', game: ui.game, action: a });
    if (hoverKey === want && !ui.aim && p.type === 'preview') showForecast(t[0], t[1], L.damageLabel(p));
  } catch { /* no preview */ }
}

/** The damage forecast drawn on the board over a target tile ("55–64%"), until the next render. */
function showForecast(x, y, text) {
  clearForecast();
  if (!text) return;
  const NS = 'http://www.w3.org/2000/svg', svg = $('board');
  const g = document.createElementNS(NS, 'g');
  g.setAttribute('class', 'forecast');
  g.setAttribute('pointer-events', 'none');
  const short = text.replace(/^deals\s*/, '').replace(/,.*$/, '');
  const t = document.createElementNS(NS, 'text');
  t.setAttribute('x', (x + 0.5) * TILE); t.setAttribute('y', y * TILE - 4);
  t.textContent = short;
  g.append(t);
  svg.append(g);
  ui.forecastEl = g;
}
function clearForecast() { ui.forecastEl?.remove(); ui.forecastEl = null; }

/** Practice's step back, as AWBW's cancel: a target choice back to the square's menu, the menu back
 *  to the unit's ranges, the unit unselected. Escape, a right-click or a tap off the menu. */
function stepBack() {
  const pend = ui.pending;
  if (ui.aim) { ui.aim = null; clearForecast(); closeMenu(); render(); return; }
  if (ui.mode?.kind === 'pick' && pend) { ui.mode = null; openMoveMenu(pend.acts, pend.x, pend.y); render(); return; }
  if (!$('menu').hidden) { closeMenu(); ui.mode = null; ui.pending = null; render(); return; }
  ui.mode = null; ui.pending = null; ui.selected = null; ui.threat = null; render();
}

function openMoveMenu(acts, x, y) {
  const entries = L.menuAt(acts);
  // Only Wait: no menu, the unit moves and waits (as on AWBW).
  if (entries.length === 1 && entries[0].kind === 'wait') { act(entries[0].actions[0]); return; }
  if (PRACTICE) { ui.pending = { x, y, acts }; render(); }
  // A sealed megabase door is hit like a pipe seam (the engine's attack_seam): the menu names it.
  const doorAt = (t) => campaignOn() && !!t && (camp.info?.doors ?? []).some((d) => same(d, t));
  const label = (entry) => (entry.kind === 'attack_seam' && entry.actions.every((x) => doorAt(x.then?.target)) ? 'Hit door' : entry.label);
  const items = entries.map((entry) => ({
    label: label(entry),
    run: () => {
      const needsPick = ['attack', 'unload', 'repair', 'launch', 'attack_seam'].includes(entry.kind);
      if (!needsPick) { act(entry.actions[0]); return; }
      if (entry.kind === 'unload') {
        const byCargo = new Map();
        for (const a of entry.actions) {
          if (!byCargo.has(a.then.cargo_id)) byCargo.set(a.then.cargo_id, []);
          byCargo.get(a.then.cargo_id).push(a);
        }
        if (byCargo.size > 1) {
          openMenu(x, y, [...byCargo].map(([cid, as]) => ({ label: ui.state.units[cid]?.kind ?? `unit ${cid}`, icon: { kind: ui.state.units[cid]?.kind ?? 'Infantry', owner: ui.me }, run: () => startPick(as) })), 'Unload');
          return;
        }
      }
      startPick(entry.actions);
    },
  }));
  openMenu(x, y, items);
}

function startPick(actions) {
  const tiles = new Map();
  for (const a of actions) {
    const t = L.pickTile(a);
    const k = L.key(t[0], t[1]);
    if (!tiles.has(k)) tiles.set(k, []);
    tiles.get(k).push(a);
  }
  ui.mode = { kind: 'pick', tiles };
  closeMenu();
  render();
}

/** AWBW's build menu: every unit the building makes, cheapest first, each with its sprite (in the
 *  board's art), name and price at its owner's prices; the ones the funds don't cover are dimmed. A
 *  server without the build_menu request lists only the affordable ones. */
async function openBuildMenu(builds, x, y) {
  const can = new Map(builds.map((a) => [a.unit, a]));
  let rows = null;
  try {
    const m = await ui.conn.request({ type: 'build_menu', game: ui.game, at: [x, y] });
    if (Array.isArray(m?.units)) rows = m.units;
  } catch { /* an older server */ }
  rows ??= builds.map((a) => ({ unit: a.unit, cost: ui.data.units[a.unit]?.cost ?? 0 })).sort((p, q) => p.cost - q.cost);
  const owner = ui.me;
  const items = rows.map(({ unit, cost }) => ({ label: unit, note: `${cost.toLocaleString()}`, icon: { kind: unit, owner },
    disabled: !can.has(unit), run: () => act(can.get(unit)) }));
  openMenu(x, y, items, 'Build', 'build');
}

/** A unit's sprite as a small inline SVG for a menu row, in the board's art (libaw's own when the
 *  art set declines). */
function unitIcon({ kind, owner }) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 -8 ${TILE} ${TILE + 8}`);
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const g = document.createElementNS(NS, 'g');
  g.setAttribute('class', `unit ${board.b?._cls?.(owner) ?? 'p0'}`);
  svg.append(g);
  const u = { id: -1, kind, owner, x: 0, y: 0, hp: { lo: 100, hi: 100 } };
  if (!board.b?.art?.unit?.(u, g, { x: 0, y: 0, size: TILE, flip: false })) {
    const use = document.createElementNS(NS, 'use');
    use.setAttribute('href', `#u-${kind.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`);
    g.append(use);
  }
  return svg;
}

/** AWBW's kind of menu: a compact list beside the tile, no header (head names it for screen
 *  readers), one short word an item; cancelled by Escape, a right-click or a tap elsewhere. */
function openMenu(x, y, items, head, kind = '') {
  const m = $('menu');
  m.replaceChildren();
  m.className = `menu${kind ? ' ' + kind : ''}`;
  m.setAttribute('role', 'menu');
  m.setAttribute('aria-label', head || 'Actions');
  for (const it of items) {
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    if (it.icon) b.append(unitIcon(it.icon));
    const l = document.createElement('span'); l.className = 'lbl'; l.textContent = it.label; b.append(l);
    if (it.note) { const c = document.createElement('span'); c.className = 'cost'; c.textContent = it.note; b.append(c); }
    if (it.sub) { const c = document.createElement('span'); c.className = 'sub'; c.textContent = it.sub; l.append(c); }
    if (it.locked) b.classList.add('locked');
    if (it.disabled) b.disabled = true;
    b.onclick = (e) => { e.stopPropagation(); closeMenu(); it.run(); };
    m.append(b);
  }
  // Beside the tile, fixed to the viewport so it never scrolls the page: right of the tile, or
  // left when there's no room; level with the tile, or moved up when there's no room below;
  // always inside the board's frame and the viewport (a tall menu scrolls inside itself).
  // Phones (style.css): a sheet along the bottom of the viewport instead.
  m.style.maxHeight = '';
  m.hidden = false;
  if (matchMedia('(max-width: 640px)').matches) { m.style.left = m.style.top = ''; return; }
  const svg = $('board'), wrap = $('boardwrap');
  const ctm = svg.getScreenCTM(), wr = wrap.getBoundingClientRect();
  const P = (px, py) => new DOMPoint(px * TILE, py * TILE).matrixTransform(ctm);
  const tl = P(x, y), br = P(x + 1, y + 1);
  const pad = 4;
  const box = { l: Math.max(wr.left, 0) + pad, t: Math.max(wr.top, 0) + pad,
    r: Math.min(wr.right, innerWidth) - pad, b: Math.min(wr.bottom, innerHeight) - pad };
  if (box.b - box.t < 120) { box.t = pad; box.b = innerHeight - pad; }   // the board mostly off screen: use the viewport
  m.style.maxHeight = `${Math.max(80, box.b - box.t)}px`;
  const w = m.offsetWidth, h = Math.min(m.offsetHeight, box.b - box.t);
  let left = br.x + 6;
  if (left + w > box.r) left = tl.x - 6 - w;
  left = Math.min(Math.max(left, box.l), box.r - w);
  let top = tl.y;
  if (top + h > box.b) top = box.b - h;
  top = Math.max(top, box.t);
  m.style.left = `${Math.round(left)}px`;
  m.style.top = `${Math.round(top)}px`;
}

function closeMenu() { $('menu').hidden = true; }

async function act(action) {
  autoHeld = false;
  ui.aim = null;
  clearForecast();
  ui.selected = null;
  ui.pending = null;
  ui.mode = null;
  closeMenu();
  try {
    await ui.conn.request({ type: 'act', game: ui.game, action });
  } catch (e) {
    log(`not allowed: ${e.message}`, 'err');
    render();
  }
}

/** practice.html's stacked layout (the orders above the board). */
const STACKED = '(max-width: 860px)';

/** Practice (not plans): with nothing left to do (no unit can act, nothing to build), the turn ends
 *  by itself after a beat, saying so. Clicks don't stop it; Undo afterwards does (a position
 *  reached by Undo, Redo or Reset waits for the player's next action). */
const AUTO_END_MS = 1100;
let autoTimer = 0, autoHeld = false;
function autoEnd() {
  clearTimeout(autoTimer);
  if (!PRACTICE || PLAN || autoHeld || !isMyTurn() || ui.conn?.game?.busy) return;
  const left = ui.legal.filter((a) => a.type === 'move' || a.type === 'build');
  if (left.length) return;
  banner('No moves left, ending turn…', 0);
  autoTimer = setTimeout(() => {
    autoTimer = 0;
    $('banner').hidden = true;
    if (isMyTurn()) act({ type: 'end_turn' });
  }, AUTO_END_MS);
}
// The menu is fixed beside its tile: a scroll would leave it behind, so it closes.
addEventListener('scroll', (e) => { if ($('menu').contains(e.target)) return; if (!$('menu').hidden && !matchMedia('(max-width: 640px)').matches) { closeMenu(); ui.aim = null; clearForecast(); render(); } }, true);

function banner(text, ms = 1600) {
  const b = $('banner');
  b.textContent = text;
  b.hidden = false;
  clearTimeout(banner.t);
  if (ms) banner.t = setTimeout(() => { b.hidden = true; }, ms);
}

// A note worth reading in full (the hosted bot failed and the greedy bot plays its turn): its own
// strip at the foot of the board, so the turn's banners ("Your turn") don't replace it; it stays
// long enough to read (longer for longer text), a tap on it puts it away, and the campaign keeps
// it in the Field Orders (Notes) for later.
const noteMs = (text) => Math.max(6000, 2500 + String(text).length * 70);
function showNote(text, day) {
  if (campaignOn() && !camp.notes.some((n) => n.day === day && n.text === text)) { camp.notes.push({ day, text }); campaignRefresh(); }
  const n = $('p-note');
  if (!n) { banner(text, noteMs(text)); return; }
  n.querySelector('.text').textContent = text;
  n.hidden = false;
  clearTimeout(showNote.t);
  showNote.t = setTimeout(hideNote, noteMs(text));
}
function hideNote() {
  clearTimeout(showNote.t);
  const n = $('p-note');
  if (n) n.hidden = true;
}
$('p-note')?.addEventListener('click', hideNote);

function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- planner ----------
/** An AWBW game by id through the site's loader (api/awbw-game: the public game page; live
 * league games and fog games in progress are refused there). */
async function awbwGame(id, turn) {
  const api = document.body.dataset.gameApi;
  if (!api) throw new Error('loading AWBW games needs the site (this copy has no game loader)');
  const r = await fetch(`${api}?id=${encodeURIComponent(id)}${turn ? `&turn=${encodeURIComponent(turn)}` : ''}`);
  const v = await r.json().catch(() => ({ error: `loader answered ${r.status}` }));
  if (!r.ok || v.error) throw new Error(v.error || `loader answered ${r.status}`);
  return v;
}

async function plannerLoad(source) {
  let turn, what, opts = {};
  try {
    const id = $('gameid')?.value.trim().replace(/.*games_id=/, '').replace(/\D.*$/, '');
    const f = $('turnfile').files?.[0];
    if (source === 'game' && id) {
      $('gamestatus').textContent = 'loading…';
      const at = $('gameturn')?.value.trim() || '';
      const g = await awbwGame(id, at);
      turn = g.turn; what = `game ${id}${g.at ? ` at ${g.at}` : ''}: ${g.name}${g.finished ? ' (finished)' : ''}`;
      opts = { powers: g.powers, banned: g.banned };
      $('gamestatus').textContent = '';
    } else if (f) {
      turn = JSON.parse(await f.text()); what = f.name;
    } else {
      const st = STATES[Number($('newstate').value)];
      turn = await fetch(st.path).then((r) => r.json()); what = st.label;
    }
  } catch (e) {
    if ($('gamestatus')) $('gamestatus').textContent = `could not load: ${e.message}`;
    log(`could not load: ${e.message}`, 'err'); return;
  }
  resetGame();
  $('log').replaceChildren();
  ui.conn = await new LocalConn().open();
  ui.conn.onMessage = onMessage;
  try {
    const c = await ui.conn.request({ type: 'create', turn, luck: $('luck').value, name: 'plan', ...opts });
    const j = await ui.conn.request({ type: 'join', game: c.game });
    Object.assign(ui, { game: c.game, me: j.player, spectator: false, info: j.info });
    // The bot list is this position's players; the bot keeps playing the side it had, else nobody.
    const sel = $('botseat'), had = sel.value;
    sel.replaceChildren(new Option('Nobody: I play every side', ''));
    ui.conn.game.state.players.forEach((p) => sel.append(new Option(`${playerName(p.id)}`, p.id)));
    sel.disabled = false;
    if ([...sel.options].some((o) => o.value === had)) sel.value = had;
    if (sel.value) await plannerBot();
    plannerArt();
    log(`loaded ${what}: day ${ui.conn.game.state.day}, ${playerName(ui.conn.game.state.current)} to move, luck ${$('luck').value}`);
  } catch (e) {
    if ($('gamestatus')) $('gamestatus').textContent = `could not load: ${e.message}`;
    log(`load: ${e.message}`, 'err');
  }
}

/** {player id: AWBW country code} from the loaded turn file's players; players without one (the
 * bundled states) get AWBW's first countries by seat. */
function plannerCountries() {
  const g = ui.conn?.game;
  if (!g) return {};
  const codes = {};
  for (const p of Object.values(g.template?.gameState?.players ?? {})) if (p.countries_code) codes[Number(p.players_id)] = p.countries_code;
  for (const [id, c] of Object.entries(g.countries ?? {})) if (c) codes[Number(id)] = c;
  const spare = ['os', 'bm', 'ge', 'yc', 'bh', 'rf'];
  g.state.players.forEach((p, i) => { codes[p.id] ??= spare[i % spare.length]; });
  return codes;
}

/** The board's art: AWBW's sprites (loaded from AWBW's site at view time; libaw ships none) or
 * libaw's own. A sprite AWBW doesn't serve falls back to libaw's. */
function plannerArt() {
  const g = ui.conn?.game;
  const base = PRACTICE && !animOn() ? AWBW_STILL_BASE : AWBW_BASE;
  // With ?water= (AWBW's sea and shoal tiles on its sprite sheet, js/look.js), seas and shoals join
  // their neighbours as on AWBW; without it, AWBW's plain sea tile.
  board.b.art = $('art')?.value !== 'awbw' ? null
    : plannerWater && g ? awbwLook({ countries: plannerCountries(), start: g.state }, { water: plannerWater, shoals: 'custom', animate: base === AWBW_BASE })
    : awbwArt(plannerCountries(), { base });
  render();
}
let plannerWater = null;
const waterReady = params.get('water') ? fetch(params.get('water')).then((r) => r.json()).then((w) => { plannerWater = w; }).catch(() => {}) : Promise.resolve();

async function plannerRequest(type) {
  if (!ui.conn) return;
  ui.selected = null; ui.mode = null; ui.over = null; closeMenu();
  // Undo plays the undone actions backwards, redo forwards (practice, animation on); a new one
  // finishes the one playing first.
  if (rewind.playing) rewind.playing.cut = true;
  if (PRACTICE) { autoHeld = true; clearTimeout(autoTimer); autoTimer = 0; if (/^No moves left/.test($('banner').textContent)) $('banner').hidden = true; }
  if (PRACTICE && (type === 'undo' || type === 'redo')) {
    const from = type === 'undo' ? rewind.done : rewind.undone;
    rewind.next = { dir: type === 'undo' ? -1 : 1, acts: from.at(-1) ?? [], from: ui.state };
  }
  try {
    await ui.conn.request({ type, game: ui.game });
    if (type === 'undo') rewind.undone.push(rewind.done.pop() ?? []);
    else if (type === 'redo') rewind.done.push(rewind.undone.pop() ?? []);
    else {
      rewind.done = []; rewind.undone = [];
      // The campaign's Reset: the orders' notes of the run go too (the saved run is cleared by saveRun: nothing is left to replay).
      if (campaignOn()) { ordersUnseen(false); Object.assign(camp, { doorFound: false, news: [], fresh: new Set(), wired: {}, doneDay: {}, brief: null, mine: null, phase: 0, line: null, newOrders: false, notes: [], lost: null }); hideTaunt(); hideNote(); campaignRefresh(); }
    }
    log(type === 'undo' ? 'undone' : type === 'redo' ? 'redone' : 'back to the loaded position');
  }
  catch (e) { rewind.next = null; log(e.message, 'err'); }
}

// Undo and redo, animated (practice): rewind.done holds, for each undo point (each of the player's
// actions), the actions it brought (the bot's whole turn after an End turn); undo plays them back.
const rewind = { done: [], undone: [], next: null, playing: null };
/** From `a` to `b` (states) as the actions `acts` played forwards (dir 1) or backwards (-1): units
 *  slide along their paths, HP counts, units that come or go fade, capture points count. A bot's
 *  whole turn rewinds fast. Snaps with animation off. */
async function tweenStates(a, b, acts, dir) {
  if (!animOn() || !a || !b) return;
  const paths = {};
  for (const x of acts) if (x?.type === 'move' && x.path?.length > 1) (paths[x.unit_id] ??= []).push(...(paths[x.unit_id]?.length ? x.path.slice(1) : x.path));
  const ua = a.units, ub = b.units, ids = new Set([...Object.keys(ua), ...Object.keys(ub)]);
  let longest = 1;
  const route = {};
  for (const id of ids) {
    const p = ua[id], q = ub[id];
    if (!p || !q || (p.x === q.x && p.y === q.y)) continue;
    let r = paths[id] ? (dir < 0 ? [...paths[id]].reverse() : paths[id]) : null;
    if (!r || r[0][0] !== p.x || r[0][1] !== p.y || r.at(-1)[0] !== q.x || r.at(-1)[1] !== q.y) r = [[p.x, p.y], [q.x, p.y], [q.x, q.y]];
    route[id] = r; longest = Math.max(longest, r.length - 1);
  }
  const many = acts.length > 2;
  const ms = Math.min(many ? 700 : 1100, Math.max(350, longest * TILE_S * 1000 * (many ? 0.5 : 0.8)));
  const cap = new Map(b.buildings.map(([x, y, bb]) => [`${x},${y}`, bb]));
  const me = { cut: false };
  rewind.playing = me;
  const t0 = performance.now(), ord = order();
  try {
    for (;;) {
      const k = Math.min(1, (performance.now() - t0) / ms), f = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      if (me.cut) return;
      const units = {};
      for (const id of ids) {
        const p = ua[id], q = ub[id], u = { ...(q ?? p) };
        if (p && q) {
          if (route[id]) {
            const r = route[id], g = f * (r.length - 1), i = Math.min(r.length - 2, Math.floor(g)), t = g - i;
            u.x = r[i][0] + (r[i + 1][0] - r[i][0]) * t; u.y = r[i][1] + (r[i + 1][1] - r[i][1]) * t;
          }
          const hi = Math.round(p.hp.hi + (q.hp.hi - p.hp.hi) * f);
          u.hp = { hi, lo: hi };
        }
        units[id] = u;
      }
      const buildings = a.buildings.map(([x, y, bb]) => {
        const nb = cap.get(`${x},${y}`);
        return nb && nb.owner === bb.owner && nb.capture !== bb.capture ? [x, y, { ...bb, capture: Math.round(bb.capture + (nb.capture - bb.capture) * f) }] : [x, y, k >= 1 && nb ? nb : bb];
      });
      board.b.draw({ ...b, units, buildings }, { order: ord, marks: {}, selected: null });
      for (const id of ids) {
        const op = !ua[id] ? f : !ub[id] ? 1 - f : null;
        if (op == null) continue;
        for (const g of [board.b._units?.get(+id)?.g, board.b._bars?.get(+id)?.g]) if (g) g.style.opacity = String(op);
      }
      if (k >= 1) break;
      await frame();
    }
  } finally {
    if (rewind.playing === me) rewind.playing = null;
    for (const id of ids) for (const g of [board.b._units?.get(+id)?.g, board.b._bars?.get(+id)?.g]) g?.style.removeProperty('opacity');
  }
}

async function plannerBot() {
  if (!ui.conn) return;
  const v = $('botseat').value;
  const kind = $('botkind').value;
  try {
    await ui.conn.request({ type: 'bot', game: ui.game, player: v === '' ? null : Number(v), kind, url: $('boturl').value.trim() });
    log(v === '' ? 'no bot: you play every side' : `${kind === 'searchbot' ? 'the search bot' : 'the engine baseline'} plays ${playerName(Number(v))}`);
  } catch (e) { log(e.message, 'err'); }
}

function setupPlanner() {
  if (document.body.dataset.gameApi) $('gamebox').hidden = false;
  $('botseat').onchange = plannerBot;
  $('botkind').onchange = plannerBot;
  $('boturl').onchange = plannerBot;
  $('btn-create').onclick = () => plannerLoad('list');
  if ($('btn-game')) {
    $('btn-game').onclick = () => plannerLoad('game');
    $('gameid').onkeydown = (e) => { if (e.key === 'Enter') plannerLoad('game'); };
    if (params.get('game')) { $('gameid').value = params.get('game'); }
    if (params.get('turn') && $('gameturn')) $('gameturn').value = params.get('turn');
    if ($('gameturn')) $('gameturn').onkeydown = (e) => { if (e.key === 'Enter') plannerLoad('game'); };
  }
  // the search bot answers from awbw-bot on the viewer's own machine; elsewhere the engine baseline.
  if (!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) $('botkind').value = 'engine';
  if ($('art')) {
    if (['awbw', 'libaw'].includes(params.get('art'))) $('art').value = params.get('art');
    $('art').onchange = plannerArt;
  }
  $('btn-undo').onclick = () => plannerRequest('undo');
  $('btn-reset').onclick = () => plannerRequest('reset');
  $('luck').onchange = () => { ui.conn?.request({ type: 'luck', game: ui.game, luck: $('luck').value }).catch(() => {}); log(`luck: ${$('luck').value}`); };
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select') || e.metaKey || e.ctrlKey) return;
    if (e.key === 'u' || e.key === 'U') plannerRequest('undo');
  });
}

// ---------- practice: the campaign ----------
// One game that escalates (libaw::practice's schedule). The Field Orders list the objectives with
// their rewards and each phase's NEW ORDERS; they open at the start of a turn with new orders and
// fold into the pouch at the first touch on the board. Sturm has a word after his turn.
// Orange Star's id (ui.me follows the player to move, as in the planner).
const practiceMe = () => ui.conn?.game?.practice?.player ?? ui.me;
const camp = { info: null, news: [], fresh: new Set(), wired: {}, doneDay: {}, brief: null, mine: null, phase: 0, line: null, newOrders: false, notes: [], lost: null };
// The briefing stays as the player left it (open or folded) across the memo's redraws.
// (A click on its summary: a redraw with it open fires 'toggle' too, so that isn't the player.)
document.getElementById('p-practice')?.addEventListener('click', (e) => { const d = e.target.closest?.('summary')?.parentElement; if (d?.classList.contains('brief')) camp.brief = !d.open; });
const campaignOn = () => PRACTICE && !PLAN && !!ui.conn?.game?.practice?.campaign;
// Which mission is on: Operation Hard Rain, or the bonus mission (Sasha) once Hard Rain is won. A win
// unlocks the bonus (kept in this browser; an earlier best day counts too); ?mission=takeover asks for it.
const UNLOCK_KEY = 'libaw-campaign-unlocked', BEST_KEY = 'libaw-campaign-best-day';
const bonusUnlocked = () => safeGet(UNLOCK_KEY) === BONUS || safeGet(BEST_KEY) != null;
// With no ?mission=, the mission last played here comes back (its run is saved: saveRun).
const LAST_KEY = 'libaw-campaign-mission';
const askedMission = params.get('mission');
// ?playtest=1 (a host's hidden mission list): any mission whatever is unlocked, its run saved apart
// from the player's own, and nothing of it kept as theirs (no best day, no unlock, not the mission
// to come back to). The host is told (hostPlay's `playtest`), so it can keep such wins off a board.
const PLAYTEST = PRACTICE && params.get('playtest') === '1';
if (PLAYTEST) document.body.classList.add('playtest');
let wanted = PLAYTEST ? (Object.hasOwn(MISSIONS, askedMission ?? '') ? askedMission : 'hard-rain')
  : (askedMission ?? safeGet(LAST_KEY)) === BONUS && bonusUnlocked() ? BONUS : 'hard-rain';
const missionId = () => ui.conn?.game?.state?.campaign?.mission ?? wanted;
// The run survives a reload: after every position the page has shown, the run so far (local.js
// runRecord: the seed and each action with its luck seed) goes into localStorage, one run a mission,
// with the Field Orders' notes of what happened. On load the engine plays the list again from the
// start (local.js `restore`), so the board, funds, phases, unlocks and Undo's steps all come back.
// Reset (and Undo back to the start) clears it; so does starting again from an end card. `v` is this
// format's version: a save of another version, or one the engine no longer accepts (the mission's
// rules changed), is dropped quietly and the mission starts afresh.
const RUN_KEY = 'libaw-campaign-run', RUN_VERSION = 1;
const runKey = (mission) => `${RUN_KEY}-${PLAYTEST ? 'playtest-' : ''}${mission}`;
let saveTimer = 0;
function saveRun() { if (!saveTimer) saveTimer = setTimeout(saveRunNow, 100); }
function saveRunNow() {
  clearTimeout(saveTimer); saveTimer = 0;
  const g = ui.conn?.game;
  if (!campaignOn() || !ui.state || ui.game !== g.id) return;
  if (ui.state !== g.start && !g.chain?.has(ui.state)) return;   // a position of an earlier game (its last messages still playing): not this run's
  const mission = missionId();
  let rec = null;
  try { rec = ui.conn.runRecord?.(ui.state); } catch { /* not a run */ }
  if (!rec?.log?.length) { safeDel(runKey(mission)); return; }
  safeSet(runKey(mission), JSON.stringify({ v: RUN_VERSION, mission, revision: rec.revision, seed: ui.conn.game.seed, log: rec.log, started: play.started,
    orders: { news: camp.news, wired: camp.wired, doneDay: camp.doneDay, notes: camp.notes, doorFound: camp.doorFound, phase: camp.phase, lost: camp.lost, brief: camp.brief } }));
}
addEventListener('pagehide', () => { if (saveTimer) saveRunNow(); });
/** The saved run of a mission, or null (none, another version, another mission's, or not a run). */
function savedRun(mission) {
  let s = null;
  try { s = JSON.parse(safeGet(runKey(mission)) || 'null'); } catch { /* not ours */ }
  const ok = s && s.v === RUN_VERSION && s.mission === mission && Number.isInteger(s.seed) && s.seed > 0 && Array.isArray(s.log) && s.log.length > 0;
  if (s != null && !ok) safeDel(runKey(mission));
  return ok ? s : null;
}
/** The way to the other mission, at the foot of the orders once the bonus is open (each mission keeps its own run). */
const missionsHTML = (mission) => `\n<p class="missions">Other mission: <button type="button" data-mission="${mission === BONUS ? 'hard-rain' : BONUS}">${mission === BONUS ? esc(missionOf('hard-rain').title) : 'Bonus mission'}</button></p>`;
document.getElementById('p-practice')?.addEventListener('click', (e) => {
  const b = e.target.closest?.('.missions button[data-mission]');
  if (!b || ui.conn?.game?.busy) return;
  wanted = b.dataset.mission === BONUS && bonusUnlocked() ? BONUS : 'hard-rain';
  practiceStart();
});
async function campaignRefresh() {
  if (!campaignOn()) return;
  const before = camp.info?.locked?.map((l) => l.kind);
  try { camp.info = (await ui.conn.request({ type: 'campaign', game: ui.game })).info; } catch { return; }
  // Units just unlocked: announced in the orders (never before: upcoming unlocks stay a surprise).
  const now = new Set(camp.info?.locked?.map((l) => l.kind) ?? []);
  const fresh = (before ?? []).filter((k) => !now.has(k));
  if (fresh.length) {
    // On the day the player can first build them: the engine's day now (the board's may be a step
    // behind: "Survive to day 4" pays as Black Hole's day 3 ends), the next day if it is still his turn.
    const st = ui.conn.game?.state ?? ui.state, text = unlockNews(fresh);
    const day = st ? st.day + (st.current !== practiceMe() ? 1 : 0) : 1;
    if (!camp.news.some((n) => n.text === text && n.day === day)) {
      const key = `u${camp.news.length}`;
      camp.news.push({ text, day, key });
      camp.fresh.add(key);
      camp.newOrders = true;
      if (isMyTurn?.()) openNewOrders();
    }
  }
  // The reveal: the camera pulls back over the whole map (at once with reduced motion or no animation).
  if (camp.info && !camp.info.region && board.b?.view) board.b.zoomView(null, animOn() && !REDUCED ? 1600 : 0);
  else if (camp.info?.region && board.b && !board.b.view) { board.b.view = camp.info.region; render(); }   // undone past the reveal
  const memo = $('p-practice')?.querySelector('.memo');
  if (memo && camp.info) memo.innerHTML = ordersHTML(camp.info, { news: camp.news, fresh: camp.fresh, wired: camp.wired, day: ui.state?.day ?? ui.conn.game?.state?.day ?? 1, doneDay: camp.doneDay, brief: camp.brief, notes: camp.notes })
    + (bonusUnlocked() && !PLAYTEST ? missionsHTML(missionId()) : '');
  saveRun();
}
// A host page (Battle Lab) hears how a campaign game goes, to count plays anonymously:
// {type: 'libaw-play', game, event: 'start' (the player's first action) | 'day' (day N begins) |
// 'turn' (Black Hole played a turn, not an idle one; bot: 'search-ai' if the hosted bot answered in it, else
// 'greedy') | 'over' (won; on a win, `run`: the whole game as libaw::runcheck replays it; `restored`: an end already
// reported before a reload, shown again from the saved run)}. Same-origin parent only; nothing is sent when not framed.
const play = { game: 0, started: false, hostedOk: false, acted: false, restored: false };   // restored: the position came from a saved run, nothing played since
function hostPlay(msg) {
  if (window.parent === window || !PRACTICE || PLAN) return;
  window.parent.postMessage({ type: 'libaw-play', game: play.game, mission: missionId(), ...(PLAYTEST ? { playtest: true } : {}), ...msg }, location.origin);
}
function playEvent(m) {
  const me = practiceMe();
  play.restored = false;
  if (m.by === me && !play.started && m.action?.type !== 'end_turn') { play.started = true; hostPlay({ event: 'start' }); }
  if (m.by !== me && m.action?.type !== 'end_turn') play.acted = true;
  if (m.by !== me && m.ended_turn) {
    if (play.acted) hostPlay({ event: 'turn', bot: ui.conn.botKind?.(m.by) === 'hosted' && play.hostedOk ? 'search-ai' : 'greedy' });
    play.hostedOk = false; play.acted = false;
    if (nextPlayer(m.by) === me) hostPlay({ event: 'day', day: m.day + 1 });
  }
}
function campaignReset() {
  Object.assign(play, { game: play.game + 1, started: false, hostedOk: false, acted: false, restored: false });
  ordersUnseen(false);
  Object.assign(camp, { doorFound: false, info: null, news: [], fresh: new Set(), wired: {}, doneDay: {}, brief: null, mine: null, phase: 0, line: null, newOrders: false, notes: [], lost: null });
  hideTaunt(); hideNote();
  $('p-over')?.setAttribute('hidden', '');
}
// An event's campaign news (local.js): objectives paid, a new phase, objectives added.
// A megabase door held: once a game, when the player first ends a move on a sealed door, a line
// confirms what they found (nothing says so beforehand: it's theirs to discover).
const DOOR_FOUND = 'The door is jammed: Sturm can\u2019t deploy here while you hold it. It stays sealed, but guns can break it open (Hit door).';
const doorFoundText = () => (missionId() === BONUS ? 'The door is jammed: her reserves can\u2019t deploy here while you hold it. It stays sealed, but guns can break it open (Hit door).' : DOOR_FOUND);
function doorFound(m) {
  if (camp.doorFound || m.by !== practiceMe() || m.action?.type !== 'move' || !camp.info) return;
  const end = m.action.path?.at(-1);
  // Only a door still sealed (one opened by the boss or broken open is to be captured, not held).
  if (!end || ['load', 'join'].includes(m.action.then?.type) || !doorStates(m.state ?? ui.state, camp.info).some((d) => d.state === 'sealed' && same([d.x, d.y], end))) return;
  camp.doorFound = true;
  camp.news.push({ text: doorFoundText(), day: m.day, key: 'door' });
  camp.fresh.add('door');
  banner(doorFoundText(), 3200);
  campaignRefresh();
}
function campaignEvent(m) {
  const c = m.campaign;
  if (!c) return;
  for (const [id, reward] of c.completed ?? []) {
    camp.wired[id] = true;
    camp.doneDay[id] = m.day + (m.by !== practiceMe() && m.action?.type === 'end_turn' ? 1 : 0);
    const o = camp.info?.objectives?.find((x) => x.id === id);
    banner(`${o ? `☑ ${o.text}` : 'Objective complete'}${reward ? ` · HQ has wired ${reward.toLocaleString('en-US')} G` : ''}`, 2600);
    flashGold();
  }
  if (c.phase != null) {
    camp.news.push({ phase: c.phase, day: m.day + (m.by !== practiceMe() ? 1 : 0) });   // phases start on our turn, after his
    camp.fresh.add(c.phase);
    camp.line = camp.info?.phases?.[c.phase]?.line ?? null;
    camp.newOrders = true;
  }
  // Events (practice::EVENTS): their news in the orders, Sturm's line after his turn.
  for (const id of c.events ?? []) {
    const ev = camp.info?.events?.find((x) => x.id === id);
    if (!ev) continue;
    const key = `e${id}`;
    camp.news.push({ text: ev.news, day: m.day + (m.by !== practiceMe() ? 1 : 0), key });
    camp.fresh.add(key);
    camp.line = ev.line ?? camp.line;
    camp.newOrders = true;
  }
  // The mission's own lines (arrivals): in the orders, the last one as a banner.
  const day = m.day + (m.by !== practiceMe() && m.action?.type === 'end_turn' ? 1 : 0);
  (c.news ?? []).forEach((text, i) => {
    const key = `n${camp.news.length}`;
    camp.news.push({ text, day, key });
    camp.fresh.add(key);
    camp.newOrders = true;
    if (i === c.news.length - 1) banner(text, 3200);
  });
  // Doors that opened. The player's shot broke one: said at once, with the boss's word for it. Else
  // the boss opened them (the phase did): blasted open in view, then the arrivals.
  const broke = !!c.opened?.length && m.by === practiceMe() && m.action?.then?.type === 'attack_seam';
  if (broke) {
    const text = doorBrokenText();
    camp.news.push({ text, day: m.day, key: `b${camp.news.length}` });
    camp.fresh.add(camp.news.at(-1).key);
    banner(text, 3200);
    const word = missionOf(missionId()).boss.broke;
    if (word && !ui.over) showTaunt(word, { low: true });
  }
  const blast = c.opened?.length ? doorBlastFx(c.opened, { small: broke }) : null;
  if (c.arrived?.length || c.hit?.length) (blast ?? Promise.resolve()).then(() => arrivalFx(c.arrived ?? [], c.hit ?? []));
  // Arrivals near the top of the board, or the doors going up: Sturm's card goes to the bottom so it doesn't hide them.
  if (c.arrived?.length) camp.arrivedTop = c.arrived.some(([, , y]) => y < (ui.state?.height ?? 16) / 3);
  if (c.opened?.length && !broke) camp.arrivedTop = true;
  if (c.shown?.length) camp.newOrders = true;
  if (c.phase != null || c.completed?.length || c.shown?.length || c.events?.length || c.news?.length || c.opened?.length) campaignRefresh();
}
const doorBrokenText = () => `The ${missionId() === BONUS ? 'vault' : 'megabase'} door is broken open: put an Infantry or a Mech on it and Capture to win.`;
/** Megabase doors going up ([[x, y]]): at each a flash, a ring of fire and flying plate, and the
 *  board shakes (`small`: one door broken by a shot, no shake). Still (reduced motion, animation
 *  off): a ring held on each door. Resolves when it is over. */
async function doorBlastFx(doors, { small = false } = {}) {
  await new Promise((r) => setTimeout(r, 60));   // the new state drawn first
  const svg = $('board'), still = REDUCED || !animOn();
  svg.querySelector(':scope > g.doorfx')?.remove();
  const g = gel('g', { class: 'doorfx', 'pointer-events': 'none' }, svg);
  const ms = small ? 700 : 1100;
  for (const [x, y] of doors) {
    const cx = (x + 0.5) * TILE, cy = (y + 0.55) * TILE;
    const ring = gel('circle', { class: 'blast', cx, cy, r: TILE * 0.5, fill: 'none', stroke: '#ff8a3d', 'stroke-width': 5 }, g);
    if (still) continue;
    const flash = gel('circle', { cx, cy, r: TILE * 0.55, fill: '#fff3c4' }, g);
    flash.animate?.([{ opacity: 1, r: TILE * 0.2 }, { opacity: 0.9, r: TILE * 0.7, offset: 0.25 }, { opacity: 0, r: TILE * 0.9 }], { duration: ms * 0.6, fill: 'forwards' });
    ring.animate?.([{ r: TILE * 0.2, opacity: 1, strokeWidth: 7 }, { r: TILE * 1.15, opacity: 0, strokeWidth: 1 }], { duration: ms, fill: 'forwards', easing: 'ease-out' });
    for (const [dx, dy, c] of [[-22, -14, '#5b5468'], [20, -18, '#ffcc33'], [-12, 22, '#2f2a3a'], [16, 20, '#5b5468'], [2, -26, '#ff8a3d'], [-26, 6, '#ffcc33']]) {
      const bit = gel('rect', { x: cx - 3, y: cy - 3, width: 6, height: 6, fill: c }, g);
      bit.animate?.([{ transform: 'translate(0, 0)', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px)`, opacity: 1, offset: 0.7 }, { transform: `translate(${dx * 1.2}px, ${dy * 1.2 + 8}px)`, opacity: 0 }], { duration: ms, fill: 'forwards', easing: 'ease-out' });
    }
  }
  if (!still && !small) svg.animate?.([0, -3, 3, -2, 2, 0].map((d) => ({ transform: `translate(${d}px, ${-d / 2}px)` })), { duration: 380 });
  await new Promise((r) => setTimeout(r, still ? 900 : ms));
  g.remove();
}
// The boss loses control (local.js lost_control, as the boss's turn begins: about to lose, the boss
// takes command in person, and the greedy bot plays the rest of the game for the hosted one): the
// boss's line on the card now, news in the orders for our next turn, and a second line after the
// boss's next turn. A story beat, worded apart from the hosted bot's failure note (showNote).
function lostControl(m) {
  const words = missionOf(missionId()).boss.lost;
  log(`Day ${m.day}: ${missionOf(missionId()).boss.name} takes command in person; libaw's greedy bot plays Black Hole from here on.`, 'muted');
  if (!words) return;
  camp.lost = { turns: 0 };
  if (!camp.news.some((n) => n.key === 'lost')) { camp.news.push({ text: words.news, day: m.day + 1, key: 'lost' }); camp.fresh.add('lost'); camp.newOrders = true; }
  if (!ui.over) showTaunt(words.line, { low: true, hold: 6000 });   // low: the doors, where it is happening, are at the top
}
// A turn's steps (local.js turn_steps): ours are kept for Sturm's answer; after his, his word,
// and the orders open if there are new ones.
function campaignTurn(m) {
  if (m.player === practiceMe()) { camp.mine = m; return; }
  // Undone to before the boss lost control: its news and second line go too.
  if (camp.lost && !ui.conn.lostControl?.()) { camp.lost = null; camp.news = camp.news.filter((n) => n.key !== 'lost'); }
  campaignRefresh();   // a new day: today's orders and objectives
  const phaseThen = camp.phase;
  camp.phase = camp.news.at(-1)?.phase ?? camp.phase;
  // Losing control: the turn it happens keeps that line up (no other word); the next turn's is its second line.
  if (camp.lost) {
    camp.lost.turns += 1;
    if (camp.lost.turns === 1) { camp.line = null; camp.arrivedTop = false; if (camp.newOrders && !ui.over) { camp.newOrders = false; openNewOrders(); } return; }
    if (camp.lost.turns === 2) camp.line = missionOf(missionId()).boss.lost?.after ?? camp.line;
  }
  const line = camp.line ?? taunt({ phase: phaseThen, sturm: phaseThen === (camp.info?.phases?.length ?? 6) - 1, doors: camp.info?.doors,
    bh: m, mine: camp.mine, me: practiceMe(), him: m.player, mission: missionId(),
    sealed: !(camp.info?.door_states ?? []).some((d) => d.state !== 'sealed') });
  camp.line = null;
  if (line && !ui.over) showTaunt(line, { low: !!camp.arrivedTop });
  camp.arrivedTop = false;
  if (camp.newOrders && !ui.over) { camp.newOrders = false; openNewOrders(); }
}
/** Scripted arrivals made visible: the ghost cursor points at each spawn tile while the unit drops
 *  in with a ring; units hit by a mission's effect flash. */
async function arrivalFx(arrived, hit) {
  await new Promise((r) => setTimeout(r, 60));   // the new state drawn first
  const svg = $('board');
  const NS = 'http://www.w3.org/2000/svg', still = REDUCED || !animOn();
  const unitAt = (x, y) => Object.values(ui.state?.units ?? {}).find((u) => u.x === x && u.y === y && u.carried_by == null);
  for (const [, x, y] of arrived) {
    const g = ghostLayer();
    ghostCursorAt(g, [x, y]);
    const ring = document.createElementNS(NS, 'circle');
    Object.entries({ class: 'arrival', cx: (x + 0.5) * TILE, cy: (y + 0.5) * TILE, r: TILE * 0.45, fill: 'none', stroke: '#ff5a4a', 'stroke-width': 3 }).forEach(([k, v]) => ring.setAttribute(k, v));
    g.append(ring);
    const u = unitAt(x, y), el = u && svg.querySelector(`g[data-id="${u.id}"]`);
    if (!still) {
      ring.animate?.([{ r: TILE * 0.2, opacity: 1 }, { r: TILE * 0.9, opacity: 0 }], { duration: 900, iterations: 2 });
      el?.animate?.([{ opacity: 0, transform: 'translateY(-16px)' }, { opacity: 1, transform: 'none' }], { duration: 650, easing: 'ease-out' });
    }
    await new Promise((r) => setTimeout(r, still ? 900 : 1200));
    g.remove();
  }
  for (const [id] of hit) {
    const el = svg.querySelector(`g[data-id="${id}"]`);
    if (el && !still) el.animate?.([{ opacity: 1 }, { opacity: 0.25 }, { opacity: 1 }], { duration: 500, iterations: 2 });
  }
}
function flashGold() {
  const g = $('p-gold');
  if (!g) return;
  g.classList.remove('flash'); void g.offsetWidth; g.classList.add('flash');
}

// The boss's speech card: near the top of the board, never in the way (taps pass through), gone at
// the next tap or after a few seconds. The face is our own drawing (campaign.js bossFace), never a
// game's portrait; a boss without one gets its letter badge.
function showTaunt(text, { low = false, hold = 3500 } = {}) {
  const t = $('p-taunt');
  if (!t) return;
  const boss = missionOf(missionId()).boss;
  const face = t.querySelector('.face'), initial = t.querySelector('.initial'), svg = bossFace(boss);
  if (face) { face.innerHTML = svg; face.hidden = !svg; face.setAttribute('aria-label', boss.name); }
  initial.hidden = !!(face && svg);
  initial.textContent = boss.badge;
  t.querySelector('b').textContent = boss.name;
  t.dataset.boss = boss.style;
  t.classList.toggle('low', low);
  t.querySelector('.line').textContent = text;
  t.hidden = false;
  t.classList.remove('in'); void t.offsetWidth; t.classList.add('in');
  clearTimeout(showTaunt.t);
  showTaunt.t = setTimeout(hideTaunt, Math.max(hold, 2000 + text.length * 60));
  // The next tap anywhere dismisses it (and still does what it does).
  setTimeout(() => document.addEventListener('pointerdown', hideTaunt, { once: true, capture: true }), 0);
}
function hideTaunt() {
  clearTimeout(showTaunt.t);
  const t = $('p-taunt');
  if (t) t.hidden = true;
}

// Stacked (a phone), the orders open under the board, often under the fold: the pouch (in the top
// bar there) carries a red dot from new orders until they have been on screen.
const ordersInView = () => { const m = $('p-practice'); if (!m?.open) return false; const r = m.getBoundingClientRect(); return r.top < innerHeight - 60 && r.bottom > 60; };
function ordersUnseen(on) { camp.unseen = !!on; $('p-pouch')?.classList.toggle('unseen', !!on); }
function openNewOrders() { setOrders(true); if (matchMedia(STACKED).matches && !ordersInView()) ordersUnseen(true); }
addEventListener('scroll', () => { if (camp.unseen && ordersInView()) ordersUnseen(false); }, { passive: true, capture: true });
// The Field Orders and their pouch: fold slides the memo into the pouch, open slides it out.
function setOrders(open, { animate = true } = {}) {
  const memo = $('p-practice');
  if (!memo || PLAN || memo.tagName !== 'DETAILS') return;
  if (memo.open === open) { document.body.classList.toggle('orders-folded', !open); return; }
  const go = () => { memo.open = open; document.body.classList.toggle('orders-folded', !open); if (!open) { camp.fresh.clear(); for (const p of memo.querySelectorAll('p.new.fresh')) p.classList.remove('fresh'); } };
  if (!animate || REDUCED || !memo.animate) { go(); return; }
  const shut = [{ transform: 'none', opacity: 1 }, { transform: 'translate(12px, -6px) scale(.06)', opacity: 0 }];
  if (!open) {
    memo.style.transformOrigin = 'top right';
    memo.animate(shut, { duration: 260, easing: 'ease-in' }).onfinish = () => { go(); $('p-pouch')?.animate?.([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: 260 }); };
  } else {
    go();
    memo.style.transformOrigin = 'top right';
    memo.animate([...shut].reverse(), { duration: 300, easing: 'ease-out' });
  }
}

// The game's end: a card over the board, with the way on.
function showOver(m) {
  const box = $('p-over');
  if (!box) return;
  clearTimeout(banner.t); $('banner').hidden = true;   // e.g. a pending "No moves left"
  const won = String(m.winner) === String(ui.state?.players?.find((p) => p.id === practiceMe())?.team ?? practiceMe());
  if (campaignOn()) {
    // The campaign's score is its day count; the fewest days of a win stay in this browser only.
    const mission = missionId(), KEY = mission === BONUS ? `${BEST_KEY}-${BONUS}` : BEST_KEY;
    let best = null;
    try { const v = Number(localStorage.getItem(KEY)); best = v > 0 ? v : null; if (won && !PLAYTEST && (best == null || m.day < best)) localStorage.setItem(KEY, String(m.day)); } catch { /* no storage */ }
    if (won && mission !== BONUS && !PLAYTEST) safeSet(UNLOCK_KEY, BONUS);   // Hard Rain won: the bonus mission opens
    const t = overText({ won, day: m.day, best, mission });
    box.querySelector('h2').textContent = t.title;
    box.querySelector('p').textContent = t.body;
    // The other mission, once the bonus is unlocked: the bonus after a Hard Rain win, Hard Rain after the bonus.
    const other = $('p-other');
    if (other) {
      other.hidden = PLAYTEST || !(bonusUnlocked() && (won || mission === BONUS));
      other.textContent = mission === BONUS ? 'Operation Hard Rain' : 'Bonus mission';
      other.dataset.mission = mission === BONUS ? 'hard-rain' : BONUS;
    }
  } else {
    box.querySelector('h2').textContent = won ? 'Victory!' : 'Black Hole wins';
    box.querySelector('p').textContent = won ? `The megabase is ours. Day ${m.day}. Andy: "That's how it's done, Commander!"`
      : `Day ${m.day}. Sturm: "Back to the academy with you."`;
  }
  box.querySelector('button').textContent = won ? 'Play again' : 'Try again';
  box.hidden = false;
}

// ---------- practice: animation ----------
// Practice and plans animate as the replay viewer does (unless the reader prefers reduced motion or
// turns it off): AWBW's animated sprites, a move walks its path (js/story.js's pace), and an attack
// shows the HP each side lost. Messages wait their turn, so a bot's moves play one after another.
const REDUCED = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
// Practice has no controls of its own: a host page's setting (?anim=0|1, then postMessage
// {type: 'libaw-anim', anim}) decides, else the reader's motion preference. Plans have a checkbox.
let hostAnim = params.has('anim') ? params.get('anim') !== '0' : null;
const animOn = () => (PLAN && $('p-anim') ? $('p-anim').checked : (hostAnim ?? !REDUCED) && !REDUCED);
addEventListener('message', (e) => {
  if (e.origin === location.origin && e.data?.type === 'libaw-anim') { hostAnim = !!e.data.anim; plannerArt(); }
});
let chain = Promise.resolve();
let popFrom = null;
function animated(m) {
  chain = chain.then(async () => {
    if (m.type === 'event' && m.game === ui.game && ui.state) sfxFrom = { before: ui.state, action: m.action };
    if (m.type === 'event' && m.game === ui.game && ui.state) {
      const bot = PRACTICE && !!ui.conn.botKind?.(m.by) && m.by !== practiceMe();
      if (!bot) ghost.skip = false;
      if (!bot) { rewind.done.push([m.action]); rewind.undone = []; } else rewind.done.at(-1)?.push(m.action);
      if (bot) ghostTurn(ui.state, m.by);
      if (bot && !ghost.skip) await (animOn() ? ghostAct : ghostStill)(ui.state, m.action);
      if (animOn() && !(bot && ghost.skip) && m.action?.type === 'move' && m.action.path?.length > 1) await walk(ui.state, m.action, bot ? ghost.pace / GHOST_PACE : 1);
      popFrom = m.action?.then?.type === 'attack' ? { before: ui.state, action: m.action, bot } : null;
    }
    if (m.type === 'state' && m.game === ui.game && rewind.next) {
      const r = rewind.next; rewind.next = null;
      await tweenStates(r.from, m.state, r.acts, r.dir);
    }
    onMessage(m);
    if (m.type === 'event' && m.ended_turn) { ghost.skip = false; ghost.turn = null; }   // the skip lasts one turn
    if (m.type === 'state' && m.game === ui.game) hostSound(m.state);
    if (m.type === 'state' && popFrom && m.game === ui.game) { const p = popFrom; popFrom = null; if (animOn() || p.bot) damagePops(p.before, m.state, p.action); }
  }).catch((e) => console.warn(e));
}
const frame = () => new Promise((r) => requestAnimationFrame(r));

// A host page with sound (Battle Lab) hears the game: each action as storyboard-like steps
// ({type: 'libaw-sfx', steps: [{step, kind, seconds}]}, for its stepSounds) and whose turn it is
// ({type: 'libaw-turn', side: 'player' | 'enemy', co}). Practice only; nothing when not framed.
let sfxFrom = null, lastSide = null;
function hostSound(after) {
  if (window.parent === window || !PRACTICE || PLAN) return;
  const post = (msg) => window.parent.postMessage(msg, location.origin);
  const f = sfxFrom; sfxFrom = null;
  if (f?.action) {
    const a = f.action, b = f.before, out = [];
    if (a.type === 'build') out.push({ step: { type: 'build' } });
    if (a.type === 'move') {
      const u = b.units[a.unit_id];
      if (a.path?.length > 1) out.push({ step: { type: 'move', path: a.path }, kind: u?.kind, seconds: (a.path.length - 1) * TILE_S });
      const t = a.then?.type;
      if (t === 'attack') {
        const tgt = Object.values(b.units).find((v) => v.x === a.then.target[0] && v.y === a.then.target[1] && v.carried_by == null);
        const gone = (id) => id != null && !after.units[id];
        out.push({ step: { type: 'fire', attacker: { display_hp: gone(a.unit_id) ? 0 : 1 }, defender: { display_hp: gone(tgt?.id) ? 0 : 1 } }, seconds: 1.1 });
      } else if (t === 'capture') {
        const end = a.path[a.path.length - 1], bl = after.buildings?.find?.(([x, y]) => x === end[0] && y === end[1]);
        out.push({ step: { type: 'capture', done: bl ? bl[2]?.owner === u?.owner : false } });
      } else if (t === 'launch') out.push({ step: { type: 'fire', attacker: { display_hp: 1 }, defender: { display_hp: 0 } }, seconds: 1 });
      else if (t === 'join') out.push({ step: { type: 'join' } });
    }
    if (out.length) post({ type: 'libaw-sfx', steps: out });
  }
  const side = after.current === practiceMe() ? 'player' : 'enemy';
  if (side !== lastSide) { lastSide = side; post({ type: 'libaw-turn', side, co: side === 'player' ? 'Andy' : missionOf(missionId()).boss.co }); }
}
const TILE_S = 0.14;   // seconds a tile (story.js DUR.tile)
async function walk(before, action, pace = 1) {
  const u = before.units[action.unit_id];
  if (!u) return;
  const path = action.path, t0 = performance.now(), total = (path.length - 1) * TILE_S * pace * 1000;
  for (;;) {
    const t = Math.min(1, (performance.now() - t0) / total), f = t * (path.length - 1), i = Math.min(path.length - 2, Math.floor(f));
    const [ax, ay] = path[i], [bx, by] = path[i + 1], r = f - i;
    const dir = bx > ax ? 'right' : bx < ax ? 'left' : by > ay ? 'down' : 'up';
    const s = { ...before, units: { ...before.units, [u.id]: { ...u, x: ax + (bx - ax) * r, y: ay + (by - ay) * r, move: dir, face: dir === 'left' || dir === 'right' ? dir : undefined } } };
    board.b.draw(s, { order: order(), marks: {}, selected: null });
    if (t >= 1) break;
    await frame();
  }
}
// The ghost on a bot's turn (practice): its cursor, ranges, path and menu acted out before each
// action, as libaw's replay viewer shows a player's input (ghost.js's timings, at GHOST_PACE).
// A long turn plays faster (ghost.js's turnPace, by how many units the bot has), its walks too.
// A click or tap once it has begun skips the rest of that turn's animation (a scroll doesn't, nor
// a tap while the bot is still thinking); never on the player's own turn. With animation off or
// reduced motion each action is one still frame of the same ghost (ghostStill).
const GHOST_PACE = 0.55;
const ghost = { skip: false, at: null, active: false, pace: GHOST_PACE, turn: null };
/** A bot's turn begins (its first action): the pace for its length, and the board brought into
 *  view if the page was scrolled off it. */
function ghostTurn(before, by) {
  const key = `${before.day}:${by}`;
  if (ghost.turn === key) return;
  ghost.turn = key;
  ghost.pace = turnPace(Object.values(before.units).filter((u) => u.owner === by && u.carried_by == null).length + 1, { base: GHOST_PACE });
  const r = $('board').getBoundingClientRect(), seen = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
  if (seen < r.height * 0.6) $('board').scrollIntoView?.({ block: 'nearest', behavior: REDUCED ? 'auto' : 'smooth' });
}
const gwait = (sec) => new Promise((r) => setTimeout(r, sec * 1000));
function ghostLayer() {
  const svg = $('board');
  svg.querySelector(':scope > g.ghostfx')?.remove();
  const NS = 'http://www.w3.org/2000/svg', g = document.createElementNS(NS, 'g');
  g.setAttribute('class', 'ghostfx'); g.setAttribute('pointer-events', 'none');
  svg.append(g);
  return g;
}
function gel(name, attrs, parent) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.append(e); return e;
}
function ghostCursorAt(g, [x, y], press = false) {
  const s = press ? 1 : 4, Lg = 11;
  const c = gel('g', { fill: 'none', stroke: '#fff', 'stroke-width': 4, 'stroke-linecap': 'square', style: 'filter: drop-shadow(0 0 2px #000)' }, g);
  const x0 = x * TILE - s + 3, y0 = y * TILE - s + 3, x1 = (x + 1) * TILE + s - 3, y1 = (y + 1) * TILE + s - 3;
  for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]])
    gel('path', { d: `M ${cx} ${cy + dy * Lg} L ${cx} ${cy} L ${cx + dx * Lg} ${cy}` }, c);
}
function ghostMenu(g, [tx, ty], items, chosen, pressed) {
  const RH = 24, PAD = 4, w = Math.round(PAD * 2 + 16 + Math.max(...items.map((t) => t.length)) * 7.4), h = PAD * 2 + items.length * RH;
  const st = ui.state, W = st.width * TILE, H = st.height * TILE;
  let x = (tx + 1) * TILE + 4; if (x + w > W - 2) x = tx * TILE - 4 - w;
  const y = Math.max(2, Math.min(ty * TILE - 2, H - h - 2));
  const m = gel('g', { style: 'filter: drop-shadow(0 2px 4px rgba(0,0,0,.55))' }, g);
  gel('rect', { x, y, width: w, height: h, rx: 7, fill: '#151b27', 'fill-opacity': 0.95, stroke: '#3a4458' }, m);
  items.forEach((it, j) => {
    const ry = y + PAD + j * RH, on = it === chosen;
    if (on) gel('rect', { x: x + 3, y: ry + 1, width: w - 6, height: RH - 2, rx: 5, fill: pressed ? '#b5821c' : '#f2b53a' }, m);
    gel('text', { x: x + PAD + 8, y: ry + RH / 2 + 4.5, fill: on ? '#1d1606' : '#eef1f7', style: 'font: 700 13px system-ui, sans-serif' }, m).textContent = it;
  });
}
/** One phase of the ghost: `sec` seconds (paced) of frames drawn by draw(k, g) with k from 0 to 1;
 *  false when skipped. */
async function ghostPhase(sec, draw) {
  const ms = sec * ghost.pace * 1000, t0 = performance.now();
  for (;;) {
    if (ghost.skip) return false;
    const k = Math.min(1, (performance.now() - t0) / Math.max(1, ms));
    draw(k, ghostLayer());
    if (k >= 1) return true;
    await frame();
  }
}
const GHOST_LABELS = { wait: 'Wait', attack: 'Fire', capture: 'Capture', launch: 'Launch', unload: 'Unload', load: 'Load', join: 'Join', supply: 'Supply', repair: 'Repair', hide: 'Hide', unhide: 'Unhide', delete: 'Delete', explode: 'Explode' };
async function ghostAct(before, a) {
  if (!a || a.type === 'end_turn' || a.type === 'power') return;
  const from = a.type === 'build' ? a.at : a.path?.[0];
  if (!from) return;
  ghost.active = true;
  const ord = order(), draw = (marks = {}, selected = null) => board.b.draw(before, { order: ord, marks, selected });
  const hop = async (to, marks, selected) => {
    const start = ghost.at ?? to, d = Math.hypot(to[0] - start[0], to[1] - start[1]);
    return d < 0.01 || ghostPhase(hopTime(d), (k, g) => { draw(marks, selected); const f = 1 - (1 - k) ** 2; ghostCursorAt(g, [start[0] + (to[0] - start[0]) * f, start[1] + (to[1] - start[1]) * f]); });
  };
  try {
    if (!(await hop(from))) return;
    ghost.at = from;
    if (a.type === 'build') {
      if (!(await ghostPhase(GT.select, (k, g) => { draw(); ghostCursorAt(g, from, k > 0.6); }))) return;
      const kind = a.unit ?? a.kind;
      await ghostPhase(GT.menu, (k, g) => { draw(); ghostCursorAt(g, from); ghostMenu(g, from, [kind], kind, k > 1 - GT.press / GT.menu); });
      return;
    }
    const u = before.units[a.unit_id];
    if (!u) return;
    let moves = new Set();
    try { moves = new Set(((await ui.conn.request({ type: 'reach', game: ui.game, unit_id: u.id, state: before })).moves ?? []).map(([x, y]) => L.key(x, y))); } catch { /* no ranges */ }
    if (!(await ghostPhase(GT.select, (k, g) => { draw(k > 0.5 ? { move: moves } : {}, u.id); ghostCursorAt(g, from, k > 0.5); }))) return;
    const path = a.path, end = path[path.length - 1];
    if (!(await ghostPhase(GT.aim, (k, g) => {
      const n = Math.max(1, Math.round(k * (path.length - 1) + 1));
      draw({ move: moves, path: new Set(path.slice(1, n).map(([x, y]) => L.key(x, y))) }, u.id);
      const f = Math.min(path.length - 1, k * (path.length - 1)), i = Math.min(path.length - 2, Math.floor(f)), r = f - i;
      const at = path.length > 1 ? [path[i][0] + (path[i + 1][0] - path[i][0]) * r, path[i][1] + (path[i + 1][1] - path[i][1]) * r] : from;
      ghostCursorAt(g, at, k > 0.92);
    }))) return;
    ghost.at = end;
    const t = a.then?.type ?? 'wait';
    const chosen = GHOST_LABELS[t] ?? 'Wait', items = unitMenu(null, chosen, { moved: path.length > 1, unit: u });
    const pathMarks = { path: new Set(path.slice(1, -1).map(([x, y]) => L.key(x, y))), dest: new Set([L.key(...end)]) };
    if (items.length > 1 || chosen !== 'Wait')
      if (!(await ghostPhase(GT.menu, (k, g) => { draw(pathMarks, u.id); ghostCursorAt(g, end); ghostMenu(g, end, items, chosen, k > 1 - GT.press / GT.menu); }))) return;
    const target = a.then?.target ?? a.then?.to;
    if (target && ['attack', 'launch', 'unload', 'repair'].includes(t)) {
      const tm = t === 'attack' ? { attack: new Set([L.key(...target)]) } : { pick: new Set([L.key(...target)]) };
      if (t === 'launch') { const b = new Set(); for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (Math.abs(dx) + Math.abs(dy) <= 2) b.add(L.key(target[0] + dx, target[1] + dy)); tm.blast = b; }
      if (!(await hop(target, { ...pathMarks, ...tm }, u.id))) return;
      ghost.at = target;
      await ghostPhase(t === 'attack' ? GT.attack : GT.target, (k, g) => { draw({ ...pathMarks, ...tm }, u.id); ghostCursorAt(g, target, k > 0.75); });
    }
  } finally {
    ghost.active = false;
    $('board').querySelector(':scope > g.ghostfx')?.remove();
  }
}

/** The ghost with animation off or reduced motion: one still frame an action (the unit selected,
 *  its path, the cursor pressed on the target or where it ends, the chosen order), held a moment. */
async function ghostStill(before, a) {
  if (!a || a.type === 'end_turn' || a.type === 'power') return;
  const from = a.type === 'build' ? a.at : a.path?.[0], u = a.type === 'build' ? null : before.units[a.unit_id];
  if (!from || (a.type !== 'build' && !u)) return;
  ghost.active = true;
  try {
    const path = a.path ?? [from], end = path[path.length - 1], t = a.then?.type ?? 'wait';
    const target = ['attack', 'launch', 'unload', 'repair'].includes(t) ? a.then?.target ?? a.then?.to : null;
    const marks = u ? { path: new Set(path.slice(1, -1).map(([x, y]) => L.key(x, y))), dest: new Set([L.key(...end)]) } : {};
    if (target) marks[t === 'attack' ? 'attack' : 'pick'] = new Set([L.key(...target)]);
    board.b.draw(before, { order: order(), marks, selected: u?.id ?? null });
    const g = ghostLayer(), label = u ? GHOST_LABELS[t] ?? 'Wait' : a.unit ?? a.kind;
    ghostCursorAt(g, target ?? end, true);
    if (!target && label && label !== 'Wait') ghostMenu(g, end, [label], label, true);
    ghost.at = target ?? end;
    for (const t0 = performance.now(), ms = 800 * ghost.pace / GHOST_PACE; !ghost.skip && performance.now() - t0 < ms;) await gwait(0.04);
  } finally {
    ghost.active = false;
    $('board').querySelector(':scope > g.ghostfx')?.remove();
  }
}

/** An attack's result over each side's tile: the HP it lost, for a moment. */
function damagePops(before, after, action) {
  const end = action.path[action.path.length - 1], tgt = action.then.target;
  const shown = (s, x, y) => { const u = Object.values(s.units).find((v) => v.x === x && v.y === y && v.carried_by == null); return u ? Math.ceil(u.hp.hi / 10) : 0; };
  const svg = $('board'), NS = 'http://www.w3.org/2000/svg';
  for (const [[x, y], from] of [[tgt, tgt], [end, action.path[0]]]) {
    const b = Object.values(before.units).find((v) => v.x === from[0] && v.y === from[1] && v.carried_by == null);
    if (!b) continue;
    const lost = Math.ceil(b.hp.hi / 10) - shown(after, x, y);
    if (lost <= 0) continue;
    const g = document.createElementNS(NS, 'text');
    g.setAttribute('x', (x + 0.5) * TILE); g.setAttribute('y', (y + 0.3) * TILE);
    g.setAttribute('class', 'dmgpop'); g.textContent = shown(after, x, y) ? `−${lost}` : 'KO';
    svg.append(g);
    if (animOn()) g.animate?.([{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(-${TILE * 0.5}px)`, opacity: 0 }], { duration: 1100, easing: 'ease-out' });
    setTimeout(() => g.remove(), 1100);
  }
}

// ---------- practice ----------
// practice.html: the engine's sandbox (libaw::practice): your units and factories, targets in reach
// that never move. End turn: they pass and it's your turn again. Every rule is the engine's; this
// only lays out the page.
const PRACTICE_KEY = 'libaw:practice';
function practiceOpts() {
  let o = {};
  try { o = JSON.parse(safeGet(PRACTICE_KEY) || '{}'); } catch { /* none */ }
  return { co: 'Andy', target_co: 'No CO', luck: 'random', respawn: true, funds: true, ...o };
}

async function setupPractice() {
  ui.conn = await new LocalConn().open();
  // A click or tap anywhere once a bot's turn is playing skips the ghost to the end of that turn.
  // A tap, not a touch: scrolling the page (a pointercancel, or a finger that moved) skips nothing.
  let down = null;
  document.addEventListener('pointerdown', (e) => { down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() }; }, true);
  document.addEventListener('pointercancel', () => { down = null; }, true);
  document.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    if (!d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12 || performance.now() - d.t > 700) return;
    if (ghost.turn && ui.state && ui.state.current !== practiceMe() && ui.conn.botKind?.(ui.state.current)) {
      ghost.skip = true; $('board').querySelector(':scope > g.ghostfx')?.remove();
    }
  }, true);
  // ?bot=URL&botname=NAME: a hosted bot through the host's relay plays the other side (it holds the
  // bot's token; the page never does). https, or this page's own origin.
  const hb = params.get('bot');
  if (hb && (/^https:\/\//.test(hb) || hb.startsWith(location.origin + '/'))) ui.conn.hosted = { url: hb, name: (params.get('botname') || 'The bot').slice(0, 40) };
  await waterReady;
  for (const id of ['p-practice', 'p-units-how']) if ($(id)) $(id).hidden = PLAN;
  if ($('brand-mode') && (PLAN || HOSTMAP)) $('brand-mode').textContent = PLAN ? 'plan' : 'play';
  for (const el of document.querySelectorAll('.plan-only')) el.hidden = !PLAN;
  for (const el of document.querySelectorAll('.practice-only')) el.hidden = PLAN || HOSTMAP;
  // The Field Orders: open on the first visit; then as last left (phones: folded unless last left open).
  // The Field Orders: the × folds them into the pouch, the pouch brings them back, and on phones
  // the first touch on the board folds them (they reopen when there are new orders).
  const memo = $('p-practice');
  if (memo?.tagName === 'DETAILS' && !PLAN) {
    memo.querySelector('summary')?.addEventListener('click', (e) => e.preventDefault());
    $('p-close')?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); setOrders(false); });
    // Stacked, the orders open under the board: the page scrolls to them.
    $('p-pouch')?.addEventListener('click', () => { setOrders(true); ordersUnseen(false); if (matchMedia(STACKED).matches) requestAnimationFrame(() => memo.scrollIntoView({ block: 'start', behavior: REDUCED ? 'auto' : 'smooth' })); });
    // Stacked, the pouch sits in the top bar (which stays on screen), not under the board where a
    // tall map pushes it off a small phone; side by side it is where the orders fold to.
    const pouch = $('p-pouch'), mq = matchMedia(STACKED);
    const place = () => { if (!pouch) return; if (mq.matches) $('btn-reset').parentElement.append(pouch); else memo.before(pouch); };
    place(); mq.addEventListener?.('change', place);
    // Side by side (wide screens) the orders stay until their ×: folding them would refit the board
    // under the pointer mid-move. Stacked (phones) they sit above the board: the first touch on the
    // board folds them at once, the page scrolls so the board stays under the finger, and if it
    // can't (the board moved) that touch only folds them.
    $('board')?.addEventListener('pointerup', () => {
      if (!memo.open || !matchMedia(STACKED).matches) return;
      const top = $('board').getBoundingClientRect().top;
      setOrders(false, { animate: false });
      const moved = $('board').getBoundingClientRect().top - top;
      if (moved) scrollBy(0, moved);
      if (Math.abs($('board').getBoundingClientRect().top - top) > 4) { hold.swallow = true; setTimeout(() => { hold.swallow = false; }, 400); }
    });
    $('p-over')?.querySelector('button')?.addEventListener('click', () => practiceStart({ fresh: true }));
    $('p-other')?.addEventListener('click', (e) => { wanted = e.currentTarget.dataset.mission === BONUS ? BONUS : 'hard-rain'; practiceStart(); });
  }
  document.body.classList.toggle('plan', PLAN);
  if (PLAN) { $('p-more').open = true; $('p-more').querySelector('summary').textContent = 'Options, units and log'; }
  const o = practiceOpts();
  if (params.get('co')) o.co = params.get('co');
  if (params.get('target_co')) o.target_co = params.get('target_co');
  const { cos } = await ui.conn.request({ type: 'cos' });
  for (const id of ['p-co', 'p-target']) $(id).replaceChildren(...cos.map((c) => new Option(c.name, c.name)));
  const pick = (id, v) => { if ([...$(id).options].some((x) => x.value === v)) $(id).value = v; };
  pick('p-co', o.co); pick('p-target', o.target_co); pick('luck', o.luck);
  if (!PLAN) $('luck').value = 'random';   // practice: AWBW's luck, no control
  $('p-respawn').checked = !!o.respawn;
  if ($('p-anim')) {
    $('p-anim').checked = o.anim ?? !REDUCED;
    $('p-anim').onchange = () => { save(); plannerArt(); };
  }
  $('p-funds').checked = !!o.funds;
  const save = () => safeSet(PRACTICE_KEY, JSON.stringify({ co: $('p-co').value, target_co: $('p-target').value, luck: $('luck').value,
    respawn: $('p-respawn').checked, funds: $('p-funds').checked, opponents: $('p-opp').value, anim: $('p-anim')?.checked }));
  $('p-co').onchange = $('p-target').onchange = () => { save(); if (!HOSTMAP) practiceStart(); };
  // Opponents: they pass (the default), or the engine's greedy baseline plays them, in this page.
  $('p-opp').value = PLAN ? 'pass' : 'bot';   // practice and host maps: libaw's greedy bot plays the other side
  $('p-opp').onchange = () => {
    if (!PLAN) save();
    ui.conn?.request({ type: 'opponents', game: ui.game, opponents: $('p-opp').value }).catch(() => {});
    log($('p-opp').value === 'bot' ? 'Opponents: the greedy bot plays them after you end your turn (one possible reply, not a prediction)' : 'Opponents: they pass');
  };
  $('p-respawn').onchange = $('p-funds').onchange = () => {
    save();
    ui.conn?.request({ type: 'practice', game: ui.game, respawn: $('p-respawn').checked, funds: $('p-funds').checked }).catch(() => {});
  };
  $('luck').onchange = () => { save(); ui.conn?.request({ type: 'luck', game: ui.game, luck: $('luck').value }).catch(() => {}); };
  if ($('art')) {
    if (['awbw', 'libaw'].includes(params.get('art'))) $('art').value = params.get('art');
    $('art').onchange = plannerArt;
    // A host page's tileset setting, in place: postMessage({type: 'libaw-art', art: 'awbw' | 'libaw'}).
    addEventListener('message', (e) => {
      if (e.data?.type === 'libaw-art' && ['awbw', 'libaw'].includes(e.data.art)) { $('art').value = e.data.art; plannerArt(); }
    });
  }
  if (HOSTMAP) {
    // A map to play comes from the host page (a map editor's Play this map): postMessage({type:
    // 'libaw-map', map: {turnFile, name}}) (turnFile: an AWBW day-1 turn file).
    addEventListener('message', (e) => { if (e.data?.type === 'libaw-map' && e.data.map?.turnFile) mapStart(e.data.map); });
    if (window.parent !== window) window.parent.postMessage({ type: 'libaw-map-ready' }, location.origin);
  }
  if (PLAN) {
    // The turn to plan comes from the host page: postMessage({type: 'libaw-plan', plan: {start, steps,
    // names, countries, title}}) (start: a storyboard turn's start; steps: those already played).
    addEventListener('message', (e) => { if (e.data?.type === 'libaw-plan' && e.data.plan?.start) planStart(e.data.plan); });
    if (window.parent !== window) window.parent.postMessage({ type: 'libaw-plan-ready' }, location.origin);
  }
  const units = Object.keys(ui.data.units);
  $('p-unit').replaceChildren(...units.map((u) => new Option(u, u)));
  $('p-unit').value = 'Tank';
  $('p-unit').onchange = () => practiceChart($('p-unit').value);
  $('btn-undo').onclick = () => plannerRequest('undo');
  // The campaign's Reset throws the whole run away, so it asks first, in the page (no dialog):
  // "Reset run? Yes / No" takes the buttons' place; No, a tap elsewhere or a few seconds puts them back.
  const ask = $('reset-ask'), actions = $('btn-reset').parentElement;
  let askTimer = 0, askedAt = 0;
  const askReset = (on) => { clearTimeout(askTimer); if (!ask) return; ask.hidden = !on; actions.classList.toggle('asking', on); if (on) { askedAt = performance.now(); askTimer = setTimeout(() => askReset(false), 8000); } };
  $('btn-reset').onclick = () => { if (PLAN || !ask) plannerRequest('reset'); else askReset(true); };
  if (ask) {
    $('reset-yes').onclick = () => { if (performance.now() - askedAt < 600) return; askReset(false); plannerRequest('reset'); };   // not a double tap's second half
    $('reset-no').onclick = () => askReset(false);
    document.addEventListener('pointerdown', (e) => { if (!ask.hidden && !ask.contains(e.target)) askReset(false); }, true);
  }
  if ($('btn-redo')) $('btn-redo').onclick = () => plannerRequest('redo');
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea') || e.metaKey || e.ctrlKey) return;
    if (e.key === 'u' || e.key === 'U') plannerRequest('undo');
    if (e.key === 'r' || e.key === 'R') plannerRequest('redo');
  });
  if ($('p-copy')) $('p-copy').onclick = planCopy;
  // A tap anywhere off the board and its menu closes the menu (on a phone it's a sheet over the page).
  document.addEventListener('pointerdown', (e) => {
    if (!$('menu').hidden && !$('menu').contains(e.target) && !$('board').contains(e.target)) { ui.mode = null; closeMenu(); render(); }
  });
  if (!PLAN && !HOSTMAP) await practiceStart();
}

let planDoc = null;
/** Practice on a host's map (HOSTMAP): you play the first army, the others pass or the greedy bot. */
async function mapStart(map) {
  resetGame();
  $('log').replaceChildren();
  ui.conn.onMessage = animated;
  try {
    const c = await ui.conn.request({ type: 'create', name: 'map', luck: $('luck').value, map: { turn: map.turnFile, opponents: $('p-opp').value } });
    const j = await ui.conn.request({ type: 'join', game: c.game });
    Object.assign(ui, { game: c.game, me: j.player, spectator: false, info: j.info });
    plannerArt();
    practiceChart($('p-unit').value);
    const name = map.name || 'your map';
    $('p-practice').querySelector('.memo').innerHTML = `<p class="hd">MAP: ${esc(name)}</p><p>You play the first army; the others ${$('p-opp').value === 'bot' ? 'are played by libaw\'s greedy bot' : 'pass'}. Tap a unit, a lit square, then an order. Hold any unit to see its range.</p>`;
    log(`Playing ${name}: you're the first army.`);
  } catch (e) { log(`map: ${e.message}`, 'err'); }
}

async function planStart(plan) {
  planDoc = plan;
  resetGame();
  $('log').replaceChildren();
  ui.conn.onMessage = animated;
  try {
    const c = await ui.conn.request({ type: 'create', name: 'plan', luck: $('luck').value,
      plan: { start: plan.start, steps: plan.steps ?? [], names: plan.names, countries: plan.countries, opponents: $('p-opp').value } });
    const j = await ui.conn.request({ type: 'join', game: c.game });
    Object.assign(ui, { game: c.game, me: j.player, spectator: false, info: j.info });
    plannerArt();
    practiceChart($('p-unit').value);
    const g = ui.conn.game;
    $('p-title').textContent = `${plan.title ? plan.title + ' · ' : ''}Day ${g.state.day}, ${playerName(g.plan.player)} to move`;
    const ARMY = { os: 'Orange Star', bm: 'Blue Moon', ge: 'Green Earth', yc: 'Yellow Comet', bh: 'Black Hole', rf: 'Red Fire', gs: 'Grey Sky',
      bd: 'Brown Desert', ab: 'Amber Blaze', js: 'Jade Sun', ci: 'Cobalt Ice', pc: 'Pink Cosmos', tg: 'Teal Galaxy', pl: 'Purple Lightning',
      ar: 'Acid Rain', wn: 'White Nova', aa: 'Azure Asteroid', ne: 'Noir Eclipse', sc: 'Silver Claw', uw: 'Umber Wilds' };
    const code = plan.countries?.[g.plan.player];
    $('p-army-plan').textContent = `You play ${playerName(g.plan.player)}${code ? `: ${ARMY[code] ?? code.toUpperCase()}` : ''}.`;
    $('p-notes').hidden = !g.notes.length;
    $('p-notes').textContent = g.notes.length ? `The engine couldn't replay ${g.notes.length} of this turn's earlier actions exactly: ${g.notes.join('; ')}` : '';
    log(`Planning day ${g.state.day} for ${playerName(g.plan.player)}${(plan.steps ?? []).length ? `, after the ${plan.steps.length} steps already played this turn` : ', from the turn\'s start'}.`);
  } catch (e) { log(`plan: ${e.message}`, 'err'); }
}

/** The plan as plain text: this turn's actions, attacks with their expected damage and the roll, then
 *  any reply the bot made after End turn, marked as one possible reply. */
function planText() {
  const g = ui.conn?.game;
  if (!g?.plan) return '';
  const pct = (a, b) => `${Math.max(0, a - b)}%`;
  const lines = [`Plan: ${$('p-title').textContent} (a what-if in libaw's planner; nothing was sent to AWBW)`];
  let n = 0, inReply = false;
  for (const e of ui.conn.planLines()) {
    if (e.reply && !inReply) { lines.push('', 'One possible reply (the greedy bot, not a prediction):'); inReply = true; n = 0; }
    if (!e.reply && inReply) { lines.push('', `Day ${e.day}:`); inReply = false; n = 0; }
    let t = `${++n}. ${e.label ?? e.action?.type}`;
    if (e.expect) {
      t += `: expected ${L.damageLabel(e.expect)}`;
      if (e.result) {
        const dealt = pct(e.expect.defender_hp, e.result.defender_hp), lost = pct(e.expect.attacker_hp, e.result.attacker_hp);
        t += ` (rolled ${dealt}${lost !== '0%' ? `, counter ${lost}` : ''})`;
      }
    }
    lines.push(t);
  }
  if (!n && !inReply) lines.push('(no actions yet)');
  const me = g.state.players.find((p) => p.id === g.plan.player);
  if (me) lines.push('', `Funds now: ${Number(me.funds).toLocaleString()} G`);
  return lines.join('\n');
}
function planSummary() { if ($('p-summary')) $('p-summary').value = planText(); }
async function planCopy() {
  const t = planText();
  try { await navigator.clipboard.writeText(t); $('p-copy').textContent = 'Copied'; }
  catch { $('p-summary').select(); document.execCommand?.('copy'); $('p-copy').textContent = 'Copied'; }
  setTimeout(() => { $('p-copy').textContent = 'Copy'; }, 1500);
}

/** Starts the mission wanted: its saved run where it was left (saveRun), or with `fresh` (and when
 *  there is none, or it no longer plays) from day 1. */
async function practiceStart({ fresh = false } = {}) {
  if (saveTimer) saveRunNow();   // the run being left (another mission's) is kept as it stands
  resetGame();
  $('log').replaceChildren();
  ui.conn.onMessage = animated;
  rewind.done = []; rewind.undone = [];
  if (fresh) safeDel(runKey(wanted));
  const saved = fresh ? null : savedRun(wanted);
  try {
    // Orange Star (no CO) against Sturm's Black Hole, played by libaw's greedy bot in this page.
    campaignReset();
    if (!PLAYTEST) safeSet(LAST_KEY, wanted);
    const c = await ui.conn.request({ type: 'create', name: 'practice', luck: $('luck').value, practice: { campaign: true, opponents: 'bot', mission: wanted }, ...(saved ? { seed: saved.seed } : {}) });
    if (saved) {
      // The saved run, played again by the engine. One it refuses (the rules changed since): from day 1.
      try {
        if (saved.revision !== ((await ui.conn.request({ type: 'campaign', game: c.game })).info?.revision ?? 1)) throw new Error('another revision');
        const r = await ui.conn.request({ type: 'restore', game: c.game, log: saved.log });
        const o = saved.orders ?? {};
        Object.assign(camp, { news: Array.isArray(o.news) ? o.news : [], wired: o.wired ?? {}, doneDay: o.doneDay ?? {}, notes: Array.isArray(o.notes) ? o.notes : [],
          doorFound: !!o.doorFound, phase: o.phase ?? 0, lost: r.lost ? o.lost ?? { turns: 2 } : null, brief: o.brief ?? null });
        rewind.done = r.undo;
        play.started = !!saved.started; play.restored = true;
      } catch { safeDel(runKey(wanted)); return practiceStart({ fresh: true }); }
    }
    board.b.structures = ui.conn.game?.structures ?? [];
    // The camera on the area in play (the rest of the island is veiled until the reveal).
    const reg = ui.conn.game?.state?.campaign?.region;
    board.b.view = reg ? { x: reg[0], y: reg[1], w: reg[2], h: reg[3] } : null;
    const j = await ui.conn.request({ type: 'join', game: c.game });
    Object.assign(ui, { game: c.game, me: j.player, spectator: false, info: j.info });
    plannerArt();
    practiceChart($('p-unit').value);
    await campaignRefresh();
    // A run picked up again on a phone: the board first, the orders in their pouch.
    setOrders(!(saved && matchMedia(STACKED).matches), { animate: false });
    if (saved) banner(`Welcome back, Commander: day ${ui.conn.game.state.day}.`, 2200);
    // ?mission= asked for the bonus before it is open: say so (once), not a silent Hard Rain.
    if (askedMission === BONUS && wanted !== BONUS && !practiceStart.told) { practiceStart.told = true; banner(`The bonus mission opens once ${missionOf('hard-rain').title} is won.`, 5000); }
    log(wanted === BONUS ? 'Bonus mission: Orange Star against Sasha\u2019s Black Hole. Follow the Field Orders.' : 'Campaign: Orange Star against Black Hole. Follow the Field Orders.');
  } catch (e) { log(`practice: ${e.message}`, 'err'); }
}

function practiceEvent(m) {
  const g = ui.conn?.game;
  if (g?.plan) { planEvent(m); return; }
  const P = g?.practice;
  if (!P) return;
  if (P.campaign) { campaignEvent(m); playEvent(m); doorFound(m); }
  if (m.by === P.player) log(`Day ${m.day}: ${m.label ?? L.describe(m.action, ui.state)}`, 'me');
  else if (['engine', 'hosted'].includes(ui.conn.botKind?.(m.by))) { log(`Day ${m.day} · ${playerName(m.by)}: ${m.label ?? L.describe(m.action, ui.state)}`); if (m.ended_turn) banner('Your turn', 1000); }
  else if (m.action?.type === 'end_turn') { log(`Day ${m.day}: Black Hole passes`); banner('Your turn', 1000); }
  if (m.built?.length && !P.campaign) { log(`The megabase built ${m.built.join(', ')}`); banner(`The megabase built ${m.built.join(', ')}!`, 1800); }
  if (m.respawned) { log('The targets are back'); if (!m.ended_turn) banner('Targets down! They’re back', 1400); }
  practiceChart();
}

function planEvent(m) {
  const g = ui.conn.game, kind = ui.conn.botKind?.(m.by);
  if (kind === 'pass') { if (m.action?.type === 'end_turn') log(`Day ${m.day} · ${playerName(m.by)} passes`); }
  else log(`Day ${m.day} · ${playerName(m.by)}: ${m.label ?? L.describe(m.action, ui.state)}`, m.by === g.plan.player ? 'me' : '');
  if (m.ended_turn && nextPlayer(m.by) === g.plan.player) banner('Your turn again', 1100);
  practiceChart();
}

/** The tapped enemy's ranges: where it could move (blue) and fire (red) from where it stands. */
/** Press and hold any unit (a long touch, or the left mouse button held) to see its ranges while
 *  held, as on AWBW: each hold of a unit alternates its movement range and its attack range
 *  (everything it could hit after moving), with a tag saying which. A right-click still cancels. */
const hold = { timer: 0, on: false, swallow: false, next: new Map() };
function setupHold() {
  const svg = $('board');
  const end = () => {
    clearTimeout(hold.timer);
    if (hold.on) { hold.on = false; hold.swallow = true; ui.threat = null; clearForecast(); unitTip(null); render(); setTimeout(() => { hold.swallow = false; }, 400); }
  };
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !ui.state) return;
    const t = board.b.tileOf(e);
    const u = t && L.unitsByTile(ui.state).get(L.key(t[0], t[1]));
    if (!u) return;
    clearTimeout(hold.timer);
    hold.timer = setTimeout(() => holdShow(u), 380);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) svg.addEventListener(ev, end);
  svg.style.webkitTouchCallout = 'none';
  svg.style.userSelect = 'none';
}
async function holdShow(unit) {
  let mode = hold.next.get(unit.id) ?? 'move';
  hold.next.set(unit.id, mode === 'move' ? 'attack' : 'move');
  hold.on = true;
  try {
    const r = await ui.conn.request({ type: 'reach', game: ui.game, unit_id: unit.id });
    if (!hold.on) return;
    const set = (a) => new Set((a ?? []).map(([x, y]) => L.key(x, y)));
    // A unit that can't leave its square (a gun on the megabase's roof): its attack range every time.
    if ((r.moves ?? []).length <= 1 && (r.attack ?? []).length) mode = 'attack';
    ui.threat = mode === 'move' ? { id: unit.id, moves: set(r.moves), attack: new Set(), tag: 'Move', at: [unit.x, unit.y] }
      : { id: unit.id, moves: new Set(), attack: set(r.attack), tag: 'Attack range', at: [unit.x, unit.y] };
  } catch { ui.threat = null; }
  render();
  if (ui.threat?.tag) showForecast(ui.threat.at[0], ui.threat.at[1], ui.threat.tag);
  if (hold.on) unitTip([unit.x, unit.y]);
}

/** The unit chart: a unit's stats (data/units.json) and, by the engine with this game's COs, the
 *  damage it deals to each unit and takes from each, full HP on plain, luck as a range. */
async function practiceChart(kind) {
  if (kind) $('p-unit').value = kind;
  kind = $('p-unit').value;
  const g = ui.conn?.game;
  const myTeam = g?.state.players.find((p) => p.id === g.plan?.player)?.team;
  const P = g?.practice ?? (g?.plan ? { player: g.plan.player, targets: g.state.players.find((p) => p.team !== myTeam)?.id } : null);
  const info = ui.data.units[kind];
  if (!P || !info) return;
  let deal, take;
  try {
    [deal, take] = await Promise.all([
      ui.conn.request({ type: 'matchups', game: ui.game, attacker: P.player, defender: P.targets }),
      ui.conn.request({ type: 'matchups', game: ui.game, attacker: P.targets, defender: P.player }),
    ]);
  } catch { return; }
  const MT = { F: 'foot', B: 'boots', T: 'treads', W: 'wheels', A: 'air', S: 'sea', L: 'lander', P: 'pipe' };
  const pct = (r) => (r ? (r[0] === r[1] ? `${r[0]}%` : `${r[0]}–${r[1]}%`) : '–');
  const rows = deal.units.filter((d) => deal.damage[kind]?.[d] || take.damage[d]?.[kind])
    .map((d) => `<tr><td>${esc(d)}</td><td>${pct(deal.damage[kind]?.[d])}</td><td>${pct(take.damage[d]?.[kind])}</td></tr>`).join('');
  const range = info.range ? (info.range[0] === info.range[1] ? `${info.range[0]}` : `${info.range[0]}–${info.range[1]}`) : '?';
  $('p-chart').innerHTML = `<div class="kv">
      <span>Cost</span><span>${Number(info.cost).toLocaleString()} G</span>
      <span>Move</span><span>${info.move} (${esc(MT[info.move_type] ?? info.move_type)})</span>
      <span>Range</span><span>${range}${info.range?.[0] > 1 ? ' · can’t move and fire' : ''}</span>
      <span>Vision</span><span>${info.vision}</span>
      <span>Fuel</span><span>${info.fuel}${info.fuel_per_turn ? ` (−${info.fuel_per_turn} a day)` : ''}</span>
      <span>Ammo</span><span>${info.ammo || '–'}</span></div>
    <table class="chart"><thead><tr><th>Against</th><th title="${esc(kind)} attacks it">Deals</th><th title="It attacks ${esc(kind)}">Takes</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="muted">Can’t attack, and nothing attacks it</td></tr>'}</tbody></table>
    <p class="muted small">Full HP on plain, with this game's COs${ui.state?.players.some((p) => p.power && p.power !== 'N') ? ' and powers now on' : ''}. Hurt units, terrain and Com Towers change it: tap a red tile for the real forecast.</p>`;
}

// ---------- wire up ----------
async function main() {
  setupTheme();
  await loadData();
  // Practice centres the map's tiles in its card (as much room under the board as the tall sprites
  // take above it).
  board.b = new Board($('board'), ui.data.tmap, { even: PRACTICE });
  // A right-click cancels a step, as on AWBW.
  $('board').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (PRACTICE) { stepBack(); return; }
    ui.aim = null; clearForecast(); ui.selected = null; ui.mode = null; closeMenu(); render();
  });
  board.b.onTile = (x, y, e) => { if (hold.swallow) { hold.swallow = false; return; } onTile(x, y, e); };
  board.b.onHover = showInfo;
  setupHold();
  setupTraceDrag();
  if (PRACTICE) setupBoardZoom();
  // The practice page's top bar ends on a whole pixel at any text size, so the board under it starts
  // on one (at a fraction the browser paints its tiles off the pixel grid: seams between rows).
  const bar = PRACTICE ? document.querySelector('header.top') : null;
  if (bar && typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { const h = bar.getBoundingClientRect().height, f = Math.ceil(h - 0.01) - h; bar.style.marginBottom = f > 0.01 ? `${f}px` : ''; }).observe(bar);
  $('p-clearpath')?.addEventListener('click', () => { traceReset(ui.selected); drawTrace(); });
  if ($('newstate')) STATES.forEach((s, i) => { const o = document.createElement('option'); o.value = i; o.textContent = s.label; $('newstate').append(o); });
  if (PRACTICE) await setupPractice();
  else if (PLANNER) setupPlanner();
  else {
    if (params.get('server')) $('server').value = params.get('server');
    $('btn-connect').onclick = connect;
    $('btn-create').onclick = createGame;
    $('btn-refresh').onclick = refreshGames;
    $('btn-leave').onclick = () => { resetGame(); $('players-card').hidden = true; render(); refreshGames(); };
  }
  $('btn-end').onclick = () => act({ type: 'end_turn' });
  // Resigning is final: ask first. The server answers with game_over to every seat and spectator.
  $('btn-resign').onclick = async () => {
    if (!ui.game || !window.confirm('Resign this game? This cannot be undone.')) return;
    try { await ui.conn.request({ type: 'resign', game: ui.game }); } catch (e) { console.warn('resign failed', e); }
  };
  $('btn-power').onclick = () => act({ type: 'power', power: 'Y' });
  $('btn-super').onclick = () => act({ type: 'power', power: 'S' });
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select')) return;
    if (e.key === 'Escape') { if (PRACTICE) { stepBack(); return; } ui.aim = null; clearForecast(); ui.selected = null; ui.mode = null; closeMenu(); render(); }
    if ((e.key === 'e' || e.key === 'E') && isMyTurn() && !e.metaKey && !e.ctrlKey) act({ type: 'end_turn' });
  });
  if (PLANNER && params.get('game') && $('btn-game')) await plannerLoad('game');
  if (!PLANNER && params.get('game')) {
    if (await connect()) {
      if (params.get('spectate')) await spectate(params.get('game'));
      else await join(params.get('game'), Number(params.get('seat') ?? 0));
    }
  }
}
main().catch((e) => log(`failed to start: ${e.message}`, 'err'));
