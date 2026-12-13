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

/// The player who practices (Orange Star) and the targets' owner (Black Hole, in a page's colors).
pub const PLAYER: PlayerId = 1;
pub const TARGETS: PlayerId = 2;
/// Funds the player starts with (and is topped up to each turn with `Restock::funds`).
pub const FUNDS: i64 = 50_000;

/// The map, ours (CC0, like libaw's art). Legend:
///   .  plain   f  wood   m  mountain   ~  sea   s  shoal (a beach: Landers land units there)
///   r  road (joined automatically)
///   n  neutral city
///   H  HQ   B  base   A  airport   P  port   C  city   (the player's, Orange Star)
///   c  city (the targets' owner: something to capture)
const MAP: [&str; 9] = [
    "mm..f..n..f.mm",
    ".H.rrrr....f..",
    ".B.r..rr..c...",
    ".A.r...r....n.",
    "...r.f.rrrrrr.",
    ".B.r...f...c..",
    "..Crrr.....m..",
    "s~Ps~~~~ss~~~s",
    "~~~~~~~~~~~~~~",
];

/// Units on the board at the start: (owner, kind, x, y).
const UNITS: [(PlayerId, UnitType, u16, u16); 15] = [
    // The player's: something to fire with on day 1 (built units wait a turn).
    (PLAYER, UnitType::Infantry, 4, 1),
    (PLAYER, UnitType::Mech, 4, 3),
    (PLAYER, UnitType::Tank, 5, 4),
    (PLAYER, UnitType::Artillery, 4, 5),
    (PLAYER, UnitType::AntiAir, 5, 6),
    (PLAYER, UnitType::BCopter, 2, 3),
    // Targets: a mix of ground, air and sea, all within reach of the units above.
    (TARGETS, UnitType::Infantry, 7, 1),
    (TARGETS, UnitType::Mech, 8, 2),
    (TARGETS, UnitType::Tank, 8, 4),
    (TARGETS, UnitType::Artillery, 9, 3),
    (TARGETS, UnitType::Recon, 8, 6),
    (TARGETS, UnitType::AntiAir, 7, 6),
    (TARGETS, UnitType::BCopter, 6, 2),
    (TARGETS, UnitType::TCopter, 9, 5),
    (TARGETS, UnitType::Lander, 6, 7),
];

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
        players: vec![player(PLAYER, 1, co, FUNDS), player(TARGETS, 2, target_co, 0)],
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
        // No pipes on this map: a Piperunner could never move.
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

    fn attacks(s: &State) -> Vec<(u16, u16)> {
        legal_actions(s).into_iter().filter_map(|a| match a {
            Action::Move { then: Then::Attack { target }, .. } => Some(target),
            _ => None,
        }).collect()
    }

    #[test]
    fn day_one_has_targets_in_reach_and_every_factory_builds() {
        let s = sandbox("Andy", "No CO");
        let hit = attacks(&s);
        for u in s.units.values().filter(|u| u.owner == TARGETS) {
            assert!(hit.contains(&(u.x, u.y)), "{:?} at ({}, {}) is out of reach", u.kind, u.x, u.y);
        }
        let builds: Vec<UnitType> = legal_actions(&s).into_iter().filter_map(|a| match a {
            Action::Build { kind, .. } => Some(kind),
            _ => None,
        }).collect();
        for k in [UnitType::Infantry, UnitType::Neotank, UnitType::Fighter, UnitType::Bomber, UnitType::Battleship, UnitType::Carrier] {
            assert!(builds.contains(&k), "can't build {k:?}");
        }
        assert!(!builds.contains(&UnitType::Piperunner), "no pipes here");
        assert!(s.player(PLAYER).unwrap().co == Co::from_name("Andy").unwrap());
    }

    #[test]
    fn the_targets_pass_and_the_game_never_ends() {
        let start = sandbox("No CO", "No CO");
        let mut s = start.clone();
        let mut luck = |_: i32, hi: i32| hi;
        // Clear the board of targets by hand: the last one falling would rout Blue Moon.
        let ids: Vec<UnitId> = s.units.values().filter(|u| u.owner == TARGETS).map(|u| u.id).collect();
        for id in &ids[1..] {
            s.units.remove(id);
        }
        // Fire at the last target until it falls.
        for _ in 0..6 {
            let Some(a) = legal_actions(&s).into_iter().find(|a| matches!(a, Action::Move { then: Then::Attack { .. }, .. })) else { break };
            crate::sim::step(&mut s, &a, &mut luck).unwrap();
            if !s.units.values().any(|u| u.owner == TARGETS) {
                break;
            }
        }
        assert!(!s.units.values().any(|u| u.owner == TARGETS), "the last target should have fallen");
        assert!(crate::sim::winner(&s).is_some(), "without restocking, the rout rule ends the game");
        assert!(keep_going(&mut s, &start, PLAYER, false, Restock::default()));
        assert_eq!(crate::sim::winner(&s), None);
        assert_eq!(s.units.values().filter(|u| u.owner == TARGETS).count(), ids.len());
        // End the turn; the targets pass; it's the player's turn again, a new day, units ready.
        crate::sim::step(&mut s, &Action::EndTurn, &mut luck).unwrap();
        assert_eq!(s.current, TARGETS);
        crate::sim::step(&mut s, &Action::EndTurn, &mut luck).unwrap();
        assert_eq!((s.current, s.day), (PLAYER, 2));
        assert!(s.units.values().all(|u| !u.moved));
    }

    #[test]
    fn respawn_puts_targets_back_where_free_and_tops_up_funds() {
        let start = sandbox("Andy", "Andy");
        let mut s = start.clone();
        // A target hurt, one gone, and a player unit on another target's tile.
        let tank = s.units.values().find(|u| u.owner == TARGETS && u.kind == UnitType::Tank).unwrap().id;
        s.units.get_mut(&tank).unwrap().hp = Hp::exact(30);
        let inf = s.units.values().find(|u| u.owner == TARGETS && u.kind == UnitType::Infantry).unwrap().clone();
        s.units.remove(&inf.id);
        let mech = s.units.values().find(|u| u.owner == TARGETS && u.kind == UnitType::Mech).unwrap().clone();
        s.units.remove(&mech.id);
        let mine = s.units.values().find(|u| u.owner == PLAYER).unwrap().id;
        let m = s.units.get_mut(&mine).unwrap();
        (m.x, m.y) = (mech.x, mech.y);
        s.players[0].funds = 1200;
        // Without respawn (and targets left), nothing comes back; funds still top up.
        let mut t = s.clone();
        assert!(!keep_going(&mut t, &start, PLAYER, true, Restock { respawn: false, funds: Some(FUNDS) }));
        assert_eq!(t.players[0].funds, FUNDS);
        assert_eq!(t.units[&tank].hp.hi, 30);
        // With it: every target back at full HP but the Mech, whose tile the player holds.
        assert!(keep_going(&mut s, &start, PLAYER, true, Restock { respawn: true, funds: None }));
        assert_eq!(s.players[0].funds, 1200);
        let back: Vec<&Unit> = s.units.values().filter(|u| u.owner == TARGETS).collect();
        assert_eq!(back.len(), start.units.values().filter(|u| u.owner == TARGETS).count() - 1);
        assert!(back.iter().all(|u| u.hp.hi == 100));
        assert!(back.iter().any(|u| u.kind == UnitType::Infantry && (u.x, u.y) == (inf.x, inf.y)));
        assert!(!back.iter().any(|u| u.kind == UnitType::Mech));
        assert_eq!(s.units[&mine].owner, PLAYER);
        // Ids stay unique.
        let ids: alloc::collections::BTreeSet<UnitId> = s.units.values().map(|u| u.id).collect();
        assert_eq!(ids.len(), s.units.len());
        assert!(s.units.iter().all(|(k, u)| *k == u.id));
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
