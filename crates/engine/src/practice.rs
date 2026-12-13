//! A practice sandbox: an original small map where the first player has factories, funds and a
//! few units, and the second player's units stand within reach as targets. The second player
//! never moves (its turn is just `EndTurn`), so every turn is the first player's. Nothing here
//! changes a rule: the game is played by `sim::step` like any other. `keep_going` only restocks
//! the position between actions (targets back, funds topped up), the way a host restocks a
//! shooting gallery, so a practice game never ends.

use crate::data::{Co, Power, UnitType};
use crate::prelude::*;
use crate::state::{Building, Hp, Player, PlayerId, State, Unit, UnitId, WeatherSetting};
use alloc::collections::BTreeMap;

/// The player who practices (Orange Star) and the other side (Black Hole, in a page's colors).
pub const PLAYER: PlayerId = 1;
pub const TARGETS: PlayerId = 2;

/// The map, ours (CC0, like libaw's art), after the layout of a short AWBW-style clip Collin
/// shared: Black Hole's megabase at the top behind woods, Orange Star's HQ between two bases at the
/// bottom with a loaded missile silo at each side, open ground between. Legend:
///   .  plain   f  wood   m  mountain   r  road (joined automatically)
///   M  megabase wall (impassable)   K  megabase door (Black Hole's: each builds ground units and
///      copters; capturing any one defeats Black Hole)   b  Black Hole base
///   H  HQ   B  base   (Orange Star's)   S  missile silo, loaded
const MAP: [&str; 11] = [
    "..MMM...",
    "ffMMMff.",
    "ffMMMff.",
    "ffKKKffb",
    "fffffffm",
    "rrf.frrf",
    "rm...mrr",
    "........",
    "........",
    "SrrrrrS.",
    "rrBHBrrr",
];

/// The megabase: its tiles' top-left corner and size (a page draws one picture over them), and its
/// three doors along the bottom edge (each a production point; taking any one takes the megabase).
pub const MEGABASE: (u16, u16, u16, u16) = (2, 0, 3, 4);
pub const MEGABASE_DOORS: [(u16, u16); 3] = [(2, 3), (3, 3), (4, 3)];

/// Units on the board at the start: (owner, kind, x, y).
const UNITS: [(PlayerId, UnitType, u16, u16); 5] = [
    // Orange Star: two Infantry on the road over the bases, two squares from a silo each.
    (PLAYER, UnitType::Infantry, 2, 9),
    (PLAYER, UnitType::Infantry, 4, 9),
    // Black Hole's outposts on the road in front of the woods: bunched, for a silo's blast.
    (TARGETS, UnitType::Infantry, 1, 5),
    (TARGETS, UnitType::Mech, 3, 5),
    (TARGETS, UnitType::Infantry, 5, 5),
];

/// What the megabase builds at the start of Black Hole's first turn (free, as in the clip: two
/// tanks and a copter), one at each door (the nearest free square when a door is taken). Built
/// units wait a turn, as on AWBW: they move from Black Hole's second turn.
const MEGABASE_BUILDS: [(UnitType, u16, u16); 3] = [
    (UnitType::Tank, 2, 3),
    (UnitType::BCopter, 3, 3),
    (UnitType::Tank, 4, 3),
];

/// Starting funds. Orange Star: enough for two units on day 1 (a Tank and an Artillery, say), then
/// 3,000 a day from the HQ and two bases. Black Hole: none, 4,000 a day (three doors and a base), plus
/// the megabase's three free units on its first turn.
pub const FUNDS: i64 = 15_000;
pub const TARGET_FUNDS: i64 = 0;

fn terrain_of(ch: char) -> Option<(u16, Option<PlayerId>)> {
    Some(match ch {
        '.' => (1, None),
        'm' => (2, None),
        'f' => (3, None),
        '~' => (28, None),
        's' => (29, None),
        'n' => (34, None),
        'C' => (38, Some(PLAYER)),
        'B' => (39, Some(PLAYER)),
        'A' => (40, Some(PLAYER)),
        'P' => (41, Some(PLAYER)),
        'H' => (42, Some(PLAYER)),
        'c' => (43, Some(TARGETS)),
        'a' => (36, None),
        'q' => (37, None),
        'M' => (1201, None),
        'K' => (1200, Some(TARGETS)),
        'b' => (92, Some(TARGETS)),
        'y' => (91, Some(TARGETS)),
        'S' => (111, None),
        '|' => (101, None),
        'J' => (106, None),
        '=' => (114, None),
        _ => return None,
    })
}

/// The road tile joining a road square to its road neighbours (AWBW's road ids).
fn road_id(rows: &[Vec<char>], x: usize, y: usize) -> u16 {
    let road = |dx: i32, dy: i32| {
        let (nx, ny) = (x as i32 + dx, y as i32 + dy);
        ny >= 0 && (ny as usize) < rows.len() && nx >= 0 && (nx as usize) < rows[0].len() && rows[ny as usize][nx as usize] == 'r'
    };
    let (e, n, s, w) = (road(1, 0), road(0, -1), road(0, 1), road(-1, 0));
    match (e, n, s, w) {
        (true, true, true, true) => 17,
        (true, false, true, false) => 18,
        (false, false, true, true) => 19,
        (false, true, false, true) => 20,
        (true, true, false, false) => 21,
        (true, false, true, true) => 22,
        (false, true, true, true) => 23,
        (true, true, false, true) => 24,
        (true, true, true, false) => 25,
        (_, true, _, _) | (_, _, true, _) if !e && !w => 16,
        _ => 15,
    }
}

fn unit(id: UnitId, owner: PlayerId, kind: UnitType, x: u16, y: u16) -> Unit {
    let info = kind.info();
    Unit { id, owner, kind, x, y, hp: Hp::exact(100), fuel: info.fuel as i32, ammo: info.ammo as i32, moved: false,
        stunned: false, carried_by: None, cargo: vec![], dived: false }
}

fn player(id: PlayerId, order: u32, co: &str, funds: i64) -> Player {
    let (cop, scop) = crate::co::power_base(co).unwrap_or((0, 0));
    let co = if cop == 0 { Co::NoCO } else { Co::from_name(co).unwrap_or(Co::NoCO) };
    Player { id, team: id.to_string(), co, funds, eliminated: false, order, power: Power::None, meter: 0,
        cop_cost: cop, scop_cost: scop, power_attack: 0 }
}

/// The sandbox at day 1, the player to move. `co` and `target_co` are CO names ("No CO", or an
/// unknown name, plays without one). CO powers are off.
pub fn sandbox(co: &str, target_co: &str) -> State {
    let rows: Vec<Vec<char>> = MAP.iter().map(|r| r.chars().collect()).collect();
    on_map(&rows, (0, 0), co, target_co)
}

/// A state on `rows` (the legend above) with the practice map's units, moved by `origin` (where
/// the practice map's top-left corner lies in `rows`).
fn on_map(rows: &[Vec<char>], origin: (u16, u16), co: &str, target_co: &str) -> State {
    let units: Vec<(PlayerId, UnitType, u16, u16)> = UNITS.iter().map(|&(o, k, x, y)| (o, k, x + origin.0, y + origin.1)).collect();
    on_rows(rows, &units, vec![player(PLAYER, 1, co, FUNDS), player(TARGETS, 2, target_co, TARGET_FUNDS)])
}

/// A state on `rows` (the legend above) with `units` (owner, kind, x, y; ids from 1 in order).
fn on_rows(rows: &[Vec<char>], units: &[(PlayerId, UnitType, u16, u16)], players: Vec<Player>) -> State {
    let (w, h) = (rows[0].len(), rows.len());
    let mut terrain = vec![1u16; w * h];
    let mut buildings = BTreeMap::new();
    for (y, row) in rows.iter().enumerate() {
        for (x, &ch) in row.iter().enumerate() {
            let tid = if ch == 'r' {
                road_id(rows, x, y)
            } else {
                let (tid, owner) = terrain_of(ch).unwrap_or_else(|| panic!("practice map: unknown {ch:?}"));
                if crate::data::tables().tile(tid).building.is_some() {
                    // A pipe seam's capture field is its HP (99, as on AWBW).
                    let seam = crate::data::tables().tile(tid).building == Some(crate::data::BuildingKind::PipeSeam);
                    buildings.insert((x as u16, y as u16), Building { terrain: tid, owner, capture: if seam { 99 } else { 20 } });
                }
                tid
            };
            terrain[y * w + x] = tid;
        }
    }
    let units = units.iter().enumerate()
        .map(|(i, &(owner, kind, x, y))| (i as UnitId + 1, unit(i as UnitId + 1, owner, kind, x, y)))
        .collect();
    State {
        width: w as u16,
        height: h as u16,
        terrain,
        buildings,
        units,
        players,
        current: PLAYER,
        day: 1,
        funds_per_property: 1000,
        weather: 'C',
        weather_setting: WeatherSetting::Clear,
        weather_seed: 0,
        move_override: BTreeMap::new(),
        // No CO powers: a first lesson in units and damage (Plan this turn keeps a game's powers).
        powers: false,
        // A map with pipe seams lets units attack them.
        seams: rows.iter().flatten().any(|&c| c == '='),
        dives: false,
        deletes: false,
        fog: false,
        partial: false,
        // No pipes on this map (the megabase's walls aren't pipe): a Piperunner could never move.
        banned: { let mut b = crate::state::default_bans(); b.push(UnitType::Piperunner); b },
        lab_units: vec![],
        unit_limit: None,
        capture_limit: None,
        quotas: vec![], campaign: None,
    }
}

/// How `keep_going` restocks the board.
#[derive(Clone, Copy, Debug, Default)]
pub struct Restock {
    /// At the start of each of the player's turns, the targets come back as they started
    /// (full HP, where they stood; a tile the player now holds stays the player's).
    pub respawn: bool,
    /// At the start of each of the player's turns, funds back up to at least this much.
    pub funds: Option<i64>,
}

/// After every action of a practice game: no one is ever out (the rout rule would end the game
/// when the last target falls, or the player's last unit), and when the targets are all gone,
/// or at the start of the player's turn with `respawn`, `start`'s targets come back. `new_turn`:
/// this action began the player's turn. Returns whether targets were put back.
pub fn keep_going(s: &mut State, start: &State, player: PlayerId, new_turn: bool, restock: Restock) -> bool {
    for p in &mut s.players {
        p.eliminated = false;
    }
    if new_turn {
        if let (Some(f), Some(p)) = (restock.funds, s.player_mut(player)) {
            p.funds = p.funds.max(f);
        }
    }
    let gone = !s.units.values().any(|u| u.owner != player);
    if !(gone || (new_turn && restock.respawn)) {
        return false;
    }
    s.units.retain(|_, u| u.owner == player);
    let mut next = s.units.keys().max().copied().unwrap_or(0).max(start.units.keys().max().copied().unwrap_or(0)) + 1;
    for u in start.units.values().filter(|u| u.owner != player && u.carried_by.is_none()) {
        if s.unit_at(u.x, u.y).is_some() {
            continue;
        }
        let mut n = u.clone();
        n.id = next;
        n.cargo.clear();
        n.moved = false;
        s.units.insert(next, n);
        next += 1;
    }
    true
}

/// At the start of each turn of a practice game: on Black Hole's first turn, while it holds the
/// megabase, the megabase's free units appear (MEGABASE_BUILDS), each on its square or the nearest
/// free one it can stand on, already moved. Returns what was built.
pub fn turn_start(s: &mut State) -> Vec<UnitType> {
    turn_start_free(s, &MEGABASE_BUILDS)
}

fn turn_start_free(s: &mut State, free: &[(UnitType, u16, u16)]) -> Vec<UnitType> {
    let held = MEGABASE_DOORS.iter().all(|d| s.buildings.get(d).and_then(|b| b.owner) == Some(TARGETS));
    if s.current != TARGETS || s.day != 1 || !held {
        return vec![];
    }
    place(s, free)
}

/// Black Hole's units `free` (kind, square), each on its square or the nearest free one it can
/// stand on, already moved. Returns what was placed.
fn place(s: &mut State, free: &[(UnitType, u16, u16)]) -> Vec<UnitType> {
    let o = origin(s);
    place_ids(s, free, o).into_iter().map(|(k, _)| k).collect()
}

/// `place` with squares moved by `o`; returns (kind, id) of each unit placed.
fn place_ids(s: &mut State, free: &[(UnitType, u16, u16)], o: (u16, u16)) -> Vec<(UnitType, UnitId)> {
    let mut built = vec![];
    let mut next = s.units.keys().max().copied().unwrap_or(0) + 1;
    for &(kind, x, y) in free {
        let (x, y) = (x + o.0, y + o.1);
        let mt = kind.info().move_type;
        let free = |s: &State, x: u16, y: u16| s.unit_at(x, y).is_none()
            && crate::data::tables().tile(s.terrain[y as usize * s.width as usize + x as usize]).move_cost(mt).is_some();
        let mut spot = None;
        'search: for r in 0..(s.width + s.height) as i32 {
            for dy in -r..=r {
                for dx in [-(r - dy.abs()), r - dy.abs()] {
                    let (px, py) = (x as i32 + dx, y as i32 + dy);
                    if s.in_bounds(px, py) && free(s, px as u16, py as u16) {
                        spot = Some((px as u16, py as u16));
                        break 'search;
                    }
                }
            }
        }
        let Some((px, py)) = spot else { continue };
        let mut u = unit(next, TARGETS, kind, px, py);
        u.moved = true;
        s.units.insert(next, u);
        built.push((kind, next));
        next += 1;
    }
    built
}

/// The practice campaign: one game that escalates, scripted by a mission (`mission`, JSON):
/// Black Hole idles for the first days, then fights with what it has, then its megabase starts
/// building, ending at full strength under its CO. Orange Star starts with a few units to build
/// and unlocks more by completing objectives, each of which also wires it funds. The win is the
/// usual one: capture a megabase door, or rout Black Hole (once it can build; before that its
/// outposts falling only quiets the board). `campaign_turn_start` and `campaign_after` drive it,
/// as `keep_going` drives the sandbox; every rule is still `sim::step`'s.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Campaign {
    /// The mission (`mission::get`).
    #[serde(default = "hard_rain")]
    pub mission: String,
    /// The phase Black Hole is in (an index into the mission's phases).
    pub phase: u8,
    /// Black Hole units Orange Star has destroyed.
    pub kills: u32,
    /// Missile silos Orange Star has launched.
    pub launches: u32,
    /// Objectives completed (ids).
    pub done: Vec<u8>,
    /// Where the mission anchors its structures (a page draws the megabase from here).
    #[serde(default)]
    pub origin: (u16, u16),
    /// The part of the map in play (x, y, w, h); None: all of it. Outside it the map is off
    /// limits: `State::in_bounds` says no, so nothing moves, shoots, unloads or lands there; its
    /// buildings are neutral until revealed (no income, no builds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<(u16, u16, u16, u16)>,
    /// Triggers that have fired (ids), and the units each brought (trigger id, unit id).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub marked: Vec<(String, UnitId)>,
    /// Units unlocked by triggers (objectives' unlocks come from `done`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unlocked: Vec<UnitType>,
}

fn hard_rain() -> String { "hard-rain".into() }

use crate::mission::{self, Effect, Mission, When};

/// The campaign's mission (None: not a campaign, or an unknown mission).
pub fn mission_of(s: &State) -> Option<alloc::borrow::Cow<'static, Mission>> {
    s.campaign.as_ref().and_then(|c| mission::get(&c.mission))
}

/// Whether objective `o` is in the orders.
pub fn shown(s: &State, o: &mission::Objective) -> bool {
    let Some(c) = &s.campaign else { return false };
    o.show.holds(&mission::Ctx { s, c, lost: &[] })
}

/// Whether `at` is a megabase door the campaign still has sealed.
pub fn sealed(s: &State, at: (u16, u16)) -> bool {
    let (Some(c), Some(m)) = (&s.campaign, mission_of(s)) else { return false };
    !m.phases[c.phase as usize].doors_open && doors(s).contains(&at)
}

/// The campaign at day 1, Orange Star to move: Operation Hard Rain.
pub fn campaign_start() -> State {
    mission_start("hard-rain").expect("the built-in campaign")
}

/// A mission at day 1, player 1 to move.
pub fn mission_start(id: &str) -> Option<State> {
    let m = mission::get(id)?;
    let rows: Vec<Vec<char>> = m.map.iter().map(|r| r.chars().collect()).collect();
    let units: Vec<(PlayerId, UnitType, u16, u16)> = m.units.iter().map(|u| (u.owner, u.kind, u.at.0, u.at.1)).collect();
    let players = m.players.iter().enumerate().map(|(i, p)| player(i as PlayerId + 1, i as u32 + 1, &p.co, p.funds)).collect();
    let mut s = on_rows(&rows, &units, players);
    s.campaign = Some(Campaign { mission: m.id.clone(), origin: m.origin, region: m.region, ..Campaign::default() });
    set_quotas(&mut s);
    Some(s)
}

/// Where the practice map's top-left corner lies on `s`'s map ((0, 0) but in the campaign).
pub fn origin(s: &State) -> (u16, u16) {
    s.campaign.as_ref().map_or((0, 0), |c| c.origin)
}

/// The megabase's doors on `s`'s map.
pub fn doors(s: &State) -> Vec<(u16, u16)> {
    if s.campaign.is_some() {
        return mission_of(s).and_then(|m| m.megabase.as_ref().map(|b| b.doors.clone())).unwrap_or_default();
    }
    MEGABASE_DOORS.to_vec()
}

/// The quotas from the campaign's phase and objectives done.
fn set_quotas(s: &mut State) {
    let (Some(c), Some(m)) = (&s.campaign, mission_of(s)) else { return };
    let ph = &m.phases[c.phase as usize];
    let mut mine: Vec<UnitType> = m.builds.clone();
    let unlocks = m.objectives.iter().filter(|o| c.done.contains(&o.id)).flat_map(|o| o.unlocks.iter()).chain(c.unlocked.iter());
    for &k in unlocks { if !mine.contains(&k) { mine.push(k); } }
    s.quotas = vec![crate::state::Quota { player: PLAYER, builds: mine, income: None, at: vec![] }];
    let all = || crate::data::tables().units().map(|(k, _)| k).collect::<Vec<_>>();
    if let Some(b) = &ph.builds {
        s.quotas.push(crate::state::Quota { player: TARGETS, builds: b.clone(), income: ph.income, at: vec![] });
    } else if let Some(i) = ph.income {
        s.quotas.push(crate::state::Quota { player: TARGETS, builds: all(), income: Some(i), at: vec![] });
    }
    for b in &ph.builds_at {
        s.quotas.push(crate::state::Quota { player: TARGETS, builds: b.builds.clone(), income: None, at: b.at.clone() });
    }
}

/// What happened to the campaign: a new phase, objectives completed (id, reward), objectives
/// newly in the orders, units that arrived, the map revealed, triggers that fired (other than
/// phase changes), and lines for the orders about arrivals.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Report {
    pub phase: Option<u8>,
    pub completed: Vec<(u8, i64)>,
    pub shown: Vec<u8>,
    pub built: Vec<UnitType>,
    /// The rest of the map came into play.
    pub revealed: bool,
    pub events: Vec<String>,
    /// Units that arrived: (kind, x, y), cargo not counted (it rides inside).
    pub arrived: Vec<(UnitType, u16, u16)>,
    /// News for the orders (arrivals, turret fire), in order.
    pub news: Vec<String>,
    /// Units hit by an effect: (unit id, HP lost of 100).
    pub hit: Vec<(UnitId, i32)>,
}

fn complete(s: &mut State, o: &mission::Objective, r: &mut Report) {
    let c = s.campaign.as_mut().unwrap();
    if c.done.contains(&o.id) { return; }
    c.done.push(o.id);
    s.player_mut(PLAYER).unwrap().funds += o.reward;
    r.completed.push((o.id, o.reward));
}

/// Objectives whose goals are met, done now.
fn check(s: &mut State, m: &Mission, r: &mut Report) {
    let Some(c) = s.campaign.clone() else { return };
    let met: Vec<&mission::Objective> = m.objectives.iter().filter(|o| {
        let x = mission::Ctx { s, c: &c, lost: &[] };
        o.show.holds(&x) && o.goal.as_ref().is_some_and(|g| g.holds(&x))
    }).collect();
    for o in met { complete(s, o, r); }
    set_quotas(s);
}

/// "a Tank", "two Infantry", "a Tank and a B-Copter".
fn unit_list(kinds: &[UnitType]) -> String {
    let mut groups: Vec<(UnitType, usize)> = vec![];
    for &k in kinds { if let Some(g) = groups.iter_mut().find(|g| g.0 == k) { g.1 += 1 } else { groups.push((k, 1)) } }
    let words = ["a", "two", "three", "four", "five", "six"];
    let parts: Vec<String> = groups.iter().map(|&(k, n)| {
        let name = k.name();
        if n == 1 { return format!("{} {name}", if name.starts_with(['A', 'E', 'I', 'O', 'U']) { "an" } else { "a" }); }
        format!("{} {name}{}", words.get(n - 1).copied().unwrap_or("several"), if k == UnitType::Infantry { "" } else { "s" })
    }).collect();
    match parts.len() {
        0 => String::new(),
        1 => parts[0].clone(),
        n => format!("{} and {}", parts[..n - 1].join(", "), parts[n - 1]),
    }
}

/// A trigger's spawn: each unit on its square (or the nearest free one it can stand on; with
/// `from_doors`, a free door, or nowhere), already moved, cargo aboard.
fn spawn(s: &mut State, tid: &str, sp: &mission::Spawn, r: &mut Report) {
    let doors = doors(s);
    let mut placed: Vec<Option<UnitId>> = vec![];
    let mut next = s.units.keys().max().copied().unwrap_or(0) + 1;
    for u in &sp.units {
        let spot = if sp.from_doors {
            doors.iter().filter(|&&(x, y)| s.unit_at(x, y).is_none()).min_by_key(|&&d| crate::rules::dist(d, u.at)).copied()
        } else { free_spot(s, u.kind, u.at) };
        let Some((x, y)) = spot else { placed.push(None); continue };
        let mut n = unit(next, sp.owner, u.kind, x, y);
        n.moved = true;
        s.units.insert(next, n);
        placed.push(Some(next));
        next += 1;
    }
    let mut ids: Vec<UnitId> = vec![];
    let mut cargo_kinds = vec![];
    for (u, at) in sp.units.iter().zip(&placed) {
        let Some(tid_) = *at else { continue };
        for &kind in &u.cargo {
            let (x, y) = { let t = &s.units[&tid_]; (t.x, t.y) };
            let id = s.units.keys().max().copied().unwrap_or(0) + 1;
            let mut c = unit(id, sp.owner, kind, x, y);
            c.moved = true;
            c.carried_by = Some(tid_);
            s.units.insert(id, c);
            s.units.get_mut(&tid_).unwrap().cargo.push(id);
            ids.push(id);
            cargo_kinds.push(kind);
        }
    }
    let out: Vec<(UnitType, UnitId)> = sp.units.iter().zip(&placed).filter_map(|(u, p)| p.map(|id| (u.kind, id))).collect();
    r.built.extend(cargo_kinds);
    r.built.extend(out.iter().map(|&(k, _)| k));
    ids.extend(out.iter().map(|&(_, id)| id));
    for &(k, id) in &out { let u = &s.units[&id]; r.arrived.push((k, u.x, u.y)); }
    let c = s.campaign.as_mut().unwrap();
    c.marked.extend(ids.into_iter().map(|id| (String::from(tid), id)));
    let kinds: Vec<UnitType> = out.iter().map(|&(k, _)| k).collect();
    if kinds.is_empty() {
        let theirs = doors.iter().any(|&(x, y)| s.unit_at(x, y).is_some_and(|u| u.owner != sp.owner));
        if let Some(b) = if theirs { &sp.blocked } else { &sp.crowded } { r.news.push(b.clone()); }
    } else if let Some(n) = &sp.news {
        r.news.push(n.replace("{units}", &unit_list(&kinds)));
    }
}

/// The nearest square to `at` that `kind` can stand on and nobody holds, in the area in play.
fn free_spot(s: &State, kind: UnitType, (x, y): (u16, u16)) -> Option<(u16, u16)> {
    let mt = kind.info().move_type;
    let free = |x: u16, y: u16| s.unit_at(x, y).is_none()
        && crate::data::tables().tile(s.terrain[y as usize * s.width as usize + x as usize]).move_cost(mt).is_some();
    for r in 0..(s.width + s.height) as i32 {
        for dy in -r..=r {
            for dx in [-(r - dy.abs()), r - dy.abs()] {
                let (px, py) = (x as i32 + dx, y as i32 + dy);
                if s.in_bounds(px, py) && free(px as u16, py as u16) { return Some((px as u16, py as u16)); }
            }
        }
    }
    None
}

/// The mission's triggers checked `at` this moment, in order; each that holds runs its effects.
fn run_triggers(s: &mut State, m: &Mission, at: When, lost: &[Unit], r: &mut Report) {
    for t in m.triggers.iter().filter(|t| t.at == at) {
        let c = s.campaign.clone().unwrap();
        if !t.repeat && c.events.contains(&t.id) { continue; }
        if !t.when.holds(&mission::Ctx { s, c: &c, lost }) { continue; }
        for e in &t.effects {
            match e {
                Effect::News(_) | Effect::Line(_) => {}
                Effect::Phase(p) => {
                    s.campaign.as_mut().unwrap().phase = *p;
                    r.phase = Some(*p);
                    let bh = s.player_mut(TARGETS).unwrap();
                    let co = player(TARGETS, bh.order, &m.phases[*p as usize].co, bh.funds);
                    (bh.co, bh.cop_cost, bh.scop_cost) = (co.co, co.cop_cost, co.scop_cost);
                }
                Effect::Co { player: who, name } => {
                    if let Some(p) = s.player_mut(*who) {
                        let co = player(*who, p.order, name, p.funds);
                        (p.co, p.cop_cost, p.scop_cost) = (co.co, co.cop_cost, co.scop_cost);
                    }
                }
                Effect::Reveal { region, grants } => {
                    s.campaign.as_mut().unwrap().region = *region;
                    for g in grants {
                        if let Some(b) = s.buildings.get_mut(&g.at) { b.terrain = g.terrain; b.owner = g.owner; }
                    }
                    r.revealed = true;
                }
                Effect::Spawn(sp) => spawn(s, &t.id, sp, r),
                Effect::Funds { player: who, amount } => { if let Some(p) = s.player_mut(*who) { p.funds += amount; } }
                Effect::Unlock(kinds) => {
                    let c = s.campaign.as_mut().unwrap();
                    for &k in kinds { if !c.unlocked.contains(&k) { c.unlocked.push(k); } }
                }
                Effect::Damage { owner, tiles, amount, min, news } => {
                    let at: Vec<(u16, u16)> = match tiles { mission::Tiles::Doors => doors(s), mission::Tiles::List(v) => v.clone() };
                    let hits = r.hit.len();
                    for u in s.units.values_mut().filter(|u| u.owner == *owner && u.carried_by.is_none() && at.contains(&(u.x, u.y))) {
                        let hp = u.hp.hi as i32;
                        let to = (hp - amount).max((*min).min(hp));
                        if to < hp { u.hp = crate::state::Hp::exact(to as u8); r.hit.push((u.id, hp - to)); }
                    }
                    let n = r.hit.len() - hits;
                    if let (true, Some(text)) = (n > 0, news) { r.news.push(text.replace("{n}", &n.to_string())); }
                }
            }
        }
        let c = s.campaign.as_mut().unwrap();
        if !c.events.contains(&t.id) { c.events.push(t.id.clone()); }
        if !t.changes_phase() { r.events.push(t.id.clone()); }
    }
}

/// Whether Black Hole moves this turn (else it only ends its turns).
pub fn campaign_acts(s: &State) -> bool {
    match (&s.campaign, mission_of(s)) { (Some(c), Some(m)) => m.phases[c.phase as usize].acts, _ => true }
}

/// At the start of each turn of the campaign. On Orange Star's turn, the mission's turn-start
/// triggers (phases, arrivals, ...), objectives newly shown, objectives done; on Black Hole's, its
/// enemy-turn-start triggers.
pub fn campaign_turn_start(s: &mut State) -> Report {
    let mut r = Report::default();
    let Some(m) = mission_of(s) else { return r };
    if s.current != PLAYER {
        run_triggers(s, &m, When::EnemyTurnStart, &[], &mut r);
        return r;
    }
    let before: Vec<u8> = m.objectives.iter().filter(|o| shown(s, o)).map(|o| o.id).collect();
    run_triggers(s, &m, When::TurnStart, &[], &mut r);
    r.shown = m.objectives.iter().filter(|o| !before.contains(&o.id) && shown(s, o)).map(|o| o.id).collect();
    check(s, &m, &mut r);
    r
}

/// After each action of the campaign (`before` the action, `s` after it): Orange Star's kills
/// and launches counted, the mission's after-action triggers, objectives done (funds wired), and
/// Black Hole kept in the game while it can't build (its outposts falling doesn't end it then;
/// losing the megabase does).
pub fn campaign_after(before: &State, a: &crate::actions::Action, s: &mut State) -> Report {
    use crate::actions::{Action, Then};
    let mut r = Report::default();
    let Some(m) = mission_of(s) else { return r };
    let joined = matches!(a, Action::Move { then: Then::Join, unit, .. } if before.units.get(unit).is_some_and(|u| u.owner == TARGETS));
    let lost: Vec<Unit> = before.units.values().filter(|u| !s.units.contains_key(&u.id)).cloned().collect();
    let lost_bh = lost.iter().filter(|u| u.owner == TARGETS).count() as u32;
    let c = s.campaign.as_mut().unwrap();
    if !joined { c.kills += lost_bh; }
    if before.current == PLAYER && matches!(a, Action::Move { then: Then::Launch { .. }, .. }) { c.launches += 1; }
    let builds = m.phases[c.phase as usize].builds.as_ref().is_none_or(|b| !b.is_empty());
    let held = doors(s).iter().all(|d| s.buildings.get(d).and_then(|b| b.owner) == Some(TARGETS));
    if !builds && held {
        if let Some(p) = s.player_mut(TARGETS) { p.eliminated = false; }
    }
    let lost = if joined { vec![] } else { lost };
    run_triggers(s, &m, When::Action, &lost, &mut r);
    check(s, &m, &mut r);
    r
}

/// Orange Star's units still locked, with the first objective (not done) that unlocks each.
pub fn campaign_locked(s: &State) -> Vec<(UnitType, String)> {
    let (Some(c), Some(m)) = (&s.campaign, mission_of(s)) else { return vec![] };
    let mut out: Vec<(UnitType, String)> = vec![];
    for o in m.objectives.iter().filter(|o| !c.done.contains(&o.id)) {
        for &k in &o.unlocks {
            if !s.quota_allows(PLAYER, k) && !out.iter().any(|(x, _)| *x == k) { out.push((k, o.text.clone())); }
        }
    }
    out
}

/// Damage percent (lowest and highest luck) that a full-HP `att` of `s`'s player `att_owner`
/// does to a full-HP `def` of `def_owner` standing on plain, with the players' COs and powers as
/// they are in `s` and no Com Towers. None: it can't attack that unit.
pub fn matchup(s: &State, att_owner: PlayerId, att: UnitType, def_owner: PlayerId, def: UnitType) -> Option<(u8, u8)> {
    let mut t = State {
        width: 2,
        height: 1,
        terrain: vec![1, 1],
        buildings: BTreeMap::new(),
        units: BTreeMap::new(),
        move_override: BTreeMap::new(),
        banned: vec![],
        lab_units: vec![],
        ..s.clone()
    };
    t.units.insert(1, unit(1, att_owner, att, 0, 0));
    t.units.insert(2, unit(2, def_owner, def, 1, 0));
    let (a, d) = (&t.units[&1], &t.units[&2]);
    crate::rules::base_damage_now(a, def)?;
    let (lo, hi) = crate::co::luck(&crate::combat::co_of(&t, att_owner), &crate::combat::pw(&t, att_owner));
    Some((crate::sim::damage(&t, a, d, lo, false), crate::sim::damage(&t, a, d, hi, false)))
}

#[cfg(test)]
mod tests {
    const CAMPAIGN_FUNDS: i64 = 8_000;
    const PORT: (u16, u16) = (7, 14);
    const REVEAL_GRANTS: [(u16, u16); 3] = [(11, 4), (12, 4), (12, 5)];
    const DOORS_OPEN: u8 = 5;
    use super::*;
    use crate::actions::{legal_actions, Action, Then};

    #[test]
    fn day_one_the_silos_and_bases_work() {
        let s = sandbox("No CO", "No CO");
        let acts = legal_actions(&s);
        let builds: Vec<UnitType> = acts.iter().filter_map(|a| match a { Action::Build { kind, .. } => Some(*kind), _ => None }).collect();
        assert!(builds.contains(&UnitType::Tank) && builds.contains(&UnitType::Artillery));
        assert!(!builds.contains(&UnitType::Neotank), "15,000 doesn't buy a Neotank");
        // An Infantry reaches a loaded silo on day 1 and can launch it at Black Hole's outposts.
        assert!(acts.iter().any(|a| matches!(a, Action::Move { then: Then::Launch { target: (5, 6) }, .. })));
        // Nothing enters the megabase's walls.
        assert!(s.units.values().all(|u| crate::data::tables().tile(s.terrain[u.y as usize * 8 + u.x as usize]).r#move.iter().any(|m| m.is_some())));
    }

    #[test]
    fn the_megabase_builds_on_black_holes_first_turn_and_makes_copters_not_planes() {
        let mut s = sandbox("No CO", "No CO");
        assert!(turn_start(&mut s).is_empty(), "not on Orange Star's turn");
        s.current = TARGETS;
        let n = s.units.len();
        assert_eq!(turn_start(&mut s), vec![UnitType::Tank, UnitType::BCopter, UnitType::Tank]);
        for d in MEGABASE_DOORS { assert!(s.unit_at(d.0, d.1).is_some(), "a unit at each door"); }
        assert_eq!(s.units.len(), n + 3);
        assert!(s.units.values().filter(|u| u.owner == TARGETS && u.moved).count() == 3);
        let menu: Vec<UnitType> = crate::actions::build_menu(&s, MEGABASE_DOORS[0]).into_iter().map(|(k, _)| k).collect();
        assert!(menu.contains(&UnitType::BCopter) && menu.contains(&UnitType::Infantry) && !menu.contains(&UnitType::Fighter));
        s.day = 2;
        assert!(turn_start(&mut s).is_empty(), "only on the first turn");
    }

    #[test]
    fn capturing_the_megabase_defeats_black_hole() {
        let mut s = sandbox("No CO", "No CO");
        s.units.retain(|_, u| u.owner == PLAYER);
        let (x, y) = MEGABASE_DOORS[2];
        s.units.insert(9, unit(9, PLAYER, UnitType::Infantry, x, y));
        s.units.insert(10, unit(10, TARGETS, UnitType::Infantry, 0, 7));
        s.buildings.get_mut(&(x, y)).unwrap().capture = 10;
        crate::sim::step(&mut s, &Action::Move { unit: 9, path: vec![(x, y)], then: Then::Capture }, &mut |lo: i32, _| lo).unwrap();
        assert_eq!(crate::sim::winner(&s), Some(PLAYER.to_string()));
    }

    #[test]
    fn the_campaign_starts_quiet_and_locks_builds() {
        use UnitType as U;
        let s = campaign_start();
        assert!(!campaign_acts(&s), "Black Hole idles on day 1");
        assert_eq!(s.player(PLAYER).unwrap().funds, CAMPAIGN_FUNDS);
        let builds: Vec<U> = legal_actions(&s).iter().filter_map(|a| match a { Action::Build { kind, .. } => Some(*kind), _ => None }).collect();
        assert!(builds.contains(&U::Infantry) && builds.contains(&U::Mech) && !builds.contains(&U::Tank), "{builds:?}");
        let menu: Vec<U> = crate::actions::build_menu(&s, (4, 11)).into_iter().map(|(k, _)| k).collect();
        assert_eq!(menu, vec![U::Infantry, U::Mech]);
        assert!(campaign_locked(&s).contains(&(U::Tank, String::from("Destroy 3 Black Hole units"))));
        // The engine refuses a locked build.
        let mut t = s.clone();
        assert!(!legal_actions(&t).contains(&Action::Build { at: (4, 11), kind: U::Tank }));
        // Black Hole builds nothing and earns nothing yet.
        crate::sim::step(&mut t, &Action::EndTurn, &mut |lo: i32, _| lo).unwrap();
        assert_eq!(t.player(TARGETS).unwrap().funds, 0);
        assert!(!legal_actions(&t).iter().any(|a| matches!(a, Action::Build { .. })));
    }

    #[test]
    fn the_island_is_off_limits_until_the_reveal() {
        use UnitType as U;
        let mut s = campaign_start();
        // The coast below the HQ row is off the map: no move, unload or launch reaches it, and its
        // buildings are neutral (no income, no builds).
        assert!(!s.in_bounds(3, 12) && s.in_bounds(3, 11) && !s.in_bounds(1, 5));
        let o = origin(&s);
        s.units.insert(80, unit(80, PLAYER, U::Recon, 3, 11));
        assert!(!legal_actions(&s).iter().any(|a| match a {
            Action::Move { path, then, .. } => path.iter().any(|p| p.1 > 11 || p.0 < o.0 || p.0 > 9)
                || matches!(then, Then::Launch { target } if target.1 > 11),
            _ => false }));
        assert!(REVEAL_GRANTS.iter().all(|g| s.buildings[&(g.0, g.1)].owner.is_none()));
        // The reveal (day 6): the whole map, Black Hole's islet, the coast's objectives.
        s.units.remove(&80);
        let mut shown = vec![];
        let mut revealed = false;
        while s.day < 6 || s.current != PLAYER {
            let r = end_turn(&mut s);
            revealed |= r.revealed;
            shown.extend(r.shown);
        }
        assert!(revealed && s.campaign.as_ref().unwrap().region.is_none() && s.in_bounds(3, 12));
        assert!(shown.contains(&7) && shown.contains(&8));
        assert!(REVEAL_GRANTS.iter().all(|g| s.buildings[&(g.0, g.1)].owner == Some(TARGETS)));
        assert!(s.units.values().any(|u| u.owner == TARGETS && u.kind == U::Cruiser));
        // Capturing the port: +4,000, ships unlocked.
        let before = s.clone();
        s.buildings.get_mut(&PORT).unwrap().owner = Some(PLAYER);
        let r = campaign_after(&before, &Action::EndTurn, &mut s);
        assert!(r.completed.contains(&(7, 4000)) && s.quota_allows(PLAYER, U::Lander));
    }

    fn end_turn(s: &mut State) -> Report {
        crate::sim::step(s, &Action::EndTurn, &mut |lo: i32, _| lo).unwrap();
        campaign_turn_start(s)
    }

    #[test]
    fn phases_come_by_day_and_objectives_pay_and_unlock() {
        use UnitType as U;
        let mut s = campaign_start();
        // A launch: +2,000.
        let launch = legal_actions(&s).into_iter().find(|a| matches!(a, Action::Move { then: Then::Launch { target: (5, 6) }, .. })).unwrap();
        let b = s.clone();
        crate::sim::step(&mut s, &launch, &mut |lo: i32, _| lo).unwrap();
        let r = campaign_after(&b, &launch, &mut s);
        assert_eq!(r.completed, vec![(1, 2000)]);
        assert_eq!(s.player(PLAYER).unwrap().funds, CAMPAIGN_FUNDS + 2000);
        // Three kills: Tanks and Artillery unlock, +4,000; routing the outposts doesn't end the game yet.
        let before = s.clone();
        s.units.retain(|_, u| u.owner == PLAYER);
        s.player_mut(TARGETS).unwrap().eliminated = true;
        let r = campaign_after(&before, &Action::EndTurn, &mut s);
        assert_eq!(r.completed, vec![(2, 4000)]);
        assert!(crate::sim::winner(&s).is_none(), "no rout before the megabase builds");
        assert!(s.quota_allows(PLAYER, U::Tank) && s.quota_allows(PLAYER, U::Artillery) && !s.quota_allows(PLAYER, U::MdTank));
        // Day 2: still quiet. Day 3: Black Hole acts, and with its outposts gone the megabase builds
        // (Infantry, 2,000 G a day). Day 4: survived (+3,000).
        end_turn(&mut s); let r = end_turn(&mut s);
        assert_eq!((s.day, r.phase, campaign_acts(&s)), (2, None, false));
        end_turn(&mut s); let r = end_turn(&mut s);
        assert_eq!((s.day, r.phase, campaign_acts(&s)), (3, Some(2), true));
        assert_eq!(r.shown, vec![3, 4, 5]);
        assert_eq!(r.built, vec![U::Infantry; 3]);
        let mut t = s.clone();
        crate::sim::step(&mut t, &Action::EndTurn, &mut |lo: i32, _| lo).unwrap();
        assert_eq!(t.player(TARGETS).unwrap().funds, 2000);
        end_turn(&mut s); let r = end_turn(&mut s);
        assert_eq!(r.completed, vec![(3, 3000)]);
        // The doors are sealed until the armor phase.
        let mut d = s.clone();
        d.units.retain(|_, u| u.owner == PLAYER);
        let o = origin(&d);
        d.units.insert(90, unit(90, PLAYER, U::Infantry, 3 + o.0, 4 + o.1));
        let caps = |d: &State| legal_actions(d).iter().any(|a| matches!(a, Action::Move { unit: 90, then: Then::Capture, .. }));
        assert!(!caps(&d));
        d.campaign.as_mut().unwrap().phase = DOORS_OPEN;
        assert!(caps(&d));
        // Day 7 armor (a Tank rolls out), day 10 Sturm, full production (and the doors open).
        for _ in 4..6 { end_turn(&mut s); end_turn(&mut s); }
        assert_eq!(s.campaign.as_ref().unwrap().phase, 3);
        assert!(s.campaign.as_ref().unwrap().region.is_none(), "day 6: the island is revealed");
        for _ in 6..8 { end_turn(&mut s); end_turn(&mut s); }
        assert_eq!(s.campaign.as_ref().unwrap().phase, 4);
        for _ in 8..11 { end_turn(&mut s); end_turn(&mut s); }
        assert_eq!(s.campaign.as_ref().unwrap().phase, 5);
        assert_eq!(s.player(TARGETS).unwrap().co, Co::from_name("Sturm").unwrap());
        assert!(s.quotas.iter().all(|q| q.player != TARGETS));
    }

    #[test]
    fn many_kills_bring_production_early() {
        let mut s = campaign_start();
        end_turn(&mut s); end_turn(&mut s);
        s.campaign.as_mut().unwrap().kills = 3;
        end_turn(&mut s); let r = end_turn(&mut s);
        assert_eq!((s.day, s.campaign.as_ref().unwrap().phase, r.phase), (3, 2, Some(2)));
    }

    /// A scripted Orange Star: silo launches at the densest group, captures of a door, infantry
    /// marching on the doors, otherwise the greedy baseline holding a line in the south half while
    /// Black Hole's army is a match for ours (Artillery behind Tanks). Returns (win day, lowest
    /// unit count Orange Star fell to on days 3 to 6), or None for the day if it didn't win by `max`.
    pub(crate) fn playtest(seed: u32, max: u32) -> (Option<u32>, usize) { playtest_with(seed, max, false) }

    /// `port`: Orange Star is handed the harbor's port once the map opens (as if it had taken it),
    /// so the landing party comes.
    pub(crate) fn playtest_with(seed: u32, max: u32, port: bool) -> (Option<u32>, usize) {
        let (w, low, _) = playtest_digest(seed, max, port);
        (w, low)
    }

    /// The playtest with a digest of every position it passed through (units, buildings, players,
    /// day, quotas; not the campaign's own bookkeeping): the same digest means the same game.
    pub(crate) fn playtest_digest(seed: u32, max: u32, port: bool) -> (Option<u32>, usize, u64) { playtest_run(seed, max, port, None) }

    /// `rec`: the run as `runcheck` records it ([action, luck seed] a step, the luck then rolled
    /// from that seed per action; not the digest's single stream), for a verifier test.
    pub(crate) fn playtest_run(seed: u32, max: u32, port: bool, mut rec: Option<&mut Vec<serde_json::Value>>) -> (Option<u32>, usize, u64) {
        let mut digest: u64 = 0xcbf29ce484222325;
        let mut mix = |s: &State| {
            let j = serde_json::to_string(&(&s.units, &s.buildings.iter().collect::<Vec<_>>(), &s.players, s.day, s.current, &s.quotas)).unwrap();
            for b in j.bytes() { digest = (digest ^ b as u64).wrapping_mul(0x100000001b3); }
        };
        let mut s = campaign_start();
        let mut handed = false;
        let mut x = seed.wrapping_mul(2654435761) | 1;
        let mut luck = move |lo: i32, hi: i32| { x ^= x << 13; x ^= x >> 17; x ^= x << 5; lo + (x % ((hi - lo + 1) as u32)) as i32 };
        let enemy_value = |s: &State, at: (u16, u16)| s.units.values().filter(|u| u.owner == TARGETS && crate::rules::dist((u.x, u.y), at) <= 2)
            .map(|u| u.kind.info().cost as i64 * u.hp.display_hi() as i64).sum::<i64>();
        let mut low = usize::MAX;
        let (oy, doors) = (origin(&s).1, doors(&s));
        for _ in 0..4000 {
            mix(&s);
            if let Some(w) = crate::sim::winner(&s) { return ((w == PLAYER.to_string()).then_some(s.day), low, digest); }
            if s.day > max { return (None, low, digest); }
            if (3..=6).contains(&s.day) { low = low.min(s.units.values().filter(|u| u.owner == PLAYER).count()); }
            if port && !handed && s.current == PLAYER && s.campaign.as_ref().unwrap().region.is_none() {
                s.buildings.get_mut(&PORT).unwrap().owner = Some(PLAYER);
                handed = true;
            }
            let a = if s.current == PLAYER {
                let acts = legal_actions(&s);
                let launch = acts.iter().filter_map(|a| match a { Action::Move { then: Then::Launch { target }, .. } => Some((enemy_value(&s, *target), a)), _ => None })
                    .filter(|(v, _)| *v >= 3000).max_by_key(|(v, _)| *v).map(|(_, a)| a.clone());
                let door = acts.iter().find(|a| matches!(a, Action::Move { then: Then::Capture, path, .. } if doors.contains(path.last().unwrap()))).cloned();
                let worth = |o| s.units.values().filter(|u| u.owner == o).map(|u| u.kind.info().cost as i64 * u.hp.display_hi() as i64).sum::<i64>();
                let hold = worth(TARGETS) * 10 > worth(PLAYER) * 4;
                let count = |k| s.units.values().filter(|u| u.owner == PLAYER && u.kind == k).count();
                let want = if !s.quota_allows(PLAYER, UnitType::Tank) { UnitType::Mech }
                    else if count(UnitType::Artillery) < count(UnitType::Tank) { UnitType::Artillery } else { UnitType::Tank };
                let gain: Vec<(f64, Action)> = crate::baseline::ranked(&s);
                let fights = |u: UnitId| gain.iter().any(|(_, a)| matches!(a, Action::Move { unit, then: Then::Attack { .. }, .. } if *unit == u));
                let to_door = |p: (u16, u16)| doors.iter().map(|&d| crate::rules::dist(p, d)).min().unwrap_or(0);
                let march = acts.iter().filter_map(|a| match a {
                    Action::Move { unit, path, then: Then::Wait } if s.units.get(unit).is_some_and(|u| crate::rules::is_foot(u.kind) && !fights(u.id))
                        && to_door(*path.last().unwrap()) + 1 < to_door(path[0]) => Some((to_door(*path.last().unwrap()), a.clone())),
                    _ => None,
                }).min_by_key(|(d, _)| *d).map(|(_, a)| a);
                launch.or(door).or(march).unwrap_or_else(|| gain.into_iter().map(|(_, a)| a).find(|a| match a {
                    Action::Build { kind, .. } => *kind == want || (*kind == UnitType::Infantry && s.player(PLAYER).unwrap().funds < 6000),
                    Action::Move { then: Then::Attack { .. }, unit, path } => !hold || path.last().unwrap().1 >= 6 + oy
                        || s.units.get(unit).is_some_and(|u| u.kind == UnitType::Artillery),
                    Action::Move { path, unit, .. } => !hold || path.last().unwrap().1 >= 7 + oy || s.units.get(unit).is_some_and(|u| crate::rules::is_foot(u.kind) || (u.y < 7 + oy && path.len() == 1)),
                    _ => true,
                }).unwrap_or(Action::EndTurn))
            } else if campaign_acts(&s) { crate::baseline::choose(&s) } else { Action::EndTurn };
            let (turn, before) = (s.current, s.clone());
            if let Some(r) = rec.as_deref_mut() {
                let sd = seed.wrapping_mul(7919).wrapping_add(r.len() as u32);
                r.push(serde_json::json!([crate::awbw::action_to_contract(&a), sd]));
                let mut next = crate::runcheck::luck_rng(sd);
                let mut roll = |lo: i32, hi: i32| crate::co::roll_luck(lo, hi, &mut next);
                crate::sim::step(&mut s, &a, &mut roll).unwrap();
            } else {
                crate::sim::step(&mut s, &a, &mut luck).unwrap();
            }
            campaign_after(&before, &a, &mut s);
            if s.current != turn { campaign_turn_start(&mut s); }
        }
        (None, low, digest)
    }

    /// The scripted Orange Star against another mission (the bonus mission "takeover"): infantry
    /// and mechs march on the objective squares (`goals`, in order: the Exchange, then the doors),
    /// capturing where they can, otherwise the greedy baseline holding a line south of the middle
    /// while Black Hole's army outguns ours. Returns (win day or None, lowest unit count on days
    /// 3 to 6). `rec`: the run as `runcheck` records it.
    pub(crate) fn mission_playtest(id: &str, seed: u32, max: u32, goals: &[(u16, u16)], mut rec: Option<&mut Vec<serde_json::Value>>) -> (Option<u32>, usize) {
        let mut s = mission_start(id).unwrap();
        let mut x = seed.wrapping_mul(2654435761) | 1;
        let mut luck = move |lo: i32, hi: i32| { x ^= x << 13; x ^= x >> 17; x ^= x << 5; lo + (x % ((hi - lo + 1) as u32)) as i32 };
        let mut low = usize::MAX;
        let doors = doors(&s);
        for _ in 0..4000 {
            if let Some(w) = crate::sim::winner(&s) { return ((w == PLAYER.to_string()).then_some(s.day), low); }
            if s.day > max { return (None, low); }
            if (3..=6).contains(&s.day) { low = low.min(s.units.values().filter(|u| u.owner == PLAYER).count()); }
            let a = if s.current == PLAYER {
                let acts = legal_actions(&s);
                // The first goal not ours yet (a door once the Exchange is).
                let goal: Vec<(u16, u16)> = goals.iter().copied().find(|g| s.buildings.get(g).and_then(|b| b.owner) != Some(PLAYER)).map_or(doors.clone(), |g| vec![g]);
                let cap = acts.iter().find(|a| matches!(a, Action::Move { then: Then::Capture, path, .. } if goal.contains(path.last().unwrap()))).cloned();
                let worth = |o| s.units.values().filter(|u| u.owner == o).map(|u| u.kind.info().cost as i64 * u.hp.display_hi() as i64).sum::<i64>();
                let hold = worth(TARGETS) * 10 > worth(PLAYER) * 4;
                let count = |k| s.units.values().filter(|u| u.owner == PLAYER && u.kind == k).count();
                let want = if !s.quota_allows(PLAYER, UnitType::Tank) { UnitType::Mech }
                    else if count(UnitType::Artillery) < count(UnitType::Tank) && s.quota_allows(PLAYER, UnitType::Artillery) { UnitType::Artillery } else { UnitType::Tank };
                let gain: Vec<(f64, Action)> = crate::baseline::ranked(&s);
                let fights = |u: UnitId| gain.iter().any(|(_, a)| matches!(a, Action::Move { unit, then: Then::Attack { .. }, .. } if *unit == u));
                let to_goal = |p: (u16, u16)| goal.iter().map(|&d| crate::rules::dist(p, d)).min().unwrap_or(0);
                let march = acts.iter().filter_map(|a| match a {
                    Action::Move { unit, path, then: Then::Wait } if s.units.get(unit).is_some_and(|u| crate::rules::is_foot(u.kind) && !fights(u.id))
                        && to_goal(*path.last().unwrap()) + 1 < to_goal(path[0]) => Some((to_goal(*path.last().unwrap()), a.clone())),
                    _ => None,
                }).min_by_key(|(d, _)| *d).map(|(_, a)| a);
                let line = 7;
                cap.or(march).unwrap_or_else(|| gain.into_iter().map(|(_, a)| a).find(|a| match a {
                    Action::Build { kind, .. } => *kind == want || (*kind == UnitType::Infantry && s.player(PLAYER).unwrap().funds < 6000),
                    Action::Move { then: Then::Attack { .. }, unit, path } => !hold || path.last().unwrap().1 >= line - 1
                        || s.units.get(unit).is_some_and(|u| u.kind == UnitType::Artillery),
                    Action::Move { path, unit, .. } => !hold || path.last().unwrap().1 >= line || s.units.get(unit).is_some_and(|u| crate::rules::is_foot(u.kind) || (u.y < line && path.len() == 1)),
                    _ => true,
                }).unwrap_or(Action::EndTurn))
            } else if campaign_acts(&s) { crate::baseline::choose(&s) } else { Action::EndTurn };
            let (turn, before) = (s.current, s.clone());
            if let Some(r) = rec.as_deref_mut() {
                let sd = seed.wrapping_mul(7919).wrapping_add(r.len() as u32);
                r.push(serde_json::json!([crate::awbw::action_to_contract(&a), sd]));
                let mut next = crate::runcheck::luck_rng(sd);
                let mut roll = |lo: i32, hi: i32| crate::co::roll_luck(lo, hi, &mut next);
                crate::sim::step(&mut s, &a, &mut roll).unwrap();
            } else {
                crate::sim::step(&mut s, &a, &mut luck).unwrap();
            }
            campaign_after(&before, &a, &mut s);
            if s.current != turn { campaign_turn_start(&mut s); }
        }
        (None, low)
    }

    #[test]
    fn the_bonus_mission_can_be_won() {
        let runs: Vec<(Option<u32>, usize)> = (1..=6).map(|seed| mission_playtest("takeover", seed, 25, &[(5, 5)], None)).collect();
        std::println!("takeover: (win day, fewest units on days 3-6) {runs:?}");
        // Winnable by day ~13: the scripted player wins every seed, the slowest by day 16 (9-16 seen).
        assert!(runs.iter().all(|r| r.0.is_some_and(|d| d <= 17)), "{runs:?}");
        assert!(runs.iter().filter(|r| r.0.is_some_and(|d| d <= 14)).count() >= 3, "{runs:?}");
    }

    /// The bonus mission's run replays in the verifier to the same win and day, and a run for
    /// another mission's rules doesn't.
    #[test]
    fn a_recorded_bonus_win_is_verified() {
        use serde_json::json;
        let mut log = vec![];
        let (won, _) = mission_playtest("takeover", 1, 25, &[(5, 5)], Some(&mut log));
        let day = won.expect("the scripted player wins");
        let out = crate::runcheck::verify(&json!({"mission": "takeover", "log": log})).unwrap();
        assert_eq!((out.won, out.day), (true, day));
        if let Ok(path) = std::env::var("LIBAW_BONUS_RECORD_OUT") { std::fs::write(path, json!({"mission": "takeover", "log": log}).to_string()).unwrap(); }
        assert!(crate::runcheck::verify(&json!({"mission": "hard-rain", "log": log})).is_err());
    }

    /// A scripted win, recorded and replayed by the verifier: the same win and day; a move past the
    /// win, an unplayable action, a bad seed and an unknown mission are refused.
    #[test]
    fn a_recorded_win_is_verified() {
        use serde_json::json;
        let mut log = vec![];
        let (won, _, _) = playtest_run(1, 25, false, Some(&mut log));
        let won = won.expect("the scripted player wins");
        let run = json!({"mission": "hard-rain", "log": log});
        let out = crate::runcheck::verify(&run).unwrap();
        assert_eq!((out.won, out.day, out.actions), (true, won, log.len()));
        if let Ok(path) = std::env::var("LIBAW_RECORD_OUT") { std::fs::write(path, run.to_string()).unwrap(); }
        // A move after the win.
        let mut more = log.clone();
        more.push(json!([{"type": "end_turn"}, 1]));
        assert!(crate::runcheck::verify(&json!({"mission": "hard-rain", "log": more})).unwrap_err().contains("already over"));
        // Dropping the last action: no win.
        let short: Vec<_> = log[..log.len() - 1].to_vec();
        assert!(!crate::runcheck::verify(&json!({"mission": "hard-rain", "log": short})).unwrap().won);
        // An action the player could not make (a unit that isn't theirs, a build with no money, a bad seed).
        let mut bad = log.clone();
        bad[0] = json!([{"type": "build", "at": [0, 0], "unit": "Tank"}, 1]);
        assert!(crate::runcheck::verify(&json!({"mission": "hard-rain", "log": bad})).is_err());
        let mut bad = log.clone();
        bad[3] = json!([{"type": "end_turn"}, -4]);
        assert!(crate::runcheck::verify(&json!({"mission": "hard-rain", "log": bad})).is_err());
        assert!(crate::runcheck::verify(&json!({"mission": "nope", "log": []})).is_err());
        assert!(crate::runcheck::verify(&json!({"mission": "hard-rain"})).is_err());
    }

    #[test]
    fn playtest_digests() {
        let runs: Vec<_> = (1..=6).flat_map(|seed| [playtest_digest(seed, 25, false), playtest_digest(seed, 25, true)]).collect();
        std::println!("playtest digests: {runs:?}");
    }

    #[test]
    fn a_landing_party_follows_the_port() {
        use UnitType as U;
        let mut s = campaign_start();
        while s.day < 6 || s.current != PLAYER { end_turn(&mut s); }
        assert!(!s.campaign.as_ref().unwrap().events.contains(&String::from("landing")), "not before the port is ours");
        s.buildings.get_mut(&PORT).unwrap().owner = Some(PLAYER);
        end_turn(&mut s);
        let r = end_turn(&mut s);
        assert_eq!(r.events, vec![String::from("landing")]);
        assert!(r.shown.contains(&9));
        let c = s.campaign.clone().unwrap();
        let landed: Vec<_> = c.marked.iter().filter(|m| m.0 == "landing").collect();
        let kinds = |k| landed.iter().filter(|m| s.units[&m.1].kind == k).count();
        assert_eq!((kinds(U::Lander), kinds(U::Infantry), kinds(U::Mech)), (1, 2, 1));
        let lander = landed.iter().map(|m| &s.units[&m.1]).find(|u| u.kind == U::Lander).unwrap();
        assert_eq!((lander.cargo.len(), (lander.x, lander.y)), (2, (9, 14)));
        // Once only.
        end_turn(&mut s);
        assert!(end_turn(&mut s).events.is_empty());
        // Every landed unit destroyed: +3,000.
        let before = s.clone();
        s.units.retain(|id, _| !landed.iter().any(|m| m.1 == *id));
        let r = campaign_after(&before, &Action::EndTurn, &mut s);
        assert!(r.completed.contains(&(9, 3000)), "{r:?}");
    }

    #[test]
    fn the_campaign_can_be_won_with_the_landing() {
        let runs: Vec<(Option<u32>, usize)> = (1..=6).map(|seed| playtest_with(seed, 25, true)).collect();
        std::println!("campaign with the landing: (win day, fewest units on days 3-6) {runs:?}");
        assert!(runs.iter().filter(|r| r.0.is_some()).count() >= 5, "{runs:?}");
    }

    /// Megabase reinforcements come out of free doors only (announced either way); the turrets
    /// hit units on the doors from the armor phase; the reveal's Cruiser carries two B-Copters.
    #[test]
    fn reinforcements_use_the_doors_and_turrets_guard_them() {
        use UnitType as U;
        let mut s = campaign_start();
        while s.day < 4 || s.current != PLAYER { end_turn(&mut s); }
        // Orange Star on two of the three doors when the Infantry phase comes (day 5).
        let ids: Vec<UnitId> = s.units.values().filter(|u| u.owner == PLAYER).map(|u| u.id).take(2).collect();
        for (id, d) in ids.iter().zip(doors(&s)) { let u = s.units.get_mut(id).unwrap(); (u.x, u.y) = d; }
        // A sealed door offers no Capture (holding it is the only thing to do there).
        let on_door = |a: &Action| matches!(a, Action::Move { then: Then::Capture, path, .. } if doors(&s).contains(path.last().unwrap()));
        assert!(!crate::actions::legal_actions(&s).iter().any(on_door));
        end_turn(&mut s);
        let r = end_turn(&mut s);
        assert_eq!(r.phase, Some(2));
        assert_eq!(r.arrived.len(), 1, "{r:?}");
        assert_eq!(r.arrived[0].1, doors(&s)[2].0);
        assert_eq!(r.news, vec![String::from("Black Hole reinforcements: an Infantry rolled out of the megabase.")]);
        assert_eq!(unit_list(&[U::Tank, U::BCopter, U::BCopter, U::Infantry, U::Infantry]), "a Tank, two B-Copters and two Infantry");
        // Every door taken: nothing comes out, and the orders say why.
        let third = s.units.values().find(|u| u.owner == TARGETS && (u.x, u.y) == doors(&s)[2]).unwrap().id;
        s.units.remove(&third);
        let spare = s.units.keys().max().unwrap() + 1;
        let d = doors(&s)[2];
        s.units.insert(spare, unit(spare, PLAYER, U::Infantry, d.0, d.1));
        let mut news = vec![];
        let mut cruiser = None;
        while s.day < 7 || s.current != PLAYER {
            let r = end_turn(&mut s);
            news.extend(r.news.clone());
            if r.revealed { cruiser = s.units.values().find(|u| u.owner == TARGETS && u.kind == U::Cruiser).cloned(); }
        }
        assert!(news.iter().any(|n| n.contains("kept Black Hole's reinforcements in")), "{news:?}");
        let cruiser = cruiser.expect("the reveal's Cruiser");
        assert_eq!(cruiser.cargo.iter().map(|id| s.units[id].kind).collect::<Vec<_>>(), vec![U::BCopter, U::BCopter]);
        // Armor phase (day 7): on Black Hole's turn the turrets take 2 HP off each unit on a door.
        let ids: Vec<UnitId> = ids.iter().copied().chain([spare]).collect();
        let hp: Vec<u8> = ids.iter().map(|id| s.units[id].hp.hi).collect();
        let r = end_turn(&mut s);
        assert_eq!(r.hit.len(), 3, "{r:?}");
        assert!(ids.iter().zip(&hp).all(|(id, &h)| s.units[id].hp.hi == h.saturating_sub(20).max(10)));
        assert!(r.news.iter().any(|n| n.contains("turrets hit 3")), "{:?}", r.news);
    }

    /// Day 11, Sturm in command: a Piperunner comes down the pipe from the north edge. It rides the
    /// pipe (through the seam) to the bend by the megabase; Orange Star can hit the seam from beside
    /// it, and a broken seam cuts the pipe.
    #[test]
    fn a_piperunner_comes_down_the_pipe() {
        use UnitType as U;
        let mut s = campaign_start();
        let mut arrived = vec![];
        let mut news = vec![];
        while s.day < 11 || s.current != PLAYER {
            if s.day < 11 { s.units.retain(|_, u| u.owner == PLAYER); }   // keep Orange Star alive
            let r = end_turn(&mut s);
            if s.day >= 11 { arrived.extend(r.arrived.clone()); news.extend(r.events.clone()); }
        }
        assert_eq!(s.campaign.as_ref().unwrap().phase, 5);
        assert!(arrived.contains(&(U::Piperunner, 7, 0)), "{arrived:?}");
        assert!(news.iter().any(|e| e == "pipeline"), "{news:?}");   // its news and Sturm's line
        let pr = s.units.values().find(|u| u.kind == U::Piperunner).unwrap().clone();
        assert_eq!((pr.x, pr.y, pr.owner), (7, 0, TARGETS));
        // Its reach on its turn: the seam and the bend, nothing off the pipe.
        s.current = TARGETS;
        s.units.get_mut(&pr.id).unwrap().moved = false;
        let ends: std::collections::BTreeSet<crate::actions::Pos> = legal_actions(&s).iter().filter_map(|a| match a {
            Action::Move { unit, path, .. } if *unit == pr.id => path.last().copied(), _ => None }).collect();
        assert_eq!(ends, [(7, 0), (7, 1), (7, 2)].into_iter().collect(), "{ends:?}");
        // Orange Star beside the seam can attack it; broken, the pipe is cut.
        s.current = PLAYER;
        let spare = s.units.keys().max().unwrap() + 1;
        s.units.insert(spare, unit(spare, PLAYER, U::Tank, 8, 1));
        assert!(legal_actions(&s).iter().any(|a| matches!(a, Action::Move { unit, then: Then::AttackSeam { target: (7, 1) }, .. } if *unit == spare)));
        s.buildings.get_mut(&(7, 1)).unwrap().terrain = 116;
        let i = 7 + s.width as usize;
        s.terrain[i] = 116;
        s.current = TARGETS;
        assert!(!legal_actions(&s).iter().any(|a| matches!(a, Action::Move { unit, path, .. } if *unit == pr.id && path.len() > 1)));
    }

    /// After the reveal the megabase retools: its doors build nothing for a phase, the islet's port
    /// and airport build ships and copters (per-building quotas).
    #[test]
    fn the_islet_builds_ships_and_copters_after_the_reveal() {
        use UnitType as U;
        let mut s = campaign_start();
        while s.campaign.as_ref().unwrap().phase < 3 { end_turn(&mut s); }
        crate::sim::step(&mut s, &Action::EndTurn, &mut |lo: i32, _| lo).unwrap();   // Black Hole's turn
        let menu = |s: &State, at| crate::actions::build_menu(s, at).into_iter().map(|(k, _)| k).collect::<Vec<_>>();
        assert!(menu(&s, doors(&s)[0]).is_empty());
        assert_eq!(menu(&s, (11, 4)), vec![U::Lander, U::Cruiser]);
        assert_eq!(menu(&s, (12, 4)), vec![U::TCopter, U::BCopter]);
        assert!(s.quota_allows(TARGETS, U::Lander) && !s.quota_allows(TARGETS, U::Tank));
        s.player_mut(TARGETS).unwrap().funds = 20_000;
        let builds: Vec<_> = legal_actions(&s).into_iter().filter(|a| matches!(a, Action::Build { .. })).collect();
        assert!(builds.iter().all(|a| matches!(a, Action::Build { at, .. } if *at == (11, 4) || *at == (12, 4))), "{builds:?}");
    }

    /// Black Hole's islet produces after the reveal (the greedy baseline on both sides).
    #[test]
    fn black_hole_builds_on_its_islet() {
        let islet = [(11u16, 4u16), (12, 4)];
        let mut found = vec![];
        for seed in 1..=3u32 {
            let mut s = campaign_start();
            let mut x = seed.wrapping_mul(2654435761) | 1;
            let mut luck = move |lo: i32, hi: i32| { x ^= x << 13; x ^= x >> 17; x ^= x << 5; lo + (x % ((hi - lo + 1) as u32)) as i32 };
            for _ in 0..3000 {
                if crate::sim::winner(&s).is_some() || s.day > 12 { break; }
                let a = if s.current == PLAYER || campaign_acts(&s) { crate::baseline::choose(&s) } else { Action::EndTurn };
                if let Action::Build { at, kind } = &a { if s.current == TARGETS && islet.contains(at) { found.push((s.day, *kind)); } }
                let (turn, before) = (s.current, s.clone());
                crate::sim::step(&mut s, &a, &mut luck).unwrap();
                campaign_after(&before, &a, &mut s);
                if s.current != turn { campaign_turn_start(&mut s); }
            }
        }
        std::println!("islet builds (day, unit): {found:?}");
        assert!(!found.is_empty());
    }

    #[test]
    fn the_campaign_can_be_won() {
        // Win days over a few luck seeds (cargo test -- --nocapture shows them).
        let runs: Vec<(Option<u32>, usize)> = (1..=6).map(|seed| playtest(seed, 25)).collect();
        std::println!("campaign: (win day, fewest units on days 3-6) {runs:?}");
        assert!(runs.iter().filter(|r| r.0.is_some()).count() >= 5, "{runs:?}");
        assert!(runs.iter().all(|r| r.1 >= 4), "the early days are survivable: {runs:?}");
    }

    #[test]
    fn matchups_follow_the_damage_chart_and_luck() {
        let s = sandbox("No CO", "No CO");
        // Tank on Tank: 55% base, plain gives one star: 55 * 0.9 = 49.5 -> 49, plus luck 0..9.
        let (lo, hi) = matchup(&s, PLAYER, UnitType::Tank, TARGETS, UnitType::Tank).unwrap();
        assert!(lo < hi && hi - lo <= 10, "{lo}-{hi}");
        assert_eq!(matchup(&s, PLAYER, UnitType::Infantry, TARGETS, UnitType::Fighter), None);
        assert_eq!(matchup(&s, PLAYER, UnitType::APC, TARGETS, UnitType::Tank), None);
        // A CO's boost shows: Max's direct units hit harder.
        let max = sandbox("Max", "No CO");
        let (mlo, _) = matchup(&max, PLAYER, UnitType::Tank, TARGETS, UnitType::Tank).unwrap();
        assert!(mlo > lo);
    }
}
