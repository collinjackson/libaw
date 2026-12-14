//! The replay checker on a Sensei power turn. AWBW records the units the power spawns in
//! `unitAdd` (ids and sites, the type once); the checker used to ignore it, so every later
//! action by a spawned unit failed as "unit not in state" and the turn cascaded (89k of the
//! 92k mismatches over 3,584 recorded games). This builds a small two-turn game in AWBW's
//! format (made up here, not a recorded game): Sensei's Copter Command, then two spawned
//! Infantry move and one joins another, then End Turn. It must replay clean.
use libaw::actions::{Action, Then};
use libaw::awbw::to_turn_json;
use libaw::data::tables;
use libaw::{sim, Building, Hp, Player, State, Unit};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn terrain(name: &str) -> u16 {
    tables().terrains().find(|t| t.name == name).unwrap_or_else(|| panic!("{name}")).id
}

fn unit(id: u32, owner: u32, kind: &str, x: u16, y: u16, hp: u8) -> Unit {
    let info = tables().unit(kind);
    Unit { id, owner, kind: kind.into(), x, y, hp: Hp::exact(hp), fuel: info.fuel as i32, ammo: info.ammo as i32,
        moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false }
}

/// 7x2. Row 0: OS City, OS City (an OS Tank on it), BM City, OS HQ, OS Base, OS Airport, OS City.
/// Row 1: OS City, plains, BM HQ. Orange Star (Sensei, COP charged) to move.
fn board() -> State {
    let p = |id, co: &str| Player { id, team: id.to_string(), co: co.into(), funds: 5000, eliminated: false, order: id, power: "N".into(),
        meter: 200000, cop_cost: 180000, scop_cost: 540000, power_attack: 0 };
    let plain = terrain("Plain");
    let (os_city, bm_city) = (terrain("Orange Star City"), terrain("Blue Moon City"));
    let row0 = [os_city, os_city, bm_city, terrain("Orange Star HQ"), terrain("Orange Star Base"), terrain("Orange Star Airport"), os_city];
    let row1 = [os_city, plain, plain, plain, plain, plain, terrain("Blue Moon HQ")];
    let mut buildings = BTreeMap::new();
    for (i, &t) in row0.iter().chain(row1.iter()).enumerate() {
        if t != plain {
            let owner = if t == bm_city || i == 13 { 2 } else { 1 };
            buildings.insert(((i % 7) as u16, (i / 7) as u16), Building { terrain: t, owner: Some(owner), capture: 20 });
        }
    }
    let mut s = State {
        width: 7, height: 2, terrain: row0.iter().chain(row1.iter()).copied().collect(), buildings, units: BTreeMap::new(),
        players: vec![p(1, "Sensei"), p(2, "Andy")], current: 1, day: 5, funds_per_property: 1000, weather: 'C',
        weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(), powers: true, seams: false,
        dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None,
        capture_limit: None, quotas: vec![], campaign: None,
    };
    s.units.insert(10, unit(10, 1, "Tank", 1, 0, 100));
    s.units.insert(11, unit(11, 1, "Infantry", 2, 1, 50));
    s.units.insert(20, unit(20, 2, "Infantry", 5, 1, 100));
    s
}

fn unit_json(s: &State, id: u32) -> Value {
    let t = to_turn_json(s, &json!({"gameState": {}}));
    t["gameState"]["units"][id.to_string()].clone()
}

#[test]
fn a_sensei_power_turn_replays_clean() {
    let empty = json!({"gameState": {}});
    let s0 = board();
    let mut s = s0.clone();
    let mut luck = |l: i32, _h: i32| l;
    // The power, with the engine's spawned units renamed to the ids "AWBW" gave them.
    sim::step(&mut s, &Action::Power { kind: libaw::data::AsPower::as_power("Y") }, &mut luck).unwrap();
    let mut new: Vec<Unit> = s.units.values().filter(|u| !s0.units.contains_key(&u.id)).cloned().collect();
    new.sort_by_key(|u| (u.y, u.x));
    let sites: Vec<(u16, u16)> = new.iter().map(|u| (u.x, u.y)).collect();
    assert_eq!(sites, vec![(0, 0), (6, 0), (0, 1)]);
    for (i, mut u) in new.into_iter().enumerate() {
        s.units.remove(&u.id);
        u.id = 500 + i as u32;
        s.units.insert(u.id, u);
    }
    // Listed out of id order, as AWBW lists them.
    let power = json!({"action": "Power", "playerId": 1, "coName": "Sensei", "coPower": "Y", "powerName": "Copter Command",
        "copValue": s.players[0].meter,
        "unitAdd": {"playerId": 1, "unitName": "Infantry", "units": [
            {"units_id": 502, "units_x": 0, "units_y": 1}, {"units_id": 500, "units_x": 0, "units_y": 0}, {"units_id": 501, "units_x": 6, "units_y": 0}]}});
    let mut actions = vec![power];
    // Spawned 500 walks to (1,1) and waits; spawned 502 joins the 5 HP Infantry at (2,1).
    let mv = |s: &mut State, actions: &mut Vec<Value>, id: u32, path: Vec<(u16, u16)>, then: Then, extra: Option<Value>| {
        let before = unit_json(s, id);
        sim::step(s, &Action::Move { unit: id, path: path.clone(), then: then.clone() }, &mut |l, _| l).unwrap();
        let mut after = before.clone();
        let end = *path.last().unwrap();
        after["units_x"] = json!(end.0);
        after["units_y"] = json!(end.1);
        after["units_moved"] = json!(1);
        // Every tile here costs a foot soldier 1.
        after["units_fuel"] = json!(before["units_fuel"].as_i64().unwrap() - (path.len() as i64 - 1));
        actions.push(json!({"action": "Move", "unit": after,
            "path": path.iter().map(|&(x, y)| json!({"unit_visible": true, "x": x, "y": y})).collect::<Vec<_>>()}));
        if let Some(e) = extra { actions.push(e); }
    };
    mv(&mut s, &mut actions, 500, vec![(0, 0), (0, 1), (1, 1)], Then::Wait, None);
    let funds_before = s.players[0].funds;
    mv(&mut s, &mut actions, 502, vec![(0, 1), (1, 1), (2, 1)], Then::Join, None);
    let target = s.units.get(&11).expect("the joined unit keeps its id");
    assert_eq!(target.hp.display(), Some(10));
    let mut j = unit_json(&s, 11);
    j["units_moved"] = json!(1);
    actions.push(json!({"action": "Join", "newFunds": s.players[0].funds, "playerId": 1, "joinedUnit": j, "joinId": 502}));
    assert_eq!(s.players[0].funds - funds_before, 400, "9 HP + 5 HP: 4 HP over, refunded");
    // End Turn.
    let mut s1 = s.clone();
    sim::step(&mut s1, &Action::EndTurn, &mut luck).unwrap();
    actions.push(json!({"action": "NextTurn", "nextPId": s1.current, "nextFunds": s1.player(s1.current).unwrap().funds,
        "nextWeather": "C", "supplied": [], "repaired": [], "day": s1.day}));

    let mut t0 = to_turn_json(&s0, &empty);
    t0["actions"] = json!(actions);
    let mut t1 = to_turn_json(&s1, &empty);
    t1["actions"] = json!([{"action": "NextTurn", "nextPId": 1, "nextFunds": 0, "nextWeather": "C", "supplied": [], "repaired": [], "day": 6}]);
    let dir = std::env::temp_dir().join(format!("libaw-sensei-spawn-{}", std::process::id()));
    let game = dir.join("game-1");
    std::fs::create_dir_all(&game).unwrap();
    std::fs::write(game.join("turn-000-D5-pid1.json"), t0.to_string()).unwrap();
    std::fs::write(game.join("turn-001-D5-pid2.json"), t1.to_string()).unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_awbw-replay")).arg(&game).output().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(text.contains("turns compared: 1  clean: 1"), "{text}");
    let spawn = text.lines().find(|l| l.starts_with("power.spawn ")).unwrap_or_else(|| panic!("no power.spawn check\n{text}"));
    assert!(spawn.contains(" 1 ok ") && spawn.contains(" 0 bad"), "{spawn}");
    for l in text.lines().filter(|l| l.contains(" ok ") && l.contains(" bad ")) {
        assert!(l.contains(" 0 bad"), "{l}\n{text}");
    }
}
