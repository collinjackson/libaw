//! The replay checker on a turn whose record lost an action. Some AWBW replay zips (games from
//! 2022 to January 2024, e.g. 995769 and 1090503) have the word `Array` where an action should
//! be; tools/awbw_zip.py turns it into {"action": "Lost"}. The turn can't be replayed, so it is
//! skipped with that reason, and the turns around it are still compared.
//!
//! This builds a small game in AWBW's format (made up here, not a recorded game). Blue Moon's
//! turn has a lost action (here, one that spent 1,000 funds), so the record after it doesn't
//! follow from the actions the checker can see.
use libaw::actions::Action;
use libaw::awbw::to_turn_json;
use libaw::data::tables;
use libaw::{sim, Building, Hp, Player, State, Unit};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn terrain(name: &str) -> u16 {
    tables().terrains().find(|t| t.name == name).unwrap_or_else(|| panic!("{name}")).id
}

/// 3x1: Orange Star HQ, a plain with an Orange Star Infantry, Blue Moon HQ.
fn board() -> State {
    let p = |id, co: &str| Player { id, team: id.to_string(), co: co.into(), funds: 9000, eliminated: false, order: id, power: "N".into(),
        meter: 0, cop_cost: 270000, scop_cost: 540000, power_attack: 0 };
    let row = [terrain("Orange Star HQ"), terrain("Plain"), terrain("Blue Moon HQ")];
    let mut buildings = BTreeMap::new();
    buildings.insert((0, 0), Building { terrain: row[0], owner: Some(1), capture: 20 });
    buildings.insert((2, 0), Building { terrain: row[2], owner: Some(2), capture: 20 });
    let mut s = State {
        width: 3, height: 1, terrain: row.to_vec(), buildings, units: BTreeMap::new(),
        players: vec![p(1, "Andy"), p(2, "Andy")], current: 1, day: 1, funds_per_property: 1000, weather: 'C',
        weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(), powers: true, seams: false,
        dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None,
        capture_limit: None, quotas: vec![], campaign: None,
    };
    let info = tables().unit("Infantry");
    s.units.insert(10, Unit { id: 10, owner: 1, kind: "Infantry".into(), x: 1, y: 0, hp: Hp::exact(100), fuel: info.fuel as i32,
        ammo: info.ammo as i32, moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false });
    s
}

fn end_turn(s: &State) -> (State, Value) {
    let mut n = s.clone();
    sim::step(&mut n, &Action::EndTurn, &mut |l, _| l).unwrap();
    let rec = json!({"action": "NextTurn", "nextPId": n.current, "nextFunds": n.player(n.current).unwrap().funds,
        "nextWeather": "C", "supplied": [], "repaired": [], "day": n.day});
    (n, rec)
}

fn run(lost: bool) -> String {
    let empty = json!({"gameState": {}});
    let turn = |s: &State, actions: Vec<Value>| {
        let mut t = to_turn_json(s, &empty);
        t["actions"] = json!(actions);
        t
    };
    let s0 = board();
    let (s1, end0) = end_turn(&s0);
    // Blue Moon's turn: an action the record lost spent 1,000 of its funds.
    let (mut s2, end1) = end_turn(&s1);
    s2.players[1].funds -= 1000;
    let (s3, end2) = end_turn(&s2);
    let mut acts1 = vec![end1];
    if lost {
        acts1.insert(0, json!({"action": "Lost", "recorded": "Array"}));
    }
    let dir = std::env::temp_dir().join(format!("libaw-lost-action-{lost}-{}", std::process::id()));
    let game = dir.join("game-1");
    std::fs::create_dir_all(&game).unwrap();
    std::fs::write(game.join("turn-000-D1-pid1.json"), turn(&s0, vec![end0]).to_string()).unwrap();
    std::fs::write(game.join("turn-001-D1-pid2.json"), turn(&s1, acts1).to_string()).unwrap();
    std::fs::write(game.join("turn-002-D2-pid1.json"), turn(&s2, vec![end2]).to_string()).unwrap();
    std::fs::write(game.join("turn-003-D2-pid2.json"), turn(&s3, vec![]).to_string()).unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_awbw-replay")).arg(&game).output().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    String::from_utf8_lossy(&out.stdout).to_string()
}

#[test]
fn a_turn_with_a_lost_action_is_skipped() {
    let text = run(true);
    assert!(text.contains("turns compared: 2  clean: 2"), "{text}");
    assert!(text.contains("skipped: turn not compared: the replay lost an action x1"), "{text}");
}

#[test]
fn without_the_marker_the_turn_mismatches() {
    // The same record with nothing marking the loss: Blue Moon's funds don't follow.
    let text = run(false);
    assert!(text.contains("turns compared: 3  clean: 2"), "{text}");
}
