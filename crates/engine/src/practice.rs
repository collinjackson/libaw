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
        'S' => (111, None),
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
                    buildings.insert((x as u16, y as u16), Building { terrain: tid, owner, capture: 20 });
                }
                tid
            };
            terrain[y * w + x] = tid;
        }
    }
    let units = UNITS.iter().enumerate()
        .map(|(i, &(owner, kind, x, y))| (i as UnitId + 1, unit(i as UnitId + 1, owner, kind, x + origin.0, y + origin.1)))
        .collect();
    State {
        width: w as u16,
        height: h as u16,
        terrain,
        buildings,
        units,
        players: vec![player(PLAYER, 1, co, FUNDS), player(TARGETS, 2, target_co, TARGET_FUNDS)],
        current: PLAYER,
        day: 1,
        funds_per_property: 1000,
        weather: 'C',
        weather_setting: WeatherSetting::Clear,
        weather_seed: 0,
        move_override: BTreeMap::new(),
        // No CO powers: a first lesson in units and damage (Plan this turn keeps a game's powers).
        powers: false,
        seams: false,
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

/// The practice campaign: one game on this map that escalates. Black Hole idles for the first
/// days, then fights with what it has, then its megabase starts building (Infantry, then armor),
/// ending at full strength under Sturm. Orange Star starts with Infantry and Mechs to build and
/// unlocks more by completing objectives, each of which also wires it funds. The win is the
/// usual one: capture a megabase door, or rout Black Hole (once it can build; before that its
/// outposts falling only quiets the board). `campaign_turn_start` and `campaign_after` drive it,
/// as `keep_going` drives the sandbox; every rule is still `sim::step`'s.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Campaign {
    /// The phase Black Hole is in (an index into PHASES).
    pub phase: u8,
    /// Black Hole units Orange Star has destroyed.
    pub kills: u32,
    /// Missile silos Orange Star has launched.
    pub launches: u32,
    /// Objectives completed (OBJECTIVES' ids).
    pub done: Vec<u8>,
    /// Where the practice map's top-left corner lies on the campaign's map (the battlefield; its
    /// megabase, doors and free units are placed from here).
    #[serde(default)]
    pub origin: (u16, u16),
    /// The part of the map in play (x, y, w, h); None: all of it. Outside it the map is off
    /// limits: `State::in_bounds` says no, so nothing moves, shoots, unloads or lands there; its
    /// buildings are neutral until revealed (no income, no builds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<(u16, u16, u16, u16)>,
    /// EVENTS that have happened (ids), and the units each put on the board (event id, unit id).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub marked: Vec<(u8, UnitId)>,
}

/// One of Black Hole's phases: it starts at the start of Orange Star's turn on `day`, or once
/// Orange Star has destroyed `kills` units, whichever comes first.
#[derive(Clone, Copy, Debug)]
pub struct Phase {
    pub day: u32,
    pub kills: Option<u32>,
    /// Whether Black Hole moves (the greedy baseline) or only ends its turns.
    pub acts: bool,
    /// What it may build (None: anything), and its income a day (None: its properties', 4,000).
    pub builds: Option<&'static [UnitType]>,
    pub income: Option<i64>,
    pub co: &'static str,
    /// Units that roll out of the megabase as the phase starts.
    pub free: &'static [(UnitType, u16, u16)],
    /// The Field Orders' news, and Sturm's line.
    pub news: &'static str,
    pub line: &'static str,
    /// Whether the rest of the map comes into play as the phase starts (`Campaign::region` goes,
    /// REVEAL_GRANTS become Black Hole's).
    pub reveal: bool,
}

pub const PHASES: [Phase; 6] = [
    Phase { day: 1, kills: None, acts: false, builds: Some(&[]), income: Some(0), co: "No CO", free: &[], news: "", line: "", reveal: false },
    Phase { day: 3, kills: None, acts: true, builds: Some(&[]), income: Some(0), co: "No CO", free: &[],
        news: "Black Hole is on the move: its units now attack, and a unit you attack shoots back if it survives. Woods and mountains cut the damage a unit takes.",
        line: "Enough waiting. Black Hole advances!", reveal: false },
    Phase { day: 5, kills: Some(3), acts: true, builds: Some(&[UnitType::Infantry]), income: Some(2000), co: "No CO",
        free: &[(UnitType::Infantry, 2, 3), (UnitType::Infantry, 3, 3), (UnitType::Infantry, 4, 3)],
        news: "The megabase has started building Infantry (2,000 G a day), and three have come out at its doors. A unit standing on a door stops that door building.",
        line: "The megabase wakes. Infantry, roll out!", reveal: false },
    Phase { day: 6, kills: Some(6), acts: true, builds: Some(&[UnitType::Infantry]), income: Some(2000), co: "No CO",
        free: &[(UnitType::Cruiser, 8, 3)],
        news: "The fog lifts: our scouts report a harbor and an airfield to the south. We're on an island! Take the port and the airport for ships and planes. Black Hole holds a port across the water to the east.",
        line: "So you found the sea. My navy has been waiting.", reveal: true },
    Phase { day: 7, kills: Some(10), acts: true, builds: Some(&[UnitType::Infantry, UnitType::Tank, UnitType::BCopter]), income: Some(3000), co: "No CO",
        free: &[(UnitType::Tank, 2, 3)],
        news: "Black Hole's megabase now builds Tanks and B-Copters (3,000 G a day), and a Tank has rolled out.",
        line: "Armor! Copters! Now it gets interesting.", reveal: false },
    Phase { day: 10, kills: None, acts: true, builds: None, income: None, co: "Sturm", free: &[(UnitType::BCopter, 3, 3)],
        news: "Sturm has taken command himself: full production at 4,000 G a day, and his troops take our fire well and cross any ground like road.",
        line: "Enough games. I'll handle you personally.", reveal: false },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Goal {
    Launch(u32), Kills(u32), Day(u32), Door, Capture(u16, u16),
    /// Every unit an event put on the board destroyed (the event has happened).
    Wipe(u8),
}

/// Something that happens once, apart from the phases: from phase `after`, at the start of Orange
/// Star's turn once `when` holds, Black Hole's units `free` (kind, square on the map; a square
/// taken: the nearest free one) arrive, with `cargo` (index into `free`, kind) aboard; the orders
/// get `news`, Sturm says `line`, and objectives with this `event` join the orders.
#[derive(Clone, Copy, Debug)]
pub struct Event {
    pub id: u8,
    pub after: u8,
    pub when: Goal,
    pub free: &'static [(UnitType, u16, u16)],
    pub cargo: &'static [(usize, UnitType)],
    pub news: &'static str,
    pub line: &'static str,
}

pub const EVENTS: [Event; 1] = [
    Event { id: 1, after: 3, when: Goal::Capture(PORT.0, PORT.1),
        free: &[(UnitType::Lander, 9, 14), (UnitType::Infantry, 9, 13)], cargo: &[(0, UnitType::Infantry), (0, UnitType::Mech)],
        news: "A Black Hole landing party has beached on our south shore: a Lander with troops aboard, and more already ashore. Throw them back into the sea.",
        line: "Did you think the sea only works one way?" },
];

/// An objective in the Field Orders: shown from phase `shown`, completing it wires `reward` and
/// unlocks `unlocks` for Orange Star to build.
#[derive(Clone, Copy, Debug)]
pub struct Objective {
    pub id: u8,
    pub text: &'static str,
    pub reward: i64,
    /// The phase it joins the orders in, and the event it waits for (0: none).
    pub shown: u8,
    pub event: u8,
    pub goal: Goal,
    pub unlocks: &'static [UnitType],
}

/// Whether objective `o` is in the orders.
pub fn shown(c: &Campaign, o: &Objective) -> bool {
    o.shown <= c.phase && (o.event == 0 || c.events.contains(&o.event))
}

/// The phase from which the megabase's doors can be captured (they're sealed before).
pub const DOORS_OPEN: u8 = 5;

/// Whether `at` is a megabase door the campaign still has sealed.
pub fn sealed(s: &State, at: (u16, u16)) -> bool {
    s.campaign.as_ref().is_some_and(|c| c.phase < DOORS_OPEN) && doors(s).contains(&at)
}

/// What Orange Star builds from the start.
pub const STARTER: [UnitType; 2] = [UnitType::Infantry, UnitType::Mech];
pub const CAMPAIGN_FUNDS: i64 = 8_000;

pub const OBJECTIVES: [Objective; 9] = {
    use UnitType as U;
    [
        Objective { id: 1, text: "Launch a silo", reward: 2000, shown: 0, event: 0, goal: Goal::Launch(1), unlocks: &[] },
        Objective { id: 2, text: "Destroy 3 Black Hole units", reward: 4000, shown: 0, event: 0, goal: Goal::Kills(3), unlocks: &[U::Tank, U::Artillery, U::Recon] },
        Objective { id: 3, text: "Survive to day 4", reward: 3000, shown: 1, event: 0, goal: Goal::Day(4), unlocks: &[U::Tank, U::Artillery, U::Recon] },
        Objective { id: 4, text: "Destroy 8 Black Hole units", reward: 5000, shown: 2, event: 0, goal: Goal::Kills(8), unlocks: &[U::AntiAir, U::BCopter, U::APC] },
        Objective { id: 5, text: "Survive to day 9", reward: 6000, shown: 2, event: 0, goal: Goal::Day(9), unlocks: &[U::MdTank, U::Rocket] },
        Objective { id: 7, text: "Capture the harbor's port", reward: 4000, shown: 3, event: 0, goal: Goal::Capture(PORT.0, PORT.1), unlocks: &[U::Lander, U::Cruiser, U::Sub] },
        Objective { id: 8, text: "Capture the airfield", reward: 4000, shown: 3, event: 0, goal: Goal::Capture(AIRPORT.0, AIRPORT.1), unlocks: &[U::TCopter, U::BCopter, U::Fighter] },
        Objective { id: 9, text: "Repel the landing", reward: 3000, shown: 3, event: 1, goal: Goal::Wipe(1), unlocks: &[] },
        Objective { id: 6, text: "Capture a megabase door", reward: 0, shown: DOORS_OPEN, event: 0, goal: Goal::Door, unlocks: &[] },
    ]
};

/// The campaign's map: the practice map (`#`, ISLAND_AT) is the north of an island, with a coast
/// to the south (a neutral port, airport and two cities) and Black Hole's islet across the water
/// to the east (neutral until REVEAL_GRANTS makes it Black Hole's). Only the battlefield is in
/// play until the reveal phase. Legend as MAP's, plus `~` sea, `s` shoal, `n` city, `a` airport,
/// `q` port (neutral).
const ISLAND: [&str; 16] = [
    "~~~~~~~~~~~~~",
    "~~########~~~",
    "~~########~~~",
    "~~########~s~",
    "~~########~qa",
    "~~########~fn",
    "~~########~~~",
    "~~########~~~",
    "~~########~~~",
    "~~########~~~",
    "~~########~~~",
    "~~########~~~",
    "~s.r.n..r.s~~",
    "~sarrrrrr.s~~",
    "~~s..n.q.s~~~",
    "~~~~~~~~~~~~~",
];
pub const ISLAND_AT: (u16, u16) = (2, 1);
/// The coast's port and airport (the reveal's objectives).
pub const PORT: (u16, u16) = (7, 14);
pub const AIRPORT: (u16, u16) = (2, 13);
/// Black Hole's islet: its buildings become Black Hole's at the reveal (terrain ids: BH port,
/// airport, city).
pub const REVEAL_GRANTS: [(u16, u16, u16); 3] = [(11, 4, 94), (12, 4, 93), (12, 5, 91)];

/// The campaign at day 1, Orange Star to move.
pub fn campaign_start() -> State {
    let rows: Vec<Vec<char>> = ISLAND.iter().enumerate().map(|(y, r)| r.chars().enumerate().map(|(x, ch)| {
        if ch != '#' { return ch; }
        MAP[y - ISLAND_AT.1 as usize].as_bytes()[x - ISLAND_AT.0 as usize] as char
    }).collect()).collect();
    let mut s = on_map(&rows, ISLAND_AT, "No CO", "No CO");
    s.player_mut(PLAYER).unwrap().funds = CAMPAIGN_FUNDS;
    let (w, h) = (MAP[0].len() as u16, MAP.len() as u16);
    s.campaign = Some(Campaign { origin: ISLAND_AT, region: Some((ISLAND_AT.0, ISLAND_AT.1, w, h)), ..Campaign::default() });
    set_quotas(&mut s);
    s
}

/// Where the practice map's top-left corner lies on `s`'s map ((0, 0) but in the campaign).
pub fn origin(s: &State) -> (u16, u16) {
    s.campaign.as_ref().map_or((0, 0), |c| c.origin)
}

/// The megabase's doors on `s`'s map.
pub fn doors(s: &State) -> [(u16, u16); 3] {
    let o = origin(s);
    MEGABASE_DOORS.map(|(x, y)| (x + o.0, y + o.1))
}

/// The quotas from the campaign's phase and objectives done.
fn set_quotas(s: &mut State) {
    let Some(c) = &s.campaign else { return };
    let ph = PHASES[c.phase as usize];
    let mut mine: Vec<UnitType> = STARTER.to_vec();
    for o in OBJECTIVES.iter().filter(|o| c.done.contains(&o.id)) {
        for &k in o.unlocks { if !mine.contains(&k) { mine.push(k); } }
    }
    s.quotas = vec![crate::state::Quota { player: PLAYER, builds: mine, income: None }];
    if let Some(b) = ph.builds {
        s.quotas.push(crate::state::Quota { player: TARGETS, builds: b.to_vec(), income: ph.income });
    } else if let Some(i) = ph.income {
        s.quotas.push(crate::state::Quota { player: TARGETS, builds: crate::data::tables().units().map(|(k, _)| k).collect(), income: Some(i) });
    }
}

/// What happened to the campaign: a new phase, objectives completed (id, reward), objectives
/// newly in the orders, units the megabase rolled out.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Report {
    pub phase: Option<u8>,
    pub completed: Vec<(u8, i64)>,
    pub shown: Vec<u8>,
    pub built: Vec<UnitType>,
    /// The rest of the map came into play.
    pub revealed: bool,
    /// EVENTS that happened.
    pub events: Vec<u8>,
}

fn complete(s: &mut State, id: u8, r: &mut Report) {
    let Some(o) = OBJECTIVES.iter().find(|o| o.id == id) else { return };
    let c = s.campaign.as_mut().unwrap();
    if c.done.contains(&id) { return; }
    c.done.push(id);
    s.player_mut(PLAYER).unwrap().funds += o.reward;
    r.completed.push((id, o.reward));
}

/// Whether a goal is met.
fn met(s: &State, c: &Campaign, g: Goal) -> bool {
    match g {
        Goal::Launch(n) => c.launches >= n,
        Goal::Kills(n) => c.kills >= n,
        Goal::Day(n) => s.current == PLAYER && s.day >= n,
        Goal::Door => false,
        Goal::Capture(x, y) => s.buildings.get(&(x, y)).and_then(|b| b.owner) == Some(PLAYER),
        Goal::Wipe(e) => c.events.contains(&e) && !c.marked.iter().any(|&(m, id)| m == e && s.units.contains_key(&id)),
    }
}

/// Objectives whose counters are met, done now.
fn check(s: &mut State, r: &mut Report) {
    let Some(c) = s.campaign.clone() else { return };
    for o in OBJECTIVES.iter().filter(|o| shown(&c, o)) {
        if met(s, &c, o.goal) { complete(s, o.id, r); }
    }
    set_quotas(s);
}

/// Events whose time has come, at the start of Orange Star's turn.
fn fire_events(s: &mut State, r: &mut Report) {
    for e in EVENTS {
        let c = s.campaign.clone().unwrap();
        if c.events.contains(&e.id) || c.phase < e.after || !met(s, &c, e.when) { continue; }
        let placed = place_ids(s, e.free, (0, 0));
        for &(i, kind) in e.cargo {
            let Some(&(_, tid)) = placed.get(i) else { continue };
            let (x, y) = { let t = &s.units[&tid]; (t.x, t.y) };
            let id = s.units.keys().max().copied().unwrap_or(0) + 1;
            let mut u = unit(id, TARGETS, kind, x, y);
            u.moved = true;
            u.carried_by = Some(tid);
            s.units.insert(id, u);
            s.units.get_mut(&tid).unwrap().cargo.push(id);
            s.campaign.as_mut().unwrap().marked.push((e.id, id));
            r.built.push(kind);
        }
        let cm = s.campaign.as_mut().unwrap();
        cm.events.push(e.id);
        cm.marked.extend(placed.iter().map(|&(_, id)| (e.id, id)));
        r.built.extend(placed.iter().map(|&(k, _)| k));
        r.events.push(e.id);
        r.shown.extend(OBJECTIVES.iter().filter(|o| o.event == e.id && o.shown <= cm.phase).map(|o| o.id));
    }
}

/// Whether Black Hole moves this turn (else it only ends its turns).
pub fn campaign_acts(s: &State) -> bool {
    s.campaign.as_ref().is_none_or(|c| PHASES[c.phase as usize].acts)
}

/// At the start of each turn of the campaign. On Orange Star's turn: a new phase if its day (or
/// kill count) has come (Black Hole's CO, quotas and free units), "survive" objectives done,
/// objectives newly shown.
pub fn campaign_turn_start(s: &mut State) -> Report {
    let mut r = Report::default();
    if s.campaign.is_none() || s.current != PLAYER { return r; }
    let phase0 = s.campaign.as_ref().unwrap().phase;
    loop {
        let c = s.campaign.as_ref().unwrap();
        let Some(next) = PHASES.get(c.phase as usize + 1) else { break };
        if !(s.day >= next.day || next.kills.is_some_and(|k| c.kills >= k)) { break; }
        s.campaign.as_mut().unwrap().phase += 1;
        r.phase = Some(s.campaign.as_ref().unwrap().phase);
        let bh = s.player_mut(TARGETS).unwrap();
        let co = player(TARGETS, bh.order, next.co, bh.funds);
        (bh.co, bh.cop_cost, bh.scop_cost) = (co.co, co.cop_cost, co.scop_cost);
        if next.reveal {
            s.campaign.as_mut().unwrap().region = None;
            for (x, y, t) in REVEAL_GRANTS {
                if let Some(b) = s.buildings.get_mut(&(x, y)) { b.terrain = t; b.owner = Some(TARGETS); }
            }
            r.revealed = true;
        }
        r.built.extend(place(s, next.free));
    }
    let c = s.campaign.as_ref().unwrap();
    r.shown = OBJECTIVES.iter().filter(|o| r.phase.is_some() && o.shown > phase0 && shown(c, o)).map(|o| o.id).collect();
    fire_events(s, &mut r);
    check(s, &mut r);
    r
}

/// After each action of the campaign (`before` the action, `s` after it): Orange Star's kills
/// and launches counted, objectives done (funds wired), and Black Hole kept in the game while it
/// can't build (its outposts falling doesn't end it then; losing the megabase does).
pub fn campaign_after(before: &State, a: &crate::actions::Action, s: &mut State) -> Report {
    use crate::actions::{Action, Then};
    let mut r = Report::default();
    if s.campaign.is_none() { return r; }
    let joined = matches!(a, Action::Move { then: Then::Join, unit, .. } if before.units.get(unit).is_some_and(|u| u.owner == TARGETS));
    let lost = before.units.values().filter(|u| u.owner == TARGETS && !s.units.contains_key(&u.id)).count() as u32;
    let c = s.campaign.as_mut().unwrap();
    if !joined { c.kills += lost; }
    if before.current == PLAYER && matches!(a, Action::Move { then: Then::Launch { .. }, .. }) { c.launches += 1; }
    let builds = PHASES[c.phase as usize].builds.is_none_or(|b| !b.is_empty());
    let held = doors(s).iter().all(|d| s.buildings.get(d).and_then(|b| b.owner) == Some(TARGETS));
    if !builds && held {
        if let Some(p) = s.player_mut(TARGETS) { p.eliminated = false; }
    }
    check(s, &mut r);
    r
}

/// Orange Star's units still locked, with the first objective (not done) that unlocks each.
pub fn campaign_locked(s: &State) -> Vec<(UnitType, &'static str)> {
    let Some(c) = &s.campaign else { return vec![] };
    let mut out: Vec<(UnitType, &'static str)> = vec![];
    for o in OBJECTIVES.iter().filter(|o| !c.done.contains(&o.id)) {
        for &k in o.unlocks {
            if !s.quota_allows(PLAYER, k) && !out.iter().any(|(x, _)| *x == k) { out.push((k, o.text)); }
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
        assert!(campaign_locked(&s).contains(&(U::Tank, "Destroy 3 Black Hole units")));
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
        let mut s = campaign_start();
        let mut handed = false;
        let mut x = seed.wrapping_mul(2654435761) | 1;
        let mut luck = move |lo: i32, hi: i32| { x ^= x << 13; x ^= x >> 17; x ^= x << 5; lo + (x % ((hi - lo + 1) as u32)) as i32 };
        let enemy_value = |s: &State, at: (u16, u16)| s.units.values().filter(|u| u.owner == TARGETS && crate::rules::dist((u.x, u.y), at) <= 2)
            .map(|u| u.kind.info().cost as i64 * u.hp.display_hi() as i64).sum::<i64>();
        let mut low = usize::MAX;
        let (oy, doors) = (origin(&s).1, doors(&s));
        for _ in 0..4000 {
            if let Some(w) = crate::sim::winner(&s) { return ((w == PLAYER.to_string()).then_some(s.day), low); }
            if s.day > max { return (None, low); }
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
            crate::sim::step(&mut s, &a, &mut luck).unwrap();
            campaign_after(&before, &a, &mut s);
            if s.current != turn { campaign_turn_start(&mut s); }
        }
        (None, low)
    }

    #[test]
    fn a_landing_party_follows_the_port() {
        use UnitType as U;
        let mut s = campaign_start();
        while s.day < 6 || s.current != PLAYER { end_turn(&mut s); }
        assert!(s.campaign.as_ref().unwrap().events.is_empty(), "not before the port is ours");
        s.buildings.get_mut(&PORT).unwrap().owner = Some(PLAYER);
        end_turn(&mut s);
        let r = end_turn(&mut s);
        assert_eq!(r.events, vec![1]);
        assert!(r.shown.contains(&9));
        let c = s.campaign.clone().unwrap();
        let kinds = |k| c.marked.iter().filter(|m| s.units[&m.1].kind == k).count();
        assert_eq!((kinds(U::Lander), kinds(U::Infantry), kinds(U::Mech)), (1, 2, 1));
        let lander = c.marked.iter().map(|m| &s.units[&m.1]).find(|u| u.kind == U::Lander).unwrap();
        assert_eq!((lander.cargo.len(), (lander.x, lander.y)), (2, (9, 14)));
        // Once only.
        end_turn(&mut s);
        assert!(end_turn(&mut s).events.is_empty());
        // Every landed unit destroyed: +3,000.
        let before = s.clone();
        s.units.retain(|id, _| !c.marked.iter().any(|m| m.1 == *id));
        let r = campaign_after(&before, &Action::EndTurn, &mut s);
        assert!(r.completed.contains(&(9, 3000)), "{r:?}");
    }

    #[test]
    fn the_campaign_can_be_won_with_the_landing() {
        let runs: Vec<(Option<u32>, usize)> = (1..=6).map(|seed| playtest_with(seed, 25, true)).collect();
        std::println!("campaign with the landing: (win day, fewest units on days 3-6) {runs:?}");
        assert!(runs.iter().filter(|r| r.0.is_some()).count() >= 5, "{runs:?}");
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
