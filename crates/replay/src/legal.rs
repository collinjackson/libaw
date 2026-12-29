//! `awbw-replay --legal`: what the player to move may do, for a server that offers choices by id
//! instead of asking for an action. One JSON request on stdin, one answer on stdout:
//!
//!   {"state": TURN_FILE, "powers", "dives", "seams", "deletes": bool, "banned": [..], "lab_units": [..]}
//!     -> {"player": 1, "unit_limit": 50 or null, "actions": [ACTION..]}
//!   the same with "after": ACTION
//!     -> {"state": TURN_FILE}: the position after that action with every luck roll at its middle
//!   {"tables": true}
//!     -> {"damage": {ATTACKER: {"1": {DEFENDER: percent}, "2": {..}}}, "carries": {TRANSPORT: {"room", "kinds"}}}
//!
//! An ACTION is a match agent's reply (docs/eval-harness/CONTRACT.md) and is legal to `--match` on the same
//! position and settings. A build also has "cost". An attack has "damage" and "counter", each
//! [least, most] on the 100-point HP scale and not cut at the HP that is there ("counter" null when
//! nothing strikes back); "damage" is null for a unit whose HP is hidden (an enemy Sonja's).
//! Weapon slot 1 needs ammo, 2 doesn't.

use libaw::actions::{legal_actions, Action, Then};
use libaw::awbw::{action_from_contract, action_to_contract, state_from, to_turn_json};
use libaw::combat::{co_of, pw};
use libaw::data::{tables, UnitType};
use libaw::rules::{base_damage_now, can_carry, can_hit_hidden, capacity, dist, is_indirect, mg_damage, secondary_target};
use libaw::*;
use serde_json::{json, Map, Value};

pub fn answer(req: &Value) -> Result<Value, String> {
    if req["tables"] == json!(true) {
        return Ok(reference());
    }
    if !req["state"]["gameState"].is_object() {
        return Err("state: a turn file".into());
    }
    let s = position(req)?;
    if !req["after"].is_null() {
        let a = action_from_contract(&s, &req["after"])?;
        let mut t = s;
        sim::step(&mut t, &a, &mut |lo, hi| (lo + hi) / 2)?;
        return Ok(json!({"state": to_turn_json(&t, &req["state"])}));
    }
    let actions: Vec<Value> = legal_actions(&s).iter().map(|a| {
        let mut v = action_to_contract(a);
        match a {
            Action::Build { kind, .. } => v["cost"] = json!(sim::owner_price(&s, s.current, *kind)),
            Action::Move { unit, path, then: Then::Attack { target } } => {
                let (damage, counter) = fight(&s, *unit, *path.last().unwrap_or(target), *target);
                v["damage"] = json!(damage);
                v["counter"] = json!(counter);
            }
            Action::Move { unit, path, then: Then::AttackSeam { .. } } => {
                let mut u = s.units[unit].clone();
                (u.x, u.y) = path.last().copied().unwrap_or((u.x, u.y));
                v["damage"] = json!(sim::seam_damage(&s, &u).map(|n| (n, n)));
                v["counter"] = Value::Null;
            }
            _ => {}
        }
        v
    }).collect();
    Ok(json!({"player": s.current, "unit_limit": s.unit_limit, "actions": actions}))
}

/// The request's position with its settings, which a turn file doesn't carry.
fn position(req: &Value) -> Result<State, String> {
    let mut s = state_from(&req["state"]);
    let on = |k: &str| req[k].as_bool().unwrap_or(false);
    (s.powers, s.dives, s.seams, s.deletes) = (on("powers"), on("dives"), on("seams"), on("deletes"));
    let kinds = |k: &str| -> Result<Option<Vec<UnitType>>, String> {
        let Some(l) = req[k].as_array() else { return Ok(None) };
        l.iter().map(|n| n.as_str().and_then(UnitType::from_name).ok_or_else(|| format!("{k}: {n}"))).collect::<Result<_, _>>().map(Some)
    };
    if let Some(b) = kinds("banned")? {
        s.banned = b;
    }
    s.lab_units = kinds("lab_units")?.unwrap_or_default();
    let me = s.current;
    let power = s.player(me).ok_or("nobody is to move")?.power;
    sim::power_moves(&mut s, me, power);
    // As fog::player_view has them; the turn file shows them at 10.
    let sonja: Vec<PlayerId> = s.players.iter().filter(|p| p.co == "Sonja" && !s.allied(p.id, me)).map(|p| p.id).collect();
    for u in s.units.values_mut().filter(|u| sonja.contains(&u.owner)) {
        u.hp = Hp { lo: 1, hi: 100 };
    }
    Ok(s)
}

type Range = (u8, u8);

/// The damage an attack from `from` may do, and the damage that may come back.
fn fight(s: &State, unit: UnitId, from: (u16, u16), target: (u16, u16)) -> (Option<Range>, Option<Range>) {
    let (Some(a), Some(d)) = (s.units.get(&unit), s.unit_at(target.0, target.1)) else { return (None, None) };
    let mut a = a.clone();
    (a.x, a.y) = from;
    if d.hp.display().is_none() {
        return (None, None);
    }
    let strikes_back = dist(from, target) == 1 && !is_indirect(d.kind) && base_damage_now(d, a.kind).is_some()
        && (!a.dived || can_hit_hidden(d.kind, a.kind));
    // Sonja's Super: the defender strikes first, and the attacker answers with what it has left.
    if strikes_back && co_of(s, d.owner) == "Sonja" && pw(s, d.owner) == "S" {
        let first = blow(s, d, &a, false);
        return (Some(left(&a, first).map_or((0, 0), |a| blow(s, &a, d, true))), Some(first));
    }
    let dealt = blow(s, &a, d, false);
    let back = if strikes_back { left(d, dealt).map(|d| blow(s, &d, &a, true)) } else { None };
    // The least comes from a defender that may be gone.
    let back = back.map(|(lo, hi)| (if d.hp.lo <= dealt.1 { 0 } else { lo }, hi));
    (Some(dealt), back)
}

/// One strike's damage: `a` at its least HP with the worst luck to its most HP with the best.
fn blow(s: &State, a: &Unit, d: &Unit, counter: bool) -> Range {
    let (lo, hi) = co::luck(co_of(s, a.owner), pw(s, a.owner));
    let at = |hp: u8, roll: i32| sim::damage(s, &Unit { hp: Hp::exact(hp), ..a.clone() }, d, roll, counter);
    (at(a.hp.lo, lo), at(a.hp.hi, hi))
}

/// A unit's possible HP after a strike, or None when it can't survive one.
fn left(u: &Unit, dealt: Range) -> Option<Unit> {
    let hi = u.hp.hi.saturating_sub(dealt.0);
    (hi > 0).then(|| Unit { hp: Hp { lo: u.hp.lo.saturating_sub(dealt.1).max(1), hi }, ..u.clone() })
}

fn reference() -> Value {
    let (mut damage, mut carries) = (Map::new(), Map::new());
    for (a, info) in tables().units() {
        let (mut first, mut second) = (Map::new(), Map::new());
        for (d, _) in tables().units() {
            let Some(n) = tables().base_damage(a, d).filter(|&n| n > 0) else { continue };
            if info.ammo == 0 || secondary_target(a, d) {
                second.insert(d.to_string(), json!(n));
            } else {
                first.insert(d.to_string(), json!(n));
                if let Some(n) = mg_damage(a, d).filter(|_| info.second_weapon) {
                    second.insert(d.to_string(), json!(n));
                }
            }
        }
        let row: Map<String, Value> = [("1", first), ("2", second)].into_iter().filter(|(_, m)| !m.is_empty()).map(|(k, m)| (k.into(), Value::Object(m))).collect();
        if !row.is_empty() {
            damage.insert(a.to_string(), Value::Object(row));
        }
        if capacity(a) > 0 {
            let kinds: Vec<String> = tables().units().filter(|(l, _)| can_carry(a, *l)).map(|(l, _)| l.to_string()).collect();
            carries.insert(a.to_string(), json!({"room": capacity(a), "kinds": kinds}));
        }
    }
    json!({"damage": damage, "carries": carries})
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two armies with a Tank and an Infantry each, side by side on plains, the first player to move.
    fn turn(co: &str, power: &str) -> Value {
        let cells = |x: usize| (0..3).map(|y| json!({"tiles_x": x, "tiles_y": y, "terrain_id": 1})).collect::<Vec<_>>();
        let unit = |id: u32, owner: u32, name: &str, x: u32, y: u32, hp: u32| json!({"units_id": id, "units_players_id": owner, "units_name": name,
            "units_x": x, "units_y": y, "units_hit_points": hp, "units_fuel": 70, "units_ammo": if name == "Tank" { 9 } else { 0 }, "units_moved": 0, "units_sub_dive": "N"});
        let player = |id: u32, co: &str, power: &str| json!({"players_id": id, "players_team": id.to_string(), "co_name": co, "players_order": id, "players_funds": 8000,
            "players_eliminated": "N", "players_co_power_on": power, "players_co_power": 0, "players_co_max_power": 270000, "players_co_max_spower": 540000});
        json!({"day": 3, "players": [], "gameState": {"terrain": (0..9).map(cells).collect::<Vec<_>>(),
            "buildings": [[{"buildings_x": 0, "buildings_y": 0, "terrain_id": 39, "buildings_players_id": 1, "buildings_capture": 20}]],
            "units": [unit(1, 1, "Tank", 3, 1, 10), unit(2, 1, "Infantry", 3, 0, 10), unit(3, 2, "Tank", 4, 1, 10), unit(4, 2, "Infantry", 4, 2, 1)],
            "players": [player(1, "Andy", power), player(2, co, "N")], "currentTurnPId": 1, "gameWeather": {"code": "C"}, "fog_array": ""}})
    }
    fn ask(state: Value) -> Vec<Value> {
        answer(&json!({"state": state, "powers": true, "banned": ["Mega Tank"]})).unwrap()["actions"].as_array().unwrap().clone()
    }
    fn hit(l: &[Value], unit: u32, from: [u32; 2], at: [u32; 2]) -> Value {
        l.iter().find(|a| a["unit_id"] == json!(unit) && a["path"].as_array().unwrap().last() == Some(&json!(from)) && a["then"] == json!({"type": "attack", "target": at})).unwrap().clone()
    }

    #[test]
    fn attacks_have_damage_and_counter_ranges() {
        let l = ask(turn("Andy", "N"));
        // Tank on a Tank on a plain: 55% with 0 to 9 luck, less a tenth.
        let a = hit(&l, 1, [3, 1], [4, 1]);
        assert_eq!(a["damage"], json!([49, 57]));
        // 10 HP on show is 91 to 100, so it strikes back at 4 to 6 HP.
        assert_eq!(a["counter"], json!([19, 34]));
        // A 1 HP Infantry never survives a Tank.
        let b = hit(&l, 1, [3, 2], [4, 2]);
        assert_eq!(b["counter"], Value::Null);
    }

    #[test]
    fn every_listed_action_is_one_the_match_runner_takes() {
        let req = json!({"state": turn("Andy", "N"), "powers": true, "deletes": true});
        let s = position(&req).unwrap();
        let l = answer(&req).unwrap();
        for a in l["actions"].as_array().unwrap() {
            assert_eq!(action_from_contract(&s, a).as_ref().map(action_to_contract).unwrap()["then"], a["then"]);
        }
        assert!(l["actions"].as_array().unwrap().iter().any(|a| a["type"] == "build" && a["unit"] == "Tank" && a["cost"] == 7000));
    }

    #[test]
    fn a_powers_movement_is_put_back() {
        let far = |p: &str| ask(turn("Andy", p)).iter().filter(|a| a["unit_id"] == 2 && a["then"]["type"] == "wait").map(|a| a["path"].as_array().unwrap().len()).max().unwrap();
        // Andy's Super: one more tile for everyone.
        assert_eq!((far("N"), far("S")), (4, 5));
    }

    #[test]
    fn an_enemy_sonjas_hp_stays_hidden() {
        assert_eq!(hit(&ask(turn("Sonja", "N")), 1, [3, 1], [4, 1])["damage"], Value::Null);
    }

    #[test]
    fn after_gives_the_next_position() {
        let v = answer(&json!({"state": turn("Andy", "N"), "after": {"type": "build", "at": [0, 0], "unit": "Tank"}})).unwrap();
        assert_eq!(v["state"]["gameState"]["players"]["1"]["players_funds"], 1000);
        assert_eq!(v["state"]["gameState"]["units"].as_object().unwrap().len(), 5);
    }

    #[test]
    fn the_tables_keep_the_weapons_apart() {
        let t = answer(&json!({"tables": true})).unwrap();
        assert_eq!((&t["damage"]["Tank"]["1"]["Tank"], &t["damage"]["Tank"]["2"]["Tank"], &t["damage"]["Tank"]["2"]["Infantry"]), (&json!(55), &json!(6), &json!(75)));
        assert_eq!(t["damage"]["Infantry"].as_object().unwrap().len(), 1);
        assert_eq!(t["carries"]["APC"], json!({"room": 1, "kinds": ["Infantry", "Mech"]}));
    }
}
