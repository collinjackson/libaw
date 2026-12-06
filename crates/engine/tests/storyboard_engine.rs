//! Storyboards of games the engine referees (storyboard::steps_of_action): each action's steps,
//! with the results read from the state after it.
use libaw::actions::{Action, Then};
use libaw::{sim, state::State, storyboard};
use serde_json::json;

/// A 5x1 board: player 1's Tank at (0, 0), player 2's Infantry at (3, 0) on a neutral City (34).
fn board() -> State {
    let p = |id: u32, order: usize| json!({"id": id, "team": id.to_string(), "co": "Andy", "funds": 0, "eliminated": false,
        "order": order, "power": "N"});
    let u = |id: u32, owner: u32, kind: &str, x: u16| json!({"id": id, "owner": owner, "kind": kind, "x": x, "y": 0,
        "hp": {"lo": 100, "hi": 100}, "fuel": 70, "ammo": 9, "moved": false, "stunned": false, "carried_by": null, "cargo": [], "dived": false});
    serde_json::from_value(json!({
        "width": 5, "height": 1, "terrain": [1, 1, 1, 34, 1],
        "buildings": [[3, 0, {"terrain": 34, "owner": null, "capture": 20}]],
        "units": {"1": u(1, 1, "Tank", 0), "2": u(2, 2, "Infantry", 3)},
        "players": [p(1, 0), p(2, 1)], "current": 1, "day": 1, "funds_per_property": 1000, "weather": "C",
        "move_override": {}, "banned": [],
    }))
    .unwrap()
}

fn play(s: &mut State, a: &Action) -> Vec<serde_json::Value> {
    let before = s.clone();
    sim::step(s, a, &mut |l: i32, h: i32| (l + h) / 2).unwrap();
    storyboard::steps_of_action(&before, a, s)
}

#[test]
fn a_move_and_attack_is_a_move_then_a_fire_with_the_hp_that_resulted() {
    let mut s = board();
    let steps = play(&mut s, &Action::Move { unit: 1, path: vec![(0, 0), (1, 0), (2, 0)], then: Then::Attack { target: (3, 0) } });
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[0]["type"], "move");
    assert_eq!(steps[0]["path"], json!([[0, 0], [1, 0], [2, 0]]));
    assert_eq!(steps[1]["type"], "fire");
    assert_eq!(steps[1]["attacker"]["unit_id"], 1);
    assert_eq!(steps[1]["defender"]["at"], json!([3, 0]));
    let left = s.units.get(&2).map_or(0, |u| u.hp.display_hi());
    assert_eq!(steps[1]["defender"]["display_hp"], left);
    assert!(left < 10);
}

#[test]
fn a_capture_counts_down_and_end_turn_names_the_next_player() {
    let mut s = board();
    sim::step(&mut s, &Action::EndTurn, &mut |l: i32, _h: i32| l).unwrap();
    let steps = play(&mut s, &Action::Move { unit: 2, path: vec![(3, 0)], then: Then::Capture });
    assert_eq!(steps.len(), 1, "no move step for a unit that stays put");
    assert_eq!(steps[0], json!({"type": "capture", "at": [3, 0], "capture": 10, "done": false, "new_owner": null}));
    let end = play(&mut s, &Action::EndTurn);
    assert_eq!(end, vec![json!({"type": "end", "next": 1})]);
}

#[test]
fn a_power_that_spawns_units_lists_them() {
    // Sensei's Copter Command puts Infantry on her empty cities; later steps move and fire them, so a
    // viewer replaying the steps must know they exist (the reel once read "Player undefined's Infantry").
    let mut v = serde_json::to_value(board()).unwrap();
    v["players"][0]["co"] = json!("Sensei");
    v["players"][0]["meter"] = json!(1_000_000);
    v["players"][0]["cop_cost"] = json!(1000);
    v["players"][0]["scop_cost"] = json!(2000);
    v["powers"] = json!(true);
    v["buildings"] = json!([[4, 0, {"terrain": 34, "owner": 1, "capture": 20}]]);
    let mut s: State = serde_json::from_value(v).unwrap();
    let steps = play(&mut s, &Action::Power { kind: libaw::data::Power::Cop });
    assert_eq!(steps[0]["type"], "power");
    let spawned = steps[0]["spawned"].as_array().expect("the power's units are listed");
    assert_eq!(spawned.len(), 1);
    assert_eq!(spawned[0]["kind"], "Infantry");
    assert_eq!(spawned[0]["owner"], 1);
    assert!(s.units.contains_key(&(spawned[0]["id"].as_u64().unwrap() as u32)));
}
