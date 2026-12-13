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
    let (w, h) = (rows[0].len(), rows.len());
    let mut terrain = vec![1u16; w * h];
    let mut buildings = BTreeMap::new();
    for (y, row) in rows.iter().enumerate() {
        for (x, &ch) in row.iter().enumerate() {
            let tid = if ch == 'r' {
                road_id(&rows, x, y)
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
        .map(|(i, &(owner, kind, x, y))| (i as UnitId + 1, unit(i as UnitId + 1, owner, kind, x, y)))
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
    let held = MEGABASE_DOORS.iter().all(|d| s.buildings.get(d).and_then(|b| b.owner) == Some(TARGETS));
    if s.current != TARGETS || s.day != 1 || !held {
        return vec![];
    }
    let mut built = vec![];
    let mut next = s.units.keys().max().copied().unwrap_or(0) + 1;
    for &(kind, x, y) in &MEGABASE_BUILDS {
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
        next += 1;
        built.push(kind);
    }
    built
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
        assert!(acts.iter().any(|a| matches!(a, Action::Move { then: Then::Launch { target: (3, 5) }, .. })));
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
