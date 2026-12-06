//! A turn as a storyboard: the board at the turn's start plus its actions as plain steps, for
//! replay viewers and highlight reels (docs/storyboard.md). Built from an AWBW turn record: its
//! `gameState` is the turn's start and its `actions` what happened, in order, with AWBW's own
//! results (damage, captures), so a viewer shows what the game recorded, not a re-simulation.

#[allow(unused_imports)]
use crate::prelude::*;
use crate::awbw::{hp_display, hp_of, items, num, state_from, unit_from};
use serde_json::{json, Value};
use crate::{State, Unit, UnitId};

pub const FORMAT: &str = "libaw-storyboard";
pub const VERSION: u32 = 1;

fn xy(v: &Value, x: &str, y: &str) -> Value {
    json!([num(&v[x]), num(&v[y])])
}

/// HP after an action, as the engine's range for a displayed value (AWBW records display HP), or
/// 1..=100 when the record hides it ("?": Sonja's units, seen by her opponents).
fn hp_json(v: &Value) -> Value {
    serde_json::to_value(hp_of(v)).unwrap_or(Value::Null)
}

/// The displayed HP after an action, or null when the record hides it: hidden HP is unknown, not 0.
fn display_json(v: &Value) -> Value {
    if v.as_str() == Some("?") { Value::Null } else { json!(hp_display(v)) }
}

fn move_step(m: &Value) -> Option<Value> {
    let path: Vec<Value> = items(&m["path"]).into_iter().map(|p| json!([num(&p["x"]), num(&p["y"])])).collect();
    let id = num(&m["unit"]["units_id"]);
    if path.is_empty() || id == 0 {
        return None;
    }
    Some(json!({"type": "move", "unit_id": id, "path": path,
                "trapped": m["trapped"].as_bool().unwrap_or(false)}))
}

fn side(v: &Value) -> Value {
    if !v.is_object() {
        return Value::Null; // "?" in fog
    }
    json!({"unit_id": num(&v["units_id"]), "at": xy(v, "units_x", "units_y"), "hp": hp_json(&v["units_hit_points"]),
           "display_hp": display_json(&v["units_hit_points"])})
}

/// Steps of one AWBW action record. A record that carries its own Move (archive form:
/// {"action":"Fire","Move":{..},"Fire":{..}}) gives the move first.
fn steps_of(a: &Value, out: &mut Vec<Value>) {
    let kind = a["action"].as_str().unwrap_or("");
    if kind != "Move" && a["Move"].is_object() {
        if let Some(m) = move_step(&a["Move"]) {
            out.push(m);
        }
    }
    let body = if a[kind].is_object() { &a[kind] } else { a };
    match kind {
        "Move" => out.extend(move_step(a)),
        "Fire" => out.push(json!({"type": "fire", "attacker": side(&body["attacker"]), "defender": side(&body["defender"])})),
        "Capt" => {
            let b = &body["buildingInfo"];
            let left = num(&b["buildings_capture"]);
            // A finished capture carries the building's new terrain (terrain_id) and its new owner
            // (buildings_players_id). buildings_team is the owner's team: the player id in a duel, but
            // "A"/"B" in a team game, so it can't name the owner. A partial capture of an enemy
            // building also names a team (the current owner's), with no terrain_id.
            let team = &b["buildings_team"];
            let done = !team.is_null() && team.as_str() != Some("") && !b["terrain_id"].is_null();
            let owner = if !done { Value::Null }
                else if !b["buildings_players_id"].is_null() { json!(num(&b["buildings_players_id"]).to_string()) }
                else { team.clone() };
            out.push(json!({"type": "capture", "at": xy(b, "buildings_x", "buildings_y"), "capture": left,
                            "done": done, "new_owner": owner}));
        }
        "Build" => {
            let u = unit_from(&body["newUnit"]);
            out.push(json!({"type": "build", "unit": u}));
        }
        "Power" => {
            let mut p = json!({"type": "power", "player": num(&body["playerId"]), "co": body["coName"],
                               "name": body["powerName"], "super": body["coPower"].as_str() == Some("S")});
            // The weather the power set (Olaf's snow, Drake's rain): "C", "R" or "S".
            if let Some(w) = body["weatherReplace"]["weatherCode"].as_str().filter(|w| !w.is_empty()) {
                p["weather"] = json!(&w[..1]);
            }
            out.push(p);
        }
        "Join" => {
            let u = unit_from(&body["joinedUnit"]);
            out.push(json!({"type": "join", "from": num(&body["joinId"]), "into": u.id, "unit": u}));
        }
        "Load" => out.push(json!({"type": "load", "unit_id": num(&body["loadedId"]), "transport_id": num(&body["transportId"])})),
        "Unload" => {
            let u = &body["unloadedUnit"];
            out.push(json!({"type": "unload", "transport_id": num(&body["transportId"]), "unit_id": num(&u["units_id"]),
                            "to": xy(u, "units_x", "units_y")}));
        }
        // The record names only the units supplied, not the APC.
        "Supply" => out.push(json!({"type": "supply", "supplied": items(&body["suppliedIds"]).into_iter().map(num).collect::<Vec<_>>()})),
        // Newer records give `unitId`, older (team) ones the whole `unit`.
        "Hide" | "Unhide" => out.push(json!({"type": kind.to_lowercase(), "unit_id": num(&body["unitId"]).max(num(&body["unit"]["units_id"]))})),
        "Delete" => out.push(json!({"type": "delete", "unit_id": num(&body["deletedId"])})),
        // Black Bomb: `damage` HP to every other unit within 3 tiles of `at` (never below 1 HP).
        "Explode" => out.push(json!({"type": "explode", "unit_id": num(&body["unitId"]), "at": xy(body, "explosionX", "explosionY"),
                                     "damage": (-num(&body["hp"])).max(0)})),
        // A missile silo: `damage` HP to every unit within 2 tiles of `target` (never below 1 HP).
        "Launch" => out.push(json!({"type": "launch", "silo": xy(body, "siloX", "siloY"), "target": xy(body, "targetX", "targetY"),
                                    "damage": (-num(&body["hp"])).max(0)})),
        "Repair" => {
            let r = &body["repairedUnit"];
            out.push(json!({"type": "repair", "unit_id": num(&body["unitId"]), "target_id": num(&r["units_id"]),
                            "display_hp": display_json(&r["units_hit_points"])}));
        }
        "NextTurn" | "End" => out.push(json!({"type": "end", "next": num(&body["nextPId"])})),
        "" => {}
        other => out.push(json!({"type": "other", "action": other})),
    }
}

/// The storyboard of one AWBW turn record (a live `turn-NNN-*.json`).
pub fn from_awbw_turn(turn: &Value) -> Value {
    let start = state_from(turn);
    let mut steps = Vec::new();
    for a in items(&turn["actions"]) {
        steps_of(a, &mut steps);
    }
    let names: serde_json::Map<String, Value> = items(&turn["gameState"]["players"]).into_iter()
        .map(|p| (num(&p["players_id"]).to_string(), p["users_username"].clone()))
        .collect();
    let countries: serde_json::Map<String, Value> = items(&turn["gameState"]["players"]).into_iter()
        .map(|p| (num(&p["players_id"]).to_string(), p["countries_code"].clone()))
        .collect();
    json!({"format": FORMAT, "version": VERSION, "day": start.day, "player": start.current,
           "names": names, "countries": countries, "start": start, "steps": steps})
}

/// The format name of a whole game's storyboards (docs/storyboard.md#a-whole-game).
pub const GAME_FORMAT: &str = "libaw-game";

/// A whole game as one document: each turn's storyboard, in order (AWBW turn records, oldest
/// first). Each turn keeps its own `start`, so a viewer can jump to any turn without replaying
/// the ones before it.
pub fn game_of(turns: Vec<Value>) -> Value {
    json!({"format": GAME_FORMAT, "version": VERSION, "turns": turns})
}

/// The weather a power of the current player's CO sets, if any.
fn power_weather_of(s: &State, kind: crate::data::Power) -> Option<char> {
    s.player(s.current).and_then(|p| crate::co::instant(p.co, kind)).and_then(|e| e.weather)
}

/// The steps of one engine action, from the state before it and after it: a game the engine
/// itself referees (bot exhibitions, self-play) gets the same storyboards as an AWBW record.
/// Results (damage, captures) are read from `after`, so they are what happened, luck included.
pub fn steps_of_action(before: &State, a: &crate::actions::Action, after: &State) -> Vec<Value> {
    use crate::actions::{Action, Then};
    let mut out = Vec::new();
    let unit_json = |u: &Unit| serde_json::to_value(u).unwrap_or(Value::Null);
    let side = |id: UnitId, at: (u16, u16)| match after.units.get(&id) {
        Some(u) => json!({"unit_id": id, "at": [at.0, at.1], "hp": serde_json::to_value(u.hp).unwrap_or(Value::Null),
                          "display_hp": u.hp.display_hi()}),
        None => json!({"unit_id": id, "at": [at.0, at.1], "hp": {"lo": 0, "hi": 0}, "display_hp": 0}),
    };
    match a {
        Action::EndTurn => out.push(json!({"type": "end", "next": after.current})),
        Action::Power { kind } => {
            let co = before.player(before.current).map(|p| p.co.name()).unwrap_or("");
            let sup = *kind == crate::data::Power::Scop;
            let mut p = json!({"type": "power", "player": before.current, "co": co,
                               "name": if sup { "Super CO Power" } else { "CO Power" }, "super": sup});
            if power_weather_of(before, *kind).is_some() {
                p["weather"] = json!(after.weather.to_string());
            }
            // Units the power put on the board (Sensei's Copter Command): later steps move and fire them,
            // so a viewer replaying the steps needs to know they exist (else "Player undefined's Infantry").
            let mut spawned: Vec<&Unit> = after.units.values().filter(|u| !before.units.contains_key(&u.id)).collect();
            spawned.sort_by_key(|u| u.id);
            if !spawned.is_empty() {
                p["spawned"] = Value::Array(spawned.into_iter().map(unit_json).collect());
            }
            out.push(p);
        }
        Action::Build { at, .. } => {
            if let Some(u) = after.units.values().find(|u| (u.x, u.y) == *at && !before.units.contains_key(&u.id)) {
                out.push(json!({"type": "build", "unit": unit_json(u)}));
            }
        }
        Action::Move { unit, path, then } => {
            let Some(u) = before.units.get(unit) else { return out };
            let mut p: Vec<(u16, u16)> = path.clone();
            if p.first() != Some(&(u.x, u.y)) {
                p.insert(0, (u.x, u.y));
            }
            let end = *p.last().unwrap();
            // Fog can stop a move short (a trap): the unit is where `after` has it.
            let landed = after.units.get(unit).map(|v| (v.x, v.y));
            let trapped = landed.is_some_and(|l| l != end) && !matches!(then, Then::Load | Then::Join | Then::Delete);
            if trapped {
                if let Some(k) = p.iter().position(|&q| Some(q) == landed) {
                    p.truncate(k + 1);
                }
            }
            if p.len() > 1 {
                out.push(json!({"type": "move", "unit_id": unit, "path": p.iter().map(|q| json!([q.0, q.1])).collect::<Vec<_>>(),
                                "trapped": trapped}));
            }
            if trapped {
                return out;
            }
            match then {
                Then::Wait => {}
                Then::Attack { target } => {
                    if let Some(d) = before.unit_at(target.0, target.1) {
                        out.push(json!({"type": "fire", "attacker": side(*unit, end), "defender": side(d.id, *target)}));
                    }
                }
                Then::Capture => {
                    let b = after.buildings.get(&end);
                    let was = before.buildings.get(&end).and_then(|b| b.owner);
                    let done = b.is_some_and(|b| b.owner == Some(u.owner) && was != Some(u.owner));
                    out.push(json!({"type": "capture", "at": [end.0, end.1],
                                    "capture": if done { 0 } else { b.map_or(0, |b| b.capture) },
                                    "done": done, "new_owner": if done { json!(u.owner.to_string()) } else { Value::Null }}));
                }
                Then::Load => {
                    if let Some(t) = after.units.get(unit).and_then(|v| v.carried_by) {
                        out.push(json!({"type": "load", "unit_id": unit, "transport_id": t}));
                    }
                }
                Then::Join => {
                    if let Some(into) = after.units.values().find(|v| (v.x, v.y) == end && v.id != *unit && v.carried_by.is_none()) {
                        out.push(json!({"type": "join", "from": unit, "into": into.id, "unit": unit_json(into)}));
                    }
                }
                Then::Supply => {
                    let ids: Vec<UnitId> = after.units.values()
                        .filter(|v| v.id != *unit && v.carried_by.is_none() && (v.x as i32 - end.0 as i32).abs() + (v.y as i32 - end.1 as i32).abs() == 1
                                && before.units.get(&v.id).is_some_and(|b| b.fuel != v.fuel || b.ammo != v.ammo))
                        .map(|v| v.id).collect();
                    out.push(json!({"type": "supply", "supplied": ids}));
                }
                Then::Repair { target } => {
                    if let Some(t) = after.unit_at(target.0, target.1) {
                        out.push(json!({"type": "repair", "unit_id": unit, "target_id": t.id, "display_hp": t.hp.display_hi()}));
                    }
                }
                Then::Unload { cargo, to } => out.push(json!({"type": "unload", "transport_id": unit, "unit_id": cargo, "to": [to.0, to.1]})),
                Then::Hide => out.push(json!({"type": "hide", "unit_id": unit})),
                Then::Unhide => out.push(json!({"type": "unhide", "unit_id": unit})),
                Then::Delete => out.push(json!({"type": "delete", "unit_id": unit})),
                Then::Launch { target } => out.push(json!({"type": "launch", "silo": [end.0, end.1], "target": [target.0, target.1], "damage": 3})),
                Then::AttackSeam { .. } => out.push(json!({"type": "other", "action": "AttackSeam"})),
            }
        }
    }
    out
}

/// A storyboard of a turn the engine referees: its start, names and countries (player id ->
/// display name, AWBW country code); steps are added with `steps_of_action` as the turn plays.
pub fn engine_turn(start: &State, names: &serde_json::Map<String, Value>, countries: &serde_json::Map<String, Value>) -> Value {
    json!({"format": FORMAT, "version": VERSION, "day": start.day, "player": start.current,
           "names": names, "countries": countries, "start": start, "steps": []})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(id: u32, owner: u32, kind: &str, x: u16, y: u16, hp: u8) -> Value {
        json!({"units_id": id, "units_players_id": owner, "units_name": kind, "units_x": x, "units_y": y,
               "units_hit_points": hp, "units_fuel": 99, "units_ammo": 9, "units_moved": 0,
               "units_cargo1_units_id": 0, "units_cargo2_units_id": 0, "units_sub_dive": "N"})
    }

    #[test]
    fn steps_follow_the_record() {
        let acts = json!([
            {"action": "Move", "path": [{"x": 1, "y": 1}, {"x": 2, "y": 1}], "unit": unit(7, 1, "Tank", 2, 1, 10), "trapped": false},
            {"action": "Fire", "attacker": {"units_id": 7, "units_x": 2, "units_y": 1, "units_hit_points": 9},
             "defender": {"units_id": 8, "units_x": 3, "units_y": 1, "units_hit_points": 0}},
            {"action": "Capt", "buildingInfo": {"buildings_x": 4, "buildings_y": 4, "buildings_capture": 10, "buildings_team": null}},
            {"action": "Build", "newUnit": unit(9, 1, "Infantry", 0, 0, 10)},
            {"action": "Fire", "Move": {"path": [{"x": 5, "y": 5}], "unit": unit(10, 1, "Artillery", 5, 5, 10)},
             "Fire": {"attacker": {"units_id": 10, "units_x": 5, "units_y": 5, "units_hit_points": 10}, "defender": "?"}},
            {"action": "NextTurn", "nextPId": 2},
        ]);
        let mut out = Vec::new();
        for a in items(&acts) {
            steps_of(a, &mut out);
        }
        let kinds: Vec<&str> = out.iter().map(|s| s["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["move", "fire", "capture", "build", "move", "fire", "end"]);
        assert_eq!(out[0]["path"], json!([[1, 1], [2, 1]]));
        assert_eq!(out[1]["defender"]["display_hp"], 0);
        assert_eq!(out[1]["attacker"]["display_hp"], 9);
        assert_eq!(out[2]["done"], false);
        assert_eq!(out[3]["unit"]["kind"], "Infantry");
        assert!(out[5]["defender"].is_null());
    }

    #[test]
    fn transport_and_special_actions_get_their_own_steps() {
        let acts = json!([
            {"action": "Load", "loadedId": 5, "transportId": 6},
            {"action": "Unload", "transportId": 6, "unloadedUnit": unit(5, 1, "Infantry", 4, 3, 10)},
            {"action": "Supply", "suppliedIds": [5, 7]},
            {"action": "Hide", "unitId": 8, "vision": true},
            {"action": "Unhide", "unit": unit(8, 1, "Sub", 2, 2, 10)},
            {"action": "Delete", "deletedId": 9},
            {"action": "Explode", "explosionX": 13, "explosionY": 1, "hp": -5, "unitId": 11},
            {"action": "Launch", "siloX": 3, "siloY": 4, "targetX": 9, "targetY": 8, "hp": -3},
            {"action": "Repair", "funds": 100, "repairedUnit": {"units_id": 12, "units_hit_points": 7}, "unitId": 13},
            {"action": "Resign"},
        ]);
        let mut out = Vec::new();
        for a in items(&acts) {
            steps_of(a, &mut out);
        }
        let kinds: Vec<&str> = out.iter().map(|s| s["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["load", "unload", "supply", "hide", "unhide", "delete", "explode", "launch", "repair", "other"]);
        assert_eq!(out[0], json!({"type": "load", "unit_id": 5, "transport_id": 6}));
        assert_eq!(out[1], json!({"type": "unload", "transport_id": 6, "unit_id": 5, "to": [4, 3]}));
        assert_eq!(out[2]["supplied"], json!([5, 7]));
        assert_eq!(out[3]["unit_id"], 8);
        assert_eq!(out[4]["unit_id"], 8);
        assert_eq!(out[5]["unit_id"], 9);
        assert_eq!(out[6], json!({"type": "explode", "unit_id": 11, "at": [13, 1], "damage": 5}));
        assert_eq!(out[7], json!({"type": "launch", "silo": [3, 4], "target": [9, 8], "damage": 3}));
        assert_eq!(out[8], json!({"type": "repair", "unit_id": 13, "target_id": 12, "display_hp": 7}));
    }

    #[test]
    fn hidden_hp_after_a_fire_is_unknown_not_zero() {
        // Sonja's units show "?" to her opponents: the unit lives on with any HP.
        let fire = json!({"action": "Fire", "attacker": {"units_id": 7, "units_x": 2, "units_y": 1, "units_hit_points": "?"},
                          "defender": {"units_id": 8, "units_x": 3, "units_y": 1, "units_hit_points": 4}});
        let mut out = Vec::new();
        steps_of(&fire, &mut out);
        assert!(out[0]["attacker"]["display_hp"].is_null());
        assert_eq!(out[0]["attacker"]["hp"], json!({"lo": 1, "hi": 100}));
        assert_eq!(out[0]["defender"]["display_hp"], 4);
    }

    #[test]
    fn a_partial_capture_of_an_enemy_building_is_not_done() {
        // Mid-capture of an owned building: the record names the current owner, with no terrain.
        let partial = json!({"action": "Capt", "buildingInfo": {"buildings_x": 3, "buildings_y": 2,
            "buildings_capture": 5, "buildings_team": "2"}});
        let done = json!({"action": "Capt", "buildingInfo": {"buildings_x": 3, "buildings_y": 2,
            "buildings_capture": 20, "buildings_team": "1", "terrain_id": 48, "buildings_players_id": 1}});
        let mut out = Vec::new();
        steps_of(&partial, &mut out);
        steps_of(&done, &mut out);
        assert_eq!(out[0]["done"], false);
        assert!(out[0]["new_owner"].is_null());
        assert_eq!(out[1]["done"], true);
        assert_eq!(out[1]["new_owner"], "1");
    }

    #[test]
    fn a_team_game_capture_names_the_player_not_the_team() {
        let done = json!({"action": "Capt", "buildingInfo": {"buildings_x": 7, "buildings_y": 3,
            "buildings_capture": 20, "buildings_team": "B", "terrain_id": 172, "buildings_players_id": 42}});
        let mut out = Vec::new();
        steps_of(&done, &mut out);
        assert_eq!(out[0]["done"], true);
        assert_eq!(out[0]["new_owner"], "42");
    }
}
