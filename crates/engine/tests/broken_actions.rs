//! An action from outside can be anything JSON can hold. Reading one gives an action that is legal and can be played, or an error.
use libaw::actions::{is_legal, legal_actions, unit_actions, Action, Then};
use libaw::awbw::{action_from_contract, action_to_contract, path_check, state_from};
use libaw::sim::{step, winner};
use libaw::state::State;
use serde_json::{json, Value};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() >> 11) as usize % n
    }
}

const THEN: [&str; 13] = ["wait", "attack", "attack_seam", "capture", "load", "join", "supply", "hide", "launch", "repair", "unload", "delete", "?"];
const ODD: [u64; 12] = [0, 1, 127, 255, 256, 32_767, 32_768, 65_535, 65_536, 65_539, u32::MAX as u64 + 1, u64::MAX];

fn number(r: &mut Rng, near: u64) -> u64 {
    match r.below(8) {
        0 => ODD[r.below(ODD.len())],
        1 => near,
        _ => r.next() % (near + 3),
    }
}

/// A value of the wrong kind, or a point on the map, at its edge or far off it.
fn point(r: &mut Rng, s: &State) -> Value {
    match r.below(24) {
        0 => json!(null),
        1 => json!([]),
        2 => json!([1]),
        3 => json!([-1, 0]),
        4 => json!([0.5, 1e300]),
        5 => json!("1,1"),
        _ => json!([number(r, s.width as u64), number(r, s.height as u64)]),
    }
}

/// A legal action with one or more of its parts changed.
fn broken(r: &mut Rng, s: &State, legal: &[Action]) -> Value {
    let mut v = action_to_contract(&legal[r.below(legal.len())]);
    for _ in 0..1 + r.below(3) {
        match r.below(9) {
            0 => v["at"] = point(r, s),
            1 => v["unit_id"] = json!(if r.below(2) == 0 { *s.units.keys().nth(r.below(s.units.len().max(1))).unwrap_or(&0) as u64 } else { number(r, 1 << 20) }),
            2 => v["path"] = json!((0..r.below(6)).map(|_| point(r, s)).collect::<Vec<_>>()),
            3 => v["then"] = json!({"type": (THEN[r.below(13)]),
                "target": point(r, s), "to": point(r, s), "cargo_id": number(r, 1 << 20)}),
            4 => v["to"] = point(r, s),
            5 => v["type"] = json!((["move", "build", "power", "end_turn", "?"][r.below(5)])),
            6 => v["unit"] = json!((["Infantry", "Oozium", "", "?"][r.below(4)])),
            // A step aside and back, anywhere along the path: it ends where it did.
            _ => if let Some(p) = v["path"].as_array_mut().filter(|p| !p.is_empty()) {
                let i = r.below(p.len());
                let (x, y) = (p[i][0].as_u64().unwrap_or(0), p[i][1].as_u64().unwrap_or(0));
                let aside = [(x + 1, y), (x, y + 1), (x.wrapping_sub(1), y), (x, y.wrapping_sub(1))][r.below(4)];
                let back = p[i].clone();
                p.splice(i + 1..i + 1, [json!([aside.0, aside.1]), back]);
            },
        }
    }
    v
}

fn boards() -> Vec<State> {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/eval-harness/test-states");
    std::fs::read_dir(dir).unwrap().flatten()
        .map(|f| state_from(&serde_json::from_str(&std::fs::read_to_string(f.path()).unwrap()).unwrap()))
        .collect()
}

#[test]
fn a_path_stays_on_the_map() {
    let mut tried = 0;
    for s in boards() {
        for id in s.units.values().filter(|u| u.owner == s.current && !u.moved && u.carried_by.is_none()).map(|u| u.id) {
            let edge = (0..s.width).map(|x| ((x, s.height - 1), (x, s.height))).chain((0..s.height).map(|y| ((s.width - 1, y), (s.width, y))));
            for (at, off) in edge.filter(|(p, _)| s.unit_at(p.0, p.1).is_none()) {
                let mut s = s.clone();
                let u = s.units.get_mut(&id).unwrap();
                (u.x, u.y) = at;
                let path = [at, off, at];
                assert_eq!(path_check(&s, id, &path), None);
                let v = json!({"type": "move", "unit_id": id, "path": path, "then": {"type": "wait"}});
                // The move is legal and the way isn't: the engine's own is played.
                assert_eq!(action_from_contract(&s, &v), Ok(Action::Move { unit: id, path: vec![at], then: Then::Wait }));
                tried += 1;
            }
        }
    }
    assert!(tried > 100, "{tried}");
}

#[test]
fn any_action_is_an_error_or_can_be_played() {
    let (mut r, mut read, mut refused) = (Rng(0x9e37_79b9_7f4a_7c15), 0, 0);
    for start in boards() {
        let mut s = start.clone();
        for _ in 0..250 {
            if winner(&s).is_some() {
                s = start.clone();
            }
            let legal = legal_actions(&s);
            for _ in 0..12 {
                let v = broken(&mut r, &s, &legal);
                match action_from_contract(&s, &v) {
                    Ok(a) => {
                        let mut t = s.clone();
                        let n = r.next();
                        step(&mut t, &a, &mut |lo, hi| lo + (n % (hi - lo + 1).max(1) as u64) as i32).unwrap_or_else(|e| panic!("{v} as {a:?}: {e}"));
                        read += 1;
                    }
                    Err(_) => refused += 1,
                }
                // The same points as typed actions, which skip the reading.
                let p = |r: &mut Rng| (number(r, s.width as u64) as u16, number(r, s.height as u64) as u16);
                let unit = *s.units.keys().nth(r.below(s.units.len().max(1))).unwrap_or(&0) + (r.below(8) == 0) as u32;
                let path: Vec<_> = (0..r.below(5)).map(|_| p(&mut r)).collect();
                let target = p(&mut r);
                for then in [Then::Wait, Then::Attack { target }, Then::AttackSeam { target }, Then::Launch { target }, Then::Repair { target }, Then::Unload { cargo: unit, to: target }] {
                    is_legal(&s, &Action::Move { unit, path: path.clone(), then });
                }
                unit_actions(&s, unit);
                path_check(&s, unit, &path);
            }
            let n = r.next();
            let a = legal[r.below(legal.len())].clone();
            step(&mut s, &a, &mut |lo, hi| lo + (n % (hi - lo + 1).max(1) as u64) as i32).unwrap();
        }
    }
    assert!(read > 500 && refused > 500, "{read} read, {refused} refused");
}
