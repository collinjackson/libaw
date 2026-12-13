// The practice campaign's words (practice.html): the Field Orders as the game escalates (Andy's
// briefing, the objectives with their rewards, each phase's NEW ORDERS), and Sturm's one line
// after Black Hole's turn, made here from the turn's storyboard steps (no network). The schedule
// itself (phases, objectives, rewards, unlocks) is libaw::practice's; the page reads it with
// practice_campaign.

export const DOORS = [[2, 3], [3, 3], [4, 3]];
/** The campaign's name, at the head of the Field Orders. */
export const OPERATION = 'Operation Hard Rain';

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

/** The Field Orders (HTML) for the campaign as `info` (practice_campaign) has it. `news`: [{phase,
 *  day}] as they came; `fresh`: the phases whose orders are new this turn; `wired`: {id: true} for
 *  objectives paid this turn. */
export function ordersHTML(info, { news = [], fresh = new Set(), wired = {} } = {}) {
  const rows = info.objectives.filter((o) => o.shown && o.text !== 'Capture a megabase door').map((o) =>
    `<li class="${o.done ? 'done' : ''}"><span class="box" aria-hidden="true">${o.done ? '\u2611' : '\u2610'}</span> ${esc(o.text)}${o.reward ? ` &mdash; <b>+${G(o.reward)}</b>` : ''}${o.equipment ? ' <b>+ new equipment</b>' : ''}${wired[o.id] ? ` <span class="wired">HQ has wired ${G(o.reward)}.</span>` : ''}</li>`).join('');
  const door = info.objectives.find((o) => o.text === 'Capture a megabase door');
  const final = info.doors_open
    ? `<li><span class="box" aria-hidden="true">\u2610</span> <b>${esc(door?.text ?? 'Capture a megabase door')}</b> (or rout Black Hole) to win</li>`
    : `<li class="final"><span class="box" aria-hidden="true">\u2610</span> Final: capture a megabase door (sealed until Sturm arrives), or rout Black Hole once its megabase is building</li>`;
  const orders = news.map(({ phase, day, text, key }) => {
    const body = text ?? info.phases[phase]?.news;
    return body ? `<p class="new${fresh.has(key ?? phase) ? ' fresh' : ''}"><span class="newstamp">New orders &middot; day ${day}</span> ${esc(body)}</p>` : '';
  }).join('');
  return `<p class="op">${esc(OPERATION)}</p>
<p class="hd">ORANGE STAR HQ &middot; TO: THE COMMANDER &middot; FROM: ANDY</p>
<p><b>SITUATION.</b> Black Hole has raised a megabase to the north. Its outposts on the road are idle for now: use the quiet to learn the ropes. More orders will follow.</p>
<ol class="how">
<li>Tap a unit: blue squares are where it can go, red targets the enemies it can hit from there. Tap a square to move (or the unit itself to stay), or click an enemy to attack it (touch: tap it to see the damage, tap again to fire).</li>
<li>Pick an order: Fire, Capture, Launch, Wait. After Fire or Launch, point at a target to see the damage or blast and click it (touch: tap it, then tap again). Hold any unit to see its range.</li>
<li>Tap a base to build. Objectives unlock more units and wire you funds.</li>
</ol>
<p><b>OBJECTIVES.</b></p>
<ul class="objectives">${rows}${final}</ul>
${orders}
<p class="sig">Put an infantry on a silo and Launch: 3 damage to everything within two squares. &mdash; Andy</p>`;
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
 *  the megabase's doors ([[x, y]], practice_campaign's). */
export function taunt({ phase = 4, sturm = phase >= 4, doors = DOORS, bh, mine = null, me, him }) {
  const day = bh?.day ?? 1;
  // Idle: one bored line, the first time.
  if (phase === 0) return day === 1 ? 'Shooting at statues? Wake me when it’s a real fight.' : null;
  const his = fires(bh.start, bh.steps).filter((f) => f.by === him);
  const ours = mine ? fires(mine.start, mine.steps) : [];
  const kills = his.filter((f) => f.killed && f.owner === me);
  if (kills.length > 1) return pick(day, [`${kills.length} of your units, gone. Do they teach you anything at Orange Star?`, 'Two down in one turn. I’m almost bored.']);
  if (kills.length) return pick(day, [`Your ${kills[0].kind} folded like paper. Pathetic.`, `Scrap one ${kills[0].kind}. Do send more.`]);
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
