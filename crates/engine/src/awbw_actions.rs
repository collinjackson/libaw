//! AWBW's recorded actions as engine actions. Each recorded turn (a replay-API turn file) is run
//! through `sim::step`, the code bots play with, one engine [`Action`] per recorded action, with
//! each attack's luck searched until the recorded HP come out. A caller sees every action with the
//! state it was played from (`visit`), which is how a recorded game becomes imitation data, and
//! gets the state the turn ends in, which the step-parity check (`awbw-replay --step`) compares
//! with the next turn file.
//!
//! Turns with records the engine has no action for (a resignation, a turn without its NextTurn)
//! are refused with the reason, as are turns whose export lost actions.

#[allow(unused_imports)]
use crate::prelude::*;
use crate::actions::{legal_actions, Action, Pos, Then};
use crate::awbw::{items, num, state_from, unit_from};
use crate::state::*;
use alloc::collections::BTreeMap;
use core::cell::Cell;
use alloc::collections::BTreeSet;
use serde_json::Value;

/// One check made while replaying a turn: its name (as the replay checker counts them), whether it
/// held, and what went wrong when it didn't.
#[derive(Clone, Debug)]
pub struct Check {
    pub name: &'static str,
    pub ok: bool,
    pub detail: String,
}

/// What replaying a turn noticed besides the state it reached.
#[derive(Clone, Debug, Default)]
pub struct TurnLog {
    pub checks: Vec<Check>,
    /// Events counted for reports (e.g. a drop apart from the transport's move).
    pub tally: Vec<String>,
    /// Units an APC may have supplied this turn (AWBW's Supply command leaves no record): their
    /// fuel and ammo without that supply. A comparison should accept either value.
    pub maybe_supplied: BTreeMap<UnitId, (i32, i32)>,
}

impl TurnLog {
    fn check(&mut self, name: &'static str, ok: bool, detail: impl FnOnce() -> String) {
        let detail = if ok { String::new() } else { detail() };
        self.checks.push(Check { name, ok, detail });
    }
    /// Whether every check held.
    pub fn clean(&self) -> bool {
        self.checks.iter().all(|c| c.ok)
    }
}

/// What a turn's records and the next turn file tell about which units were hit.
struct Hints {
    /// Units this turn's records show were hit (later Fire defenders, or gone by the next turn
    /// file): the tie-break for a Fire whose defender is hidden.
    hit: BTreeSet<UnitId>,
    /// Unit ids alive in the next turn file: settles a hidden-HP unit's fate (Sonja).
    next_alive: BTreeSet<UnitId>,
}

/// Replay one recorded turn (`cur`, a turn file with its `actions`) through `sim::step`.
/// `next` is the following turn file: it settles hidden HP (Sonja) and spots exports that lost
/// actions. `prev` is the state the previous turn ended in, if it was replayed: it carries HP
/// the records hide and, in fog (`fog`), the cargo fog exports leave out.
///
/// `visit(state, action)` is called before each action is played, with the state it is played
/// from. Builds and Sensei's spawns take the record's unit ids; missile powers land where the
/// record says. Returns the state after the turn's End Turn, or why the turn can't be replayed.
pub fn replay_turn(cur: &Value, next: &Value, prev: Option<&State>, fog: bool, log: &mut TurnLog,
    visit: &mut dyn FnMut(&State, &Action)) -> Result<State, String> {
    let actions: Vec<Value> = items(&cur["actions"]).into_iter().cloned().collect();
    if !actions.iter().any(|a| a["action"] == "NextTurn") {
        return Err("no NextTurn".into());
    }
    if unrecorded_mover(cur, next, &actions).is_some() {
        return Err("export lost actions".into());
    }
    let mut s = state_from(cur);
    s.powers = true;
    s.seams = true;
    s.dives = true;
    s.deletes = true;
    s.banned.clear(); // turn files don't record a game's bans; check what was played
    if fog {
        restore_cargo(&mut s, prev);
    }
    // HP the record hides ("?": Sonja's units, seen by her opponent): keep what the turns so far
    // narrowed it to, rather than starting again from anything alive.
    if let Some(p) = prev {
        for u in s.units.values_mut() {
            if u.hp.display().is_none() {
                if let Some(h) = p.units.get(&u.id).and_then(|q| q.hp.intersect(u.hp)) {
                    u.hp = h;
                }
            }
        }
    }
    // Sonja hides her units' HP in fire records ("?", or 0 in some fog exports): such a side
    // matches any result, with its death settled by the next turn file.
    log.maybe_supplied.clear();
    let next_alive: BTreeSet<UnitId> = items(&next["gameState"]["units"]).into_iter().map(|u| num(&u["units_id"]) as UnitId).collect();
    let mut hit: BTreeSet<UnitId> = actions.iter().filter(|a| a["action"] == "Fire" && a["defender"].is_object())
        .map(|a| num(&a["defender"]["units_id"]) as UnitId).collect();
    hit.extend(s.units.keys().copied().filter(|id| !next_alive.contains(id)));
    let h = Hints { hit, next_alive };
    let mut i = 0;
    while i < actions.len() {
        let a = &actions[i];
        let kind = a["action"].as_str().unwrap_or("?");
        let act = match kind {
            "Move" => {
                let rec = unit_from(&a["unit"]);
                let path = path_of(a);
                let path = if path.is_empty() { vec![(rec.x, rec.y)] } else { path };
                let end = *path.last().unwrap();
                let then = match actions.get(i + 1).and_then(|n| then_of(&s, n, Some((rec.id, end)), &h)) {
                    Some((who, t)) if who == rec.id => {
                        i += 1;
                        t
                    }
                    _ => Then::Wait,
                };
                Action::Move { unit: rec.id, path, then }
            }
            "Build" => {
                let nu = unit_from(&a["newUnit"]);
                // The engine numbers new units itself; take the record's id so later actions find it.
                let before: Vec<UnitId> = s.units.keys().copied().collect();
                let act = Action::Build { at: (nu.x, nu.y), kind: nu.kind };
                visit(&s, &act);
                step(&mut s, &act, a, log, &h)?;
                if let Some(&new) = s.units.keys().find(|k| !before.contains(k)) {
                    let mut u = s.units.remove(&new).unwrap();
                    u.id = nu.id;
                    s.units.insert(nu.id, u);
                }
                i += 1;
                continue;
            }
            "Power" => {
                let power = crate::data::AsPower::as_power(a["coPower"].as_str().unwrap_or(""));
                let coords: Vec<Pos> = items(&a["missileCoords"]).into_iter().map(|m| pos(m, "x", "y")).collect();
                if !coords.is_empty() {
                    // The server aims missiles: land them where the record says.
                    visit(&s, &Action::Power { kind: power });
                    let kind = a["coPower"].as_str().unwrap_or("");
                    let res = crate::sim::use_power(&mut s, kind, Some(&coords));
                    log.check("step.ok", res.is_ok(), || format!("power {kind} at {coords:?}: {:?}", res.as_ref().err()));
                    res.map_err(|e| format!("step error: {e}"))?;
                    i += 1;
                    continue;
                }
                let spawned = items(&a["unitAdd"]["units"]);
                if !spawned.is_empty() {
                    // Sensei's powers spawn units with ids the server picks: take them from the
                    // record, matched by position. The game's unit limit isn't in the records and
                    // can stop the spawn early (cities go row by row), so the recorded sites must
                    // be the first of the engine's, and only the recorded units stay.
                    let before: Vec<UnitId> = s.units.keys().copied().collect();
                    let act = Action::Power { kind: power };
                    visit(&s, &act);
                    step(&mut s, &act, a, log, &h)?;
                    let mut new: Vec<UnitId> = s.units.keys().copied().filter(|k| !before.contains(k)).collect();
                    let row_order = |p: &Pos| (p.1, p.0);
                    let mut got: Vec<Pos> = new.iter().map(|k| (s.units[k].x, s.units[k].y)).collect();
                    got.sort_by_key(row_order);
                    let want: Vec<(UnitId, Pos)> = spawned.iter().map(|u| (num(&u["units_id"]) as UnitId, pos(u, "units_x", "units_y"))).collect();
                    let mut wp: Vec<Pos> = want.iter().map(|w| w.1).collect();
                    wp.sort_by_key(row_order);
                    log.check("power.spawn_sites", got.starts_with(&wp), || format!("spawned at {got:?}, recorded {wp:?}"));
                    let mut keep = Vec::new();
                    for (id, at) in want {
                        if let Some(i) = new.iter().position(|k| (s.units[k].x, s.units[k].y) == at) {
                            let mut u = s.units.remove(&new.swap_remove(i)).unwrap();
                            u.id = id;
                            keep.push(u);
                        }
                    }
                    for k in new {
                        s.units.remove(&k);
                    }
                    for u in keep {
                        s.units.insert(u.id, u);
                    }
                    i += 1;
                    continue;
                }
                Action::Power { kind: power }
            }
            "NextTurn" => {
                visit(&s, &Action::EndTurn);
                step(&mut s, &Action::EndTurn, a, log, &h)?;
                return Ok(s);
            }
            "Resign" => return Err(format!("{kind}: no engine action")),
            _ => match then_of(&s, a, None, &h) {
                // A follow-up with no Move before it: the unit acted where it stood (or a
                // transport dropped its second cargo).
                Some((who, then)) => {
                    let u = s.units.get(&who).ok_or_else(|| format!("{kind}: unit {who} unknown"))?;
                    if let Then::Unload { .. } = then {
                        // A drop apart from the transport's own move (see sim::step).
                        let key = if u.moved { "drop apart from move: transport had moved" } else { "drop apart from move: transport unmoved" };
                        log.tally.push(key.to_string());
                        let a = Action::Move { unit: who, path: vec![(u.x, u.y)], then: then.clone() };
                        let generated = legal_actions(&s).contains(&a);
                        log.check("legal.drop", generated, || format!("{a:?} not generated"));
                    }
                    Action::Move { unit: who, path: vec![(u.x, u.y)], then }
                }
                None => return Err(format!("{kind}: not mapped")),
            },
        };
        // `i` now points at the record that carries the result (the Fire after its Move).
        visit(&s, &act);
        step(&mut s, &act, &actions[i], log, &h)?;
        // Older exports don't record an APC's Supply after its move: assume it supplied, and
        // let the compare accept either outcome (as the replay checker does).
        if let Action::Move { unit, then: Then::Wait, .. } = &act {
            if let Some(apc) = s.units.get(unit).filter(|u| u.kind == "APC").cloned() {
                for o in s.units.values_mut() {
                    if o.owner == apc.owner && o.id != apc.id && o.carried_by.is_none()
                        && (o.x as i32 - apc.x as i32).abs() + (o.y as i32 - apc.y as i32).abs() == 1 {
                        let info = crate::data::tables().unit(o.kind);
                        log.maybe_supplied.entry(o.id).or_insert((o.fuel, o.ammo));
                        o.fuel = info.fuel as i32;
                        o.ammo = info.ammo as i32;
                    }
                }
            }
        }
        i += 1;
    }
    Err("ran out of actions".into())
}

/// A unit (not cargo) on a different tile in the next file although no action this turn names
/// it: the record lost actions (seen once, game-1752181 turn 24: a Tank's Move and Fire missing).
/// None when every move is accounted for.
pub fn unrecorded_mover(cur: &Value, next: &Value, actions: &[Value]) -> Option<u32> {
    let text = serde_json::to_string(actions).unwrap_or_default();
    let pos = |v: &Value| -> BTreeMap<u32, (i64, i64)> {
        items(&v["gameState"]["units"]).into_iter()
            .filter(|u| u["units_carried"] != "Y")
            .map(|u| (num(&u["units_id"]) as u32, (num(&u["units_x"]), num(&u["units_y"]))))
            .collect()
    };
    let (a, b) = (pos(cur), pos(next));
    a.iter().filter(|(id, p)| b.get(id).is_some_and(|q| q != *p))
        .map(|(id, _)| *id)
        .find(|id| !text.contains(&id.to_string()))
}

fn pos(v: &Value, x: &str, y: &str) -> Pos {
    (num(&v[x]) as u16, num(&v[y]) as u16)
}

fn path_of(a: &Value) -> Vec<Pos> {
    items(&a["path"]).into_iter().map(|p| pos(p, "x", "y")).collect()
}

/// The follow-up a record action gives the unit that just moved (or stood still).
fn then_of(s: &State, a: &Value, mover: Option<(UnitId, Pos)>, h: &Hints) -> Option<(UnitId, Then)> {
    let id = |v: &Value| num(v) as UnitId;
    Some(match a["action"].as_str()? {
        "Fire" if a["attacker"].is_object() && a["defender"].is_object() => {
            (id(&a["attacker"]["units_id"]), Then::Attack { target: pos(&a["defender"], "units_x", "units_y") })
        }
        // Sonja hides the whole defender ("?", game-1746729): take the attack the engine offers
        // from where the attacker stands; with several, the fire search's meters judge.
        "Fire" if a["attacker"].is_object() && a["defender"].as_str() == Some("?") => {
            let aid = id(&a["attacker"]["units_id"]);
            let end = match mover {
                Some((m, end)) if m == aid => end,
                _ => { let u = s.units.get(&aid)?; (u.x, u.y) }
            };
            let targets: Vec<Pos> = legal_actions(s).into_iter().filter_map(|x| match x {
                Action::Move { unit, path, then: Then::Attack { target } } if unit == aid && path.last() == Some(&end) => Some(target),
                _ => None,
            }).collect();
            // Prefer a target some roll of which gives the recorded meters and attacker HP
            // (game-1750218: the first offered target was the wrong Infantry).
            let fits: Vec<Pos> = targets.iter().copied().filter(|t| fire_fits(s, aid, end, *t, a)).collect();
            // Among those, prefer a unit the turn shows was hit: a later Fire's defender, or
            // gone by the next turn file (game-1750218: two 10 HP Infantry in a Battleship's range).
            let hit = |t: &Pos| s.unit_at(t.0, t.1).is_some_and(|u| h.hit.contains(&u.id));
            let target = fits.iter().copied().find(hit).or(fits.first().copied()).or(targets.first().copied())?;
            (aid, Then::Attack { target })
        }
        "AttackSeam" => {
            (id(&a["attacker"]["units_id"]), Then::AttackSeam { target: pos(a, "seamX", "seamY") })
        }
        "Capt" => {
            let at = pos(&a["buildingInfo"], "buildings_x", "buildings_y");
            match mover {
                Some((m, end)) if end == at => (m, Then::Capture),
                _ => (s.unit_at(at.0, at.1)?.id, Then::Capture),
            }
        }
        "Load" => (id(&a["loadedId"]), Then::Load),
        "Delete" => (id(&a["deletedId"]), Then::Delete),
        "Launch" => {
            let at = pos(a, "siloX", "siloY");
            let who = match mover {
                Some((m, end)) if end == at => m,
                _ => s.unit_at(at.0, at.1)?.id,
            };
            (who, Then::Launch { target: pos(a, "targetX", "targetY") })
        }
        // Newer records give `unitId`, older (team) ones the whole `unit`.
        "Hide" => (id(&a["unitId"]).max(id(&a["unit"]["units_id"])), Then::Hide),
        "Unhide" => (id(&a["unitId"]).max(id(&a["unit"]["units_id"])), Then::Unhide),
        "Join" => (id(&a["joinId"]), Then::Join),
        "Unload" => (id(&a["transportId"]), Then::Unload {
            cargo: id(&a["unloadedUnit"]["units_id"]),
            to: pos(&a["unloadedUnit"], "units_x", "units_y"),
        }),
        "Repair" => {
            let t = s.units.get(&id(&a["repairedUnit"]["units_id"]))?;
            (id(&a["unitId"]), Then::Repair { target: (t.x, t.y) })
        }
        // Supply names only the supplied units; the supplier is the APC that just moved.
        // Standing still, it's the player's APC next to the first supplied unit.
        "Supply" => match mover {
            // After a non-APC's move (game-1746741: the Missile is the one supplied), the
            // supplier is a standing APC beside it.
            Some((m, _)) if s.units.get(&m).is_some_and(|u| u.kind == "APC") => (m, Then::Supply),
            _ => {
                let first = s.units.get(&(num(items(&a["suppliedIds"]).first()?) as UnitId))?;
                let apc = s.units.values().find(|o| o.kind == "APC" && o.owner == first.owner && o.carried_by.is_none()
                    && (o.x as i32 - first.x as i32).abs() + (o.y as i32 - first.y as i32).abs() == 1)?;
                (apc.id, Then::Supply)
            }
        },
        _ => return None,
    })
}

/// One `sim::step`. For an attack, try luck rolls until the recorded HP come out.
fn step(s: &mut State, act: &Action, rec: &Value, log: &mut TurnLog, h: &Hints) -> Result<(), String> {
    if let Action::Move { unit, path, then: then @ Then::Launch { .. } } = act {
        let end = path.last().copied();
        // A blast that hits nobody is the same move wherever it lands: match the dump target.
        let hits_none = |t: Pos| !s.units.values().any(|o| o.carried_by.is_none()
            && (o.x as i32 - t.0 as i32).abs() + (o.y as i32 - t.1 as i32).abs() <= 2);
        let Then::Launch { target } = then else { unreachable!() };
        let offered = legal_actions(s).iter().any(|a| matches!(a,
            Action::Move { unit: u, path: p, then: Then::Launch { target: t } } if u == unit && p.last().copied() == end
                && (t == target || (hits_none(*t) && hits_none(*target)))));
        log.check("legal.launch", offered, || format!("{act:?} not generated"));
    }
    if let Action::Move { then: Then::Delete, .. } = act {
        let generated = legal_actions(s).contains(act);
        log.check("legal.delete", generated, || format!("{act:?} not generated"));
    }
    let fire = match act {
        Action::Move { then: Then::Attack { .. }, .. } => rec.clone(),
        _ => Value::Null,
    };
    let fire = if fire["attacker"].is_object() { Some(fire) } else { None };
    if let Some(f) = fire {
        let aid = num(&f["attacker"]["units_id"]) as UnitId;
        let did = match (&f["defender"], act) {
            (d, _) if d.is_object() => num(&d["units_id"]) as UnitId,
            (_, Action::Move { then: Then::Attack { target }, .. }) => s.unit_at(target.0, target.1).map(|u| u.id).unwrap_or(0),
            _ => 0,
        };
        let (ah, dh) = (num(&f["attacker"]["units_hit_points"]), num(&f["defender"]["units_hit_points"]));
        let hidden = |side: &str, id: UnitId| {
            let v = &f[side]["units_hit_points"];
            v.as_str() == Some("?") || f[side].as_str() == Some("?")
                || (num(v) == 0 && s.units.get(&id).is_some_and(|u| crate::combat::co_of(s, u.owner) == "Sonja") && h.next_alive.contains(&id))
        };
        let (ahid, dhid) = (hidden("attacker", aid), hidden("defender", did));
        // Meters after the fight, when the record gives them (copValues): they settle hidden
        // HP, since the meter gain follows the damage done.
        let meters: Vec<(PlayerId, i64)> = ["attacker", "defender"].iter()
            .filter_map(|k| { let c = &f["copValues"][*k]; c["copValue"].is_number().then(|| (num(&c["playerId"]) as PlayerId, num(&c["copValue"]))) })
            .collect();
        let meters_fit = |t: &State| meters.iter().all(|(p, m)| t.player(*p).is_none_or(|pl| pl.meter == *m));
        let mut meter_found: Option<State> = None;
        let (mut malo, mut mahi, mut mdlo, mut mdhi) = (u8::MAX, 0u8, u8::MAX, 0u8);
        let fits = |shown_hp: i64, rec: i64, hid: bool, id: UnitId| {
            if hid { !h.next_alive.contains(&id) || shown_hp > 0 } else { shown_hp == rec }
        };
        let shown = |s: &State, id: UnitId| s.units.get(&id).and_then(|u| u.hp.display()).map(|d| d as i64).unwrap_or(0);
        // Records show displayed HP only; try the HP each side could really have, top first.
        let range = |id: UnitId| s.units.get(&id).map(|u| (u.hp.lo.max(1)..=u.hp.hi).rev().collect::<Vec<u8>>()).unwrap_or_default();
        let (ar, dr) = (range(aid), range(did));
        // Keep every outcome that fits: the units' HP become the range over all of them.
        let mut found: Option<State> = None;
        let (mut alo, mut ahi, mut dlo, mut dhi) = (u8::MAX, 0u8, u8::MAX, 0u8);
        for &ahp in &ar {
            for &dhp in &dr {
                // Each roll spans the range the engine asks for (Rachel's power: 0..39).
                let (span1, span2) = (Cell::new(9), Cell::new(9));
                let mut k1 = 0;
                while k1 <= span1.get() {
                    let mut k2 = 0;
                    while k2 <= span2.get() {
                        let mut t = s.clone();
                        if let Some(u) = t.units.get_mut(&aid) { u.hp = Hp::exact(ahp); }
                        if let Some(u) = t.units.get_mut(&did) { u.hp = Hp::exact(dhp); }
                        let mut n = 0;
                        let mut luck = |lo: i32, hi: i32| {
                            n += 1;
                            if n == 1 { span1.set(hi - lo); } else { span2.set(hi - lo); }
                            (lo + if n == 1 { k1 } else { k2 }).min(hi)
                        };
                        let ok = crate::sim::step(&mut t, act, &mut luck).is_ok();
                        let calls = n;
                        if ok && fits(shown(&t, aid), ah, ahid, aid) && fits(shown(&t, did), dh, dhid, did) {
                            if let Some(u) = t.units.get(&aid) { alo = alo.min(u.hp.lo); ahi = ahi.max(u.hp.hi); }
                            if let Some(u) = t.units.get(&did) { dlo = dlo.min(u.hp.lo); dhi = dhi.max(u.hp.hi); }
                            if meters_fit(&t) {
                                if let Some(u) = t.units.get(&aid) { malo = malo.min(u.hp.lo); mahi = mahi.max(u.hp.hi); }
                                if let Some(u) = t.units.get(&did) { mdlo = mdlo.min(u.hp.lo); mdhi = mdhi.max(u.hp.hi); }
                                meter_found.get_or_insert_with(|| t.clone());
                            }
                            found.get_or_insert(t);
                        }
                        if calls < 2 { break; } // no counter: the second roll changes nothing
                        k2 += 1;
                    }
                    k1 += 1;
                }
            }
        }
        if !meters.is_empty() && found.is_some() {
            log.check("step.fire_meter", meter_found.is_some(), || format!("no fitting roll gives meters {meters:?}"));
        }
        if let Some(mut t) = meter_found.take().filter(|_| ahid || dhid) {
            // Hidden HP: the rolls that also fit the meters bound what the HP really is.
            if let Some(u) = t.units.get_mut(&aid) { u.hp = Hp { lo: malo, hi: mahi }; }
            if let Some(u) = t.units.get_mut(&did) { u.hp = Hp { lo: mdlo, hi: mdhi }; }
            *s = t;
            log.check("step.fire", true, String::new);
            return Ok(());
        }
        if let Some(mut t) = found {
            if let Some(u) = t.units.get_mut(&aid) { u.hp = Hp { lo: alo, hi: ahi }; }
            if let Some(u) = t.units.get_mut(&did) { u.hp = Hp { lo: dlo, hi: dhi }; }
            *s = t;
            log.check("step.fire", true, String::new);
            return Ok(());
        }
        let desc = |id: UnitId| s.units.get(&id).map(|u| format!("{} hp {}..{} at {:?}", u.kind, u.hp.lo, u.hp.hi, (u.x, u.y))).unwrap_or("?".into());
        let probe = |k: i32| {
            let mut t = s.clone();
            let mut l = |lo: i32, hi: i32| (lo + k).min(hi);
            let ok = crate::sim::step(&mut t, act, &mut l).is_ok();
            format!("{}{}/{}", if ok { "" } else { "err " }, shown(&t, aid), shown(&t, did))
        };
        log.check("step.fire", false, || format!("no luck roll gives attacker {ah} / defender {dh}; engine {} vs {}; luck 0 gives {}, luck 9 gives {}; {act:?}",
            desc(aid), desc(did), probe(0), probe(9)));
        // Go on from the recorded result so one miss doesn't spread through the turn.
        let mut mid = |lo: i32, hi: i32| (lo + hi) / 2;
        let res = crate::sim::step(s, act, &mut mid);
        log.check("step.ok", res.is_ok(), || format!("{act:?}: {}", res.as_ref().err().cloned().unwrap_or_default()));
        res.map_err(|e| format!("step error: {e}"))?;
        for (id, d) in [(aid, ah), (did, dh)] {
            if d <= 0 {
                if let Some(u) = s.units.remove(&id) { for cid in u.cargo { s.units.remove(&cid); } }
            } else if let Some(u) = s.units.get_mut(&id) {
                u.hp = Hp::from_display(d as u8);
            } else {
                return Err("forced fire result: unit gone".into());
            }
        }
        return Ok(());
    }
    let mut mid = |lo: i32, hi: i32| (lo + hi) / 2;
    let res = crate::sim::step(s, act, &mut mid);
    log.check("step.ok", res.is_ok(), || format!("{act:?}: {}", res.as_ref().err().cloned().unwrap_or_default()));
    res.map_err(|e| format!("step error: {e}"))
}

/// Fog exports leave out units inside transports. Put back the cargo the engine had at the end
/// of the previous turn when its transport is still in the record and the cargo isn't.
fn restore_cargo(s: &mut State, prev: Option<&State>) {
    let Some(p) = prev else { return };
    for u in p.units.values() {
        let Some(t) = u.carried_by else { continue };
        if s.units.contains_key(&u.id) || !s.units.get(&t).is_some_and(|tr| tr.owner == u.owner) {
            continue;
        }
        s.units.insert(u.id, u.clone());
        let tr = s.units.get_mut(&t).unwrap();
        if !tr.cargo.contains(&u.id) {
            tr.cargo.push(u.id);
        }
    }
}

/// Whether attacking `target` from `end` can give the record's meters and attacker HP for
/// some pair of rolls (HP at the top of its range; used only to choose a hidden target).
fn fire_fits(s: &State, aid: UnitId, end: Pos, target: Pos, f: &Value) -> bool {
    if !s.units.contains_key(&aid) { return false; }
    let ah = num(&f["attacker"]["units_hit_points"]);
    let meters: Vec<(PlayerId, i64)> = ["attacker", "defender"].iter()
        .filter_map(|k| { let c = &f["copValues"][*k]; c["copValue"].is_number().then(|| (num(&c["playerId"]) as PlayerId, num(&c["copValue"]))) })
        .collect();
    // Teleport the attacker: the path is only for this check.
    let act = Action::Move { unit: aid, path: vec![end], then: Then::Attack { target } };
    for k1 in 0..=9 {
        for k2 in 0..=9 {
            let mut t = s.clone();
            if let Some(m) = t.units.get_mut(&aid) { m.x = end.0; m.y = end.1; }
            let mut n = 0;
            let mut luck = |lo: i32, hi: i32| { n += 1; (lo + if n == 1 { k1 } else { k2 }).min(hi) };
            if crate::sim::step(&mut t, &act, &mut luck).is_err() { continue; }
            let shown = t.units.get(&aid).and_then(|u| u.hp.display()).map(|d| d as i64).unwrap_or(0);
            if shown == ah && meters.iter().all(|(p, m)| t.player(*p).is_none_or(|pl| pl.meter == *m)) {
                return true;
            }
        }
    }
    false
}
