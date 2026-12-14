// An in-page stand-in for libaw-server (docs/socket-api.md) for the move planner: the engine runs
// here as WebAssembly (web/pkg, built by `wasm-pack build crates/wasm --target web --out-dir
// ../../web/pkg`), so a position can be played forward with no server and nothing leaves the page.
// It speaks the subset app.js uses (hello, list, create, join, act, preview, state, leave) with the
// same reply and broadcast shapes, plus planner requests: undo, reset, luck, bot, practice.
//
// Practice (create with `practice: {co, target_co, respawn, funds, opponents}`, practice.html): the engine's
// sandbox (libaw::practice), the targets' side played by a bot that passes, and after every action
// the engine's practice::keep_going restocks the board, so the game never ends.
//
// Plan (create with `plan: {start, steps, names, countries, opponents}`): one turn of a recorded
// game, from a storyboard turn's start with the steps already played (storyboard::advance). The
// player to move plans; the other seats pass, or with opponents 'bot' the engine's greedy baseline
// plays every seat outside the planner's team. Undo, redo, and a log of the plan (planLines).
//
// A bot can take one player: the search bot through awbw-bot's HTTP contract on this machine (POST /act
// with an AWBW turn file; awbw-bot allows localhost pages), or the engine's greedy baseline in the
// page. Its whole turn is one step back for undo: undo returns to before the end_turn that gave
// it the move.
//
// One seat plays every side: after each action the client takes the seat of whoever is to move,
// so a player can try their turn, end it, and try the opponent's reply.
import init, * as E from '../pkg/libaw_wasm.js';
import { bossLosing, openDoors } from './campaign.js';

let ready = null;
const engine = (wasm) => (ready ??= init(wasm ? { module_or_path: wasm } : undefined));   // wasm: bytes, for Node

/** What a hosted bot is shown: only a campaign's area in play (cropped, `shift` its corner). The
 *  megabase stays libaw's own terrain: the host's relay checks it's one of the campaign's maps and
 *  translates it for an AWBW engine. Exported for the relay's list of allowed maps. */
/** The units a hosted bot may not build: the game's bans, and in a campaign everything outside the
 *  mover's quota (the bot doesn't know quotas; without this its builds there are refused). */
export function hostedBanned(s) {
  const qs = (s.quotas ?? []).filter((x) => x.player === s.current);
  if (!qs.length) return s.banned ?? [];
  const ok = new Set(qs.flatMap((q) => q.builds));
  return [...new Set([...(s.banned ?? []), ...UNIT_NAMES.filter((k) => !ok.has(k))])];
}
const UNIT_NAMES = ['APC', 'Anti-Air', 'Artillery', 'B-Copter', 'Battleship', 'Black Boat', 'Black Bomb', 'Bomber', 'Carrier', 'Cruiser', 'Fighter',
  'Infantry', 'Lander', 'Md.Tank', 'Mech', 'Mega Tank', 'Missile', 'Neotank', 'Piperunner', 'Recon', 'Rocket', 'Stealth', 'Sub', 'T-Copter', 'Tank'];

export function hostedView(s) {
  const reg = s.campaign?.region;
  const [rx, ry, rw, rh] = reg ?? [0, 0, s.width, s.height];
  const inside = (x, y) => x >= rx && y >= ry && x < rx + rw && y < ry + rh;
  const terrain = [];
  for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) { const t = s.terrain[y * s.width + x]; terrain.push(t); }
  const buildings = s.buildings.filter(([x, y]) => inside(x, y)).map(([x, y, b]) => [x - rx, y - ry, b]);
  const units = Object.fromEntries(Object.entries(s.units).filter(([, u]) => u.carried_by != null || inside(u.x, u.y))
    .map(([id, u]) => [id, { ...u, x: u.x - rx, y: u.y - ry }]));
  return { state: { ...s, width: rw, height: rh, terrain, buildings, units, campaign: null, quotas: [] }, shift: [rx, ry] };
}
/** A hosted bot's action on the cropped map back on the whole map. */
function shiftAction(a, [dx, dy]) {
  if (!a || (!dx && !dy)) return a;
  const p = ([x, y]) => [x + dx, y + dy];
  const out = { ...a };
  if (a.path) out.path = a.path.map(p);
  if (a.at) out.at = p(a.at);
  if (a.then) { out.then = { ...a.then }; for (const k of ['target', 'to']) if (a.then[k]) out.then[k] = p(a.then[k]); }
  delete out.plan;
  return out;
}

/** The most time a hosted bot's turn may take in all before the greedy bot plays the rest of it. */
export const HOSTED_TURN_MS = 30000;

export class LocalConn {
  constructor() {
    this.onMessage = () => {};
    this.onClose = () => {};
    this.game = null;
  }

  async open(wasm) {
    await engine(wasm);
    return this;
  }

  close() {}
  send(msg) { this.request(msg).catch(() => {}); }

  /** Answers like the server: the direct reply resolves (an error rejects), broadcasts go to
   * onMessage after it, in the server's order. */
  async request(msg) {
    const out = [];
    let reply;
    try {
      reply = this.handle(msg, out);
    } catch (e) {
      const r = { type: 'error', re: msg.type, message: e.message, id: msg.id };
      this.onMessage(r);
      throw Object.assign(new Error(e.message), { reply: r });
    }
    // The caller handles its reply before the broadcasts, as over a socket (a macrotask: an
    // awaiting caller resumes only after microtasks queued now, so a microtask would beat it).
    // A bot that now has the move starts after these are out, so its moves follow them.
    setTimeout(() => { out.forEach((m) => this.onMessage(m)); this.wakeBot(); }, 0);
    return reply;
  }

  handle(msg, out) {
    const g = this.game;
    switch (msg.type) {
      case 'hello':
        return { type: 'welcome', protocol: 1, server: 'libaw-planner (in page)', version: '' };
      case 'list':
        return { type: 'games', games: g ? [this.summary()] : [] };
      case 'create': {
        // A practice sandbox (libaw::practice): the engine's own map, the targets' side passes.
        // The practice map: Orange Star (no CO) against Black Hole under Sturm, a real little game.
        // `practice.campaign`: the escalating game (libaw::practice::campaign_start).
        const pr = msg.practice ? parse(E.practice_start(JSON.stringify(msg.practice.campaign ? (msg.practice.mission && msg.practice.mission !== 'hard-rain' ? { mission: msg.practice.mission } : { campaign: true })
          : { co: msg.practice.co ?? 'No CO', target_co: msg.practice.target_co ?? 'Sturm' }))) : null;
        // A plan (planning one turn of a recorded game): a storyboard turn's start with the steps
        // already played this turn, played by the engine (storyboard::advance).
        const pl = msg.plan ? parse(E.plan_start(JSON.stringify(msg.plan.start), JSON.stringify(msg.plan.steps ?? []))) : null;
        // A map to play (practice with `map: {turn, opponents}`, from a map editor): its day-1 turn
        // file, no powers; the first army is the player's, the others pass or the greedy bot plays them.
        const mp = msg.map ? parse(E.start_with(JSON.stringify(msg.map.turn), JSON.stringify({ powers: false }))) : null;
        const r = pr ?? pl ?? mp ?? (msg.turn ? parse(E.position(JSON.stringify(msg.turn))) : { state: msg.state });
        if (pl) for (const p of r.state.players) p.name = msg.plan.names?.[p.id] ?? p.name;
        // AWBW usernames, for the player list and the log.
        const names = {};
        for (const p of Object.values(msg.turn?.gameState?.players ?? {})) names[Number(p.players_id)] = p.users_username;
        for (const p of r.state.players) if (names[p.id] && !p.name) p.name = names[p.id];
        // The game's settings when the caller knows them (the site's AWBW loader does).
        if (msg.powers != null) r.state.powers = !!msg.powers;
        if (Array.isArray(msg.banned)) r.state.banned = msg.banned;
        const id = msg.name || 'plan';
        const seed = (msg.seed >>> 0) || ((Math.random() * 2 ** 32) >>> 0);
        // The weather setting (the engine's rules::set_weather_setting): a fixed one is today's
        // weather too; Random draws each new day's from the seed, from the next day on.
        const ws = { clear: 'C', rain: 'R', snow: 'S', random: null }, w = String(msg.weather ?? '').toLowerCase();
        if (w in ws) {
          r.state.weather_setting = w;
          r.state.weather_seed = seed;
          if (ws[w]) r.state.weather = ws[w];
        }
        this.game = { id, start: r.state, state: r.state, history: [], seq: 0, luck: msg.luck || 'random',
          seed, template: msg.turn ?? null, bot: null, busy: false, practice: null, future: [], log: [], logLens: [], undone: [],
          countries: msg.plan?.countries ?? null, notes: pl?.notes ?? [] };
        if (pl) {
          // The player to move plans; the other seats pass, or (opponents: 'bot') the engine's greedy
          // baseline plays every seat outside the planner's team (teammates pass).
          const me = r.state.current;
          this.game.plan = { player: me, opponents: msg.plan.opponents === 'bot' ? 'bot' : 'pass' };
          this.game.seats = this.planSeats(r.state);
          this.game.bot = { player: null, kind: 'seats', url: '' };
        }
        if (mp) {
          this.game.template = msg.map.turn;
          this.game.plan = { player: r.state.players[0].id, opponents: msg.map.opponents === 'bot' ? 'bot' : 'pass' };
          this.game.mapPlay = true;
          this.game.seats = this.planSeats(r.state);
          this.game.bot = { player: null, kind: 'seats', url: '' };
          r.state.players.forEach((p, i) => { p.name = i === 0 ? 'You' : p.name || `Army ${i + 1}`; });
        }
        if (pr) {
          for (const p of r.state.players) p.name = p.id === pr.player ? 'Orange Star' : 'Black Hole';
          // A real game now: no restocking; Black Hole is played by libaw's greedy bot in this page.
          const camp = msg.practice.campaign ? parse(E.practice_campaign(JSON.stringify(r.state))) : null;
          this.game.practice = { player: pr.player, targets: pr.targets, respawn: false, funds: null, real: true, campaign: !!camp };
          this.game.structures = pr.structures ?? [];
          // The campaign's first days: Black Hole only ends its turns.
          this.game.bot = { player: pr.targets, kind: msg.practice.opponents === 'pass' || camp?.acts === false ? 'pass' : this.botFor(), url: '' };
          // Orange Star against Black Hole (the targets are the villains), for AWBW's art and colors.
          this.game.countries = { [pr.player]: 'os', [pr.targets]: 'bh' };
        }
        return { type: 'created', game: id, seed: this.game.seed, players: r.state.players.map((p) => p.id), awbw_format: false };
      }
      case 'join':
      case 'spectate':
        need(g);
        this.broadcast(out);
        return { type: 'joined', game: g.id, player: g.state.current, seat: 0, token: 'local', format: 'libaw', info: this.info() };
      case 'state':
        need(g);
        this.broadcast(out, false);
        return { type: 'state', ...this.stateMsg() };
      case 'legal':
        need(g);
        out.push(this.turnMsg());
        return { type: 'ok' };
      case 'path_check': {
        // A traced path: may the unit take it, at what cost (libaw::awbw::path_check).
        need(g);
        return { type: 'path_check', ...parse(E.path_check(JSON.stringify(g.state), msg.unit_id, JSON.stringify(msg.path))) };
      }
      case 'campaign': {
        // The practice campaign as the page shows it (libaw::practice, wasm practice_campaign).
        need(g);
        return { type: 'campaign', info: g.practice?.campaign ? parse(E.practice_campaign(JSON.stringify(g.state))) : null };
      }
      case 'build_menu': {
        need(g);
        const menu = parse(E.build_menu(JSON.stringify(g.state), msg.at[0], msg.at[1]));
        // Only what this building makes and the player may build now (the engine's list): a
        // campaign's locked units aren't listed (they're announced when they unlock).
        return menu;
      }
      case 'preview': {
        need(g);
        return parse(E.preview(JSON.stringify(g.state), JSON.stringify(msg.action)));
      }
      case 'act': {
        need(g);
        if (g.busy || this.botMoves()) throw new Error('the bot has the move');
        g.history.push(g.state);
        g.logLens.push(g.log.length);
        g.future = []; g.undone = [];
        const entry = g.plan ? this.planEntry(msg.action) : null;
        const r = this.apply(msg.action, out);
        if (entry) { entry.label = r.label; entry.result = this.planResult(entry, r.state); g.log.push(entry); }
        return { type: 'ok', seq: g.seq };
      }
      case 'bot': {
        need(g);
        g.bot = msg.player == null ? null : { player: msg.player, kind: msg.kind || 'engine', url: msg.url || '' };
        this.broadcast(out);
        return { type: 'ok' };
      }
      case 'undo': {
        need(g);
        g.over = false;
        if (g.busy) throw new Error('the bot is still moving');
        if (!g.history.length) throw new Error('nothing to undo');
        g.future.push(g.state);
        g.undone.push(g.log.splice(g.logLens.pop() ?? g.log.length));
        g.state = g.history.pop();
        // The turn's record steps back too (a whole other turn undone: it starts again from here).
        if (g.turn) { const t = g.turn; if (t.lens.length) t.steps.length = t.lens.pop(); else g.turn = { start: g.state, steps: [], lens: [] }; }
        g.seq += 1;
        this.broadcast(out);
        return { type: 'ok', seq: g.seq };
      }
      case 'reset': {
        need(g);
        if (g.history.length) g.history = [];
        if (g.busy) throw new Error('the bot is still moving');
        g.future = []; g.log = []; g.logLens = []; g.undone = [];
        g.state = g.start;
        g.turn = null;
        g.over = false;
        g.seq += 1;
        this.broadcast(out);
        return { type: 'ok', seq: g.seq };
      }
      case 'restore': {
        // A saved campaign run played again from its start (msg.log: runRecord's log, [[action, luck
        // seed], ...]; the game just created with the run's seed): every action goes through the
        // engine as it did the first time, so the position, the phases and Undo's steps come back.
        // An action the engine refuses now (other rules than the run's) throws: the caller starts afresh.
        need(g);
        if (!g.practice?.campaign || g.seq !== 0 || g.busy) throw new Error('not a campaign at its start');
        const undo = [];   // per Undo step, the actions it takes back (the player's one, then the bot's turn after an End turn)
        let last = null;
        for (const entry of msg.log ?? []) {
          const [action, luckSeed] = Array.isArray(entry) ? entry : [];
          if (!action || g.over) throw new Error('not a run of this game');
          if (this.botKind(g.state.current)) undo.at(-1)?.push(action);
          else { g.history.push(g.state); g.logLens.push(g.log.length); undo.push([action]); }
          last = [];
          this.apply(action, last, luckSeed >>> 0);
        }
        this.broadcast(out);
        out.push(...(last ?? []).filter((m) => m.type === 'game_over'));
        return { type: 'restored', seq: g.seq, undo, lost: this.lostControl() };
      }
      case 'opponents': {
        // A plan's other seats: 'pass' or 'bot' (the engine's greedy baseline), from the next turn on.
        need(g);
        if (g.practice) { g.bot.kind = msg.opponents === 'bot' ? 'engine' : 'pass'; return { type: 'ok' }; }
        if (!g.plan) throw new Error('not a plan');
        g.plan.opponents = msg.opponents === 'bot' ? 'bot' : 'pass';
        g.seats = this.planSeats(g.state);
        return { type: 'ok' };
      }
      case 'redo': {
        need(g);
        if (g.busy) throw new Error('the bot is still moving');
        if (!g.future.length) throw new Error('nothing to redo');
        g.history.push(g.state);
        g.state = g.future.pop();
        g.logLens.push(g.log.length);
        g.log.push(...(g.undone.pop() ?? []));
        g.seq += 1;
        this.broadcast(out);
        return { type: 'ok', seq: g.seq };
      }
      case 'practice': {
        // Practice options: {respawn: bool, funds: bool} (targets back each turn, funds topped up).
        need(g);
        if (!g.practice) throw new Error('not a practice game');
        if (msg.respawn != null) g.practice.respawn = !!msg.respawn;
        if (msg.funds != null) g.practice.funds = msg.funds ? parse(E.practice_start('{}')).funds : null;
        return { type: 'ok' };
      }
      case 'cos':
        return { type: 'cos', cos: parse(E.cos()) };
      case 'reach': {
        // Where any unit could move and fire from where it stands (an enemy's threat too).
        need(g);
        return { type: 'reach', ...parse(E.reach(JSON.stringify(msg.state ?? g.state), msg.unit_id)) };   // msg.state: an earlier state (the ghost's)
      }
      case 'matchups':
        // Every unit against every unit, by the engine (libaw::practice::matchup), with this game's COs.
        need(g);
        return { type: 'matchups', ...parse(E.matchups(JSON.stringify(g.state), msg.attacker, msg.defender)) };
      case 'luck':
        need(g);
        g.luck = msg.luck;
        return { type: 'ok' };
      case 'leave':
      case 'resign':
        return { type: 'left' };
      default:
        throw new Error(`the planner doesn't do ${msg.type}`);
    }
  }

  /** One action by the luck mode: state, event and broadcasts into `out`. */
  apply(action, out, seed = null) {
    const g = this.game, before = g.state;
    const luckSeed = seed ?? (g.seed + g.seq * 7919) >>> 0;   // seed: a saved run's own (restore)
    const r = parse(E.act_luck(JSON.stringify(before), JSON.stringify(action), g.luck, luckSeed));
    let respawned = false, lost = null;
    if (g.practice?.real) {
      // The campaign (libaw::practice): kills, launches and objectives after each action, funds wired.
      if (g.practice.campaign) {
        const a = parse(E.practice_after(JSON.stringify(before), JSON.stringify(action), JSON.stringify(r.state)));
        r.state = a.state; r.winner = a.winner;
        r.campaign = { completed: a.report.completed, shown: [], phase: null, events: a.report.events ?? [], news: a.report.news ?? [], arrived: a.report.arrived ?? [], hit: a.report.hit ?? [], opened: a.report.opened ?? [] };
      }
      // At each turn's start: the megabase's free units, the campaign's phases and objectives.
      if (r.state.current !== before.current) {
        const t = parse(E.practice_turn_start(JSON.stringify(r.state)));
        r.state = t.state;
        if (t.built?.length) r.built = t.built;
        if (t.campaign) {
          r.campaign.completed.push(...t.campaign.completed);
          r.campaign.shown = t.campaign.shown; r.campaign.phase = t.campaign.phase;
          for (const k of ['events', 'news', 'arrived', 'hit', 'opened']) r.campaign[k] = [...(r.campaign[k] ?? []), ...(t.campaign[k] ?? [])];
          if (g.bot.kind !== 'pass' || r.campaign.phase != null) g.bot.kind = parse(E.practice_campaign(JSON.stringify(r.state))).acts ? this.botFor() : 'pass';
        }
      }
      // The boss loses control (bossLosing): decided at the start of the boss's turn from the
      // position alone, once; every position after it stays so (Undo to before it takes it back).
      g.lost ??= new WeakSet();
      if (g.lost.has(before)) g.lost.add(r.state);
      else if (g.practice.campaign && g.bot.kind === 'hosted' && r.state.current !== before.current && r.state.current === g.bot.player && r.winner == null) {
        const info = parse(E.practice_campaign(JSON.stringify(r.state)));
        const why = bossLosing(r.state, { me: g.practice.player, boss: g.bot.player, doors: openDoors(r.state, info) });   // the doors that can be captured: opened by the boss, or broken open
        if (why) { g.lost.add(r.state); lost = { type: 'lost_control', game: g.id, day: r.state.day, why }; }
      }
    } else if (g.practice) {
      // The engine restocks the sandbox (libaw::practice::keep_going): no one is ever out, and the
      // targets come back when all are down, or each turn with respawn on.
      const P = g.practice, newTurn = r.state.current === P.player && before.current !== P.player;
      const k = parse(E.practice_keep_going(JSON.stringify(r.state), JSON.stringify(g.start),
        JSON.stringify({ player: P.player, new_turn: newTurn, respawn: P.respawn, ...(P.funds != null ? { funds: P.funds } : {}) })));
      r.state = k.state; r.winner = k.winner; respawned = k.respawned;
    }
    // Practice records each turn as storyboard steps; at its end the page gets them ({type: 'turn_steps'},
    // for Sturm's word on his turn).
    let reel = null;
    if (g.practice?.real) {
      g.turn ??= { start: before, steps: [], lens: [] };
      g.turn.lens.push(g.turn.steps.length);
      try { g.turn.steps.push(...parse(E.story_steps(JSON.stringify(before), JSON.stringify(action), JSON.stringify(r.state)))); } catch { /* no steps */ }
      if (r.state.current !== before.current || r.winner != null) {
        reel = { type: 'turn_steps', game: g.id, player: before.current, day: before.day, start: g.turn.start, steps: g.turn.steps, end: r.state };
        g.turn = { start: r.state, steps: [], lens: [] };
      }
    }
    // The run so far, for a leaderboard to replay (runRecord): each position knows the action that made it.
    (g.chain ??= new WeakMap()).set(r.state, { prev: g.chain.get(before) ?? null, entry: [action, luckSeed], random: g.luck === 'random' && (g.chain.get(before)?.random ?? true) });
    g.state = r.state;
    g.seq += 1;
    out.push({ type: 'event', game: g.id, seq: g.seq, by: before.current, day: before.day, action,
      label: r.label, ended_turn: r.state.current !== before.current || r.state.day !== before.day, ...(respawned ? { respawned } : {}), ...(r.built ? { built: r.built } : {}), ...(r.campaign ? { campaign: r.campaign } : {}) });
    this.broadcast(out);
    if (lost) out.push(lost);
    if (reel) out.push(reel);
    g.over = r.winner != null;
    if (r.winner != null) out.push({ type: 'game_over', game: g.id, winner: r.winner, reason: 'last_standing', day: r.state.day });
    return r;
  }

  /** The game so far as libaw::runcheck replays it ({mission, revision, log: [[action, luck seed], ...]},
   *  both sides' actions in order, undone ones left out; `revision`: the mission's rules as this
   *  page's engine has them, so a host with other rules says so instead of replaying it wrong), or
   *  null when it can't be replayed (a luck mode other than random, or not a mission). The page
   *  keeps it too (app.js saveRun), to bring the run back after a reload (`restore`). */
  runRecord(state = this.game?.state) {
    const g = this.game, mission = g?.state?.campaign?.mission;
    const node = g?.chain?.get(state);   // state: an earlier position of this game (the one the page shows)
    if (!mission || !g.practice?.campaign || (node && !node.random) || g.luck !== 'random') return null;
    const log = [];
    for (let n = node; n; n = n.prev) log.push(n.entry);
    const revision = parse(E.practice_campaign(JSON.stringify(g.state)))?.revision ?? 1;
    return { mission, revision, log: log.reverse() };
  }

  /** The kind of bot playing player pid now, or null: a person plays it. */
  botKind(pid) {
    const g = this.game;
    if (!g?.bot) return null;
    if (g.seats) return g.seats[pid] ?? null;
    if (pid !== g.bot.player) return null;
    // The boss has lost control (apply): the greedy bot plays it from then on, the hosted bot is not asked.
    return g.bot.kind === 'hosted' && this.lostControl() ? 'engine' : g.bot.kind;
  }
  /** Whether the boss has lost control in the game as it stands (bossLosing fired at or before this position). */
  lostControl() { const g = this.game; return !!g?.lost?.has(g.state); }

  botMoves() {
    const g = this.game;
    return !!this.botKind(g?.state.current) && !g.over && parse(E.legal(JSON.stringify(g.state))).actions.length > 0;
  }

  /** A plan's seats: {player id: 'pass' | 'engine'} for everyone but the planner. */
  planSeats(state) {
    const P = this.game.plan, team = state.players.find((p) => p.id === P.player)?.team;
    return Object.fromEntries(state.players.filter((p) => p.id !== P.player)
      .map((p) => [p.id, P.opponents === 'bot' && p.team !== team ? (this.hosted ? 'hosted' : 'engine') : 'pass']));
  }

  /** A plan line before the action: what an attack is expected to do (the engine's preview). */
  planEntry(action) {
    const g = this.game, e = { action, by: g.state.current, day: g.state.day, expect: null };
    if (action.then?.type === 'attack') {
      try { e.expect = parse(E.preview(JSON.stringify(g.state), JSON.stringify(action))); } catch { /* no preview */ }
    }
    return e;
  }

  /** What an attack did: the defender's and attacker's HP after (display HP). */
  planResult(e, after) {
    if (!e.expect) return null;
    const at = (t) => Object.values(after.units).find((u) => u.x === t[0] && u.y === t[1] && u.carried_by == null);
    const d = at(e.action.then.target), end = e.action.path[e.action.path.length - 1], a = at(end);
    return { defender_hp: d ? d.hp.hi : 0, attacker_hp: a ? a.hp.hi : 0 };
  }

  /** The plan as text lines: this turn's actions (attacks with their expected damage and the roll), and
   *  the replies the other seats made after End turn, marked as one possible reply. */
  planLines() {
    const g = this.game;
    return g.log.map((e) => ({ by: e.by, day: e.day, label: e.label, expect: e.expect, result: e.result, reply: e.by !== g.plan?.player }));
  }

  /** Plays the bot's turn if it has the move (after the caller's reply and broadcasts). */
  wakeBot() {
    const g = this.game;
    if (!g || g.busy || !this.botMoves()) return;
    g.busy = true;
    setTimeout(() => this.botTurn(g).finally(() => { g.busy = false; this.onMessage({ type: 'bot_done', game: g.id }); }), 0);
  }

  async botTurn(g) {
    const emit = (out) => out.forEach((m) => this.onMessage(m));
    for (let n = 0; n < 400 && this.game === g && this.botMoves(); n++) {
      const player = g.state.current;
      let action;
      try {
        const kind = this.botKind(player);
        action = kind === 'pass' ? { type: 'end_turn' } : kind === 'searchbot' ? await this.askSearchBot(g)
          : kind === 'hosted' ? await this.askHosted(g) : this.engineMove(g);
      } catch (e) {
        this.onMessage({ type: 'error', message: `bot: ${e.message}; it ends its turn` });
        action = { type: 'end_turn' };
      }
      if (this.game !== g || g.state.current !== player) return;   // reset or undone meanwhile
      const out = [];
      try {
        const entry = g.plan && this.botKind(player) === 'engine' ? this.planEntry(action) : null;
        const r = this.apply(action, out);
        if (entry && action.type !== 'end_turn') { entry.label = r.label; entry.result = this.planResult(entry, r.state); g.log.push(entry); }
      } catch (e) {
        // A hosted bot's illegal answer: the greedy bot plays this action instead.
        if (this.botKind(player) === 'hosted' && action.type !== 'end_turn') {
          this.hostedFailed(g, 'its move was refused', true);   // e.g. a square the campaign has off limits
          try { this.apply(this.engineMove(g), out); } catch { this.apply({ type: 'end_turn' }, out); }
        } else {
          this.onMessage({ type: 'error', message: `bot move refused (${e.message}); it ends its turn` });
          this.apply({ type: 'end_turn' }, out);
        }
      }
      emit(out);
      if (['searchbot', 'engine', 'hosted'].includes(this.botKind(player))) await new Promise((r) => setTimeout(r, 150));   // watchable
    }
  }

  /** The opponent the page was given: a hosted bot's relay (this.hosted: {url, name}) or the greedy bot. */
  botFor() { return this.hosted ? 'hosted' : 'engine'; }

  /** A hosted bot (Search AI) through the host's relay, which holds its token: one act-v1 request
   *  per action. Offline, an error or a timeout: the greedy bot plays the rest of this turn (a note
   *  says so) and the hosted bot is asked again next turn. */
  async askHosted(g) {
    const s = g.state;
    const key = `${s.day}:${s.current}`;
    if (g.hostedDown === key) return this.engineMove(g);
    // A turn gets HOSTED_TURN_MS of the hosted bot's time in all; past that the greedy bot finishes it.
    if (g.hostedTurn?.key !== key) g.hostedTurn = { key, ms: 0 };
    if (g.hostedTurn.ms > (this.hostedTurnMs ?? HOSTED_TURN_MS)) { this.hostedFailed(g, 'its turn ran long'); return this.engineMove(g); }
    const t0 = performance.now();
    try {
      const { state: seen, shift } = hostedView(s);
      const body = { state: parse(E.turn_file(JSON.stringify(seen), JSON.stringify(g.template ?? {}))), game: `practice-${g.seed}`,
        powers: !!s.powers, dives: !!s.dives, banned: hostedBanned(s), think_ms: 4000 };
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 17000);
      // text/plain: a simple request (no preflight); the relay reads the JSON either way.
      const r = await fetch(this.hosted.url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body), signal: ctl.signal })
        .finally(() => clearTimeout(timer));
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok || !j.action) throw new Error(j?.error || `${r.status}`);
      j.action = shiftAction(j.action, shift);
      g.hostedStats ??= { n: 0, ms: 0 };
      g.hostedStats.n += 1; g.hostedStats.ms += performance.now() - t0;
      this.onMessage({ type: 'hosted', game: g.id, name: this.hosted.name, ok: true, ms: Math.round(performance.now() - t0) });
      return j.action;
    } catch (e) {
      this.hostedFailed(g, e.name === 'AbortError' ? 'it took too long' : 'it is offline');
      return this.engineMove(g);
    } finally {
      g.hostedTurn.ms += performance.now() - t0;
    }
  }
  hostedFailed(g, why, quiet = false) {
    g.hostedDown = `${g.state.day}:${g.state.current}`;
    this.onMessage({ type: 'hosted', game: g.id, name: this.hosted?.name ?? 'The bot', ok: false, quiet, note: `${this.hosted?.name ?? 'The bot'} isn't answering (${why}); libaw's greedy bot plays this turn.` });
  }

  /** The engine's greedy baseline, one action at a time. */
  engineMove(g) {
    return parse(E.bot_move(JSON.stringify(g.state))).action;
  }

  async askSearchBot(g) {
    if (!g.template) throw new Error('The search bot needs a position loaded from an AWBW turn file');
    const s = g.state;
    const body = { player_id: s.current, seed: g.seq, game: `planner-${g.seed}`, powers: !!s.powers, banned: s.banned ?? [],
      state: parse(E.turn_file(JSON.stringify(s), JSON.stringify(g.template))), bot: 'plan2~SearchBot' };
    const r = await fetch(`${g.bot.url.replace(/\/$/, '')}/act`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const a = await r.json();
    if (a.error) throw new Error(a.error);
    delete a.why;
    return a;
  }

  summary() {
    const g = this.game;
    return { game: g.id, day: g.state.day, over: false, fog: !!g.state.fog,
      players: g.state.players.map((p) => ({ id: p.id, co: p.co, taken: false })) };
  }

  info() {
    return { players: this.game.state.players.map((p, i) => ({ id: p.id, seat: i, co: p.co, name: p.name || '' })) };
  }

  stateMsg() {
    const g = this.game;
    return { game: g.id, format: 'libaw', day: g.state.day, current: g.state.current, seq: g.seq,
      income: parse(E.income(JSON.stringify(g.state))), state: g.state };
  }

  turnMsg() {
    const g = this.game;
    // The bot's seat gets no legal actions here, so the board can't move its units.
    const legal = this.botKind(g.state.current) ? [] : parse(E.legal(JSON.stringify(g.state))).actions.map((a) => a.action);
    return { type: 'turn', game: g.id, player: g.state.current, day: g.state.day, seq: g.seq, legal };
  }

  broadcast(out, turn = true) {
    out.push({ type: 'state', ...this.stateMsg() });
    if (turn) out.push(this.turnMsg());
  }

  get canUndo() { return !!this.game?.history.length; }
  get canRedo() { return !!this.game?.future?.length; }
}

function parse(text) {
  const v = JSON.parse(text);
  if (v && v.error) throw new Error(v.error);
  return v;
}

function need(g) {
  if (!g) throw new Error('no position loaded');
}
