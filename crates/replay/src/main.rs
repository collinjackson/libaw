//! Replay checker: replays recorded AWBW games through the engine and reports every place
//! the engine disagrees with what really happened.
//!
//!   cargo run --release -p awbw-replay -- <game dir>... [--examples N] [--only CHECK] [--missiles FILE] [--no-map-edit-detect]
//!   awbw-replay --version   # "libaw X.Y.Z", the engine version (CHANGELOG.md)
//!
//! The report's first line names the engine version (`engine: libaw X.Y.Z`): a MINOR bump can
//! change which games match, so results should be kept with the version that made them.
//!
//! Games from AWBW's "Z" engine trial are scored in their own report, printed after the
//! classic one with each line prefixed `Z ` (`Reports`). Games whose map was edited after they
//! were played are scored apart too, prefixed `E ` (`mapedit`, docs/replay-checker.md).
//!
//! Each game dir holds one JSON file per player turn: the state at the start of that turn
//! plus the actions taken in it. For each turn the checker applies the actions (checking each
//! one against the rules) and the start of the next turn, then compares the result with the
//! next file's state.



use libaw::awbw::*;
mod legal;
mod mapcheck;
mod mapedit;
mod matchrun;
mod stepcheck;
use libaw::view::{describe, frame, log_header};
use libaw::data::tables;
use libaw::rules::*;
use libaw::*;
use libaw::combat::*;
use libaw::sim::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Default)]
struct Report {
    checks: BTreeMap<String, (u64, u64)>,
    /// This game has fog of war (its turn files carry a `fog_array` grid): cargo shows as
    /// "?" and the next player's funds in NextTurn as 0.
    pub fog: bool,
    examples: BTreeMap<String, Vec<String>>,
    max_examples: usize,
    turns: u64,
    turns_clean: u64,
    skipped: BTreeMap<String, u64>,
    /// Counts for reporting, e.g. power uses whose effects differ, by CO and power.
    tally: BTreeMap<String, u64>,
    /// Units an APC may have supplied this turn (AWBW's Supply command leaves no record):
    /// their fuel/ammo without that supply. Either value is accepted at compare time.
    maybe_supplied: BTreeMap<UnitId, (i32, i32)>,
    /// Unit ids alive in the next turn file. Used only to settle a hidden-HP unit's fate
    /// (Sonja) when the damage range includes both death and survival.
    next_alive: std::collections::HashSet<UnitId>,
    /// Units in a hidden-HP (Sonja) exchange this turn: their HP isn't knowable from the
    /// records, so their HP isn't compared.
    hidden_hp: std::collections::HashSet<UnitId>,
    /// Dived Subs and hidden Stealths the record has stopped showing, by id: owner and type.
    /// The record leaves out everything such a unit does or has done to it, including the
    /// repairs its owner pays for (`hidden_repairs`). Kept across turns, emptied per game.
    hidden_units: BTreeMap<UnitId, (PlayerId, libaw::data::UnitType)>,
    /// The last Move this turn: (unit, whether it changed tiles). Fire/Capt follow their Move.
    last_move: Option<(UnitId, bool)>,
    /// Games checked into this report.
    games: u64,
    /// `--missiles`: collect each missile power as a test case (`missile_case`).
    keep_missiles: bool,
    missiles: Vec<Value>,
    /// What this game's record says about its map (`mapedit`): filled while one game is checked.
    edit: mapedit::Detector,
    /// "Map edited since the game" games in this report: one line each, and how each got here.
    edited_lines: Vec<String>,
}

/// Classic (PHP engine) games and "Z" engine games are scored apart: the rules follow the
/// classic records, so a Z-only difference must not pass for an engine bug. A game counts as
/// Z when its first turn file with a unit record says so (`awbw::z_engine`).
#[derive(Default)]
struct Reports {
    classic: Report,
    z: Report,
    /// Games whose map was edited after they were played (`mapedit`, or the hand list): their
    /// mismatches are the map's, not the engine's, so they are scored apart like Z games.
    edited: Report,
    max_examples: usize,
    keep_missiles: bool,
    /// Flagged games by how they were found, and what the detector saw short of flagging.
    listed_detected: Vec<String>,
    listed_only: Vec<String>,
    detected_only: Vec<String>,
    possible: Vec<String>,
}

impl Reports {
    fn new(max_examples: usize, keep_missiles: bool) -> Self {
        let r = || Report { max_examples, keep_missiles, ..Default::default() };
        Reports { classic: r(), z: r(), edited: r(), max_examples, keep_missiles, ..Default::default() }
    }

    /// `--step`: the report a game belongs in (the step check has no map-edit pass).
    fn for_game(&mut self, dir: &Path) -> &mut Report {
        let r = if game_is_z(dir) { &mut self.z } else { &mut self.classic };
        r.games += 1;
        r
    }

    /// Check one game and add it to the report it belongs in. Returns the game's own report
    /// (for its missile cases).
    fn game(&mut self, dir: &Path, detect: bool) -> Report {
        let mut g = Report { max_examples: self.max_examples, keep_missiles: self.keep_missiles, games: 1, ..Default::default() };
        check_game(dir, &mut g);
        let name = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let listed = name.strip_prefix("game-").is_some_and(listed_map_edited);
        let found = if detect { g.edit.finding() } else { None };
        let flagged = found.as_ref().is_some_and(|f| f.flagged());
        let into = if listed || flagged {
            let how = match (listed, flagged) {
                (true, true) => { self.listed_detected.push(name.clone()); "listed and detected" }
                (true, false) => { self.listed_only.push(name.clone()); "listed, not detected" }
                _ => { self.detected_only.push(name.clone()); "detected, not listed" }
            };
            let what = found.as_ref().map_or("the record shows nothing".to_string(), |f| f.text());
            self.edited.edited_lines.push(format!("{name} ({how}): {what}"));
            &mut self.edited
        } else {
            if let Some(f) = &found {
                self.possible.push(format!("{name}: {}", f.text()));
            }
            if game_is_z(dir) { &mut self.z } else { &mut self.classic }
        };
        into.absorb(&g);
        g
    }

    fn print(&self, only: Option<&str>) {
        println!("engine: libaw {}", env!("CARGO_PKG_VERSION"));
        println!("games: {} classic, {} Z, {} map edited since the game (Z and map-edited games are scored apart, below; classic records set the rules)",
            self.classic.games, self.z.games, self.edited.games);
        print_report(&self.classic, only);
        if self.z.games > 0 {
            println!("== Z engine games (not in the totals above)");
            let mut out = String::new();
            report_text(&self.z, only, &mut out);
            // Prefixed so scoreboard parsers (tools/metrics.py) leave these lines out.
            for line in out.lines() {
                println!("Z {line}");
            }
        }
        if self.edited.games > 0 {
            println!("== Map edited since the game (not in the totals above): {} games ({} listed and detected, {} listed only, {} detected only)",
                self.edited.games, self.listed_detected.len(), self.listed_only.len(), self.detected_only.len());
            for l in &self.edited.edited_lines {
                println!("E {l}");
            }
            let mut out = String::new();
            report_text(&self.edited, only, &mut out);
            // Prefixed like the Z lines, for the same reason.
            for line in out.lines() {
                println!("E {line}");
            }
        }
        // Short of flagging: a contradiction on a tile, too little to rule out an engine bug.
        // These games stay in the totals above.
        for l in &self.possible {
            println!("map edit possible (not flagged): {l}");
        }
    }
}

/// Games known by hand to have been played on a map edited since (metrics/map-edited-games.txt).
/// A listed game is scored as map-edited whether or not the detector finds it.
fn listed_map_edited(id: &str) -> bool {
    include_str!("../../../metrics/map-edited-games.txt").lines()
        .map(|l| l.split('#').next().unwrap_or("").trim())
        .any(|l| !l.is_empty() && l == id)
}

/// Whether a game dir holds a Z engine game (see `Reports`).
fn game_is_z(dir: &Path) -> bool {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("turn-") && n.to_string_lossy().ends_with(".json")))
        .collect()).unwrap_or_default();
    files.sort();
    for f in files {
        let Ok(v) = serde_json::from_slice::<Value>(&std::fs::read(&f).unwrap_or_default()) else { continue };
        if let Some(z) = z_engine(&v) {
            return z;
        }
    }
    false
}

impl Report {
    fn check(&mut self, name: &str, ok: bool, ctx: impl FnOnce() -> String) -> bool {
        let e = self.checks.entry(name.to_string()).or_default();
        if ok {
            e.0 += 1;
        } else {
            e.1 += 1;
            let ex = self.examples.entry(name.to_string()).or_default();
            if ex.len() < self.max_examples {
                ex.push(ctx());
            }
        }
        ok
    }
    fn skip(&mut self, why: &str) {
        *self.skipped.entry(why.to_string()).or_default() += 1;
    }
    /// Add one game's report to this one.
    fn absorb(&mut self, g: &Report) {
        for (k, (p, f)) in &g.checks {
            let e = self.checks.entry(k.clone()).or_default();
            e.0 += p;
            e.1 += f;
        }
        for (k, ex) in &g.examples {
            let mine = self.examples.entry(k.clone()).or_default();
            let room = self.max_examples.saturating_sub(mine.len());
            mine.extend(ex.iter().take(room).cloned());
        }
        for (k, n) in &g.skipped {
            *self.skipped.entry(k.clone()).or_default() += n;
        }
        for (k, n) in &g.tally {
            *self.tally.entry(k.clone()).or_default() += n;
        }
        self.turns += g.turns;
        self.turns_clean += g.turns_clean;
        self.games += g.games;
    }
}

/// Whether a funds gap is some repairs of hidden units: each of `steps` (the price of 1 HP of
/// one hidden unit) taken 0 to `max_each` times, at least one in all.
fn steps_explain(gap: i64, steps: &[i64], max_each: i64) -> bool {
    let mut sums = std::collections::BTreeSet::from([0i64]);
    for st in steps {
        sums = sums.iter().flat_map(|g| (0..=max_each).map(move |k| g + k * st)).collect();
    }
    gap > 0 && sums.contains(&gap)
}

/// Whether `gap` (the engine's funds for `pid` minus the recorded funds) is the price of
/// repairs to `pid`'s hidden units that the record leaves out. A dived Sub or hidden Stealth
/// is absent from the record's unit lists, and so are the actions on it: a Black Boat's
/// Repair of it has no record at all, and a turn-start repair on its Port or Airport is not
/// in the repaired list. The owner still pays 1 HP of its price each time (game-1548776: Subs
/// damaged in a hidden Sub fight on day 9 cost their three owners 2,000 a boat repair on days
/// 9 and 10, and 4,000 for a turn start on a Port). `at_turn_start`: up to 2 HP for each
/// hidden unit, if the player owns a Port (Sub) or Airport (Stealth); otherwise during the
/// player's turn: up to 1 HP for each of the player's Black Boats.
fn hidden_repairs(r: &Report, s: &State, pid: PlayerId, gap: i64, at_turn_start: bool) -> bool {
    use libaw::data::{BuildingKind as B, UnitType};
    if gap <= 0 || r.fog {
        return false;
    }
    let owns = |kind: B| s.buildings.values().any(|b| b.owner == Some(pid) && tables().tile(b.terrain).building == Some(kind));
    let steps: Vec<i64> = r.hidden_units.iter()
        .filter(|(id, (owner, _))| *owner == pid && !s.units.contains_key(id))
        .filter(|(_, (_, kind))| !at_turn_start || owns(if *kind == UnitType::Sub { B::Port } else { B::Airport }))
        .map(|(_, (_, kind))| owner_price(s, pid, *kind) / 10).collect();
    let boats = s.units.values().filter(|u| u.owner == pid && u.kind == "Black Boat").count() as i64;
    steps_explain(gap, &steps, if at_turn_start { 2 } else { boats })
}

struct Ctx<'a> {
    game: &'a str,
    file: &'a str,
}

fn tag(c: &Ctx, msg: String) -> String {
    format!("{} {}: {}", c.game, c.file, msg)
}

fn path_of(a: &Value) -> Vec<(u16, u16)> {
    items(&a["path"]).iter().map(|p| (num(&p["x"]) as u16, num(&p["y"]) as u16)).collect()
}











/// Is the unit alive after action `i`? Yes if it's in the next turn file or a later action
/// this turn mentions it.
fn alive_after(r: &Report, actions: &[Value], i: usize, id: UnitId) -> bool {
    let needle = id.to_string();
    r.next_alive.contains(&id) || actions[i + 1..].iter().any(|a| a.to_string().contains(&needle))
}

/// A hidden result ("?", Sonja): every HP the formula allows, with death settled by
/// whether the unit is in the next turn file. None if nothing fits.
fn hidden_range(s: &State, alive: bool, att: &Unit, def: &Unit, base: u8, counter: bool) -> Option<Hp> {
    let mut out: Option<Hp> = None;
    for d in 0..=10u8 {
        if (d > 0) != alive {
            continue;
        }
        if let Some(h) = attack_feasible(s, att, def, d, base, counter) {
            out = Some(match out { None => h, Some(o) => Hp { lo: o.lo.min(h.lo), hi: o.hi.max(h.hi) } });
        }
    }
    // Nothing fits but the unit is known to live on: its HP is simply unknown.
    if out.is_none() && alive {
        return Some(Hp { lo: 1, hi: def.hp.hi.max(1) });
    }
    out
}

/// Does an attack from `att` on `def` leave `def` with the recorded displayed HP?
/// Returns the defender's new HP range consistent with the record, or None.
fn attack_feasible(s: &State, att: &Unit, def: &Unit, recorded: u8, base: u8, counter: bool) -> Option<Hp> {
    let at = s.terrain_at(att.x, att.y);
    let dt = s.terrain_at(def.x, def.y);
    let mut out: Option<Hp> = None;
    for ahp in att.hp.display_lo().max(1)..=att.hp.display_hi() {
        for dhp in def.hp.display_lo().max(1)..=def.hp.display_hi() {
            let p = AttackParams {
                base: base as u32,
                att_value: att_value(s, att, at, counter),
                att_milli: libaw::combat::att_milli(s, att),
                att_hp: ahp,
                def_value: def_value(s, def, att.kind),
                def_terrain: stars(s, def, dt),
                def_hp: dhp,
                luck_min: libaw::co::luck(&co_of(s, att.owner), &pw(s, att.owner)).0,
                luck_max: libaw::co::luck(&co_of(s, att.owner), &pw(s, att.owner)).1,
            };
            let (dlo, dhi) = damage_range(&p);
            let cand = def.hp.intersect(Hp::from_display(dhp))?;
            let after = Hp {
                lo: cand.lo.saturating_sub(dhi.min(255) as u8),
                hi: cand.hi.saturating_sub(dlo.min(255) as u8),
            };
            if let Some(h) = after.intersect(Hp::from_display(recorded)) {
                out = Some(match out {
                    None => h,
                    Some(o) => Hp { lo: o.lo.min(h.lo), hi: o.hi.max(h.hi) },
                });
            }
        }
    }
    out
}

/// Apply one turn's actions. Returns false if the turn hit something unsupported.
fn apply_actions(s: &mut State, actions: &[Value], r: &mut Report, c: &Ctx) -> Result<(), String> {
    let trace: Option<UnitId> = std::env::var("TRACE_UNIT").ok().and_then(|v| v.parse().ok());
    for (i, a) in actions.iter().enumerate() {
        let kind = a["action"].as_str().unwrap_or("?");
        if let Some(t) = trace {
            eprintln!("trace {} #{i} before {kind}: {:?}", c.file, s.units.get(&t).map(|u| (u.x, u.y, u.hp, u.fuel)));
        }
        match kind {
            "Move" => {
                let rec = unit_from(&a["unit"]);
                let Some(u) = s.units.get(&rec.id).cloned() else {
                    r.check("move.unit_known", false, || tag(c, format!("unit {} not in state", rec.id)));
                    continue;
                };
                let seen_before = if r.fog {
                    Some(libaw::fog::vision(s, u.owner))
                } else { None };
                let path = path_of(a);
                r.check("move.path_starts_at_unit", path.first() == Some(&(u.x, u.y)), || {
                    tag(c, format!("{} at {:?}, path starts {:?}", u.kind, (u.x, u.y), path.first()))
                });
                let trapped = a["trapped"].as_bool().unwrap_or(false);
                // Simulator check: the destination is one the generator offers.
                if !trapped {
                    let end = *path.last().unwrap_or(&(u.x, u.y));
                    let reach = libaw::actions::reachable(s, &u);
                    r.check("legal.move_reachable", reach.contains_key(&end), || {
                        tag(c, format!("{} ({}) {:?} -> {end:?} not generated", u.kind, co_of(s, u.owner), (u.x, u.y)))
                    });
                }
                r.last_move = Some((u.id, path.len() > 1));
                // For `mapedit`: not a trapped move (its path is cut short), nor a unit an APC
                // may have supplied (its fuel before the move is one of two values).
                if !trapped && !r.maybe_supplied.contains_key(&u.id) && path.first() == Some(&(u.x, u.y)) {
                    r.edit.add(mapedit::observe(s, &u, &path, rec.fuel, c.file));
                }
                match path_cost(s, &u, &path) {
                    Ok(cost) => {
                        let range = movement_range(s, &u);
                        r.check("move.within_range", cost <= range, || {
                            tag(c, format!("{} ({}) spent {cost} of {range}", u.kind, co_of(s, u.owner)))
                        });
                        r.check("move.within_fuel", cost as i32 <= u.fuel, || {
                            tag(c, format!("{} spent {cost} with fuel {}", u.kind, u.fuel))
                        });
                        let want = u.fuel - cost as i32;
                        let alt = r.maybe_supplied.get(&u.id).map(|&(f, _)| f - cost as i32);
                        r.check("move.fuel_after", rec.fuel == want || alt == Some(rec.fuel), || {
                            {
                            let tiles: Vec<String> = path[1..].iter().map(|&(x, y)| {
                                let t = s.terrain_at(x, y);
                                format!("{}:{}", tables().tile(t).name, libaw::rules::move_cost_in(t, tables().unit(u.kind).move_type, s.weather).unwrap_or(99))
                            }).collect();
                            tag(c, format!("{} fuel {} -{cost} = {want}, recorded {} [{}] {:?}", u.kind, u.fuel, rec.fuel, s.weather, tiles))
                        }
                        });
                    }
                    Err(e) => {
                        r.check("move.path_legal", trapped, || tag(c, e));
                    }
                }
                let end = *path.last().unwrap_or(&(u.x, u.y));
                r.check("move.end_matches_record", end == (rec.x, rec.y), || {
                    tag(c, format!("path ends {end:?}, unit recorded at {:?}", (rec.x, rec.y)))
                });
                // Rubble from a broken seam keeps the seam's last HP in its capture field
                // until a unit stops on it (passing over doesn't count).
                if (u.x, u.y) != (rec.x, rec.y) {
                    if let Some(b) = s.buildings.get_mut(&(rec.x, rec.y)) {
                        if matches!(b.terrain, 115 | 116) {
                            b.capture = CAPTURE_POINTS;
                        }
                    }
                }
                // Leaving a building mid-capture resets it (not a pipe seam: that field is its HP).
                if (u.x, u.y) != (rec.x, rec.y) {
                    if let Some(b) = s.buildings.get_mut(&(u.x, u.y)).filter(|b| !matches!(b.terrain, 113 | 114)) {
                        b.capture = CAPTURE_POINTS;
                    }
                }
                // An APC may Supply after moving, which AWBW doesn't record as an action.
                // Assume it did, and accept either outcome at compare time.
                if u.kind == "APC" {
                    let (owner, end) = (u.owner, (rec.x, rec.y));
                    for o in s.units.values_mut() {
                        if o.owner == owner && o.id != u.id && o.carried_by.is_none() && dist(end, (o.x, o.y)) == 1 {
                            let info = tables().unit(o.kind);
                            r.maybe_supplied.entry(o.id).or_insert((o.fuel, o.ammo));
                            o.fuel = info.fuel as i32;
                            o.ammo = info.ammo as i32;
                        }
                    }
                }
                let m = s.units.get_mut(&rec.id).unwrap();
                m.x = rec.x;
                m.y = rec.y;
                m.fuel = rec.fuel;
                // The move record carries the unit's ammo too: it settles whether an APC that
                // moved next to it earlier (unrecorded Supply, assumed above) really supplied it.
                if a["unit"]["units_ammo"].is_number() || a["unit"]["units_ammo"].is_string() {
                    m.ammo = rec.ammo;
                }
                m.moved = true;
                // Cargo rides along.
                for cid in m.cargo.clone() {
                    if let Some(cu) = s.units.get_mut(&cid) {
                        cu.x = rec.x;
                        cu.y = rec.y;
                    }
                }
                if let Some(v0) = seen_before {
                    // AWBW settles `discovered` after the whole action: a mover that dies in its
                    // own attack (the counter) reveals nothing (game-1725458 turn-029: two
                    // Infantry die attacking). Loading or joining after the move still reveals.
                    // Fog misses 36 -> 14 (units), 35 -> 19 (buildings).
                    let dies = actions.get(i + 1).is_some_and(|n| n["action"] == "Fire"
                        && num(&n["attacker"]["units_id"]) as u32 == rec.id && n["attacker"]["units_hit_points"].as_i64() == Some(0));
                    check_discovered(s, u.owner, rec.id, (u.x, u.y), dies, &v0, &a["discovered"], r, c);
                    if trapped {
                        // A trap: the move stopped next to an enemy unit it couldn't see.
                        let w = s.width as usize;
                        let end = (rec.x, rec.y);
                        let blocker = s.units.values().any(|o| !s.allied(o.owner, u.owner) && o.carried_by.is_none()
                            && dist((o.x, o.y), end) == 1
                            && (v0[o.y as usize * w + o.x as usize] == 0 || o.dived));
                        r.check("fog.trap_blocker", blocker, || tag(c, format!("{} trapped at {end:?}", u.kind)));
                    }
                }
            }
            "Build" => {
                let nu = unit_from(&a["newUnit"]);
                // Records don't carry the game's bans; the engine assumes AWBW's default (no
                // Stealth, no Black Bomb). A recorded build shows this game allows the unit
                // (Stealths in three fog league games, e.g. game-1757670 day 12).
                s.banned.retain(|k| *k != nu.kind);
                let offered = libaw::actions::builds(s);
                r.check("legal.build", offered.contains(&((nu.x, nu.y), nu.kind.clone())), || {
                    tag(c, format!("{} at {:?} not generated", nu.kind, (nu.x, nu.y)))
                });
                let cost = libaw::co::price(tables().unit(nu.kind).cost as i64,
                    &co_of(s, nu.owner), &s.player(nu.owner).map(|p| p.power.clone()).unwrap_or_default());
                let funds = s.player(nu.owner).map(|p| p.funds).unwrap_or(0);
                r.check("build.affordable", cost <= funds, || {
                    tag(c, format!("{} costs {cost}, funds {funds}", nu.kind))
                });
                let t = s.terrain_at(nu.x, nu.y);
                use libaw::data::{BuildingKind as B, MoveType as M};
                let b = tables().tile(t).building;
                let mt = nu.kind.info().move_type;
                let site_ok = match b {
                    Some(B::Base) => matches!(mt, M::F | M::B | M::T | M::W | M::P),
                    Some(B::Airport) => mt == M::A,
                    Some(B::Port) => matches!(mt, M::S | M::L),
                    _ => false,
                };
                let bn = b.map_or("", |b| b.name());
                r.check("build.site", site_ok, || tag(c, format!("{} built on {bn}", nu.kind)));
                let owned = s.buildings.get(&(nu.x, nu.y)).and_then(|b| b.owner) == Some(nu.owner);
                r.check("build.owns_site", owned, || tag(c, format!("{} at {:?}", nu.kind, (nu.x, nu.y))));
                r.check("build.tile_free", s.unit_at(nu.x, nu.y).is_none(), || {
                    tag(c, format!("{} at {:?} occupied", nu.kind, (nu.x, nu.y)))
                });
                let info = tables().unit(nu.kind);
                r.check("build.fresh_stats", nu.fuel == info.fuel as i32 && nu.ammo == info.ammo as i32, || {
                    tag(c, format!("{} fuel {} ammo {}", nu.kind, nu.fuel, nu.ammo))
                });
                if let Some(p) = s.player_mut(nu.owner) {
                    p.funds -= cost;
                }
                let mut nu = nu;
                nu.moved = true;
                nu.hp = Hp::exact(100);
                s.units.insert(nu.id, nu);
            }
            "Capt" => {
                let bi = &a["buildingInfo"];
                let (x, y) = (num(&bi["buildings_x"]) as u16, num(&bi["buildings_y"]) as u16);
                let left = num(&bi["buildings_capture"]) as i32;
                let Some(u) = s.unit_at(x, y).cloned() else {
                    r.check("capt.unit_on_building", false, || tag(c, format!("nobody at {:?}", (x, y))));
                    continue;
                };
                r.check("capt.foot_unit", is_foot(u.kind), || tag(c, format!("{} capturing", u.kind)));
                r.check("legal.capture", libaw::actions::options_at(s, &u, (x, y)).contains(&libaw::actions::Then::Capture), || {
                    tag(c, format!("{} capture at {:?} not generated", u.kind, (x, y)))
                });
                let Some(b) = s.buildings.get(&(x, y)).cloned() else {
                    r.check("capt.is_building", false, || tag(c, format!("no building at {:?}", (x, y))));
                    continue;
                };
                // With the capturer's HP uncertain (Sonja's, hidden) there's nothing to compare,
                // but the record's points and owner still apply.
                let mut flips = false;
                if let Some(dhp) = u.hp.display() {
                    let after = b.capture - capture_amount(s, &u, dhp);
                    let want_left;
                    (want_left, flips) = if after <= 0 { (CAPTURE_POINTS, true) } else { (after, false) };
                    r.check("capt.points", left == want_left, || {
                        tag(c, format!("{} {}hp ({}) on {} from {}: want {want_left}, recorded {left}",
                            u.kind, dhp, co_of(s, u.owner), tables().tile(b.terrain).name, b.capture))
                    });
                } else {
                    r.skip("capt: hp uncertain");
                }
                let bm = s.buildings.get_mut(&(x, y)).unwrap();
                bm.capture = left;
                if flips || (left == CAPTURE_POINTS && b.capture != CAPTURE_POINTS) {
                    bm.owner = Some(u.owner);
                }
                if let Some(m) = s.units.get_mut(&u.id) {
                    m.moved = true;
                }
                // A capture can eliminate a player (their HQ, or their last lab): their
                // buildings go to the capturer and their units are removed.
                if a["eliminated"].is_object() {
                    let gone = num(&a["eliminated"]["playerId"]) as u32;
                    let by = num(&a["eliminated"]["eliminatedByPId"]) as u32;
                    for b in s.buildings.values_mut().filter(|b| b.owner == Some(gone)) {
                        b.owner = Some(by);
                    }
                    let ids: Vec<UnitId> = s.units.values().filter(|u| u.owner == gone).map(|u| u.id).collect();
                    for id in ids {
                        remove_unit(s, id);
                    }
                    if let Some(p) = s.player_mut(gone) {
                        p.eliminated = true;
                    }
                }
            }
            "Fire" => {
                let ra = &a["attacker"];
                let rd = &a["defender"];
                let (aid, did) = (num(&ra["units_id"]) as u32, num(&rd["units_id"]) as u32);
                // Sasha's War Bonds: `gainedFunds` maps player id -> funds earned by this attack
                // (the victim's price x displayed HP lost / 20, as sim::attack pays). Newer records
                // give just the amount, earned by the player to move: game-1760883 day 13.
                let gained: Vec<(u32, i64)> = match &a["gainedFunds"] {
                    Value::Object(g) => g.iter().filter_map(|(p, v)| Some((p.parse::<u32>().ok()?, v.as_i64()?))).collect(),
                    v => v.as_i64().map(|amt| vec![(s.current, amt)]).unwrap_or_default(),
                };
                {
                    for (pid, amt) in gained {
                        // Her counters pay too: the earner's victim is whichever side isn't hers.
                        let (vid, rv) = if s.units.get(&aid).is_some_and(|u| u.owner == pid) { (did, rd) } else { (aid, ra) };
                        if let (Some(d), true) = (s.units.get(&vid), pid != 0) {
                            let lost = d.hp.display_hi() as i64 - hp_display(&rv["units_hit_points"]) as i64;
                            let want = libaw::sim::owner_price(s, d.owner, d.kind) * lost.max(0) / 20;
                            r.check("fire.war_bonds", want == amt, || tag(c, format!("{} lost {lost}: engine {want}, recorded {amt}", d.kind)));
                        }
                        if let Some(p) = s.player_mut(pid) { p.funds += amt; }
                    }
                }
                // War Bonds lasts through the opponent's turn and pays for her counters then, but
                // those records leave the amount out; it shows in her next turn's funds
                // (game-1635249 day 18: +1100, the attackers' lost HP at their price / 20). Pay
                // it as the engine does.
                if a["gainedFunds"].is_null() && ra["units_hit_points"].as_str() != Some("?") {
                    if let (Some(at), Some(df)) = (s.units.get(&aid), s.units.get(&did)) {
                        if df.owner != s.current && co_of(s, df.owner) == "Sasha" && pw(s, df.owner) == "S" {
                            let lost = at.hp.display_hi() as i64 - hp_display(&ra["units_hit_points"]) as i64;
                            let amt = libaw::sim::owner_price(s, at.owner, at.kind) * lost.max(0) / 20;
                            let owner = df.owner;
                            if let Some(p) = s.player_mut(owner) { p.funds += amt; }
                        }
                    }
                }
                if aid == 0 || did == 0 {
                    // One side is hidden from this view (a dived sub). Take the visible side's
                    // recorded result as given.
                    r.skip("fire: a side is hidden from this view (id 0)");
                    meter_check(s, a, r, c, None);
                    // Defender "?" (Sonja's unit, game-1746729): any enemy the attacker could
                    // reach may have been hit. Their HP is unknown this turn; one gone from the
                    // next record died here.
                    if did == 0 && rd.as_str() == Some("?") {
                        if let Some(att) = s.units.get(&aid).cloned() {
                            let moved = r.last_move.is_some_and(|(id, m)| id == att.id && m);
                            let cands: Vec<UnitId> = libaw::actions::attack_targets(s, &att, (att.x, att.y), moved)
                                .into_iter().filter_map(|(x, y)| s.unit_at(x, y).map(|u| u.id)).collect();
                            for id in cands {
                                r.hidden_hp.insert(id);
                                // Gone from the next record and not acted on later this turn
                                // (game-1750218: a Tank finishes that Infantry 5 actions on).
                                if !r.next_alive.is_empty() && !alive_after(r, actions, i, id) {
                                    remove_unit(s, id);
                                } else if let Some(u) = s.units.get_mut(&id) {
                                    // It may have been hit: anything from 1 HP up to what it had.
                                    u.hp = Hp { lo: 1, hi: u.hp.hi };
                                }
                            }
                        }
                    }
                    for (id, rv) in [(aid, ra), (did, rd)] {
                        if id == 0 { continue; }
                        let hp = hp_display(&rv["units_hit_points"]);
                        if let Some(m) = s.units.get_mut(&id) {
                            m.hp = Hp::from_display(hp);
                            m.ammo = num(&rv["units_ammo"]) as i32;
                        }
                        if hp == 0 { remove_unit(s, id); }
                    }
                    continue;
                }
                let (Some(att), Some(def)) = (s.units.get(&aid).cloned(), s.units.get(&did).cloned()) else {
                    r.check("fire.units_known", false, || tag(c, format!("{aid} or {did} missing")));
                    continue;
                };
                let moved = r.last_move.is_some_and(|(id, m)| id == att.id && m);
                let targets = libaw::actions::attack_targets(s, &att, (att.x, att.y), moved);
                r.check("legal.attack_target", targets.contains(&(def.x, def.y)), || {
                    tag(c, format!("{} ({}, ammo {}) -> {} at distance {} not generated (moved={moved})",
                        att.kind, co_of(s, att.owner), att.ammo, def.kind, dist((att.x, att.y), (def.x, def.y))))
                });
                let d = dist((att.x, att.y), (def.x, def.y));
                let ai = tables().unit(att.kind);
                let mut maxr = ai.range[1] as u32;
                if maxr > 1 {
                    maxr = (maxr as i32 + libaw::co::range_bonus(&co_of(s, att.owner), &pw(s, att.owner), att.kind)).max(2) as u32;
                }
                r.check("fire.range", d >= ai.range[0] as u32 && d <= maxr, || {
                    tag(c, format!("{} -> {} at distance {d}, range {}..{maxr}", att.kind, def.kind, ai.range[0]))
                });
                if is_indirect(att.kind) {
                    r.check("fire.indirect_didnt_move", !moved_this_action(&att), || tag(c, att.kind.to_string()));
                }
                let def_rec = hp_display(&rd["units_hit_points"]);
                let att_rec = hp_display(&ra["units_hit_points"]);
                let Some(base) = base_damage_now(&att, def.kind) else {
                    r.check("fire.can_target", false, || tag(c, format!("{} can't hit {}", att.kind, def.kind)));
                    continue;
                };
                let primary = uses_primary(&att, def.kind);
                let ammo_after = num(&ra["units_ammo"]) as i32;
                let want_ammo = if primary { att.ammo - 1 } else { att.ammo };
                r.check("fire.attacker_ammo", ammo_after == want_ammo || att_rec == 0, || {
                    tag(c, format!("{} ammo {} -> {ammo_after} vs {} (primary={primary})", att.kind, att.ammo, def.kind))
                });
                if std::env::var("SKIP_POWERED").is_ok() && (pw(s, att.owner) != "N" || pw(s, def.owner) != "N") {
                    r.skip("fire: SKIP_POWERED set");
                    meter_check(s, a, r, c, None);
                    if let Some(m) = s.units.get_mut(&aid) { m.hp = Hp::from_display(att_rec); m.ammo = ammo_after; }
                    if let Some(m) = s.units.get_mut(&did) { m.hp = Hp::from_display(def_rec); m.ammo = num(&rd["units_ammo"]) as i32; }
                    for id in [aid, did] {
                        if s.units.get(&id).map(|u| u.hp.hi == 0).unwrap_or(false) { remove_unit(s, id); }
                    }
                    continue;
                }
                // Sonja hides her units' HP from opponents: the record says "?".
                // Some fog records (game-1749528) write her hidden HP as 0 instead: a 0 for a
                // Sonja unit that turns up later is hidden, not a kill.
                let sonja_zero = |u: &Unit, rec: u8| rec == 0 && co_of(s, u.owner) == "Sonja" && alive_after(r, actions, i, u.id);
                let def_hidden = rd["units_hit_points"].as_str() == Some("?") || sonja_zero(&def, def_rec);
                let att_hidden = ra["units_hit_points"].as_str() == Some("?") || sonja_zero(&att, att_rec);
                if def_hidden || att_hidden {
                    r.hidden_hp.insert(aid);
                    r.hidden_hp.insert(did);
                }
                // Sonja's Counter Break (super, lasting through the opponent's turn): a defender
                // that can counter strikes first; the attacker then fires with what's left
                // (game-1746729 turns 019, 025, 031).
                {
                    let di = tables().unit(def.kind);
                    let first = co_of(s, def.owner) == "Sonja" && pw(s, def.owner) == "S"
                        && d == 1 && di.range[1] == 1 && !is_indirect(def.kind)
                        && base_damage_now(&def, att.kind).is_some();
                    if first {
                        let b2 = base_damage_now(&def, att.kind).unwrap();
                        // A first strike isn't a counterattack: no x1.5 (all 7 recorded ones fit
                        // without it, none with it).
                        let cf = if att_hidden { hidden_range(s, alive_after(r, actions, i, att.id), &def, &att, b2, false) } else { attack_feasible(s, &def, &att, att_rec, b2, false) };
                        let def_ammo_after = num(&rd["units_ammo"]) as i32;
                        let want = if uses_primary(&def, att.kind) { def.ammo - 1 } else { def.ammo };
                        // A hidden (Sonja) defender's ammo shows as 0 in the record: keep ours.
                        // A dead defender's ammo shows as 0 too.
                        let def_ammo_after = if def_hidden || (def_ammo_after == 0 && hp_display(&rd["units_hit_points"]) == 0) { want } else { def_ammo_after };
                        r.check("fire.counter_ammo", def_ammo_after == want, || {
                            tag(c, format!("{} ammo {} -> {def_ammo_after} striking first at {}", def.kind, def.ammo, att.kind))
                        });
                        let att_rec = if att_hidden { cf.map(|h| h.display_hi()).unwrap_or(0) } else { att_rec };
                        r.check("fire.counter_damage", cf.is_some(), || {
                            tag(c, format!("first strike {} {}hp (Sonja) -> {} {}hp: recorded {}hp",
                                def.kind, def.hp.display_hi(), att.kind, att.hp.display_hi(), att_rec))
                        });
                        let new_att_hp = cf.unwrap_or(Hp::from_display(att_rec));
                        let new_def_hp = if att_rec == 0 {
                            def.hp
                        } else {
                            let mut a2 = att.clone();
                            a2.hp = new_att_hp;
                            let nd = if def_hidden { hidden_range(s, alive_after(r, actions, i, def.id), &a2, &def, base, false) } else { attack_feasible(s, &a2, &def, def_rec, base, false) };
                            r.check("fire.damage", nd.is_some(), || {
                                tag(c, format!("after first strike {} {}hp -> {} {}hp (Sonja): recorded {}hp",
                                    att.kind, att_rec, def.kind, def.hp.display_hi(), def_rec))
                            });
                            nd.unwrap_or(Hp::from_display(def_rec))
                        };
                        let def_rec = if def_hidden { new_def_hp.display_hi() } else { def_rec };
                        meter_check(s, a, r, c, None);
                        if let Some(m) = s.units.get_mut(&aid) {
                            m.hp = if att_rec == 0 { Hp::exact(0) } else { new_att_hp };
                            m.ammo = ammo_after;
                            m.moved = true;
                        }
                        if let Some(m) = s.units.get_mut(&did) {
                            m.hp = if def_rec == 0 { Hp::exact(0) } else { new_def_hp };
                            m.ammo = def_ammo_after;
                        }
                        for id in [aid, did] {
                            if s.units.get(&id).map(|u| u.hp.hi == 0).unwrap_or(false) {
                                remove_unit(s, id);
                            }
                        }
                        continue;
                    }
                }
                let new_def = if def_hidden { hidden_range(s, alive_after(r, actions, i, def.id), &att, &def, base, false) } else { attack_feasible(s, &att, &def, def_rec, base, false) };
                let def_rec = if def_hidden { new_def.map(|h| h.display_hi()).unwrap_or(0) } else { def_rec };
                r.check("fire.damage", new_def.is_some(), || {
                    tag(c, format!("{} {}hp ({}) -> {} {}hp ({}) on {}: recorded {}hp",
                        att.kind, att.hp.display_hi(), co_of(s, att.owner), def.kind, def.hp.display_hi(),
                        co_of(s, def.owner), tables().tile(s.terrain_at(def.x, def.y)).name, def_rec))
                        + &format!(" [att {} on {} def {} hp {:?}->{:?}]", att_value(s, &att, s.terrain_at(att.x, att.y), false),
                            tables().tile(s.terrain_at(att.x, att.y)).name, def_value(s, &def, att.kind), att.hp, def.hp)
                });
                let new_def_hp = new_def.unwrap_or(Hp::from_display(def_rec));
                // Counterattack.
                let mut new_att_hp = att.hp;
                if def_rec > 0 {
                    let di = tables().unit(def.kind);
                    let can_counter = d == 1 && di.range[1] == 1 && !is_indirect(def.kind)
                        && base_damage_now(&def, att.kind).is_some();
                    if can_counter {
                        let mut d2 = def.clone();
                        d2.hp = new_def_hp;
                        let b2 = base_damage_now(&def, att.kind).unwrap();
                        let cf = if att_hidden { hidden_range(s, alive_after(r, actions, i, att.id), &d2, &att, b2, true) } else { attack_feasible(s, &d2, &att, att_rec, b2, true) };
                        let att_rec = if att_hidden { cf.map(|h| h.display_hi()).unwrap_or(0) } else { att_rec };
                        r.check("fire.counter_damage", cf.is_some(), || {
                            tag(c, format!("counter {} {}hp ({}) -> {} {}hp: recorded {}hp",
                                def.kind, def_rec, co_of(s, def.owner), att.kind, att.hp.display_hi(), att_rec))
                        });
                        new_att_hp = cf.unwrap_or(Hp::from_display(att_rec));
                        let def_ammo_after = num(&rd["units_ammo"]) as i32;
                        let want = if uses_primary(&def, att.kind) { def.ammo - 1 } else { def.ammo };
                        r.check("fire.counter_ammo", def_ammo_after == want || def_rec == 0, || {
                            tag(c, format!("{} ammo {} -> {def_ammo_after} countering {}", def.kind, def.ammo, att.kind))
                        });
                    } else {
                        r.check("fire.no_counter", att_rec == att.hp.display_hi() || att.hp.display().is_none(), || {
                            tag(c, format!("{} took damage from {} that can't counter", att.kind, def.kind))
                        });
                    }
                }
                let att_rec = if att_hidden { new_att_hp.display_hi() } else { att_rec };
                if !def_hidden && !att_hidden {
                    export_fire(s, &att, &def, def_rec, att_rec, new_def.is_some());
                }
                let lost = |u: &Unit, after: u8| u.hp.display_hi().saturating_sub(after);
                let fight = (!att_hidden && !def_hidden && att.hp.display().is_some() && def.hp.display().is_some())
                    .then(|| (att.clone(), lost(&att, att_rec), def.clone(), lost(&def, def_rec)));
                meter_check(s, a, r, c, fight);
                if let Some(m) = s.units.get_mut(&aid) {
                    m.hp = if att_rec == 0 { Hp::exact(0) } else { new_att_hp };
                    m.ammo = ammo_after;
                    m.moved = true;
                }
                if let Some(m) = s.units.get_mut(&did) {
                    m.hp = if def_rec == 0 { Hp::exact(0) } else { new_def_hp };
                    m.ammo = num(&rd["units_ammo"]) as i32;
                }
                for id in [aid, did] {
                    if s.units.get(&id).map(|u| u.hp.hi == 0).unwrap_or(false) {
                        remove_unit(s, id);
                    }
                }
            }
            "Load" => {
                let (lid, tid) = (num(&a["loadedId"]) as u32, num(&a["transportId"]) as u32);
                let (Some(l), Some(t)) = (s.units.get(&lid).cloned(), s.units.get(&tid).cloned()) else {
                    r.check("load.units_known", false, || tag(c, format!("{lid}/{tid}")));
                    continue;
                };
                r.check("load.same_tile", (l.x, l.y) == (t.x, t.y), || tag(c, format!("{} onto {}", l.kind, t.kind)));
                r.check("load.capacity", t.cargo.len() < capacity(t.kind), || {
                    tag(c, format!("{} full ({})", t.kind, t.cargo.len()))
                });
                r.check("load.cargo_type", can_carry(t.kind, l.kind), || tag(c, format!("{} into {}", l.kind, t.kind)));
                s.units.get_mut(&tid).unwrap().cargo.push(lid);
                let lu = s.units.get_mut(&lid).unwrap();
                lu.carried_by = Some(tid);
                lu.moved = true;
            }
            "Unload" => {
                let tid = num(&a["transportId"]) as u32;
                let uu = unit_from(&a["unloadedUnit"]);
                let Some(t) = s.units.get(&tid).cloned() else {
                    r.check("unload.units_known", false, || tag(c, format!("transport {tid}")));
                    continue;
                };
                r.check("unload.was_cargo", t.cargo.contains(&uu.id), || tag(c, format!("{} not in {}", uu.kind, t.kind)));
                r.check("unload.adjacent", dist((t.x, t.y), (uu.x, uu.y)) == 1, || {
                    tag(c, format!("{} from {:?} to {:?}", uu.kind, (t.x, t.y), (uu.x, uu.y)))
                });
                let tt = s.terrain_at(uu.x, uu.y);
                r.check("unload.passable", move_cost(tt, tables().unit(uu.kind).move_type).is_some(), || {
                    tag(c, format!("{} onto {}", uu.kind, tables().tile(tt).name))
                });
                s.units.get_mut(&tid).unwrap().cargo.retain(|&x| x != uu.id);
                if let Some(m) = s.units.get_mut(&uu.id) {
                    m.carried_by = None;
                    m.x = uu.x;
                    m.y = uu.y;
                    m.moved = true;
                }
                // Dropped on rubble: as a unit stopping there, its leftover seam HP resets.
                if let Some(b) = s.buildings.get_mut(&(uu.x, uu.y)) {
                    if matches!(b.terrain, 115 | 116) {
                        b.capture = CAPTURE_POINTS;
                    }
                }
            }
            "Join" => {
                let jid = num(&a["joinId"]) as u32;
                let ju = unit_from(&a["joinedUnit"]);
                let new_funds = num(&a["newFunds"]);
                let (Some(mover), Some(target)) = (s.units.get(&jid).cloned(), s.units.get(&ju.id).cloned()) else {
                    r.check("join.units_known", false, || tag(c, format!("{jid}/{}", ju.id)));
                    continue;
                };
                r.check("join.same_kind", mover.kind == target.kind, || tag(c, format!("{} into {}", mover.kind, target.kind)));
                let (Some(a1), Some(a2)) = (mover.hp.display(), target.hp.display()) else {
                    r.skip("join: hp uncertain");
                    continue;
                };
                let sum = a1 as u32 + a2 as u32;
                let want_hp = sum.min(10) as u8;
                // At the owner's price (Kanbei's joins refund 120%).
                let refund = (sum.saturating_sub(10)) as i64 * libaw::sim::owner_price(s, mover.owner, mover.kind) / 10;
                r.check("join.hp", hp_display(&a["joinedUnit"]["units_hit_points"]) == want_hp, || {
                    tag(c, format!("{a1}+{a2} -> {}", hp_display(&a["joinedUnit"]["units_hit_points"])))
                });
                let funds = s.player(mover.owner).map(|p| p.funds).unwrap_or(0);
                r.check("join.refund", new_funds == funds + refund, || {
                    tag(c, format!("{} {a1}+{a2}: funds {funds} + {refund} vs recorded {new_funds}", mover.kind))
                });
                if let Some(p) = s.player_mut(mover.owner) {
                    p.funds = new_funds;
                }
                // The merged unit keeps any capture in progress on this tile.
                s.units.remove(&jid);
                let t = s.units.get_mut(&ju.id).unwrap();
                t.hp = Hp::from_display(want_hp);
                t.fuel = ju.fuel;
                t.ammo = ju.ammo;
                t.moved = true;
            }
            "Repair" => {
                let boat = num(&a["unitId"]) as u32;
                let rid = num(&a["repairedUnit"]["units_id"]) as u32;
                let hp_after = hp_display(&a["repairedUnit"]["units_hit_points"]);
                let funds = num(&a["funds"]);
                if let (Some(b), Some(t)) = (s.units.get(&boat).cloned(), s.units.get(&rid).cloned()) {
                    r.check("repair.adjacent", dist((b.x, b.y), (t.x, t.y)) == 1, || tag(c, t.kind.to_string()));
                    if let Some(before) = t.hp.display() {
                        let have0 = s.player(t.owner).map(|p| p.funds).unwrap_or(0);
                        let afford = have0 >= libaw::sim::owner_price(s, t.owner, t.kind) / 10;
                        let want = if afford { (before + 1).min(10) } else { before };
                        r.check("repair.hp", hp_after == want, || tag(c, format!("{} {before} -> {hp_after}", t.kind)));
                        let cost = if want > before { libaw::sim::owner_price(s, t.owner, t.kind) / 10 } else { 0 }; // at the owner's price (Kanbei 120%)
                        let have = s.player(t.owner).map(|p| p.funds).unwrap_or(0);
                        if funds != have - cost && hidden_repairs(r, s, t.owner, have - cost - funds, false) {
                            // An earlier repair of a hidden unit this turn has no record.
                            r.check("repair.funds_hidden", true, String::new);
                        } else {
                        r.check("repair.funds", funds == have - cost, || {
                            tag(c, format!("{} repair: {have} - {cost} vs {funds}", t.kind))
                        });
                        }
                    }
                    let info = tables().unit(t.kind);
                    let m = s.units.get_mut(&rid).unwrap();
                    m.hp = Hp::from_display(hp_after);
                    m.fuel = info.fuel as i32;
                    m.ammo = info.ammo as i32;
                    if let Some(p) = s.player_mut(t.owner) {
                        p.funds = funds;
                    }
                    if let Some(bm) = s.units.get_mut(&boat) {
                        bm.moved = true;
                    }
                }
            }
            "NextTurn" => {
                let next = num(&a["nextPId"]) as u32;
                let day = num(&a["day"]) as u32;
                let next_funds = num(&a["nextFunds"]);
                let before: BTreeMap<UnitId, Unit> = s.units.clone();
                start_turn(s, next, day);
                let supplied = apc_supply(s, next);
                let rec_sup: std::collections::BTreeSet<UnitId> = items(&a["supplied"]).iter().map(|x| num(x) as u32).collect();
                // Sonja's turn starts list only some too (her opponents' view; 8 games, e.g.
                // game-1728873 day 5: an Infantry beside her APC, full next turn, unlisted).
                let sonja = co_of(s, next) == "Sonja";
                if (r.fog || sonja) && rec_sup.is_subset(&supplied) && rec_sup != supplied {
                    // Fog games list only some of the supplied units (those in view).
                    r.skip(if sonja { "turn.supplied_set: Sonja, partial list" } else { "turn.supplied_set: fog game, partial list" });
                } else {
                r.check("turn.supplied_set", supplied == rec_sup, || {
                    tag(c, format!("engine supplied {supplied:?}, recorded {rec_sup:?}"))
                });
                }
                check_repairs(s, &before, a, r, c);
                let ours = s.player(next).map(|p| p.funds).unwrap_or(-1);
                // Sonja's units are repaired with hidden HP, so our HP guess can be off by up to
                // 2 repair steps each way: accept a gap that some such combination explains.
                let hidden_steps: Vec<i64> = items(&a["repaired"]).iter()
                    .filter(|x| x["units_hit_points"].as_str() == Some("?"))
                    .filter_map(|x| s.units.get(&(num(&x["units_id"]) as u32)))
                    .map(|u| tables().unit(u.kind).cost as i64 / 10).collect();
                if r.fog && next_funds == 0 && ours != 0 {
                    r.skip("turn.next_funds: hidden by fog");
                } else if ours != next_funds && !hidden_steps.is_empty() {
                    let mut gaps = std::collections::BTreeSet::from([0i64]);
                    for st in &hidden_steps {
                        gaps = gaps.iter().flat_map(|g| (-2..=2).map(move |k| g + k * st)).collect();
                    }
                    r.check("turn.next_funds_hidden", gaps.contains(&(ours - next_funds)), || {
                        tag(c, format!("next player {next} ({}): engine funds {ours}, recorded {next_funds}, not explained by hidden repairs", co_of(s, next)))
                    });
                } else if hidden_repairs(r, s, next, ours - next_funds, true) {
                    // A hidden unit's turn-start repair: paid for, in no list.
                    r.check("turn.next_funds_hidden", true, String::new);
                } else {
                    r.check("turn.next_funds", ours == next_funds, || {
                        tag(c, format!("next player {next} ({}): engine funds {ours}, recorded {next_funds}", co_of(s, next)))
                    });
                }
                if !(r.fog && next_funds == 0) {
                    if let Some(p) = s.player_mut(next) {
                        p.funds = next_funds;
                    }
                }
            }
            "Unhide" | "Hide" => {
                // Fog records may give only the id: {"action":"Hide","unitId":..,"vision":true}.
                if !a["unit"].is_object() {
                    let id = num(&a["unitId"]) as u32;
                    match s.units.get_mut(&id) {
                        Some(m) => m.dived = kind == "Hide",
                        None => { r.check("hide.unit_known", false, || tag(c, format!("unit {id}"))); }
                    }
                    continue;
                }
                let rec = unit_from(&a["unit"]);
                match s.units.get_mut(&rec.id) {
                    Some(m) => {
                        m.dived = kind == "Hide";
                        m.fuel = rec.fuel;
                        m.moved = true;
                    }
                    None => {
                        // It was hidden from this view until now.
                        let mut u = rec;
                        u.dived = false;
                        u.moved = true;
                        s.units.insert(u.id, u);
                    }
                }
            }
            "Launch" => {
                let (sx, sy) = (num(&a["siloX"]) as u16, num(&a["siloY"]) as u16);
                let (tx, ty) = (num(&a["targetX"]) as u16, num(&a["targetY"]) as u16);
                let launcher = s.unit_at(sx, sy).cloned();
                r.check("launch.foot_on_silo", launcher.as_ref().is_some_and(|u| is_foot(u.kind)), || {
                    tag(c, format!("silo {:?} has {:?}", (sx, sy), launcher.as_ref().map(|u| u.kind.clone())))
                });
                let silo = s.buildings.get(&(sx, sy)).map(|b| b.terrain);
                r.check("launch.loaded_silo", silo.is_some_and(|t| tables().tile(t).building == Some(libaw::data::BuildingKind::Missile)), || {
                    tag(c, format!("silo terrain {silo:?}"))
                });
                if let Some(b) = s.buildings.get_mut(&(sx, sy)) {
                    b.terrain = 112; // Missile Silo Empty
                }
                // 3 HP to every unit within 2 tiles of the target; it can't kill (leaves 0.1).
                let dmg = (-num(&a["hp"])).max(0) as u8 * 10;
                for u in s.units.values_mut() {
                    if u.carried_by.is_none() && dist((tx, ty), (u.x, u.y)) <= 2 {
                        u.hp = Hp { lo: u.hp.lo.saturating_sub(dmg).max(1), hi: u.hp.hi.saturating_sub(dmg).max(1) };
                    }
                }
                if let Some(u) = launcher {
                    s.units.get_mut(&u.id).unwrap().moved = true;
                }
            }
            "AttackSeam" => {
                let (x, y) = (num(&a["seamX"]) as u16, num(&a["seamY"]) as u16);
                let hp = num(&a["seamHp"]) as i32;
                let aid = num(&a["attacker"]["units_id"]) as u32;
                if let Some(u) = s.units.get(&aid).cloned() {
                    let d = dist((u.x, u.y), (x, y));
                    let ri = tables().unit(u.kind).range;
                    let co = co_of(s, u.owner);
                    let pw = s.player(u.owner).map(|p| p.power.clone()).unwrap_or_default();
                    // Indirects get their CO's range bonus (Grit +1) against seams too.
                    let maxr = if is_indirect(u.kind) { (ri[1] as i32 + libaw::co::range_bonus(&co, &pw, u.kind)).max(2) as u32 } else { ri[1] as u32 };
                    r.check("seam.range", d >= ri[0] as u32 && d <= maxr, || tag(c, format!("{} at {d}", u.kind)));
                    let moved = r.last_move.is_some_and(|(id, m)| id == u.id && m);
                    r.check("legal.seam_target", libaw::actions::seam_targets(s, &u, (u.x, u.y), moved).contains(&(x, y)), || {
                        tag(c, format!("{} ({}) -> seam {:?} at distance {d} not generated (moved={moved})", u.kind, co, (x, y)))
                    });
                    if let Some(before) = s.buildings.get(&(x, y)).map(|b| b.capture) {
                        let want = libaw::sim::seam_damage(s, &u).map(|d| (before - d).max(0));
                        r.check("seam.damage", want == Some(hp.max(0)), || tag(c, format!("{} {}hp ({}) on seam {before}: engine {want:?}, recorded {hp} [base {:?} att {} on {} at {:?}, power {}]",
                            u.kind, u.hp.display_hi(), co, libaw::rules::base_damage_now(&u, libaw::data::UnitType::Neotank),
                            libaw::combat::att_value(s, &u, s.terrain_at(u.x, u.y), false),
                            libaw::data::tables().tile(s.terrain_at(u.x, u.y)).name, (u.x, u.y),
                            s.player(u.owner).map(|p| p.power.clone()).unwrap_or_default())));
                    }
                    let m = s.units.get_mut(&aid).unwrap();
                    m.ammo = num(&a["attacker"]["units_ammo"]) as i32;
                    m.moved = true;
                }
                if hp <= 0 {
                    // A broken seam stays in the building list as rubble; its capture field
                    // keeps the HP the seam had before the breaking hit.
                    if let Some(b) = s.buildings.get_mut(&(x, y)) {
                        b.terrain = if b.terrain == 113 { 115 } else { 116 };
                    }
                } else if let Some(b) = s.buildings.get_mut(&(x, y)) {
                    b.capture = hp;
                }
            }
            "Supply" => {
                // Newer replays record the APC's Supply command explicitly.
                for x in items(&a["suppliedIds"]) {
                    let id = num(x) as u32;
                    if let Some(u) = s.units.get_mut(&id) {
                        let info = tables().unit(u.kind);
                        u.fuel = info.fuel as i32;
                        u.ammo = info.ammo as i32;
                    } else {
                        r.check("supply.unit_known", false, || tag(c, format!("supplied {id} unknown")));
                    }
                }
            }
            "Delete" => {
                // A player scrapping one of their own units.
                let id = num(&a["deletedId"]) as u32;
                let mine = s.units.get(&id).map(|u| u.owner == s.current);
                r.check("delete.own_unit", mine == Some(true), || tag(c, format!("delete {id}: {mine:?}")));
                remove_unit(s, id);
            }
            "Resign" => return Err("resign".into()),
            // AWBW lost this action when it saved the replay (the zip has "Array" in its place;
            // tools/awbw_zip.py): the rest of the turn can't be replayed.
            "Lost" => return Err("the replay lost an action".into()),
            "Power" => {
                // Eagle's Lightning Strike lets units that already moved act again: an Artillery
                // that moved before it fires from where it stands after (game-1608739 day 10).
                r.last_move = None;
                apply_power(s, a, r, c)
            }
            other => return Err(format!("unsupported action {other}")),
        }
    }
    Ok(())
}

/// NextTurn lists the units it repaired (with new HP) and the units APCs supplied.
fn check_repairs(s: &State, before: &BTreeMap<UnitId, Unit>, a: &Value, r: &mut Report, c: &Ctx) {
    // Sonja's units are listed with HP "?" whether or not they were repaired: no information.
    let hidden: std::collections::HashSet<UnitId> = items(&a["repaired"]).iter()
        .filter(|x| x["units_hit_points"].as_str() == Some("?"))
        .map(|x| num(&x["units_id"]) as u32).collect();
    let rec: BTreeMap<UnitId, u8> = items(&a["repaired"]).iter()
        .filter(|x| x["units_hit_points"].as_str() != Some("?"))
        .map(|x| (num(&x["units_id"]) as u32, hp_display(&x["units_hit_points"]))).collect();
    let next = s.current;
    // Sonja's turn starts list no repairs at all in the exports (none in 541 of hers across 40
    // high-funds games): no information.
    let sonja_unlisted = co_of(s, next) == "Sonja" && items(&a["repaired"]).is_empty();
    for (id, u) in &s.units {
        if u.owner != next {
            continue;
        }
        let Some(b) = before.get(id) else { continue };
        if sonja_unlisted {
            r.skip("repair: Sonja's repairs unlisted");
            continue;
        }
        if hidden.contains(id) {
            r.skip("repair: hidden HP (Sonja)");
            continue;
        }
        // Repaired as the record sees it: the displayed HP changed. (Topping a 9.x unit up to
        // 10.0 changes nothing on display, and AWBW lists every full-HP unit it services.)
        let ours = (u.hp.display_lo(), u.hp.display_hi()) != (b.hp.display_lo(), b.hp.display_hi());
        let theirs = rec.get(id);
        if u.dived && ours && theirs.is_none() {
            // A dived Sub's repair is made and paid for (the next turn shows the HP and the
            // funds) but left out of the list, as hidden units are (11 games, e.g.
            // game-1675204 day 12).
            r.skip("repair: dived unit unlisted");
            continue;
        }
        if r.fog && ours && theirs.is_none() {
            // Fog games' repair lists are incomplete (and repeat entries); the next turn's
            // HP compare still checks the repair.
            r.skip("repair: unlisted in a fog game");
            continue;
        }
        r.check("turn.repaired_set", ours == theirs.is_some_and(|&h| Some(h) != b.hp.display()) || theirs.is_some() == ours, || {
            tag(c, format!("{} {id} ({}) hp {:?}: engine repaired={ours}, recorded {:?}", u.kind, co_of(s, next), b.hp.display(), theirs))
        });
        if let Some(&h) = theirs {
            r.check("turn.repaired_hp", u.hp.display_hi() == h, || {
                tag(c, format!("{} {id} ({}) {:?} -> engine {}, recorded {h}", u.kind, co_of(s, next), b.hp.display(), u.hp.display_hi()))
            });
        }
    }
    for x in items(&a["supplied"]) {
        let id = num(x) as u32;
        r.check("turn.supplied_known", s.units.contains_key(&id), || tag(c, format!("supplied {id} unknown")));
    }
}


fn moved_this_action(_u: &Unit) -> bool {
    false // Move and Fire are separate records; the move check covers indirect move-and-fire later.
}



/// A CO power or super power. AWBW records most of its effects on the action itself:
/// changed units (`unitReplace`), across-the-board HP changes (`hpChange`), weather, funds.
/// FIRE_CASES=path: append each recorded attack (both HPs known) as a JSON line, so other
/// engines can be scored on the same cases (tools/warsworld bench). `ours` is our verdict.
fn export_fire(s: &State, att: &Unit, def: &Unit, def_after: u8, att_after: u8, ours: bool) {
    let Ok(path) = std::env::var("FIRE_CASES") else { return };
    let side = |u: &Unit| json!({
        "kind": u.kind, "hp": [u.hp.lo, u.hp.hi], "x": u.x, "y": u.y, "ammo": u.ammo,
        "terrain": tables().tile(s.terrain_at(u.x, u.y)).name, "co": co_of(s, u.owner), "power": pw(s, u.owner),
        "towers": libaw::combat::towers(s, u.owner),
    });
    let line = json!({"attacker": side(att), "defender": side(def), "weather": s.weather.to_string(),
        "def_after": def_after, "att_after": att_after, "ours_ok": ours}).to_string();
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
    }
}

/// After a fire: charge the meters the engine's way and compare with the recorded values
/// (`copValues`), then take the recorded values so one miss doesn't spread.
fn meter_check(s: &mut State, a: &Value, r: &mut Report, c: &Ctx, fight: Option<(Unit, u8, Unit, u8)>) {
    let cv = &a["copValues"];
    if !cv.is_object() {
        return;
    }
    if let Some((att, al, def, dl)) = fight {
        let before: Vec<(u32, i64)> = s.players.iter().map(|p| (p.id, p.meter)).collect();
        libaw::sim::charge(s, &att, al, &def, dl);
        for side in ["attacker", "defender"] {
            let pid = num(&cv[side]["playerId"]) as u32;
            let want = num(&cv[side]["copValue"]);
            let ours = s.player(pid).map(|p| p.meter).unwrap_or(-1);
            let was = before.iter().find(|b| b.0 == pid).map(|b| b.1).unwrap_or(-1);
            r.check("power.meter", ours == want, || {
                tag(c, format!("{side} {pid} ({}, power {}): meter {was} -> engine {ours}, recorded {want} [{} lost {al}, {} lost {dl}]",
                    co_of(s, pid), pw(s, pid), att.kind, def.kind))
            });
        }
    }
    for side in ["attacker", "defender"] {
        let pid = num(&cv[side]["playerId"]) as u32;
        if let Some(p) = s.player_mut(pid) {
            p.meter = num(&cv[side]["copValue"]);
        }
    }
}

fn apply_power(s: &mut State, a: &Value, r: &mut Report, c: &Ctx) {
    let pid = num(&a["playerId"]) as u32;
    let kind = a["coPower"].as_str().unwrap_or("Y").to_string();
    r.check("power.player_is_current", pid == s.current, || tag(c, format!("power by {pid}")));
    if s.player(pid).is_some() {
        let was = s.player(pid).map(|p| p.meter).unwrap_or(0);
        libaw::sim::spend_power(s, pid, &kind);
        if let Some(want) = opt_num(&a["copValue"]) {
            let ours = s.player(pid).map(|p| p.meter).unwrap_or(-1);
            r.check("power.meter_after_use", ours == want, || {
                tag(c, format!("{} {kind}: meter {was} -> engine {ours}, recorded {want}", co_of(s, pid)))
            });
            s.player_mut(pid).unwrap().meter = want;
        }
    }
    // Sasha's Market Crash drains other meters: predict from the state before the record's
    // values are written, then compare.
    let mut drained = s.clone();
    let drain_modelled = co_of(s, pid) == "Sasha" && kind == "Y" && libaw::sim::power_effects(&mut drained, pid, &kind);
    if drain_modelled {
        if let Value::Object(m) = &a["playerReplace"] {
            let mut bad = vec![];
            for (id, v) in m {
                if let (Ok(id), Some(cp)) = (id.parse::<u32>(), opt_num(&v["players_co_power"])) {
                    let ours = drained.player(id).map(|p| p.meter).unwrap_or(-1);
                    if ours != cp { bad.push(format!("player {id} meter engine {ours}, record {cp}")); }
                }
            }
            r.check("power.drain", bad.is_empty(), || tag(c, format!("Sasha Y: {}", bad.join("; "))));
        }
    }
    if let Value::Object(m) = &a["playerReplace"] {
        for (id, v) in m {
            if let (Ok(id), Some(cp)) = (id.parse::<u32>(), opt_num(&v["players_co_power"])) {
                if let Some(p) = s.player_mut(id) { p.meter = cp; }
            }
        }
    }
    // The engine's prediction of the instant effects, compared after the record is applied.
    let mut pred = s.clone();
    let targets: Vec<(u16, u16)> = a["missileCoords"].as_array().map(|v| v.iter().filter_map(|c| {
        Some((opt_num(&c["x"])? as u16, opt_num(&c["y"])? as u16))
    }).collect()).unwrap_or_default();
    // The server aims missiles; the record says where. Compare the engine's own aim when every
    // displayed HP is certain. Fog games too: the export shows every unit, and the server aims
    // on the whole board (all 42 checkable fog-game powers cached by 2026-11-29 match).
    if !targets.is_empty() {
        if s.units.values().any(|u| u.carried_by.is_none() && u.hp.display().is_none()) {
            r.skip("power: missile aim not compared (uncertain HP)");
        } else {
            let ours = libaw::sim::missile_targets(s, pid, &kind);
            r.check("power.missile_aim", ours == targets, || tag(c, format!("{} {kind}: engine aims {ours:?}, recorded {targets:?}", co_of(s, pid))));
        }
    }
    // --missiles: keep the case (the board just before the power, both aims) for the test set.
    let mut case = (r.keep_missiles && !targets.is_empty()).then(|| missile_case(s, a, pid, &kind, &targets, r.fog, c));
    let modelled = libaw::sim::power_effects_at(&mut pred, pid, &kind, if targets.is_empty() { None } else { Some(&targets) });
    // Older records: a movement change for all the player's units ("global").
    if let Some(d) = opt_num(&a["global"]["units_movement_points"]) {
        let ids: Vec<UnitId> = s.units.values().filter(|u| u.owner == pid).map(|u| u.id).collect();
        for id in ids {
            let m = movement_range(s, &s.units[&id]) as i64 + d;
            s.move_override.insert(id, m.max(0) as u32);
        }
    }
    for u in items(&a["unitReplace"]["units"]) {
        let id = num(&u["units_id"]) as u32;
        if let Some(m) = opt_num(&u["units_movement_points"]) {
            // Sami's record lists whatever stands on a foot soldier's tile, so a loaded
            // transport shows its passenger's bonus. It keeps its own movement.
            let sami_transport = co_of(s, pid) == "Sami" && s.units.get(&id).is_some_and(|x| !is_foot(x.kind));
            if !sami_transport {
                s.move_override.insert(id, m as u32);
            }
        }
        let Some(su) = s.units.get_mut(&id) else { continue };
        if !u["units_hit_points"].is_null() {
            su.hp = Hp::from_display(hp_display(&u["units_hit_points"]));
        }
        if let Some(v) = opt_num(&u["units_fuel"]) { su.fuel = v as i32; }
        if let Some(v) = opt_num(&u["units_ammo"]) { su.ammo = v as i32; }
        if let Some(v) = opt_num(&u["units_moved"]) { su.moved = v != 0; su.stunned = v == -1; }
    }
    // Sensei's powers put units on the board (`unitAdd`: ids and sites, the type once): add
    // them with the record's ids, and compare with the sites and units the engine spawned.
    // The game's unit limit isn't in the records and can stop the spawn early (cities go row
    // by row), so the recorded sites must be the first of the engine's.
    let added = items(&a["unitAdd"]["units"]);
    if !added.is_empty() {
        let row = |p: &(u16, u16)| (p.1, p.0);
        let mut ours: Vec<&Unit> = pred.units.values().filter(|u| !s.units.contains_key(&u.id)).collect();
        ours.sort_by_key(|u| row(&(u.x, u.y)));
        let kind = a["unitAdd"]["unitName"].as_str().and_then(libaw::data::UnitType::from_name);
        let mut want: Vec<(u16, u16)> = added.iter().map(|u| (num(&u["units_x"]) as u16, num(&u["units_y"]) as u16)).collect();
        want.sort_by_key(row);
        let got: Vec<(u16, u16)> = ours.iter().map(|u| (u.x, u.y)).collect();
        let kinds_ok = ours.iter().all(|u| Some(u.kind) == kind);
        r.check("power.spawn", modelled && kinds_ok && got.starts_with(&want), || tag(c, format!("{} {}: engine spawns {:?} {got:?}, recorded {kind:?} {want:?}",
            co_of(s, pid), a["coPower"], ours.first().map(|u| u.kind))));
        let owner = opt_num(&a["unitAdd"]["playerId"]).map(|p| p as u32).unwrap_or(pid);
        for x in added {
            let id = num(&x["units_id"]) as UnitId;
            let at = (num(&x["units_x"]) as u16, num(&x["units_y"]) as u16);
            let Some(kind) = kind else { continue };
            let info = tables().unit(kind);
            // AWBW: 9 HP, unwaited (they can act this turn), full fuel and ammo.
            s.units.insert(id, Unit {
                id, owner, kind, x: at.0, y: at.1, hp: Hp::exact(90), fuel: info.fuel as i32, ammo: info.ammo as i32,
                moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false,
            });
        }
    }
    for (key, sign) in [("hpGain", 1i32), ("hpLoss", -1)] {
        let h = &a["hpChange"][key];
        if !h.is_object() {
            continue;
        }
        let players: Vec<u32> = items(&h["players"]).into_iter().map(|p| num(p) as u32).collect();
        let n = (num(&h["hp"]).abs() as i32 * 10) * sign;
        let fuel = h["units_fuel"].as_f64().unwrap_or(1.0);
        // Losses skip units inside transports; Andy's heals reach them (Hyper Upgrade healed
        // an Infantry riding a Black Boat, game-1754919 turn 28), Hawke's don't.
        let reaches_cargo = sign > 0 && co_of(s, pid) != "Hawke";
        for u in s.units.values_mut().filter(|u| players.contains(&u.owner) && (reaches_cargo || u.carried_by.is_none())) {
            let f = |v: u8| (v as i32 + n).clamp(1, 100) as u8; // a power never kills
            u.hp = Hp { lo: f(u.hp.lo), hi: f(u.hp.hi) };
            if fuel != 1.0 {
                u.fuel = (u.fuel as f64 * fuel).ceil() as i32; // Drake: 47 -> 24
            }
        }
    }
    if let Some(w) = a["weatherReplace"]["weatherCode"].as_str().and_then(|w| w.chars().next()) {
        s.weather = w;
    }
    if let Some(m) = a["playerReplace"].as_object() {
        for (id, v) in m {
            let id: u32 = id.parse().unwrap_or(0);
            if let (Some(f), Some(p)) = (opt_num(&v["players_funds"]), s.player_mut(id)) {
                p.funds = f;
            }
        }
    }
    if !modelled {
        r.skip(&format!("power effects not modelled: {} {kind}", co_of(s, pid)));
        return;
    }
    let co = co_of(s, pid);
    // Carried units aren't in the record's unit list; take the engine's fuel and ammo for
    // them (Jess's resupply reaches them: the next turn shows them full).
    let carried: Vec<UnitId> = s.units.values().filter(|u| u.carried_by.is_some()).map(|u| u.id).collect();
    for id in carried {
        if let (Some(p), Some(u)) = (pred.units.get(&id), s.units.get_mut(&id)) {
            u.fuel = p.fuel;
            u.ammo = p.ammo;
        }
    }
    // Fog: the power record lists only units its viewer could see; for the rest take the
    // engine's result (the next turn's compare checks it).
    // A hidden (dived) unit is left out of the list too, fog or not (game-1692796: Von
    // Bolt's missile on a hidden Stealth; 7 HP next turn, as the engine has it).
    {
        let listed: std::collections::HashSet<UnitId> = items(&a["unitReplace"]["units"]).iter().map(|u| num(&u["units_id"]) as u32).collect();
        let unlisted: Vec<UnitId> = s.units.values().filter(|u| r.fog || u.dived).map(|u| u.id).filter(|id| !listed.contains(id)).collect();
        for id in unlisted {
            if let (Some(p), Some(u)) = (pred.units.get(&id), s.units.get_mut(&id)) {
                if p.hp != u.hp || p.stunned != u.stunned || p.fuel != u.fuel || p.ammo != u.ammo {
                    r.skip("power: unit unlisted (fog or hidden), engine's result taken");
                    u.hp = p.hp;
                    u.stunned = p.stunned;
                    // Jess's resupply reaches a dived Sub or Stealth too (game-1589593 day 29:
                    // fuel back to 60, unlisted).
                    u.fuel = p.fuel;
                    u.ammo = p.ammo;
                }
            }
            // And Max's movement bonus (game-1748879 day 15: a dived Sub moved 6).
            if let Some(&m) = pred.move_override.get(&id) {
                s.move_override.entry(id).or_insert(m);
            }
        }
    }
    // Von Bolt's Ex Machina on Sonja's units: the record shows them untouched and unstunned,
    // but her next turn shows the 3 HP lost (game-1736095 days 11, 14, 17; her funds also pay
    // the repairs). Her HP is hidden from her opponent: take the engine's result.
    if co != "Sonja" {
        let sonja: Vec<UnitId> = s.units.values().filter(|u| u.owner != pid && co_of(s, u.owner) == "Sonja").map(|u| u.id).collect();
        for id in sonja {
            if let (Some(p), Some(u)) = (pred.units.get(&id), s.units.get_mut(&id)) {
                if p.hp != u.hp || p.stunned != u.stunned {
                    r.skip("power: Sonja's unit, hidden effect, engine's result taken");
                    u.hp = p.hp;
                    u.stunned = p.stunned;
                    r.hidden_hp.insert(id);
                }
            }
        }
    }
    // Sonja's units listed with HP "?" (Kindle's Urban Blight on them, game-1749528): their
    // HP is hidden, so take the engine's result and stop comparing their HP this turn.
    for x in items(&a["unitReplace"]["units"]) {
        if x["units_hit_points"].as_str() != Some("?") { continue; }
        let id = num(&x["units_id"]) as u32;
        if let (Some(p), Some(u)) = (pred.units.get(&id), s.units.get_mut(&id)) {
            r.skip("power: hidden HP (Sonja), engine's result taken");
            u.hp = p.hp;
            r.hidden_hp.insert(id);
        }
    }
    let mut bad = vec![];
    for (id, u) in &s.units {
        let Some(p) = pred.units.get(id) else { continue };
        // The record shows displayed HP (1-10): compare that, not our internal estimate.
        let shown = |h: Hp| ((h.lo as i32 + 9) / 10, (h.hi as i32 + 9) / 10);
        if p.stunned != u.stunned {
            bad.push(format!("{} {id}: engine stunned {}, record {}", u.kind, p.stunned, u.stunned));
        }
        // The record's unit list leaves out carried units, though Jess's resupply reaches
        // them (the next turn shows them full): don't compare their fuel here.
        let fuel_ok = p.fuel == u.fuel || u.carried_by.is_some();
        if shown(p.hp) != shown(u.hp) || !fuel_ok {
            bad.push(format!("{} {id}: engine hp {:?} fuel {}, record hp {:?} fuel {}", u.kind, p.hp, p.fuel, u.hp, u.fuel));
        }
        let (mp, mr) = (movement_range(&pred, p), movement_range(s, u));
        if mp != mr {
            bad.push(format!("{} {id}: engine move {mp}, record {mr}", u.kind));
        }
    }
    if pred.weather != s.weather {
        bad.push(format!("weather engine {} record {}", pred.weather, s.weather));
    }
    if !bad.is_empty() {
        *r.tally.entry(format!("power effects differ: {co} {kind}")).or_default() += 1;
    }
    if let Some(mut case) = case.take() {
        // The engine's displayed HP after the recorded missiles, per unit the record lists.
        let ids: Vec<u32> = items(&a["unitReplace"]["units"]).iter().map(|u| num(&u["units_id"]) as u32).collect();
        case["engine_after"] = ids.iter().filter_map(|id| pred.units.get(id).map(|p| (id.to_string(), json!(p.hp.display_hi())))).collect::<serde_json::Map<_, _>>().into();
        case["effects_ok"] = json!(bad.is_empty());
        r.missiles.push(case);
    }
    r.check("power.effects", bad.is_empty(), || tag(c, format!("{co} {kind}: {}", bad.iter().take(3).cloned().collect::<Vec<_>>().join("; "))));
}

/// One missile power as a test case: the board just before it (every uncarried unit, with
/// what the aim weighs), where the record and the engine aim, and the HP the record shows
/// after (the last listing of each unit; Rachel's record lists units again per missile).
fn missile_case(s: &State, a: &Value, pid: PlayerId, kind: &str, targets: &[(u16, u16)], fog: bool, c: &Ctx) -> Value {
    let units: Vec<Value> = s.units.values().filter(|u| u.carried_by.is_none()).map(|u| {
        let capturing = s.buildings.get(&(u.x, u.y)).is_some_and(|b| b.capture < CAPTURE_POINTS);
        json!({"id": u.id, "x": u.x, "y": u.y, "owner": u.owner, "enemy": !s.allied(u.owner, pid), "kind": u.kind.to_string(),
               "hp": [u.hp.display_lo(), u.hp.display_hi()], "price": owner_price(s, u.owner, u.kind), "foot": is_foot(u.kind),
               "capturing": capturing, "dived": u.dived})
    }).collect();
    let mut after = serde_json::Map::new();
    let mut listings = 0;
    for u in items(&a["unitReplace"]["units"]) {
        listings += 1;
        after.insert(num(&u["units_id"]).to_string(), u["units_hit_points"].clone());
    }
    json!({
        "game": c.game, "file": c.file, "co": co_of(s, pid).to_string(), "power": kind,
        "power_name": a["powerName"], "player": pid, "fog": fog,
        "uncertain_hp": s.units.values().any(|u| u.carried_by.is_none() && u.hp.display().is_none()),
        "width": s.width, "height": s.height, "terrain": s.terrain,
        "recorded": targets.iter().map(|t| [t.0, t.1]).collect::<Vec<_>>(),
        "engine": libaw::sim::missile_targets(s, pid, kind).iter().map(|t| [t.0, t.1]).collect::<Vec<_>>(),
        "units": units, "record_after": after, "record_listings": listings,
    })
}



/// Compare engine state after a turn with the recorded state at the start of the next turn.
fn compare(ours: &State, rec: &State, r: &mut Report, c: &Ctx) -> bool {
    let mut clean = true;
    // A hidden unit the record shows again is hidden no longer.
    r.hidden_units.retain(|id, _| !rec.units.contains_key(id));
    for rp in &rec.players {
        let Some(p) = ours.player(rp.id) else { continue };
        r.check("state.power_costs", (p.cop_cost, p.scop_cost) == (rp.cop_cost, rp.scop_cost), || {
            tag(c, format!("{} costs {}/{}, recorded {}/{}", p.co, p.cop_cost, p.scop_cost, rp.cop_cost, rp.scop_cost))
        });
        r.check("state.power_meter", p.meter == rp.meter, || {
            tag(c, format!("{} meter {}, recorded {}", p.co, p.meter, rp.meter))
        });
    }
    for (id, ru) in &rec.units {
        let Some(u) = ours.units.get(id) else {
            clean &= r.check("state.unit_exists", false, || tag(c, format!("recorded {} {id} missing", ru.kind)));
            continue;
        };
        clean &= r.check("state.unit_pos", (u.x, u.y) == (ru.x, ru.y), || {
            tag(c, format!("{} {id} at {:?}, recorded {:?}", u.kind, (u.x, u.y), (ru.x, ru.y)))
        });
        if r.hidden_hp.contains(id) {
            r.skip("compare: HP hidden by Sonja this turn");
        } else
        { // The record's HP is a range too: one displayed value, or anything alive when hidden ("?").
          clean &= r.check("state.unit_hp", ru.hp.intersect(u.hp).is_some(), || {
            let shown = ru.hp.display().map_or("?".to_string(), |d| d.to_string());
            tag(c, format!("{} {id} hp {}..{}, recorded {shown}", u.kind, u.hp.display_lo(), u.hp.display_hi()))
        }); }
        let alt = r.maybe_supplied.get(id).copied();
        let fuel_ok = u.fuel == ru.fuel || alt.is_some_and(|(f, _)| f - (tables().unit(u.kind).fuel as i32 - u.fuel) == ru.fuel || f == ru.fuel);
        let ammo_ok = u.ammo == ru.ammo || alt.is_some_and(|(_, a)| a == ru.ammo || a - (tables().unit(u.kind).ammo as i32 - u.ammo) == ru.ammo);
        clean &= r.check("state.unit_fuel", fuel_ok, || {
            let apc = ours.units.values().any(|a| a.kind == "APC" && a.owner == u.owner && dist((a.x, a.y), (u.x, u.y)) == 1);
            tag(c, format!("{} {id} ({}) fuel {}, recorded {} [on {} owner={:?} carried={:?} apc_adj={apc} mine_next={}]", u.kind, co_of(ours, u.owner), u.fuel, ru.fuel,
                tables().tile(ours.terrain_at(u.x, u.y)).name, ours.buildings.get(&(u.x, u.y)).map(|b| b.owner == Some(u.owner)), u.carried_by.map(|t| ours.units[&t].kind.clone()), u.owner == ours.current))
        });
        clean &= r.check("state.unit_ammo", ammo_ok, || {
            tag(c, format!("{} {id} ammo {}, recorded {}", u.kind, u.ammo, ru.ammo))
        });
    }
    for (id, u) in &ours.units {
        if !rec.units.contains_key(id) && matches!(u.kind, libaw::data::UnitType::Sub | libaw::data::UnitType::Stealth) && u.owner != rec.current {
            // Replays show the game from the next player's side: dived subs and hidden
            // stealths of other players aren't in the record.
            r.skip("compare: possibly dived/hidden unit absent from record");
            r.hidden_units.insert(*id, (u.owner, u.kind));
            continue;
        }
        if !rec.units.contains_key(id) && r.fog && u.carried_by.is_some() {
            r.skip("compare: fog hides cargo");
            continue;
        }
        if !rec.units.contains_key(id) {
            clean &= r.check("state.unit_extra", false, || tag(c, format!("engine has {} {id}, record doesn't", u.kind)));
        }
    }
    for (pos, rb) in &rec.buildings {
        let ob = ours.buildings.get(pos);
        clean &= r.check("state.building_owner", ob.map(|b| b.owner) == Some(rb.owner), || {
            tag(c, format!("{pos:?} owner {:?}, recorded {:?}", ob.map(|b| b.owner), rb.owner))
        });
        clean &= r.check("state.building_capture", ob.map(|b| b.capture) == Some(rb.capture), || {
            tag(c, format!("{pos:?} capture {:?}, recorded {}", ob.map(|b| b.capture), rb.capture))
        });
    }
    for rp in &rec.players {
        let op = ours.player(rp.id);
        // The player who just moved may have had a Black Boat repair a hidden unit; the next
        // player may have paid for one's turn-start repair (`--step` doesn't take the funds
        // from the NextTurn record).
        if op.is_some_and(|p| p.funds != rp.funds && hidden_repairs(r, ours, rp.id, p.funds - rp.funds, rp.id == rec.current)) {
            r.check("state.funds_hidden", true, String::new);
            continue;
        }
        clean &= r.check("state.funds", op.map(|p| p.funds) == Some(rp.funds), || {
            tag(c, format!("player {} ({}) funds {:?}, recorded {}", rp.id, rp.co, op.map(|p| p.funds), rp.funds))
        });
    }
    clean
}

/// Fog hides cargo ("?" in the transport's cargo slots, carried units left out of the list):
/// put back the cargo our own state from the previous turn had, where the transport is still
/// there and the record doesn't show the unit.
fn restore_cargo(s: &mut State, prev: &State) {
    // A hidden Stealth/dived Sub shows as surfaced in the other player's view: keep ours.
    for u in prev.units.values().filter(|u| u.dived) {
        if let Some(m) = s.units.get_mut(&u.id) {
            m.dived = true;
        }
    }
    // Repeat until nothing changes: cargo can ride in cargo (an APC aboard a Lander).
    let mut changed = true;
    while changed {
        changed = false;
        for u in prev.units.values() {
            let Some(t) = u.carried_by else { continue };
            if s.units.contains_key(&u.id) || !s.units.contains_key(&t) {
                continue;
            }
            changed = true;
            let tr = s.units.get_mut(&t).unwrap();
            if !tr.cargo.contains(&u.id) {
                tr.cargo.push(u.id);
            }
            let (x, y) = (tr.x, tr.y);
            let mut cu = u.clone();
            cu.x = x;
            cu.y = y;
            s.units.insert(cu.id, cu);
        }
    }
}

/// Fog: a move's `discovered` lists the enemy units and the buildings on tiles that just
/// came into view. Ours: vision before vs after; dived Subs / hidden Stealths count only
/// from next door.
fn check_discovered(s: &State, pid: PlayerId, mover: UnitId, from: (u16, u16), dies: bool, before: &[u8], disc: &Value, r: &mut Report, c: &Ctx) {
    let after = libaw::fog::vision(s, pid);
    // A mover that dies in its own attack sees nothing.
    let after = if dies {
        let mut s2 = s.clone();
        if let Some(m) = s2.units.get_mut(&mover) { m.carried_by = Some(mover); }
        libaw::fog::vision(&s2, pid)
    } else { after };
    let w = s.width as usize;
    let new = |x: u16, y: u16| { let i = y as usize * w + x as usize; after[i] > 0 && before[i] == 0 };
    let adjacent = |x: u16, y: u16| s.units.values().any(|o| s.allied(o.owner, pid) && o.carried_by.is_none() && dist((o.x, o.y), (x, y)) <= 1);
    // Before the move: the mover stood at `from`.
    let adjacent_before = |x: u16, y: u16| s.units.values().any(|o| s.allied(o.owner, pid) && o.carried_by.is_none()
        && dist(if o.id == mover { from } else { (o.x, o.y) }, (x, y)) <= 1);
    // A dived unit shows only from next door: it's new when it becomes adjacent (game-1745732).
    let ours_u: std::collections::BTreeSet<UnitId> = s.units.values()
        .filter(|u| !s.allied(u.owner, pid) && u.carried_by.is_none() && if u.dived {
            !dies && adjacent(u.x, u.y) && !adjacent_before(u.x, u.y)
        } else { new(u.x, u.y) })
        .map(|u| u.id).collect();
    let rec_u: std::collections::BTreeSet<UnitId> = items(&disc["units"]).iter().map(|u| num(&u["units_id"]) as u32).collect();
    r.check("fog.discovered_units", ours_u == rec_u, || {
        let show = |ids: Vec<&UnitId>| ids.iter().map(|id| s.units.get(id).map(|u| format!("{} {:?}{}", u.kind, (u.x, u.y), if u.dived { " dived" } else { "" })).unwrap_or(format!("{id}?"))).collect::<Vec<_>>();
        let m = &s.units[&mover];
        let near = |ids: Vec<&UnitId>| ids.iter().filter_map(|id| s.units.get(id)).map(|u| dist((u.x, u.y), (m.x, m.y)).to_string()).collect::<Vec<_>>().join(",");
        tag(c, format!("engine also {:?}; record also {:?} [mover {} at {:?}, vision {}, distances {}; {}]", show(ours_u.difference(&rec_u).collect()), show(rec_u.difference(&ours_u).collect()),
            m.kind, (m.x, m.y), libaw::fog::vision_range(s, m), near(ours_u.difference(&rec_u).collect()),
            tables().tile(s.terrain_at(m.x, m.y)).name) + &format!(" CO {} power {} weather {}", co_of(s, pid), pw(s, pid), s.weather))
    });
    let ours_b: std::collections::BTreeSet<(u16, u16)> = s.buildings.keys().filter(|&&(x, y)| new(x, y)).copied().collect();
    let rec_b: std::collections::BTreeSet<(u16, u16)> = items(&disc["buildings"]).iter()
        .map(|b| (num(&b["buildings_x"]) as u16, num(&b["buildings_y"]) as u16)).collect();
    r.check("fog.discovered_buildings", ours_b == rec_b, || {
        tag(c, format!("engine also {:?}; record also {:?}", ours_b.difference(&rec_b).collect::<Vec<_>>(), rec_b.difference(&ours_b).collect::<Vec<_>>()))
    });
}

/// `fog_array[x][y]`: PHP arrays come out as JSON arrays, or as objects keyed "0", "1", ...
/// when sparse.
fn grid_at(fa: &Value, x: usize, y: usize) -> u64 {
    let idx = |v: &Value, i: usize| -> Value {
        match v {
            Value::Array(a) => a.get(i).cloned().unwrap_or(Value::Null),
            Value::Object(o) => o.get(&i.to_string()).cloned().unwrap_or(Value::Null),
            _ => Value::Null,
        }
    };
    idx(&idx(fa, x), y).as_u64().unwrap_or(0)
}

/// Our vision for the player to move vs the record's `fog_array` (`[x][y]`, a count per
/// tile). Checked as seen / not seen per tile; counts are tallied separately.
fn check_vision(s: &State, v: &Value, r: &mut Report, c: &Ctx) {
    let fa = &v["gameState"]["fog_array"];
    if !fa.is_array() && !fa.is_object() { return; }
    // A fog game whose record keeps no grid (one read from AWBW's replay zip: tools/awbw_zip.py).
    if fa["recorded"] == Value::Bool(false) { return; }
    let ours = libaw::fog::vision(s, s.current);
    let w = s.width as usize;
    let (mut extra, mut missing, mut count_off) = (vec![], vec![], 0u64);
    for x in 0..s.width as usize {
        for y in 0..s.height as usize {
            let rec = grid_at(fa, x, y);
            let o = ours[y * w + x] as u64;
            if (o > 0) != (rec > 0) {
                let t = libaw::data::tables().tile(s.terrain_at(x as u16, y as u16)).name;
                if o > 0 { extra.push(format!("({x},{y}) {t}")) } else { missing.push(format!("({x},{y}) {t}")) }
            } else if o != rec {
                count_off += 1;
            }
        }
    }
    if count_off > 0 {
        *r.tally.entry("vision: tiles seen with a different count".into()).or_default() += count_off;
    }
    r.check("vision.fog_array", extra.is_empty() && missing.is_empty(), || {
        tag(c, format!("{} ({}): we see {} extra {:?}, miss {} {:?}", co_of(s, s.current), s.weather, extra.len(),
            extra.iter().take(4).collect::<Vec<_>>(), missing.len(), missing.iter().take(4).collect::<Vec<_>>()))
    });
}

fn check_game(dir: &Path, r: &mut Report) {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir).unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().map(|e| e == "json").unwrap_or(false))
        .filter(|p| !p.file_name().unwrap().to_string_lossy().starts_with('.'))
        .collect();
    files.sort();
    let game = dir.file_name().unwrap().to_string_lossy().to_string();
    let load = |p: &Path| -> Value {
        serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
    };
    // A failed fetch can leave a game folder with no turn files.
    let Some(first) = files.first() else {
        r.skip("game: no turn files");
        return;
    };
    let mut cur = load(first);
    r.fog = is_fog(&cur);
    r.hidden_units.clear();
    let mut prev: Option<State> = None;
    for i in 0..files.len().saturating_sub(1) {
        let next = load(&files[i + 1]);
        let file = files[i].file_name().unwrap().to_string_lossy().to_string();
        let c = Ctx { game: &game, file: &file };
        let mut s = state_from(&cur);
        r.edit.buildings(&cur, &s);
        if r.fog {
            if let Some(p) = &prev { restore_cargo(&mut s, p); }
        }
        if r.fog {
            check_vision(&s, &cur, r, &c);
        }
        r.next_alive = items(&next["gameState"]["units"]).into_iter().map(|u| num(&u["units_id"]) as u32).collect();
        r.maybe_supplied.clear();
        r.hidden_hp.clear();
        r.last_move = None;
        let actions: Vec<Value> = items(&cur["actions"]).into_iter().cloned().collect();
        if !actions.iter().any(|a| a["action"] == "NextTurn") {
            // The export lost this turn (an empty reply); the next file isn't its successor.
            r.skip("turn not compared: no NextTurn (export gap or game end)");
            cur = next;
            continue;
        }
        if let Some(id) = unrecorded_mover(&cur, &next, &actions) {
            // The export dropped actions: a unit changed tiles with no action naming it.
            r.skip(&format!("turn not compared: unit {id} moved with no recorded action (export lost actions)"));
            prev = None;
            cur = next;
            continue;
        }
        match apply_actions(&mut s, &actions, r, &c) {
            Ok(()) => {
                r.turns += 1;
                let rec = state_from(&next);
                if compare(&s, &rec, r, &c) {
                    r.turns_clean += 1;
                }
                prev = Some(s);
            }
            Err(why) => { r.skip(&format!("turn not compared: {why}")); prev = None; }
        }
        cur = next;
    }
}

/// Random legal play from a turn file until someone wins or `max_days` pass, checking
/// invariants after every action. A smoke test for the simulator.

fn selfplay(file: &Path, seed: u64, max_days: u32) -> u64 {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    let mut s = state_from(&v);
    // SELFPLAY_FOG=1 plays any map with fog: actions come from the mover's view.
    if std::env::var("SELFPLAY_FOG").is_ok() {
        s.fog = true;
    }
    // SELFPLAY_SEAMS=1 lets the random players hit pipe seams.
    if std::env::var("SELFPLAY_SEAMS").is_ok() {
        s.seams = true;
    }
    // SELFPLAY_DIVES=1 lets Subs dive and Stealths hide.
    if std::env::var("SELFPLAY_DIVES").is_ok() {
        s.dives = true;
    }
    for u in s.units.values_mut() {
        u.hp = Hp::exact(u.hp.hi);
    }
    let mut rng = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    let mut next = move || { rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (rng >> 33) as u32 };
    let (mut actions, mut errors, mut violations) = (0u64, 0u64, 0u64);
    let mut traps = 0u64;
    let mut seam_hits = 0u64;
    let mut legal_total = 0u64;
    let t0 = std::time::Instant::now();
    let log_dir = std::env::var("SELFPLAY_LOG_DIR").ok();
    let mut frames = vec![frame(&s, "start")];
    let (mut rt_bad, mut act_bad) = (0u64, 0u64);
    let mut rt_time = std::time::Duration::ZERO; // excluded from actions/s
    while s.day <= max_days && libaw::sim::winner(&s).is_none() {
        let view = libaw::fog::player_view(&s, s.current);
        let legal = libaw::actions::legal_actions(&view);
        legal_total += legal.len() as u64;
        // Prefer acting over ending the turn, so games progress.
        let a = if legal.len() > 1 && next() % 20 != 0 { &legal[next() as usize % (legal.len() - 1)] } else { legal.last().unwrap() };
        let label = describe(&s, a);
        if let libaw::actions::Action::Move { unit, path, .. } = a {
            if let Some(u) = s.units.get(unit) {
                if libaw::fog::trap(&s, u, path).is_some() { traps += 1; }
                if matches!(a, libaw::actions::Action::Move { then: libaw::actions::Then::AttackSeam { .. }, .. }) { seam_hits += 1; }
            }
        }
        // The chosen action must survive the contract format.
        let rt0 = std::time::Instant::now();
        match action_from_contract(&view, &action_to_contract(a)) {
            Ok(b) if &b == a => {}
            other => { act_bad += 1; if act_bad <= 5 { eprintln!("contract round trip: {a:?} -> {other:?}"); } }
        }
        rt_time += rt0.elapsed();
        let mut roll = |lo: i32, hi: i32| lo + (next() as i32).rem_euclid(hi - lo + 1);
        if let Err(e) = libaw::sim::step(&mut s, a, &mut roll) {
            errors += 1;
            if errors <= 5 { eprintln!("step error: {e} on {a:?}"); }
            let _ = libaw::sim::end_turn(&mut s);
        }
        actions += 1;
        if log_dir.is_some() {
            frames.push(frame(&s, &label));
        }
        // Invariants.
        let mut seen = std::collections::HashSet::new();
        for u in s.units.values() {
            let bad = (u.carried_by.is_none() && !seen.insert((u.x, u.y))) || u.fuel < 0 || u.ammo < 0
                || u.hp.hi == 0 || u.carried_by.is_some_and(|t| !s.units.get(&t).is_some_and(|t| t.cargo.contains(&u.id)));
            if bad {
                violations += 1;
                if violations <= 5 { eprintln!("invariant broken by {a:?}: {u:?}"); }
            }
        }
        if s.players.iter().any(|p| p.funds < 0) {
            violations += 1;
        }
        // The state must survive AWBW's format.
        let rt0 = std::time::Instant::now();
        let back = state_from(&to_turn_json(&s, &v));
        if fingerprint(&back) != fingerprint(&s) {
            rt_bad += 1;
            if rt_bad <= 3 { eprintln!("state round trip after {a:?}:\n{}", diff(&fingerprint(&s), &fingerprint(&back))); }
        }
        rt_time += rt0.elapsed();
    }
    if let Some(dir) = &log_dir {
        let name = format!("{}-seed{seed}", file.file_stem().unwrap().to_string_lossy());
        let mut log = log_header(&s, &format!("random vs random, {name}"));
        log["frames"] = Value::Array(frames);
        log["winner"] = serde_json::json!(libaw::sim::winner(&s));
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(Path::new(dir).join(format!("{name}.json")), log.to_string()).unwrap();
    }
    violations += rt_bad + act_bad;
    println!("selfplay seed {seed}: {rt_bad} state round-trip and {act_bad} action round-trip failures{}", format!("{}{}", if s.fog { format!(", {traps} fog traps") } else { String::new() }, if s.seams { format!(", {seam_hits} seam hits") } else { String::new() }));
    println!("selfplay seed {seed}: {actions} actions, day {}, winner {:?}, {:.1} legal/position, {errors} step errors, {violations} invariant violations, {:.0} actions/s",
        s.day, libaw::sim::winner(&s), legal_total as f64 / actions.max(1) as f64,
        actions as f64 / (t0.elapsed() - rt_time).as_secs_f64());
    errors + violations
}

fn diff(a: &str, b: &str) -> String {
    let (la, lb): (Vec<&str>, Vec<&str>) = (a.lines().collect(), b.lines().collect());
    let mut out = String::new();
    for l in &la { if !lb.contains(l) { out += &format!("  - {l}\n"); } }
    for l in &lb { if !la.contains(l) { out += &format!("  + {l}\n"); } }
    out
}

/// Parse -> write -> parse every turn file; the two parses must agree.
fn roundtrip(dirs: &[String]) -> u64 {
    let (mut n, mut bad) = (0u64, 0u64);
    for d in dirs {
        let mut files: Vec<PathBuf> = std::fs::read_dir(d).unwrap().filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|e| e == "json") && !p.file_name().unwrap().to_string_lossy().starts_with('.'))
            .collect();
        files.sort();
        for f in files {
            let v: Value = serde_json::from_slice(&std::fs::read(&f).unwrap()).unwrap();
            if v["gameState"].is_null() { continue; }
            let a = state_from(&v);
            let b = state_from(&to_turn_json(&a, &v));
            n += 1;
            if fingerprint(&a) != fingerprint(&b) {
                bad += 1;
                if bad <= 3 { eprintln!("{}:\n{}", f.display(), diff(&fingerprint(&a), &fingerprint(&b))); }
            }
        }
    }
    println!("roundtrip: {n} turn files, {bad} differ");
    bad
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--version") {
        println!("libaw {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if args.get(1).map(String::as_str) == Some("--verify-run") {
        // awbw-replay --verify-run: a campaign run (stdin, libaw::runcheck's JSON record) replayed;
        // {"ok", "won", "day", "actions"} or {"ok": false, "error"} on stdout, with "engine_version".
        use std::io::Read;
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text).expect("read run");
        let mut out = match serde_json::from_str::<Value>(&text).map_err(|e| e.to_string()).and_then(|v| libaw::runcheck::verify(&v)) {
            Ok(o) => json!({"ok": true, "won": o.won, "day": o.day, "actions": o.actions}),
            // "stale": the run was played under another revision of the mission (not a bad run).
            Err(e) => json!({"ok": false, "error": e, "stale": e.contains(libaw::runcheck::STALE)}),
        };
        out["engine_version"] = json!(env!("CARGO_PKG_VERSION"));
        println!("{out}");
        return;
    }
    if args.get(1).map(String::as_str) == Some("--map-check") {
        // awbw-replay --map-check MAP.json: whether the engine can play an AWBW map file (map_info
        // JSON) and what is on it: its armies, HQs, properties and units (mapcheck.rs), on stdout.
        let f = args.get(2).expect("usage: awbw-replay --map-check MAP.json");
        let v: Value = serde_json::from_str(&std::fs::read_to_string(f).expect("read map")).unwrap_or(Value::Null);
        println!("{}", mapcheck::check(&v));
        return;
    }
    if args.get(1).map(String::as_str) == Some("--legal") {
        // awbw-replay --legal: a turn file on stdin; the legal actions of the player to move, with what
        // each build costs and each attack may do, on stdout (legal.rs).
        use std::io::Read;
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text).expect("read stdin");
        match serde_json::from_str::<Value>(&text).map_err(|e| e.to_string()).and_then(|v| legal::answer(&v)) {
            Ok(v) => println!("{v}"),
            Err(e) => {
                eprintln!("--legal: {e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if args.get(1).map(String::as_str) == Some("--match") {
        matchrun::run(&args[2..]);
        return;
    }
    if args.get(1).map(String::as_str) == Some("--suggest") {
        matchrun::suggest(&args[2..]);
        return;
    }
    if args.get(1).map(String::as_str) == Some("--storyboard") {
        // awbw-replay --storyboard TURN.json: the turn as a storyboard (docs/storyboard.md) on stdout.
        let f = args.get(2).expect("usage: awbw-replay --storyboard TURN.json");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(f).expect("read turn")).expect("turn json");
        println!("{}", libaw::storyboard::from_awbw_turn(&v));
        return;
    }
    if args.get(1).map(String::as_str) == Some("--vision") {
        // awbw-replay --vision STATE.json: what each player (and their team) sees by the fog rules
        // (fog::vision), as {"width", "height", "vision": {player id: per-tile counts, row-major}}.
        // STATE.json: a libaw state, e.g. a storyboard's "start". Fog rules apply even if the state
        // has fog off.
        let f = args.get(2).expect("usage: awbw-replay --vision STATE.json");
        let mut s: libaw::state::State = serde_json::from_str(&std::fs::read_to_string(f).expect("read state")).expect("state json");
        s.fog = true;
        let vision: serde_json::Map<String, serde_json::Value> = s.players.iter()
            .map(|p| (p.id.to_string(), serde_json::json!(libaw::fog::vision(&s, p.id)))).collect();
        println!("{}", serde_json::json!({"width": s.width, "height": s.height, "vision": vision}));
        return;
    }
    if args.get(1).map(String::as_str) == Some("--game-storyboard") {
        // awbw-replay --game-storyboard GAME_DIR: every turn-*.json in the folder (name order) as one
        // game storyboard (docs/storyboard.md#a-whole-game) on stdout. GAME_DIR "-": the turns are
        // read from stdin instead, one JSON record a line (nothing of the game is kept on disk).
        let d = args.get(2).expect("usage: awbw-replay --game-storyboard GAME_DIR|-");
        use std::io::{BufRead, Write};
        let mut out = std::io::BufWriter::new(std::io::stdout().lock());
        let empty = libaw::storyboard::game_of(Vec::new()).to_string();
        let (head, tail) = empty.split_once("\"turns\":[]").expect("game_of's turns");
        write!(out, "{head}\"turns\":[").expect("write");
        let mut first = true;
        let mut turn = |out: &mut std::io::BufWriter<_>, text: &str| {
            let v: serde_json::Value = serde_json::from_str(text).expect("turn json");
            if !std::mem::take(&mut first) {
                out.write_all(b",").expect("write");
            }
            serde_json::to_writer(&mut *out, &libaw::storyboard::from_awbw_turn(&v)).expect("write");
        };
        if d == "-" {
            for line in std::io::stdin().lock().lines() {
                let line = line.expect("read stdin");
                if !line.trim().is_empty() {
                    turn(&mut out, &line);
                }
            }
            writeln!(out, "]{tail}").expect("write");
            return;
        }
        let mut files: Vec<_> = std::fs::read_dir(d).expect("read game folder").filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("turn-") && n.ends_with(".json")))
            .collect();
        files.sort();
        // Written a turn at a time (the same bytes as game_of's whole document): a long 50x50 game
        // is hundreds of MB as JSON values, more than a small server has.
        for f in &files {
            turn(&mut out, &std::fs::read_to_string(f).expect("read turn"));
        }
        writeln!(out, "]{tail}").expect("write");
        return;
    }
    if args.get(1).map(String::as_str) == Some("--step") {
        stepcheck::run(&args[2..]);
        return;
    }
    if args.get(1).map(String::as_str) == Some("--roundtrip") {
        std::process::exit((roundtrip(&args[2..]) > 0) as i32);
    }
    if args.get(1).map(String::as_str) == Some("--selfplay") {
        let mut bad = 0;
        for seed in 1..=args.get(3).and_then(|n| n.parse().ok()).unwrap_or(3u64) {
            bad += selfplay(Path::new(&args[2]), seed, 60);
        }
        std::process::exit(if bad > 0 { 1 } else { 0 });
    }
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut max_examples = 3;
    let mut only: Option<String> = None;
    let mut missiles: Option<String> = None;
    let mut detect = true;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--examples" => {
                max_examples = args[i + 1].parse().unwrap();
                args.drain(i..i + 2);
            }
            "--only" => {
                only = Some(args[i + 1].clone());
                args.drain(i..i + 2);
            }
            // Write every missile power (Rachel, Sturm, Von Bolt) as JSON lines to FILE.
            "--missiles" => {
                missiles = Some(args[i + 1].clone());
                args.drain(i..i + 2);
            }
            // Score games by the hand list alone (metrics/map-edited-games.txt), without the detector.
            "--no-map-edit-detect" => {
                detect = false;
                args.remove(i);
            }
            _ => i += 1,
        }
    }
    let mut rs = Reports::new(max_examples, missiles.is_some());
    for d in &args {
        let z = game_is_z(Path::new(d));
        let r = &mut rs.game(Path::new(d), detect);
        for m in r.missiles.iter_mut() {
            m["engine_kind"] = json!(if z { "z" } else { "classic" });
        }
        if let Some(f) = &missiles {
            use std::io::Write;
            let mut out = std::fs::OpenOptions::new().create(true).append(true).open(f).unwrap();
            for m in r.missiles.drain(..) {
                writeln!(out, "{m}").unwrap();
            }
        }
    }
    rs.print(only.as_deref());
}

fn print_report(r: &Report, only: Option<&str>) {
    let mut out = String::new();
    report_text(r, only, &mut out);
    print!("{out}");
}

fn report_text(r: &Report, only: Option<&str>, out: &mut String) {
    use std::fmt::Write;
    let pct = |a: u64, b: u64| if a + b == 0 { 100.0 } else { 100.0 * a as f64 / (a + b) as f64 };
    let _ = writeln!(out, "turns compared: {}  clean: {} ({:.1}%)", r.turns, r.turns_clean, pct(r.turns_clean, r.turns - r.turns_clean));
    let (mut tp, mut tf) = (0, 0);
    for (k, (p, f)) in &r.checks {
        tp += p;
        tf += f;
        if only.map(|o| k.starts_with(o)).unwrap_or(true) {
            let _ = writeln!(out, "{:28} {:7} ok {:6} bad  {:6.2}%", k, p, f, pct(*p, *f));
        }
    }
    let _ = writeln!(out, "all checks: {:.3}% of {}", pct(tp, tf), tp + tf);
    for (k, n) in &r.skipped {
        let _ = writeln!(out, "skipped: {k} x{n}");
    }
    for (k, n) in &r.tally {
        let _ = writeln!(out, "tally: {k} x{n}");
    }
    for (k, ex) in &r.examples {
        if only.map(|o| k.starts_with(o)).unwrap_or(true) {
            for e in ex {
                let _ = writeln!(out, "  [{k}] {e}");
            }
        }
    }
}

/// A unit (not cargo) on a different tile in the next file although no action this turn
/// names it: the record lost actions (seen once, game-1752181 turn 24: a Tank's Move and
/// Fire missing). None when every move is accounted for.
fn unrecorded_mover(cur: &Value, next: &Value, actions: &[Value]) -> Option<u32> {
    let text = serde_json::to_string(actions).unwrap_or_default();
    let pos = |v: &Value| -> std::collections::HashMap<u32, (i64, i64)> {
        items(&v["gameState"]["units"]).into_iter()
            .filter(|u| u["units_carried"] != "Y")
            .map(|u| (num(&u["units_id"]) as u32, (num(&u["units_x"]) as i64, num(&u["units_y"]) as i64)))
            .collect()
    };
    let (a, b) = (pos(cur), pos(next));
    a.iter().filter(|(id, p)| b.get(id).is_some_and(|q| q != *p))
        .map(|(id, _)| *id)
        .find(|id| !text.contains(&id.to_string()))
}
