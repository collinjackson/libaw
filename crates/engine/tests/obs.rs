//! Canonical observations (src/obs.rs): deterministic bytes, and a reader of the observation
//! (awbw::state_from) gets back the seat's view.
use libaw::awbw::{fingerprint, state_from};
use libaw::obs::{canonical_json, observation, observation_bytes, ObsSettings, OBS_VERSION};
use serde_json::Value;

fn start() -> libaw::State {
    let v: Value = serde_json::from_str(include_str!("../../../web/states/skirmish.json")).unwrap();
    state_from(&v)
}

#[test]
fn observation_is_canonical_and_reads_back_as_the_view() {
    for fog in [false, true] {
        let mut s = start();
        s.fog = fog;
        s.powers = true;
        let set = ObsSettings { game: "g-1".into(), think_ms: 1000, turn_ms: None };
        for p in s.players.clone() {
            let b = observation_bytes(&s, p.id, &set);
            assert_eq!(b, observation_bytes(&s, p.id, &set));
            let v: Value = serde_json::from_slice(&b).unwrap();
            // Already canonical: re-encoding changes nothing.
            assert_eq!(canonical_json(&v).unwrap().into_bytes(), b);
            assert_eq!(v["obs"], OBS_VERSION);
            assert_eq!(v["player_id"], p.id);
            assert!(v.get("turn_ms").is_none());
            let mut view = libaw::fog::player_view(&s, p.id);
            view.current = s.current;
            let back = state_from(&v["state"]);
            assert_eq!(fingerprint(&back), fingerprint(&view), "fog {fog} player {}", p.id);
        }
    }
}

#[test]
fn turn_budget_only_when_set() {
    let s = start();
    let set = ObsSettings { game: "g".into(), think_ms: 1, turn_ms: Some(6000) };
    assert_eq!(observation(&s, s.current, &set)["turn_ms"], 6000);
}
