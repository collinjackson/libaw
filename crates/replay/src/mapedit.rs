//! "Map edited since the game": a recorded game whose terrain differs from the map it is checked
//! on. AWBW's records carry a game's buildings and units but not its terrain, so the checker
//! reads the map as it is today; when the author edited the map after the game, the old game
//! looks like a run of movement mismatches. This module decides, per game, whether the record
//! shows that, and names the tiles. Such games are scored apart (docs/replay-checker.md).
//!
//! It must not hide an engine bug as a map edit, so it takes only evidence that is tied to tiles:
//!
//! 1. **Buildings.** The record lists every building of the game with its tile. A building the
//!    record has where the map has none, or the reverse, is the edit itself: no rule is involved.
//! 2. **A tile no such unit can enter.** A recorded move crosses or ends on a tile that today is
//!    closed to the unit by a rule nobody doubts (`settled_block`: land units and sea, vehicles and
//!    mountains or rivers, ships and land). The detector keeps its own short list of those rules
//!    and does not ask the engine, so a tile the engine wrongly closes is not evidence.
//! 3. **A cost that fits another terrain.** A recorded move spent fuel that today's terrain on its
//!    path can't explain, one other terrain on one tile of the path explains it exactly, and for
//!    every terrain on the path another unit of the same type crossed another tile of that
//!    terrain in the same player turn at the cost the engine expects (so the engine's costs for
//!    those terrains, that unit, CO, power and weather are right that turn). The tile needs two
//!    such moves, in two different player turns.
//!
//! One terrain per tile has to explain every move across it, the clean ones included. Moves that
//! were trapped, that an APC may have supplied, by Piperunners, or over pipes, seams, rubble and
//! teleport tiles are left out. A move that starts on a tile its unit can't enter is not evidence
//! (maps may predeploy units anywhere): only tiles a recorded move enters count.

use libaw::awbw::{items, num};
use libaw::data::{tables, MoveType as M, TerrainKind};
use libaw::rules::step_cost;
use libaw::{State, Unit};
use std::collections::{BTreeMap, BTreeSet};

type Tile = (u16, u16);

/// The terrains a tile may have been: one id per movement class. Buildings are not here: the
/// record lists the game's buildings, so a tile it doesn't list was not one.
const CANDIDATES: [(u16, &str); 8] =
    [(1, "Plain"), (2, "Mountain"), (3, "Wood"), (4, "River"), (15, "Road"), (28, "Sea"), (29, "Shoal"), (33, "Reef")];

/// Terrain the detector does not reason about: pipes, seams and their rubble (seams break during
/// a game), teleport tiles, and anything past AWBW's own ids.
fn special(t: u16) -> bool {
    (101..=116).contains(&t) || t == 195 || t >= 1200
}

/// Rules nobody doubts: foot soldiers and vehicles can't enter sea or reef, vehicles can't enter
/// mountains or rivers, ships and landers can't enter plains, woods, mountains, rivers or roads.
/// Kept here, apart from the engine's tables, so an engine table error is never evidence.
fn settled_block(mt: M, today: u16) -> bool {
    let t = tables().tile(today);
    if t.building.is_some() || special(today) {
        return false;
    }
    match mt {
        M::F | M::B => t.kind == TerrainKind::Sea,
        M::T | M::W => matches!(t.kind, TerrainKind::Sea | TerrainKind::Mountain | TerrainKind::River),
        M::S | M::L => today == 1 || matches!(t.kind, TerrainKind::Mountain | TerrainKind::Forest | TerrainKind::River)
            || (t.kind == TerrainKind::Road && t.name.ends_with("Road")),
        _ => false,
    }
}

#[derive(Clone, Debug)]
pub struct Step {
    pub tile: Tile,
    /// Terrain id the checker has for the tile.
    pub today: u16,
    /// The engine's cost for this unit to enter it now. None: closed to it.
    pub cost: Option<u32>,
    /// The cost if the tile were each of `CANDIDATES`.
    pub alt: [Option<u32>; CANDIDATES.len()],
    /// The record lists a building here: the terrain is the game's own, never a suspect.
    pub fixed: bool,
    /// Closed today by a settled rule (`settled_block`).
    pub settled: bool,
}

#[derive(Clone, Debug)]
pub struct MoveObs {
    /// The player turn (turn file) the move is in.
    pub turn: String,
    pub day: u32,
    pub seat: u32,
    /// Unit type, CO, power and weather: what a step's cost depends on besides the terrain.
    pub key: String,
    pub unit: String,
    pub from: Tile,
    pub steps: Vec<Step>,
    /// Fuel the record shows the move spent.
    pub spent: i64,
}

impl MoveObs {
    fn today_total(&self) -> Option<i64> {
        self.steps.iter().map(|s| s.cost.map(|c| c as i64)).sum()
    }
    fn clean(&self) -> bool {
        self.today_total() == Some(self.spent)
    }
    fn describe(&self) -> String {
        let path: Vec<String> = std::iter::once(self.from).chain(self.steps.iter().map(|s| s.tile)).map(|(x, y)| format!("({x},{y})")).collect();
        format!("day {}, seat {}, Move: {} {} spent {} fuel", self.day, self.seat, self.unit, path.join("->"), self.spent)
    }
}

/// One recorded move as the detector sees it, or None when the move is left out (see the module
/// docs). `u` is the unit before the move, `fuel_after` the record's fuel after it.
pub fn observe(s: &State, u: &Unit, path: &[Tile], fuel_after: i32, turn: &str) -> Option<MoveObs> {
    let info = tables().unit(u.kind);
    if info.move_type == M::P || path.len() < 2 {
        return None;
    }
    let mut steps = vec![];
    for w in path.windows(2) {
        let (a, b) = (w[0], w[1]);
        let adjacent = (a.0 as i32 - b.0 as i32).abs() + (a.1 as i32 - b.1 as i32).abs() == 1;
        if !adjacent || b.0 >= s.width || b.1 >= s.height {
            return None;
        }
        let today = s.terrain_at(b.0, b.1);
        if special(today) || special(s.terrain[b.1 as usize * s.width as usize + b.0 as usize]) || tables().try_tile(today).is_none() {
            return None;
        }
        let cost = step_cost(s, u, today);
        // A unit stands there (the move loads or joins, or runs through a friend): no evidence
        // from a closed tile.
        if cost.is_none() && s.unit_at(b.0, b.1).is_some() {
            return None;
        }
        let mut alt = [None; CANDIDATES.len()];
        for (i, (id, _)) in CANDIDATES.iter().enumerate() {
            alt[i] = step_cost(s, u, *id);
        }
        steps.push(Step { tile: b, today, cost, alt, fixed: s.buildings.contains_key(&b), settled: settled_block(info.move_type, today) });
    }
    let mut seen = BTreeSet::new();
    if !steps.iter().all(|st| seen.insert(st.tile)) {
        return None;
    }
    let p = s.player(u.owner);
    let key = format!("{} {} {} {}", u.kind, p.map_or(String::new(), |p| p.co.to_string()), p.map_or(String::new(), |p| p.power.to_string()), s.weather);
    Some(MoveObs { turn: turn.to_string(), day: s.day, seat: u.owner, key, unit: u.kind.to_string(), from: path[0], steps, spent: u.fuel as i64 - fuel_after as i64 })
}

/// A tile whose terrain the record contradicts.
#[derive(Clone, Debug, PartialEq)]
pub struct EditedTile {
    pub tile: Tile,
    /// Today's terrain name.
    pub today: String,
    /// The terrains that would explain the record.
    pub fits: Vec<&'static str>,
    /// Moves across it that a settled rule forbids today.
    pub blocked: usize,
    /// Moves across it whose cost fits `fits` and not today's terrain, confirmed as in the module docs.
    pub cost: usize,
    /// The same, without a confirming move in the same turn (not counted as evidence).
    pub unconfirmed: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Sure {
    /// Something contradicts today's terrain on a tile, but too little to rule out an engine bug.
    /// The game stays with the mismatches.
    Possible,
    /// Moves contradict today's terrain on specific tiles and one other terrain explains them.
    High,
    /// The record's buildings are not the map's.
    Certain,
}

impl Sure {
    pub fn name(self) -> &'static str {
        match self { Sure::Possible => "possible", Sure::High => "high", Sure::Certain => "certain" }
    }
}

#[derive(Clone, Debug)]
pub struct Finding {
    pub sure: Sure,
    pub tiles: Vec<EditedTile>,
    /// Building tiles that differ: (tile, what the record has, what the map has).
    pub buildings: Vec<(Tile, String, String)>,
    /// The first evidence, in game order.
    pub first: String,
    /// Moves today's terrain can't explain: explained by the tiles named, and not.
    pub explained: usize,
    pub unexplained: usize,
}

impl Finding {
    /// Whether the game is scored apart as "map edited since the game".
    pub fn flagged(&self) -> bool {
        self.sure >= Sure::High
    }
    pub fn text(&self) -> String {
        let mut parts = vec![];
        if !self.buildings.is_empty() {
            let show: Vec<String> = self.buildings.iter().take(4).map(|((x, y), rec, map)| format!("({x},{y}): {map} today, the record has {rec}")).collect();
            let more = if self.buildings.len() > 4 { format!(" and {} more", self.buildings.len() - 4) } else { String::new() };
            parts.push(format!("buildings differ on {} tiles [{}{more}]", self.buildings.len(), show.join("; ")));
        }
        let listed: Vec<&EditedTile> = self.tiles.iter().filter(|t| t.blocked + t.cost > 0).collect();
        for t in listed.iter().take(6) {
            parts.push(format!("({},{}): {} today; the record fits {} ({} moves)", t.tile.0, t.tile.1, t.today, t.fits.join(" or "), t.blocked + t.cost));
        }
        if listed.len() > 6 {
            parts.push(format!("and {} more tiles", listed.len() - 6));
        }
        for t in self.tiles.iter().filter(|t| t.blocked + t.cost == 0).take(3) {
            parts.push(format!("({},{}): {} today; {} would fit, with nothing in the same turn to confirm the engine's cost ({} moves, not counted)",
                t.tile.0, t.tile.1, t.today, t.fits.join(" or "), t.unconfirmed));
        }
        format!("{}: {}; first evidence: {}; moves explained {}, not explained {}", self.sure.name(), parts.join("; "), self.first, self.explained, self.unexplained)
    }
}

#[derive(Default)]
pub struct Detector {
    pub moves: Vec<MoveObs>,
    buildings: Vec<(Tile, String, String)>,
    seen_buildings: bool,
}

impl Detector {
    /// Compare the record's buildings with the map's building tiles (once a game, from its first
    /// turn file). Turn files leave a building's tile out of the terrain grid, so two things show:
    /// a tile the grid gives a building's terrain where the record has no building, and (in files
    /// `tools/awbw_zip.py` makes, which keep the map's tile under a building when it is not one)
    /// a record building on a tile the map gives other terrain. Only places are compared: owners
    /// change, and a captured HQ turns into a city. A whole pipe seam in the record must be a seam
    /// on the map, and rubble a seam or rubble.
    pub fn buildings(&mut self, turn: &serde_json::Value, s: &State) {
        if std::mem::replace(&mut self.seen_buildings, true) || s.buildings.is_empty() {
            return;
        }
        let name = |t: u16| tables().try_tile(t).map_or(format!("terrain {t}"), |i| i.name.to_string());
        // A building or a silo (whole or launched), not pipe.
        let is_building = |t: u16| matches!(t, 111 | 112) || (!(101..=116).contains(&t) && t < 1200 && tables().try_tile(t).is_some_and(|i| i.building.is_some()));
        let same_site = |map: u16, rec: u16| match rec {
            113 | 114 => matches!(map, 113 | 114),
            115 | 116 => (113..=116).contains(&map),
            101..=110 => (101..=110).contains(&map),
            _ => is_building(map) || !is_building(rec),
        };
        for col in items(&turn["gameState"]["terrain"]) {
            for c in items(col) {
                if c.is_null() {
                    continue;
                }
                let at = (num(&c["tiles_x"]) as u16, num(&c["tiles_y"]) as u16);
                let map = num(&c["terrain_id"]) as u16;
                match s.buildings.get(&at).map(|b| b.terrain) {
                    Some(b) if !same_site(map, b) => self.buildings.push((at, name(b), name(map))),
                    None if is_building(map) => self.buildings.push((at, "no building".into(), name(map))),
                    _ => {}
                }
            }
        }
        self.buildings.sort();
    }

    pub fn add(&mut self, m: Option<MoveObs>) {
        self.moves.extend(m);
    }

    /// What the record says about the map, or None when nothing contradicts it.
    pub fn finding(&self) -> Option<Finding> {
        let contra: Vec<usize> = (0..self.moves.len()).filter(|&i| !self.moves[i].clean()).collect();
        if contra.is_empty() && self.buildings.is_empty() {
            return None;
        }
        // Clean crossings of each tile: a candidate terrain must cost them what today's does.
        let mut clean_at: BTreeMap<Tile, Vec<(usize, usize)>> = BTreeMap::new();
        for (mi, m) in self.moves.iter().enumerate().filter(|(_, m)| m.clean()) {
            for (si, st) in m.steps.iter().enumerate() {
                clean_at.entry(st.tile).or_default().push((mi, si));
            }
        }
        let fits_clean = |tile: Tile, k: usize| clean_at.get(&tile).is_none_or(|v| v.iter().all(|&(mi, si)| {
            let st = &self.moves[mi].steps[si];
            st.alt[k] == st.cost
        }));
        // Single-tile explanations of each contradicted move: (tile, candidate) -> moves.
        let mut support: BTreeMap<(Tile, usize), BTreeSet<usize>> = BTreeMap::new();
        for &mi in &contra {
            let m = &self.moves[mi];
            for (si, st) in m.steps.iter().enumerate() {
                if st.fixed || (st.cost.is_none() && !st.settled) {
                    continue;
                }
                let others: Option<i64> = m.steps.iter().enumerate().filter(|(j, _)| *j != si).map(|(_, o)| o.cost.map(|c| c as i64)).sum();
                let Some(others) = others else { continue };
                for k in 0..CANDIDATES.len() {
                    if st.alt[k] != st.cost && st.alt[k].is_some_and(|c| others + c as i64 == m.spent) && fits_clean(st.tile, k) {
                        support.entry((st.tile, k)).or_default().insert(mi);
                    }
                }
            }
        }
        // Greedy cover: the tile and terrain explaining the most moves not yet explained.
        let mut chosen: BTreeMap<Tile, (Vec<usize>, BTreeSet<usize>)> = BTreeMap::new();
        let mut explained: BTreeSet<usize> = BTreeSet::new();
        loop {
            let best = support.iter().filter(|((t, _), _)| !chosen.contains_key(t))
                .map(|(tk, ms)| (ms.difference(&explained).count(), tk, ms))
                .filter(|(n, _, _)| *n > 0)
                .max_by_key(|(n, tk, _)| (*n, std::cmp::Reverse(**tk)));
            let Some((_, &(tile, _), ms)) = best else { break };
            let ms: BTreeSet<usize> = ms.difference(&explained).copied().collect();
            // Every terrain that explains the same moves.
            let ks: Vec<usize> = (0..CANDIDATES.len()).filter(|k| support.get(&(tile, *k)).is_some_and(|s| ms.is_subset(s))).collect();
            explained.extend(ms.iter().copied());
            chosen.insert(tile, (ks, ms));
        }
        // Moves that cross more than one chosen tile: explained when the chosen terrains together fit.
        for &mi in &contra {
            if explained.contains(&mi) {
                continue;
            }
            let m = &self.moves[mi];
            let on: Vec<usize> = (0..m.steps.len()).filter(|&si| chosen.contains_key(&m.steps[si].tile)).collect();
            if on.len() < 2 || on.len() > 4 || m.steps.iter().enumerate().any(|(si, st)| st.cost.is_none() && !on.contains(&si)) {
                continue;
            }
            let base: i64 = m.steps.iter().enumerate().filter(|(si, _)| !on.contains(si)).map(|(_, st)| st.cost.unwrap_or(0) as i64).sum();
            let mut sums = vec![Some(base)];
            for &si in &on {
                let st = &m.steps[si];
                sums = sums.iter().flat_map(|s| chosen[&st.tile].0.iter().map(move |&k| s.and_then(|s| st.alt[k].map(|c| s + c as i64)))).collect();
            }
            if sums.contains(&Some(m.spent)) {
                explained.insert(mi);
            }
        }
        // Confirmation of a cost move: every step of it (the suspect tile's too) is vouched for by
        // a clean move in the same turn by the same unit type (CO, power, weather) over the same
        // terrain on another tile that is not itself suspect. Without that for the other steps, a
        // wrong engine cost for one terrain could be blamed on the tile next to it on the path.
        let vouched = |m: &MoveObs, st: &Step| {
            self.moves.iter().any(|o| o.clean() && o.turn == m.turn && o.key == m.key
                && o.steps.iter().any(|os| os.today == st.today && os.tile != st.tile && !chosen.contains_key(&os.tile)))
        };
        let confirmed = |mi: usize| self.moves[mi].steps.iter().all(|st| vouched(&self.moves[mi], st));
        let mut tiles = vec![];
        // Some tile has confirmed cost moves in two different player turns.
        let mut repeated = false;
        let mut first: Option<usize> = None;
        for (tile, (ks, ms)) in &chosen {
            let (mut blocked, mut cost, mut unconfirmed) = (0, 0, 0);
            let mut cost_turns = BTreeSet::new();
            let mut today = 0;
            for &mi in ms {
                let st = self.moves[mi].steps.iter().find(|st| st.tile == *tile).unwrap();
                today = st.today;
                if st.cost.is_none() {
                    blocked += 1;
                } else if confirmed(mi) {
                    cost += 1;
                    cost_turns.insert(self.moves[mi].turn.as_str());
                } else {
                    unconfirmed += 1;
                    continue;
                }
                first = Some(first.map_or(mi, |f| f.min(mi)));
            }
            repeated |= cost_turns.len() >= 2;
            tiles.push(EditedTile { tile: *tile, today: tables().tile(today).name.to_string(), fits: ks.iter().map(|&k| CANDIDATES[k].1).collect(), blocked, cost, unconfirmed });
        }
        if tiles.is_empty() && self.buildings.is_empty() {
            return None;
        }
        let blocked: usize = tiles.iter().map(|t| t.blocked).sum();
        let unexplained = contra.len() - explained.len();
        // Cost moves alone: every contradicted move of the game has to be explained and vouched for.
        let unconfirmed: usize = tiles.iter().map(|t| t.unconfirmed).sum();
        let moves_say = (blocked >= 1 && unexplained <= explained.len()) || (repeated && unexplained == 0 && unconfirmed == 0);
        let sure = if !self.buildings.is_empty() { Sure::Certain } else if moves_say { Sure::High } else { Sure::Possible };
        let first = match (first, self.buildings.first()) {
            (_, Some(((x, y), rec, map))) => format!("the record's buildings at the start: ({x},{y}) has {rec} in the record, {map} on the map"),
            (Some(mi), None) => self.moves[mi].describe(),
            (None, None) => contra.first().map_or(String::new(), |&mi| self.moves[mi].describe()),
        };
        Some(Finding { sure, tiles, buildings: self.buildings.clone(), first, explained: explained.len(), unexplained })
    }
}

#[cfg(test)]
mod tests {
    //! Made-up boards and moves, not recorded games.
    use super::*;
    use libaw::{Building, Hp, Player};
    use serde_json::json;

    /// A board from rows of letters: `.` Plain, `^` Mountain, `w` Wood, `~` Sea, `r` River,
    /// `=` Road, `b` Bridge. Two players, both Andy, clear weather.
    fn board(rows: &[&str]) -> State {
        let id = |c: char| match c {
            '.' => 1, '^' => 2, 'w' => 3, 'r' => 4, '=' => 15, 'b' => 26, '~' => 28,
            _ => panic!("terrain {c}"),
        };
        let p = |id, co: &str| Player { id, team: id.to_string(), co: co.into(), funds: 0, eliminated: false, order: id, power: "N".into(),
            meter: 0, cop_cost: 0, scop_cost: 0, power_attack: 0 };
        State {
            width: rows[0].len() as u16, height: rows.len() as u16, terrain: rows.iter().flat_map(|r| r.chars().map(id)).collect(),
            buildings: BTreeMap::new(), units: BTreeMap::new(), players: vec![p(1, "Andy"), p(2, "Andy")], current: 1, day: 3,
            funds_per_property: 1000, weather: 'C', weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(),
            powers: true, seams: false, dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![],
            unit_limit: None, capture_limit: None, quotas: vec![], campaign: None,
        }
    }

    /// A recorded move: a fresh `kind` walks `path` and the record shows it spent `spent` fuel.
    fn mv(s: &State, kind: &str, path: &[Tile], spent: i32, turn: &str) -> Option<MoveObs> {
        let info = tables().unit(kind);
        let u = Unit { id: 1, owner: 1, kind: kind.into(), x: path[0].0, y: path[0].1, hp: Hp::exact(100), fuel: info.fuel as i32,
            ammo: info.ammo as i32, moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false };
        observe(s, &u, path, info.fuel as i32 - spent, turn)
    }

    fn found(moves: Vec<Option<MoveObs>>) -> Option<Finding> {
        let mut d = Detector::default();
        for m in moves {
            d.add(m);
        }
        d.finding()
    }

    /// The tile beside the base was River when the game was played and is Sea today: Infantry
    /// walk through it for 2, a Mech for 1, and an Infantry stops on it.
    #[test]
    fn a_tile_no_infantry_can_enter_today() {
        let s = board(&["..~..", "....."]);
        let f = found(vec![
            mv(&s, "Infantry", &[(1, 0), (2, 0), (3, 0)], 3, "t1"),
            mv(&s, "Mech", &[(1, 0), (2, 0), (3, 0)], 2, "t2"),
            mv(&s, "Infantry", &[(1, 0), (2, 0)], 2, "t3"),
            mv(&s, "Infantry", &[(0, 1), (1, 1), (2, 1)], 2, "t3"),
        ]).expect("a finding");
        assert_eq!(f.sure, Sure::High);
        assert!(f.flagged());
        assert_eq!(f.tiles, vec![EditedTile { tile: (2, 0), today: "Sea".into(), fits: vec!["Mountain", "River"], blocked: 3, cost: 0, unconfirmed: 0 }]);
        assert_eq!((f.explained, f.unexplained), (3, 0));
        assert!(f.first.starts_with("day 3, seat 1, Move: Infantry (1,0)->(2,0)->(3,0) spent 3 fuel"), "{}", f.first);
        assert!(f.text().contains("(2,0): Sea today; the record fits Mountain or River"), "{}", f.text());
    }

    /// Maps may predeploy a unit on a tile it could never enter: starting there is not evidence.
    #[test]
    fn a_unit_that_starts_on_a_closed_tile_is_no_evidence() {
        let s = board(&["..~..", "....."]);
        assert!(found(vec![mv(&s, "Infantry", &[(2, 0), (3, 0)], 1, "t1"), mv(&s, "Infantry", &[(2, 0), (2, 1), (1, 1)], 2, "t2")]).is_none());
    }

    /// A Plain tile that was Mountain: Infantry pay 2 for it on two turns, while other Infantry
    /// cross other Plain tiles in the same turns for 1.
    #[test]
    fn a_cost_that_fits_another_terrain() {
        let s = board(&[".....", "....."]);
        let f = found(vec![
            mv(&s, "Infantry", &[(1, 0), (2, 0), (3, 0)], 3, "t1"),
            mv(&s, "Infantry", &[(0, 1), (1, 1)], 1, "t1"),
            mv(&s, "Infantry", &[(3, 0), (2, 0)], 2, "t2"),
            mv(&s, "Infantry", &[(3, 1), (4, 1)], 1, "t2"),
        ]).expect("a finding");
        assert_eq!(f.sure, Sure::High);
        // (2,0) explains both moves; (3,0) only one.
        assert_eq!(f.tiles, vec![EditedTile { tile: (2, 0), today: "Plain".into(), fits: vec!["Mountain", "River"], blocked: 0, cost: 2, unconfirmed: 0 }]);
    }

    /// One odd move is not enough.
    #[test]
    fn one_cost_is_only_possible() {
        let s = board(&[".....", "....."]);
        let f = found(vec![mv(&s, "Infantry", &[(1, 0), (2, 0)], 2, "t1"), mv(&s, "Infantry", &[(0, 1), (1, 1)], 1, "t1")]).expect("a finding");
        assert_eq!(f.sure, Sure::Possible);
        assert!(!f.flagged());
    }

    /// The regression this module must never allow: a plain engine bug in a movement cost. Here
    /// the record has Infantry paying 2 for every Wood they cross, on many tiles and turns, as if
    /// the engine's cost for Wood were wrong. No Infantry crosses a Wood at the engine's cost, so
    /// nothing confirms the engine and the game stays with the mismatches.
    #[test]
    fn an_engine_cost_bug_is_not_a_map_edit() {
        let s = board(&[".w.w.", "w.w.w", ".w.w."]);
        let mut moves = vec![];
        for (i, turn) in ["t1", "t2", "t3", "t4"].iter().enumerate() {
            let y = (i % 3) as u16;
            let wood = if y == 1 { 2 } else { 1 };
            moves.push(mv(&s, "Infantry", &[(wood - 1, y), (wood, y)], 2, turn));
            moves.push(mv(&s, "Infantry", &[(wood + 1, y), (wood, y)], 2, turn));
            moves.push(mv(&s, "Infantry", &[(wood, (y + 1) % 3), (wood + 1, (y + 1) % 3)], 1 + (s.terrain_at(wood + 1, (y + 1) % 3) == 3) as i32, turn));
            // Tanks cross the same Woods at the engine's cost: that says nothing about Infantry.
            moves.push(mv(&s, "Tank", &[(wood - 1, y), (wood, y)], 2, turn));
        }
        let f = found(moves).expect("contradictions are seen");
        assert_eq!(f.sure, Sure::Possible, "{}", f.text());
        assert!(!f.flagged());
        assert!(f.tiles.iter().all(|t| t.cost == 0 && t.blocked == 0 && t.unconfirmed > 0));
    }

    /// The same for a turn the engine has the wrong weather for: every move that turn costs what
    /// snow costs, and clean moves on other turns don't vouch for it.
    #[test]
    fn a_wrong_weather_turn_is_not_a_map_edit() {
        let s = board(&[".....", ".....", "....."]);
        let mut moves = vec![];
        for y in 0..3 {
            moves.push(mv(&s, "Infantry", &[(0, y), (1, y)], 1, "t1"));
            moves.push(mv(&s, "Infantry", &[(1, y), (2, y), (3, y)], 4, "t2"));
            moves.push(mv(&s, "Infantry", &[(3, y), (4, y)], 1, "t3"));
        }
        assert!(!found(moves).is_some_and(|f| f.flagged()));
    }

    /// A tile the engine closes that is not on the detector's own short list (a Lander under a
    /// Bridge) is not evidence: the engine may be the one that is wrong.
    #[test]
    fn a_tile_only_the_engine_closes_is_no_evidence() {
        let s = board(&["~~b~~"]);
        assert!(found(vec![mv(&s, "Lander", &[(1, 0), (2, 0), (3, 0)], 2, "t1"), mv(&s, "Lander", &[(3, 0), (2, 0), (1, 0)], 2, "t2")]).is_none());
        // A Lander over a Plain is on the list.
        let s = board(&["~~.~~"]);
        assert!(found(vec![mv(&s, "Lander", &[(1, 0), (2, 0), (3, 0)], 2, "t1")]).is_some_and(|f| f.flagged()));
    }

    /// A wrong engine cost for one terrain must not be blamed on the tile beside it on the path.
    /// Here the record has Infantry paying 2 for every Wood, always on a path that also crosses a
    /// Plain. Plain crossings check out everywhere, so "that Plain was a Mountain" would fit each
    /// move; but nothing vouches for the engine's Wood cost, so none of them count.
    #[test]
    fn a_cost_bug_is_not_blamed_on_the_next_tile() {
        let s = board(&[".w...", ".w...", ".w..."]);
        let mut moves = vec![];
        for turn in ["t1", "t2", "t3"] {
            for y in 0..3 {
                moves.push(mv(&s, "Infantry", &[(0, y), (1, y), (2, y)], 3, turn));
                moves.push(mv(&s, "Infantry", &[(4, y), (3, y)], 1, turn));
            }
        }
        let f = found(moves).expect("contradictions are seen");
        assert!(!f.flagged(), "{}", f.text());
    }

    /// One terrain has to explain every move across the tile: Infantry that cross it at today's
    /// cost on other turns rule out the terrain the odd moves would need.
    #[test]
    fn clean_moves_across_the_tile_rule_it_out() {
        let s = board(&[".....", "....."]);
        let f = found(vec![
            mv(&s, "Infantry", &[(1, 0), (2, 0)], 2, "t1"),
            mv(&s, "Infantry", &[(0, 1), (1, 1)], 1, "t1"),
            mv(&s, "Infantry", &[(3, 0), (2, 0)], 2, "t2"),
            mv(&s, "Infantry", &[(3, 1), (4, 1)], 1, "t2"),
            mv(&s, "Infantry", &[(2, 1), (2, 0)], 1, "t3"),
        ]);
        assert!(f.is_none(), "{:?}", f.map(|f| f.text()));
    }

    /// The record's buildings against the map's: a City the map has where the record has no
    /// building, and a record City on a tile the map gives Plain.
    #[test]
    fn buildings_that_differ() {
        let mut s = board(&["...."]);
        s.buildings.insert((0, 0), Building { terrain: 34, owner: None, capture: 20 });
        s.buildings.insert((1, 0), Building { terrain: 34, owner: None, capture: 20 });
        let cell = |x: u16, t: u16| json!({"tiles_x": x, "tiles_y": 0, "terrain_id": t});
        // (0,0): left out of the grid, as usual. (1,0): the map says Plain. (2,0): Plain. (3,0): the map has a City.
        let turn = json!({"gameState": {"terrain": {"1": {"0": cell(1, 1)}, "2": {"0": cell(2, 1)}, "3": {"0": cell(3, 34)}}}});
        let mut d = Detector::default();
        d.buildings(&turn, &s);
        let f = d.finding().expect("a finding");
        assert_eq!(f.sure, Sure::Certain);
        assert_eq!(f.buildings, vec![((1, 0), "Neutral City".to_string(), "Plain".to_string()), ((3, 0), "no building".to_string(), "Neutral City".to_string())]);
        // The same grid without the two differences says nothing.
        let turn = json!({"gameState": {"terrain": {"2": {"0": cell(2, 1)}, "3": {"0": cell(3, 1)}}}});
        let mut d = Detector::default();
        d.buildings(&turn, &s);
        assert!(d.finding().is_none());
    }
}
