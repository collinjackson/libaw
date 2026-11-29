// A whole game for the replay viewer: every turn's storyboard, the places between its actions
// where the viewer can stop, moves between them (an action, a turn, the game's start or end),
// each player's funds and income, and whose view to show (fog as a player or team sees it, by
// the engine's own rules). Pure: no DOM. docs/replay-viewer.md#a-whole-game.
import { statesOf, shots } from './story.js';
import { key } from './logic.js';

export const GAME_FORMAT = 'libaw-game';

/** The turns in a document: a game storyboard ({format: 'libaw-game', turns}), a list of turn
 *  storyboards, or one turn's storyboard (a game of one turn). */
export function turnsOf(doc) {
  if (Array.isArray(doc)) return doc;
  if (doc?.format === GAME_FORMAT) return doc.turns ?? [];
  return doc ? [doc] : [];
}

/** A place in the game: turn index and k, the number of the turn's actions (shots) done. */
export class Game {
  constructor(turns) {
    this.turns = turns;
    this.shots = turns.map((sb) => shots(sb));
    // Global index of each turn's first place, so a scrubber can run over the whole game.
    this.offsets = [];
    let n = 0;
    for (const s of this.shots) { this.offsets.push(n); n += s.length + 1; }
    this.total = n;
    this._states = new Map();   // a few turns' states, most recent last
  }

  /** A game still being played: its turns as they are now (the last one may have grown, and new
   *  ones follow). Turns whose storyboard object changed are worked out again when visited. */
  update(turns) {
    const was = this.turns;
    this.turns = turns;
    this.shots = turns.map((sb, i) => (sb === was[i] ? this.shots[i] : shots(sb)));
    this.offsets = [];
    let n = 0;
    for (const s of this.shots) { this.offsets.push(n); n += s.length + 1; }
    this.total = n;
    for (const t of [...this._states.keys()]) if (turns[t] !== was[t]) this._states.delete(t);
  }

  /** How many actions turn t has (its places run 0..size). */
  size(t) { return this.shots[t].length; }

  clamp({ turn, k }) {
    const t = Math.min(Math.max(0, turn | 0), this.turns.length - 1);
    return { turn: t, k: Math.min(Math.max(0, k | 0), this.size(t)) };
  }

  /** The step index (into the turn's states) of place k: the board after its first k actions. */
  stepIndex(turn, k) { return k <= 0 ? 0 : this.shots[turn][k - 1].to; }

  /** Every state of turn t (story.statesOf), worked out from the turn's own start and kept for
   *  the last few turns visited. */
  states(t) {
    let s = this._states.get(t);
    if (s) { this._states.delete(t); this._states.set(t, s); return s; }
    s = statesOf(this.turns[t]);
    this._states.set(t, s);
    while (this._states.size > 6) this._states.delete(this._states.keys().next().value);
    return s;
  }

  /** The board at place p. */
  stateAt(p) { const { turn, k } = this.clamp(p); return this.states(turn)[this.stepIndex(turn, k)]; }

  index({ turn, k }) { return this.offsets[turn] + k; }
  at(i) {
    i = Math.min(Math.max(0, i | 0), this.total - 1);
    let t = this.offsets.length - 1;
    while (t > 0 && this.offsets[t] > i) t--;
    return { turn: t, k: i - this.offsets[t] };
  }

  // Moves: one action, a whole turn, the start or end.
  next(p) { return this.at(this.index(p) + 1); }
  prev(p) { return this.at(this.index(p) - 1); }
  nextTurn({ turn }) { return turn + 1 < this.turns.length ? { turn: turn + 1, k: 0 } : this.last(); }
  /** The turn's start; from there, the turn before's. */
  prevTurn({ turn, k }) { return k > 0 ? { turn, k: 0 } : { turn: Math.max(0, turn - 1), k: 0 }; }
  first() { return { turn: 0, k: 0 }; }
  last() { const t = this.turns.length - 1; return { turn: t, k: this.size(t) }; }

  /** The place for ?turn=N (1-based, as the header counts) &step=K (actions done). */
  fromQuery(turn, step) {
    return this.clamp({ turn: (Number(turn) || 1) - 1, k: Number(step) || 0 });
  }
}

/** Each player's funds and income at place k of turn sb ({id, name, team, co, funds, income,
 *  eliminated}). Funds are the record's at the turn's start, less what the player to move has
 *  built so far this turn (at the CO's price); income is what their properties pay at their
 *  next turn's start. data: {units, cos, tmap}. */
export function economy(sb, steps, state, { units, cos, tmap }) {
  const INCOME = new Set(['city', 'base', 'airport', 'port', 'hq']);
  const props = new Map();
  for (const [x, y, b] of state.buildings) {
    const kind = tmap[b.terrain]?.building ?? tmap[state.terrain[y * state.width + x]]?.building;
    if (b.owner != null && INCOME.has(kind)) props.set(b.owner, (props.get(b.owner) ?? 0) + 1);
  }
  const per = sb.start.funds_per_property ?? 1000, label = seatNames(sb.start, sb.names ?? {}, sb.countries ?? {});
  return sb.start.players.map((p) => {
    const d2d = cos?.[p.co]?.d2d ?? {};
    let funds = p.funds ?? 0;
    if (p.id === sb.player)
      for (const st of steps) if (st.type === 'build') funds -= (units[st.unit.kind]?.cost ?? 0) * (d2d.UnitPriceMultiplier ?? 1);
    const income = p.eliminated ? 0 : (props.get(p.id) ?? 0) * (per + (d2d.PropertyFundIncrease ?? 0));
    return { id: p.id, name: label[p.id], team: p.team, co: p.co, funds: Math.round(funds), income, eliminated: !!p.eliminated };
  });
}

/** Each seat's name: the player's, and where one player holds two seats (AWBW allows it), their
 *  CO and army too, so the two can be told apart. {id: label}. */
export function seatNames(start, names = {}, countries = {}) {
  const name = (p) => names[p.id] ?? `Player ${p.id}`;
  const twice = (p) => start.players.filter((o) => name(o) === name(p)).length > 1;
  return Object.fromEntries(start.players.map((p) => [p.id,
    twice(p) ? `${name(p)} (${[p.co, countries[p.id]?.toUpperCase()].filter(Boolean).join(', ')})` : name(p)]));
}

/** A team game: some team has more than one player. */
export function isTeamGame(start) {
  const n = new Map();
  for (const p of start.players) n.set(p.team, (n.get(p.team) ?? 0) + 1);
  return [...n.values()].some((c) => c > 1);
}

/** The views a reader can pick: All (everything, the spectator's), each team in a team game,
 *  each player. countries: by player id, to tell apart two seats with one name. {id, label, pid (whose sight; a team's is any member's, since allies share it)}.
 *  ids: 'all', 'team:A', the player's id. */
export function viewers(start, names = {}, countries = {}) {
  const out = [{ id: 'all', label: 'All', pid: null }];
  if (isTeamGame(start)) {
    const teams = [...new Set(start.players.map((p) => p.team))].sort();
    for (const t of teams) out.push({ id: `team:${t}`, label: `Team ${t}`, pid: start.players.find((p) => p.team === t).id, team: t });
  }
  const label = seatNames(start, names, countries);
  for (const p of start.players) out.push({ id: String(p.id), label: label[p.id], pid: p.id, team: p.team });
  return out;
}

/** The viewer a ?view= value names: an id from viewers(), 'team:A' or 'A' for a team, a player's
 *  id or name (any case). Unknown: All. */
export function pickViewer(list, v) {
  if (!v) return list[0];
  const s = String(v).toLowerCase();
  return list.find((o) => o.id.toLowerCase() === s) ?? list.find((o) => o.team && o.id === `team:${v}`)
    ?? list.find((o) => o.label.toLowerCase() === s) ?? list[0];
}

/** A view function for Replay (opts.view): state -> {state, visible}, as player pid (and their
 *  team) sees it, by libaw's engine (the wasm module's `view`, fog::player_view): units they
 *  can't see are gone (fog, dived Subs and hidden Stealths out of sight), an enemy Sonja's HP is
 *  "?", properties out of sight look as they last could; visible is the Set of "x,y" tiles they
 *  see, or null in a game without fog. fog: apply fog rules to a game without them. Each state
 *  is worked out once (states are kept by identity). */
export function engineView(engine, pid, { fog = false } = {}) {
  const seen = new WeakMap();
  return (state) => {
    let v = seen.get(state);
    if (v) return v;
    const r = JSON.parse(engine.view(JSON.stringify(state), pid, fog));
    if (r.error) throw new Error(r.error);
    v = { state: r.state, visible: r.vision ? visibleSet(r.vision, state.width) : null };
    seen.set(state, v);
    return v;
  };
}

/** Per-tile vision counts (row-major) as a Set of "x,y" keys of the tiles seen. */
export function visibleSet(counts, width) {
  const out = new Set();
  counts.forEach((c, i) => { if (c > 0) out.add(key(i % width, Math.floor(i / width))); });
  return out;
}

/** AWBW's army colours by country code, for the timeline's turn segments with AWBW art. */
export const COUNTRY_COLOURS = {
  os: '#f05a28', bm: '#3a6fe0', ge: '#3aa84a', yc: '#e8c020', bh: '#6a5a8a', rf: '#b02a2a', gs: '#7a8a8a',
  bd: '#9a6a3a', ab: '#f09040', js: '#a0c040', ci: '#3a90c0', pc: '#f080b0', tg: '#40c0b0', pl: '#9050d0',
  ar: '#80c020', wn: '#e0e0e0', aa: '#4090f0', ne: '#303040', sc: '#a0a0b0', uw: '#806040',
};
/** libaw's own team colours (style.css .p0 .. .p7), by turn-order place. */
export const TEAM_COLOURS = ['#e5603b', '#3c7ee8', '#3fae5a', '#e8b52e', '#8e5ad6', '#d6487f', '#2fb3b3', '#8a6a4f'];
