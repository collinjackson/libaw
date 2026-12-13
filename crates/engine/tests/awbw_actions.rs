//! `awbw_actions::replay_turn`: a recorded turn becomes the engine actions that reproduce it,
//! with the attack's luck found from the recorded HP. The record is built here from a test state
//! (docs/eval-harness/test-states) and the engine's own outcome, so nothing recorded is needed.

use libaw::actions::{legal_actions, Action, Then};
use libaw::awbw::{items, num, state_from};
use libaw::awbw_actions::{replay_turn, TurnLog};
use libaw::{sim, State};
use serde_json::{json, Value};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../docs/eval-harness/test-states/game-1755654-turn-020-D11-pid4205798.json")).unwrap()
}

/// The state `replay_turn` plays from (AWBW's rules switched on as it does).
fn start(t: &Value) -> State {
    let mut s = state_from(t);
    (s.powers, s.seams, s.dives, s.deletes) = (true, true, true, true);
    s.banned.clear();
    s
}

fn unit_json(t: &Value, id: u32) -> Value {
    items(&t["gameState"]["units"]).into_iter().find(|u| num(&u["units_id"]) as u32 == id).unwrap().clone()
}

fn shown(s: &State, id: u32) -> i64 {
    s.units.get(&id).and_then(|u| u.hp.display()).map(|d| d as i64).unwrap_or(0)
}

#[test]
fn attack_and_end_turn_come_back_as_engine_actions() {
    let mut t = fixture();
    let s = start(&t);
    // An attack after a move, so the record needs both its Move and its Fire.
    let atk = legal_actions(&s).into_iter().find(|a| matches!(a, Action::Move { path, then: Then::Attack { .. }, .. } if path.len() > 1))
        .expect("the test state has an attack after a move");
    let Action::Move { unit: aid, path, then: Then::Attack { target } } = atk.clone() else { unreachable!() };
    let did = s.unit_at(target.0, target.1).unwrap().id;
    // What AWBW would have recorded: the outcome of some roll that isn't the middle one.
    let mut after = s.clone();
    sim::step(&mut after, &atk, &mut |lo, hi| (lo + 2).min(hi)).unwrap();
    let (ah, dh) = (shown(&after, aid), shown(&after, did));
    let path: Vec<Value> = path.iter().map(|p| json!({"x": p.0, "y": p.1})).collect();
    t["actions"] = json!([
        {"action": "Move", "unit": unit_json(&t, aid), "path": path},
        {"action": "Fire", "attacker": {"units_id": aid, "units_hit_points": ah},
            "defender": {"units_id": did, "units_x": target.0, "units_y": target.1, "units_hit_points": dh}},
        {"action": "NextTurn"},
    ]);
    let next = t.clone();
    let mut log = TurnLog::default();
    let mut seen: Vec<(u32, Action)> = vec![];
    let end = replay_turn(&t, &next, None, false, &mut log, &mut |st, a| seen.push((st.current, a.clone()))).unwrap();
    assert_eq!(seen.iter().map(|x| x.1.clone()).collect::<Vec<_>>(), vec![atk, Action::EndTurn]);
    assert!(seen.iter().all(|x| x.0 == s.current), "every action is played by the turn's player");
    assert!(log.clean(), "{:?}", log.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>());
    assert!(log.checks.iter().any(|c| c.name == "step.fire" && c.ok));
    assert_eq!((shown(&end, aid), shown(&end, did)), (ah, dh), "the recorded HP come out");
    assert_ne!(end.current, s.current, "the turn ended");
}

#[test]
fn turns_without_an_engine_action_are_refused() {
    let mut t = fixture();
    t["actions"] = json!([{"action": "Resign"}, {"action": "NextTurn"}]);
    let r = replay_turn(&t, &t.clone(), None, false, &mut TurnLog::default(), &mut |_, _| {});
    assert_eq!(r.err().as_deref(), Some("Resign: no engine action"));
    t["actions"] = json!([]);
    let r = replay_turn(&t, &t.clone(), None, false, &mut TurnLog::default(), &mut |_, _| {});
    assert_eq!(r.err().as_deref(), Some("no NextTurn"));
}

/// Funds per property come from a player's income over its income properties. Early in a game
/// the player to move may have none yet (AWBW lists income 0): take another player's instead
/// (high-funds games read as 1000 a property on day 2, before; 37 next-funds misses).
#[test]
fn funds_per_property_from_another_player_when_the_current_has_no_income() {
    let t = fixture();
    let want = state_from(&t).funds_per_property;
    assert!(want > 0);
    let mut t2 = t.clone();
    let cur = num(&t2["gameState"]["currentTurnPId"]).to_string();
    let others: Vec<String> = t2["gameState"]["players"].as_object().unwrap().keys().filter(|k| **k != cur).cloned().collect();
    t2["gameState"]["players"][&cur]["players_income"] = json!(0);
    // Twice the funds: the others' income says 2000 a property.
    for k in &others {
        let inc = num(&t2["gameState"]["players"][k]["players_income"]);
        t2["gameState"]["players"][k]["players_income"] = json!(inc * 2);
    }
    let co = |k: &String| t2["gameState"]["players"][k]["co_name"].as_str().unwrap_or("").to_string();
    let bonus = libaw::co::property_fund_increase(&co(&others[0]));
    assert_eq!(state_from(&t2).funds_per_property, 2 * (want + bonus) - bonus);
}
