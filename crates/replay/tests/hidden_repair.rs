//! The replay checker on repairs of a hidden unit. A dived Sub is absent from the record's
//! unit lists, and so is everything done to it: a Black Boat's Repair of it leaves no action,
//! and its turn-start repair on a Port is in no list. Its owner still pays 1 HP of its price
//! each time. Seen in AWBW game 1548776 (no fog): three players' Subs were damaged in hidden
//! Sub fights on day 9, and their funds then ran 2,000 short for each boat repair and 4,000
//! short for a turn start on a Port, with nothing in the record to say why.
//!
//! This builds a small game in AWBW's format (made up here, not a recorded game): Orange Star's
//! Sub goes out of the record after the first turn, then its owner's funds are short by a
//! turn-start repair (4,000) and by a boat repair (2,000). Both must pass as hidden repairs;
//! a shortfall that is no Sub repair (1,000) must still fail.
use libaw::actions::Action;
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

/// 5x2. Row 0: Sea, Sea, OS Port, Sea, Sea. Row 1: OS HQ, three plains, BM HQ.
/// Orange Star: an 8 HP Sub (id 10), a Black Boat, an Infantry. Blue Moon: an Infantry.
fn board() -> State {
    let p = |id, co: &str| Player { id, team: id.to_string(), co: co.into(), funds: 9000, eliminated: false, order: id, power: "N".into(),
        meter: 0, cop_cost: 270000, scop_cost: 540000, power_attack: 0 };
    let (sea, plain) = (terrain("Sea"), terrain("Plain"));
    let row0 = [sea, sea, terrain("Orange Star Port"), sea, sea];
    let row1 = [terrain("Orange Star HQ"), plain, plain, plain, terrain("Blue Moon HQ")];
    let mut buildings = BTreeMap::new();
    buildings.insert((2, 0), Building { terrain: row0[2], owner: Some(1), capture: 20 });
    buildings.insert((0, 1), Building { terrain: row1[0], owner: Some(1), capture: 20 });
    buildings.insert((4, 1), Building { terrain: row1[4], owner: Some(2), capture: 20 });
    let mut s = State {
        width: 5, height: 2, terrain: row0.iter().chain(row1.iter()).copied().collect(), buildings, units: BTreeMap::new(),
        players: vec![p(1, "Andy"), p(2, "Andy")], current: 1, day: 1, funds_per_property: 1000, weather: 'C',
        weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(), powers: true, seams: false,
        dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None,
        capture_limit: None, quotas: vec![], campaign: None,
    };
    s.units.insert(10, unit(10, 1, "Sub", 0, 0, 80));
    s.units.insert(11, unit(11, 1, "Black Boat", 3, 0, 100));
    s.units.insert(12, unit(12, 1, "Infantry", 1, 1, 100));
    s.units.insert(20, unit(20, 2, "Infantry", 3, 1, 100));
    s
}

fn end_turn(s: &State) -> (State, Value) {
    let mut n = s.clone();
    sim::step(&mut n, &Action::EndTurn, &mut |l, _| l).unwrap();
    let rec = json!({"action": "NextTurn", "nextPId": n.current, "nextFunds": n.player(n.current).unwrap().funds,
        "nextWeather": "C", "supplied": [], "repaired": [], "day": n.day});
    (n, rec)
}

/// Replays the made-up game with Orange Star short by `boat_gap` after its second turn.
fn check(boat_gap: i64, tag: &str) -> String {
    let empty = json!({"gameState": {}});
    let turn = |s: &State, actions: Vec<Value>| {
        let mut t = to_turn_json(s, &empty);
        t["actions"] = json!(actions);
        t
    };
    // Day 1, Orange Star: ends its turn. From here on the record has no Sub.
    let s0 = board();
    let (mut s1, end0) = end_turn(&s0);
    s1.units.remove(&10);
    // Day 1, Blue Moon: ends its turn. Orange Star starts day 2 having paid 4,000 for 2 HP of
    // the hidden Sub on its Port.
    let (mut s2, mut end1) = end_turn(&s1);
    s2.players[0].funds -= 4000;
    end1["nextFunds"] = json!(s2.players[0].funds);
    // Day 2, Orange Star: ends its turn, `boat_gap` short (a boat repair of the Sub: 2,000).
    let (mut s3, end2) = end_turn(&s2);
    s3.players[0].funds -= boat_gap;
    let dir = std::env::temp_dir().join(format!("libaw-hidden-repair-{tag}-{}", std::process::id()));
    let game = dir.join("game-1");
    std::fs::create_dir_all(&game).unwrap();
    std::fs::write(game.join("turn-000-D1-pid1.json"), turn(&s0, vec![end0]).to_string()).unwrap();
    std::fs::write(game.join("turn-001-D1-pid2.json"), turn(&s1, vec![end1]).to_string()).unwrap();
    std::fs::write(game.join("turn-002-D2-pid1.json"), turn(&s2, vec![end2]).to_string()).unwrap();
    std::fs::write(game.join("turn-003-D2-pid2.json"), turn(&s3, vec![]).to_string()).unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_awbw-replay")).arg(&game).output().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    String::from_utf8_lossy(&out.stdout).to_string()
}

fn line<'a>(text: &'a str, name: &str) -> &'a str {
    text.lines().find(|l| l.split_whitespace().next() == Some(name)).unwrap_or_else(|| panic!("no {name} check\n{text}"))
}

#[test]
fn repairs_of_a_hidden_sub_explain_the_funds() {
    let text = check(2000, "ok");
    assert!(text.contains("turns compared: 3  clean: 3"), "{text}");
    assert!(line(&text, "turn.next_funds_hidden").contains(" 1 ok "), "{text}");
    assert!(line(&text, "state.funds_hidden").contains(" 1 ok "), "{text}");
    for l in text.lines().filter(|l| l.contains(" ok ") && l.contains(" bad ")) {
        assert!(l.contains(" 0 bad"), "{l}\n{text}");
    }
}

#[test]
fn another_shortfall_still_fails() {
    // 1,000 is not 1 HP of a Sub.
    let text = check(1000, "bad");
    assert!(text.contains("turns compared: 3  clean: 2"), "{text}");
    assert!(line(&text, "state.funds").contains(" 1 bad"), "{text}");
}
