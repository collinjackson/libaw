// The practice campaign's words (practice.html): the Field Orders as the game escalates (Andy's
// briefing, the objectives with their rewards, each phase's NEW ORDERS), and Sturm's one line
// after Black Hole's turn, made here from the turn's storyboard steps (no network). The schedule
// itself (phases, objectives, rewards, unlocks) is libaw::practice's; the page reads it with
// practice_campaign.

export const DOORS = [[2, 3], [3, 3], [4, 3]];
/** The campaign's name, at the head of the Field Orders. */
export const OPERATION = 'Operation Hard Rain';
/** The bonus mission, unlocked by winning Operation Hard Rain: Sasha commands Black Hole. Her money is
 *  the threat (War Bonds); the Exchange in front of her vault is the way to cut her off. */
export const BONUS = 'takeover';
/** Each mission's words and boss: the Field Orders' title, the win lines, the briefing, the face on the
 *  boss's speech card (our own drawing, by `style`: bossFace; `badge` is the letter shown when a boss has none; never a game's portrait) and the
 *  CO whose theme plays on the boss's turn. `lost`: the boss loses control (local.js bossLosing: about
 *  to lose, the boss takes command in person and plays worse): the `line` on the card as that turn
 *  begins, the one `after` the next turn, and the `news` in the orders. `broke`: the boss's word
 *  when the player's guns break a sealed door open; `knock`: after a turn they only damaged one. */
export const MISSIONS = {
  'hard-rain': { title: OPERATION, par: 13, boss: { name: 'Sturm', badge: 'S', co: 'Sturm', style: 'sturm',
    broke: 'My door! That was reinforced steel, you vandal! G-guards! To the door!',
    knock: ['Knock all you like. Nobody is opening that door for you.', 'Stop scratching my doors! Do you know what that plating costs?'], lost: {
    line: 'Useless, all of you! I will command this battle MYSELF!',
    after: 'S-see? Everything is under control. Completely under control!',
    news: 'Intercepted: Sturm has thrown out his tacticians and taken command himself. His orders are getting sloppy. Press the attack.' } } },
  [BONUS]: { title: 'Operation Hostile Takeover', par: 14, boss: { name: 'Sasha', badge: '$', co: 'Sasha', style: 'sasha',
    broke: 'That door was a capital asset. You will be invoiced for it.',
    knock: ['Denting my vault? The repairs go on your account.', 'Forced entry is so expensive. For you.'], lost: {
    line: 'My analysts are fired. All of them. I\u2019ll manage this front personally.',
    after: 'A temporary correction, nothing more. Stop looking at my vault.',
    news: 'Intercepted: Sasha has fired her analysts and is running the front herself. Her orders are getting sloppy. Press the attack.' } } },
};
/** Each boss's face on the speech card, by `boss.style`: our own drawings (flat shapes, CC0 like the
 *  rest of libaw's art), not any game's character: a masked commander in a peaked cap, an
 *  executive in glasses. A boss without one gets its letter badge. */
const FACES = {
  sturm: `<rect width="56" height="56" fill="#3a2a55"/>
<path d="M5 56c0-9 9-13 23-13s23 4 23 13z" fill="#191226"/>
<path d="M18 40h20v6l-10 7-10-7z" fill="#7a5aa8"/>
<path d="M15 21h26v11c0 8-6 13-13 13s-13-5-13-13z" fill="#d6cee3"/>
<path d="M28 21h13v11c0 8-6 13-13 13z" fill="#aba0c0"/>
<path d="M17.5 26.5l8.5 3.2v3l-8.5-2.2zM38.5 26.5L30 29.7v3l8.5-2.2z" fill="#ff5a4a"/>
<path d="M24 37.5v4.5M28 37.5v5.5M32 37.5v4.5" stroke="#3a2a55" stroke-width="1.8" stroke-linecap="round"/>
<path d="M11 20c0-9 7-14 17-14s17 5 17 14z" fill="#191226"/>
<path d="M11 17.5h34v3.5H11z" fill="#7a5aa8"/>
<path d="M8 21h40l-3.5 4.5h-33z" fill="#0d0915"/>
<path d="M28 8.5l3.2 3.5-3.2 3.5-3.2-3.5z" fill="#c9a8ff"/>`,
  sasha: `<rect width="56" height="56" fill="#4a3a12"/>
<circle cx="28" cy="8" r="5.5" fill="#221c2c"/>
<path d="M14 34V24c0-9 6-14 14-14s14 5 14 14v10z" fill="#221c2c"/>
<path d="M5 56c1-8 9-11 23-11s22 3 23 11z" fill="#17141d"/>
<path d="M21 45l7 9 7-9z" fill="#fff3cf"/>
<path d="M28 47.5l-2.2 2.5 2.2 6 2.2-6z" fill="#d4a72c"/>
<path d="M24 36h8v9l-4 3-4-3z" fill="#c9966c"/>
<path d="M18 23c0-6 4-9 10-9s10 3 10 9v5c0 7-5 11-10 11s-10-4-10-11z" fill="#e6b88c"/>
<path d="M17 25c0-8 4-12 11-12s11 4 11 11c-6 0-11-2-14-6-1 4-4 6-8 7z" fill="#221c2c"/>
<path d="M21 27.2h3.5M31.5 27.2H35" stroke="#221c2c" stroke-width="1.6" stroke-linecap="round"/>
<path d="M19 24.5h7.5v5.5H19zM29.5 24.5H37v5.5h-7.5zM26.5 26.5h3" fill="none" stroke="#f0c75e" stroke-width="1.1" stroke-linejoin="round"/>
<path d="M24.5 34.3h3.3l3.2-1.6" fill="none" stroke="#8a3b2e" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="40" cy="51" r="2" fill="#f0c75e"/>`,
};
/** The boss's face as inline SVG markup (decorative: the card names the boss), or '' when there is none. */
export const bossFace = (boss) => (FACES[boss?.style] ? `<svg viewBox="0 0 56 56" width="56" height="56" aria-hidden="true" focusable="false">${FACES[boss.style]}</svg>` : '');
/** The mission's entry for a mission id (Operation Hard Rain's for anything unknown). */
export const missionOf = (id) => MISSIONS[id] ?? MISSIONS['hard-rain'];

/** "The boss loses control": in a campaign whose boss a hosted bot plays (local.js), once the boss is clearly
 *  about to lose, the in-page greedy bot plays the boss for the rest of the game (the page gives the
 *  boss a line for it). The rule is fixed and reads only the position at the start of the boss's
 *  turn (no luck, no clock), so the same game always switches at the same point. The boss's doors
 *  must be open (they can be captured: the mission's last stretch), and either
 *    1. a door falls next turn: a unit of the player's stands on one of the boss's doors with the
 *       capture begun, and its displayed HP covers what is left of the capture; or
 *    2. it is past day LOST_DAY and the player's army is worth at least LOST_RATIO times the boss's
 *       (unit cost by displayed HP, every unit on the map or carried; the player has an army).
 *  Returns 'door', 'army' or null. `doors`: [[x, y]], the doors that can be captured now (opened by
 *  the boss, or broken open by the player: openDoors); `doorsOpen`: any can (default: `doors` has one). */
export const LOST_DAY = 8, LOST_RATIO = 3;
/** Unit costs by the engine's unit kind, for army value (data/units.json's, names without punctuation; a test keeps them equal). */
export const UNIT_COST = { Infantry: 1000, Mech: 3000, MdTank: 16000, Tank: 7000, Recon: 4000, APC: 5000, Artillery: 6000, Rocket: 15000, AntiAir: 8000, Missile: 12000, Fighter: 20000, Bomber: 22000, BCopter: 9000, TCopter: 5000, Battleship: 28000, Cruiser: 18000, Lander: 12000, Sub: 20000, BlackBoat: 7500, Carrier: 30000, Stealth: 24000, Neotank: 22000, Piperunner: 20000, BlackBomb: 25000, MegaTank: 28000 };
const shownHp = (u) => Math.ceil((u.hp?.hi ?? 100) / 10);
export function armyValue(state, pid) {
  let v = 0;
  for (const u of Object.values(state.units ?? {})) if (u.owner === pid) v += (UNIT_COST[u.kind] ?? 0) * shownHp(u) / 10;
  return v;
}
export function bossLosing(state, { me, boss, doors = [], doorsOpen = doors.length > 0 }) {
  if (!doorsOpen) return null;
  for (const [x, y] of doors) {
    const b = state.buildings.find(([bx, by]) => bx === x && by === y)?.[2];
    const u = Object.values(state.units).find((v) => v.x === x && v.y === y && v.carried_by == null);
    if (b && b.owner === boss && b.capture < 20 && u?.owner === me && shownHp(u) >= b.capture) return 'door';
  }
  const mine = armyValue(state, me);
  if (state.day > LOST_DAY && mine > 0 && mine >= LOST_RATIO * armyValue(state, boss)) return 'army';
  return null;
}

/** Each megabase door as the board draws it, from a state and the campaign's info (practice_campaign;
 *  the doors' hit points are in the state itself, so this follows every action at once):
 *  [{x, y, state: 'sealed' | 'open' | 'broken', hp, max, capture}]. 'open': the phase opened the
 *  doors (the boss did); 'broken': the player's units broke this one open. Both can be captured. */
export function doorStates(state, info) {
  const camp = state?.campaign, doors = info?.doors ?? [];
  if (!camp || !doors.length) return [];
  const phaseOpen = !!info.phases?.[camp.phase]?.doors_open, max = info.door_hp ?? 0;
  return doors.map(([x, y], i) => {
    const hp = camp.door_hp?.[i] ?? null;
    const b = (state.buildings ?? []).find(([bx, by]) => bx === x && by === y)?.[2];
    return { x, y, state: hp === 0 ? 'broken' : phaseOpen ? 'open' : 'sealed', hp: hp ?? max, max, capture: b?.capture ?? 20 };
  });
}
/** The doors that can be captured now, as [[x, y]]. */
export const openDoors = (state, info) => doorStates(state, info).filter((d) => d.state !== 'sealed').map((d) => [d.x, d.y]);
/** A mission's roof gun: the boss's indirect unit standing on the megabase's wall (it can't move),
 *  and the squares it reaches from there (in the area in play, the megabase's walls left out):
 *  {unit, tiles: [[x, y]]}, or null when there is none. `ranges`: {kind: [min, max]}. */
export function roofGun(state, info, ranges = { Artillery: [2, 3], Rocket: [3, 5] }) {
  const m = info?.megabase;
  if (!state || !m) return null;
  const on = (x, y) => x >= m.x && y >= m.y && x < m.x + m.w && y < m.y + m.h;
  const door = (x, y) => (info.doors ?? []).some(([dx, dy]) => dx === x && dy === y);
  const unit = Object.values(state.units ?? {}).find((u) => u.carried_by == null && u.owner !== 1 && ranges[u.kind] && on(u.x, u.y) && !door(u.x, u.y));
  if (!unit) return null;
  const [lo, hi] = ranges[unit.kind], reg = state.campaign?.region ?? [0, 0, state.width, state.height], tiles = [];
  for (let y = unit.y - hi; y <= unit.y + hi; y++) for (let x = unit.x - hi; x <= unit.x + hi; x++) {
    const d = Math.abs(x - unit.x) + Math.abs(y - unit.y);
    if (d < lo || d > hi || x < reg[0] || y < reg[1] || x >= reg[0] + reg[2] || y >= reg[1] + reg[3]) continue;
    if (on(x, y) && !door(x, y)) continue;
    tiles.push([x, y]);
  }
  return { unit, tiles };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** The NEW ORDERS line for units just unlocked ([names]): "Tanks and Artillery are now available
 *  at your bases." (ports and airports for ships and aircraft). */
const NAVAL = new Set(['Lander', 'Cruiser', 'Sub', 'Battleship', 'Carrier', 'BlackBoat']);
const AIR = new Set(['Fighter', 'Bomber', 'BCopter', 'TCopter', 'Stealth', 'BlackBomb']);
const PLURAL = { Artillery: 'Artillery', AntiAir: 'Anti-Air', MdTank: 'Md. Tanks', BCopter: 'B-Copters', TCopter: 'T-Copters', APC: 'APCs', Neotank: 'Neotanks', BlackBoat: 'Black Boats', BlackBomb: 'Black Bombs' };
const and = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
export function unlockNews(kinds) {
  const at = (k) => (NAVAL.has(k) ? 'ports' : AIR.has(k) ? 'airports' : 'bases');
  const groups = {};
  for (const k of kinds) (groups[at(k)] ??= []).push(PLURAL[k] ?? `${k}s`);
  return Object.entries(groups).map(([where, ns]) => `${and(ns)} ${ns.length > 1 || /s$/.test(ns[0]) ? 'are' : 'is'} now available at your ${where}.`).join(' ');
}

const G = (n) => `${Number(n).toLocaleString('en-US')} G`;

/** The Field Orders (HTML) for the campaign as `info` (practice_campaign) has it, on `day`. Short
 *  by design: the operation and day, new orders on the day they come, the open objectives (at most
 *  MAX_SHOWN, the rest behind "more"), objectives done today (checked, with their reward; they go
 *  the next day, counted in "N completed"), and the briefing (open on day 1, else folded).
 *  `news`: [{phase, day} | {text, day, key}]; `fresh`: news keys new this turn (their stamp); `wired`:
 *  {id: true} paid this session; `doneDay`: {id: day completed}; `brief`: the briefing is open (null: on day 1 only);
 *  `notes`: [{day, text}] kept to read later. */
export const MAX_SHOWN = 4;
export function ordersHTML(info, { news = [], fresh = new Set(), wired = {}, day = 1, doneDay = {}, brief = null, notes = [] } = {}) {
  const mission = missionOf(info.mission);
  const shown = info.objectives.filter((o) => o.shown && o.text !== 'Capture a megabase door');
  const reward = (o) => (o.reward ? ` <span class="rw">+${G(o.reward)}</span>` : '');
  const line = (o) => `<li><span class="box" aria-hidden="true">\u2610</span> ${esc(o.text)}${reward(o)}${o.equipment ? ' <span class="eq">+ new equipment</span>' : ''}</li>`;
  // Newest first: the objectives the latest orders brought stay in view.
  const open = shown.filter((o) => !o.done).map((o, i) => [o, i]).sort((a, b) => (b[0].phase ?? 0) - (a[0].phase ?? 0) || a[1] - b[1]).map(([o]) => o);
  const today = shown.filter((o) => o.done && wired[o.id] && (doneDay[o.id] ?? day) === day);
  const past = shown.filter((o) => o.done && !today.includes(o));
  const bonus = info.mission === BONUS;
  // A door that can be captured (the boss opened them, or one was broken open) makes it the order.
  const canTake = info.doors_open || (info.door_states ?? []).some((d) => d.state !== 'sealed');
  const final = canTake
    ? `<li class="final"><span class="box" aria-hidden="true">\u2610</span> <b>Win: take ${info.doors_open ? 'a' : 'the broken'} ${bonus ? 'vault' : 'megabase'} door</b> or rout Black Hole</li>`
    : `<li class="final"><span class="box" aria-hidden="true">\u2610</span> Win: take a ${bonus ? 'vault' : 'megabase'} door (sealed: break one open, or wait until ${bonus ? 'the Exchange falls' : 'Sturm comes'}) or rout Black Hole</li>`;
  const head = open.slice(0, MAX_SHOWN - 1), rest = open.slice(MAX_SHOWN - 1);
  const more = rest.length ? `<li class="more"><details><summary>${rest.length} more</summary><ul class="objectives">${rest.map(line).join('')}</ul></details></li>` : '';
  const done = today.map((o) => `<li class="done"><span class="box" aria-hidden="true">\u2611</span> ${esc(o.text)}${o.reward ? ` <b>+${G(o.reward)} \u2713</b>` : ' \u2713'}</li>`).join('');
  const pastLine = past.length ? `<details class="past"><summary>${past.length} completed</summary><ul class="objectives">${past.map((o) => `<li class="done"><span class="box" aria-hidden="true">\u2611</span> ${esc(o.text)}</li>`).join('')}</ul></details>` : '';
  const orders = news.filter((n) => n.day === day).map(({ phase, text, key }) => {
    const body = text ?? info.phases[phase]?.news;
    return body ? `<p class="new${fresh.has(key ?? phase) ? ' fresh' : ''}"><span class="newstamp">New orders</span> ${esc(body)}</p>` : '';
  }).join('');
  return `<p class="op">${esc(mission.title)} &middot; Day ${day}</p>
${orders}<ul class="objectives">${done}${head.map(line).join('')}${more}${final}</ul>
${pastLine}<details class="brief"${(brief ?? day <= 1) ? ' open' : ''}><summary>Briefing</summary>
${bonus ? `<p>Sasha has turned Black Hole's vault into a bank, and her War Bonds will out-fund you if you wait. The Exchange, the city in front of her vault, keeps her books: take it before her money takes the front.</p>
<ol class="how">
<li>Tap a unit, then a blue square to move (or the unit again to stay). Click a red enemy to attack it (touch: tap twice).</li>
<li>Capture cities for income. Objectives unlock units and pay funds.</li>
<li>Her vault doors stay sealed until the Exchange falls, unless your guns break one open (Hit door). Units parked on them block her reinforcements, but the Artillery on the vault's roof shells what stands 2 or 3 squares from it (the red outline).</li>
</ol>` : `<p>Black Hole has a megabase to the north. Its outposts are idle for now: learn the ropes.</p>
<ol class="how">
<li>Tap a unit, then a blue square to move (or the unit again to stay). Click a red enemy to attack it (touch: tap twice).</li>
<li>Pick an order: Fire, Capture, Launch, Wait. Hold a unit to see its range.</li>
<li>Tap a base to build. Objectives unlock units and pay funds.</li>
<li>An Infantry on a silo can Launch: 3 damage to all within two squares.</li>
<li>The Artillery on the megabase's roof shells what stands 2 or 3 squares from it (the red outline). Your own Artillery can hit it back.</li>
</ol>`}</details>${notesHTML(notes)}`;
}
/** Notes kept for later ([{day, text}], e.g. the opponent's bot failed and the greedy bot played a
 *  turn): folded at the foot of the orders, newest first. */
function notesHTML(notes) {
  if (!notes.length) return '';
  const items = [...notes].reverse().map((n) => `<li>${n.day != null ? `Day ${esc(n.day)}: ` : ''}${esc(n.text)}</li>`).join('');
  return `\n<details class="past notes"><summary>${notes.length === 1 ? '1 note' : `${notes.length} notes`}</summary><ul class="objectives">${items}</ul></details>`;
}

// ---- Sturm's word after his turn ----
// A turn's steps (storyboard steps: fire, build, launch, move, capture...) with each unit's kind,
// owner and HP before it (from the turn's start), as {kind, pct, killed} for each fire.
function fires(start, steps) {
  const units = start?.units ?? {}, hp = {};
  for (const [id, u] of Object.entries(units)) hp[id] = u.hp?.hi ?? 100;
  const out = [];
  for (const st of steps ?? []) {
    if (st.type !== 'fire' || !st.attacker || !st.defender) continue;
    const a = units[st.attacker.unit_id], d = units[st.defender.unit_id];
    const before = hp[st.defender.unit_id] ?? 100, after = st.defender.hp?.hi ?? (st.defender.display_hp ?? 0) * 10;
    hp[st.defender.unit_id] = after;
    if (st.attacker.hp?.hi != null) hp[st.attacker.unit_id] = st.attacker.hp.hi;
    out.push({ by: a?.owner, kind: d?.kind ?? 'unit', akind: a?.kind ?? 'unit', pct: Math.max(0, before - after),
      killed: (st.defender.display_hp ?? 1) <= 0, lost: (st.attacker.display_hp ?? 1) <= 0, owner: d?.owner });
  }
  return out;
}
const pick = (day, xs) => xs[Math.abs(day | 0) % xs.length];
const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

/** Sturm's line after Black Hole's turn, or null. `bh`: his turn ({start, steps, end, day});
 *  `mine`: Orange Star's turn before it (or null); `me`, `him`: their ids; `phase`: the
 *  campaign's phase during his turn (0: his outposts idle); `sturm`: Sturm in command; `doors`:
 *  the megabase's doors ([[x, y]], practice_campaign's); `sealed`: every door is still sealed (a
 *  turn the player spent hitting one gets a word about it). */
const knocked = (mine) => (mine?.steps ?? []).some((st) => st.type === 'other' && st.action === 'AttackSeam');
export function taunt({ phase = 4, sturm = phase >= 4, doors = DOORS, bh, mine = null, me, him, mission = 'hard-rain', sealed = true }) {
  if (mission === BONUS) return sashaTaunt({ phase, bh, mine, me, him, sealed });
  const day = bh?.day ?? 1;
  // Idle: one bored line, the first time.
  if (phase === 0) return day === 1 ? 'Shooting at statues? Wake me when it’s a real fight.' : null;
  const his = fires(bh.start, bh.steps).filter((f) => f.by === him);
  const ours = mine ? fires(mine.start, mine.steps) : [];
  const kills = his.filter((f) => f.killed && f.owner === me);
  if (kills.length > 1) return pick(day, [`${kills.length} of your units, gone. Do they teach you anything at Orange Star?`, 'Two down in one turn. I’m almost bored.']);
  if (kills.length) return pick(day, [`Your ${kills[0].kind} folded like paper. Pathetic.`, `Scrap one ${kills[0].kind}. Do send more.`]);
  if (sealed && knocked(mine)) return pick(day, MISSIONS['hard-rain'].boss.knock);
  // Close to a door: nervous.
  const near = Object.values(bh.end?.units ?? {}).find((u) => u.owner === me && u.carried_by == null && doors.some((d) => dist([u.x, u.y], d) <= 1));
  if (near) return pick(day, [`W-what is that ${near.kind} doing by my door? Back off! …Please.`, 'Nobody touches my megabase. Nobody! Er… stay back.']);
  const hit = his.filter((f) => f.owner === me && f.pct > 0).sort((a, b) => b.pct - a.pct)[0];
  if (hit) return pick(day, [`${hit.pct}% off your ${hit.kind}. Is that armor or cardboard?`, `Your ${hit.kind} folded like paper. ${hit.pct}%. Pathetic.`]);
  const built = (bh.steps ?? []).filter((s) => s.type === 'build').map((s) => s.unit?.kind ?? 'unit');
  if (built.length > 1) return `${built.length} more ${built[0] === built[1] ? built[0] : 'units'} off my line. Can you count that high?`;
  if (built.length) return `Another ${built[0]} rolls out of my megabase. Can you count?`;
  // He didn't do much: answer what we did to him.
  const lostOurs = ours.filter((f) => f.by === me && f.lost);
  if (lostOurs.length) return `Ha! Your ${lostOurs[0].akind} charged straight into my guns.`;
  if ((mine?.steps ?? []).some((s) => s.type === 'launch')) return 'You call that a silo? I barely felt it.';
  const ouch = ours.filter((f) => f.by === me && f.pct > 0).sort((a, b) => b.pct - a.pct)[0];
  if (ouch) return ouch.killed ? `Lucky shot. I have plenty more where that ${ouch.kind} came from.` : `${ouch.pct}%? That tickled.`;
  return sturm ? pick(day, ['The megabase is patient. Are you?', 'Bow now and I’ll go easy. I won’t, but bow anyway.'])
    : pick(day, ['Is that all, Orange Star?', 'I’ve seen scarier rain clouds.']);
}

/** Sasha's word after Black Hole's turn (the bonus mission), or null. Her drafts: dividends from the player's
 *  shells, margins over tanks, buying the front, a write-down for a lost property. The rest is made from the
 *  turn's steps, as Sturm's are. */
function sashaTaunt({ phase, bh, mine, me, him, sealed = true }) {
  const day = bh?.day ?? 1;
  const ours = mine ? fires(mine.start, mine.steps) : [];
  if (sealed && knocked(mine)) return pick(day, MISSIONS[BONUS].boss.knock);
  // A property of hers fell this turn.
  if ((mine?.steps ?? []).some((st) => st.type === 'capture' && st.done)) return 'A minor write-down. I\u2019ll acquire it back at a discount.';
  const his = fires(bh.start, bh.steps).filter((f) => f.by === him);
  const kills = his.filter((f) => f.killed && f.owner === me);
  if (kills.length) return pick(day, ['You count tanks. I count margins.', `One ${kills[0].kind} fewer on your books. Write it off.`]);
  const ouch = ours.filter((f) => f.by === me && f.pct > 0).sort((a, b) => b.pct - a.pct)[0];
  if (ouch) return pick(day, ['Every shell you fire at me pays my dividends. Please, keep shooting.', 'A loss on one unit is a rounding error. Do keep going.']);
  const built = (bh.steps ?? []).filter((st) => st.type === 'build').map((st) => st.unit?.kind ?? 'unit');
  if (built.length > 1) return `${built.length} more units on credit. The line of credit is long.`;
  if (built.length) return pick(day, ['I could buy this whole front. I\u2019d rather watch you go bankrupt defending it.', `Another ${built[0]}, paid in full.`]);
  return phase >= 2 ? pick(day, ['Interest compounds. So does my army.', 'Your funds are a rounding error to mine.']) : null;
}

// ---- The end of the campaign: days are the score ----
/** Par: the scripted playtests' win day (practice.rs the_campaign_can_be_won: days 12-13). */
export const PAR = 13;   // Operation Hard Rain's; MISSIONS has each mission's
/** The end card's title and line. Days are what count (never time on the clock); `best`: the
 *  fewest days of an earlier win in this browser, or null; `mission`: which mission it was. */
export function overText({ won, day, best = null, mission = 'hard-rain' }) {
  const m = missionOf(mission), bonus = mission === BONUS;
  if (!won) return bonus ? { title: 'Sasha held out', body: `You reached day ${day}. Sasha: "Your account is overdrawn, Commander."` }
    : { title: 'Sturm held out', body: `You reached day ${day}. Sturm: "Back to the academy with you."` };
  const record = best == null || day < best;
  const note = best == null ? '' : record ? ` A new best (it was day ${best}).` : ` Your best: day ${best}.`;
  return { title: `Victory on day ${day} · par ${m.par}`, body: `${bonus ? 'The vault is ours.' : 'The megabase is ours.'}${note}` };
}
