//! The replay checker on a game whose map was edited after it was played (docs/replay-checker.md).
//! A small two-turn game in AWBW's format, made up here (not a recorded game): the tile at (2,0)
//! is Sea on the map the checker is given, but the record has an Infantry walk through it for 2
//! movement and another stop on it, as on the River it once was. The checker must score the game
//! apart as "map edited since the game" and name the tile, not count engine mismatches.
use libaw::awbw::to_turn_json;
use libaw::data::tables;
use libaw::{Hp, Player, State, Unit};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn unit(id: u32, owner: u32, kind: &str, x: u16, y: u16) -> Unit {
    let info = tables().unit(kind);
    Unit { id, owner, kind: kind.into(), x, y, hp: Hp::exact(100), fuel: info.fuel as i32, ammo: info.ammo as i32,
        moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false }
}

/// 5x2, all Plain but Sea at (2,0) (River when the "game" was played).
fn board() -> State {
    let p = |id, co: &str| Player { id, team: id.to_string(), co: co.into(), funds: 0, eliminated: false, order: id, power: "N".into(),
        meter: 0, cop_cost: 270000, scop_cost: 540000, power_attack: 0 };
    let mut terrain = vec![1u16; 10];
    terrain[2] = 28;
    let mut s = State {
        width: 5, height: 2, terrain, buildings: BTreeMap::new(), units: BTreeMap::new(),
        players: vec![p(1, "Andy"), p(2, "Andy")], current: 1, day: 5, funds_per_property: 1000, weather: 'C',
        weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(), powers: true, seams: false,
        dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None,
        capture_limit: None, quotas: vec![], campaign: None,
    };
    s.units.insert(10, unit(10, 1, "Infantry", 1, 0));
    s.units.insert(11, unit(11, 1, "Infantry", 1, 1));
    s.units.insert(12, unit(12, 1, "Infantry", 0, 1));
    s.units.insert(20, unit(20, 2, "Infantry", 4, 1));
    s
}

fn run(game: &str, moves: &[(u32, &[(u16, u16)], i32)]) -> String {
    let empty = json!({"gameState": {}});
    let s0 = board();
    let mut s1 = s0.clone();
    let mut actions = vec![];
    for &(id, path, spent) in moves {
        let mut u = to_turn_json(&s1, &empty)["gameState"]["units"][id.to_string()].clone();
        let end = *path.last().unwrap();
        let m = s1.units.get_mut(&id).unwrap();
        (m.x, m.y, m.fuel) = (end.0, end.1, m.fuel - spent);
        u["units_x"] = json!(end.0);
        u["units_y"] = json!(end.1);
        u["units_moved"] = json!(1);
        u["units_fuel"] = json!(m.fuel);
        actions.push(json!({"action": "Move", "unit": u,
            "path": path.iter().map(|&(x, y)| json!({"unit_visible": true, "x": x, "y": y})).collect::<Vec<_>>()}));
    }
    s1.current = 2;
    actions.push(json!({"action": "NextTurn", "nextPId": 2, "nextFunds": 0, "nextWeather": "C", "supplied": [], "repaired": [], "day": 5}));
    let mut t0 = to_turn_json(&s0, &empty);
    t0["actions"] = json!(actions);
    let mut t1 = to_turn_json(&s1, &empty);
    t1["actions"] = Value::Array(vec![]);
    let dir = std::env::temp_dir().join(format!("libaw-map-edited-{}-{game}", std::process::id()));
    let g = dir.join(game);
    std::fs::create_dir_all(&g).unwrap();
    std::fs::write(g.join("turn-000-D5-pid1.json"), t0.to_string()).unwrap();
    std::fs::write(g.join("turn-001-D5-pid2.json"), t1.to_string()).unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_awbw-replay")).arg(&g).output().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    String::from_utf8_lossy(&out.stdout).to_string()
}

#[test]
fn a_game_on_an_edited_map_is_scored_apart() {
    // Infantry 10 walks (1,0) -> (2,0) -> (3,0) for 3 fuel (the old River costs 2). Infantry 11
    // walks (1,1) -> (2,1) -> (2,0) and stops there, 3 fuel. Infantry 12 walks one Plain for 1.
    let text = run("game-1", &[(10, &[(1, 0), (2, 0), (3, 0)], 3), (11, &[(1, 1), (2, 1), (2, 0)], 3), (12, &[(0, 1), (0, 0)], 1)]);
    assert!(text.starts_with("engine: libaw "), "{text}");
    assert!(text.lines().nth(1).unwrap_or("").starts_with("games: 0 classic, 0 Z, 1 map edited since the game"), "{text}");
    assert!(text.contains("== Map edited since the game (not in the totals above): 1 games (0 listed and detected, 0 listed only, 1 detected only)"), "{text}");
    let line = text.lines().find(|l| l.starts_with("E game-1 ")).unwrap_or_else(|| panic!("no game line\n{text}"));
    assert!(line.contains("(detected, not listed): high: (2,0): Sea today; the record fits Mountain or River (2 moves)"), "{line}");
    assert!(line.contains("first evidence: day 5, seat 1, Move: Infantry (1,0)->(2,0)->(3,0) spent 3 fuel"), "{line}");
    // The game's mismatches are in the E report, not the totals.
    assert!(text.contains("\nall checks: 100.000% of 0\n"), "{text}");
    assert!(text.lines().any(|l| l.starts_with("E move.path_legal") && l.contains(" 2 bad")), "{text}");
}

#[test]
fn a_movement_mismatch_that_is_no_map_edit_stays_a_mismatch() {
    // No move enters the Sea. Every Infantry pays 2 for a Plain, as if the engine's cost for Plain
    // were wrong: nothing confirms the engine, so this is a mismatch, not a map edit.
    let text = run("game-2", &[(10, &[(1, 0), (0, 0)], 2), (11, &[(1, 1), (2, 1)], 2), (12, &[(0, 1), (1, 1)], 2)]);
    assert!(text.lines().nth(1).unwrap_or("").starts_with("games: 1 classic, 0 Z, 0 map edited since the game"), "{text}");
    assert!(text.lines().any(|l| l.starts_with("move.fuel_after") && l.contains(" 3 bad")), "{text}");
    assert!(text.lines().any(|l| l.starts_with("map edit possible (not flagged): game-2:")), "{text}");
}

#[test]
fn a_listed_game_is_scored_apart_without_evidence() {
    // 1531927 is on the hand list (metrics/map-edited-games.txt); this made-up game borrows its name.
    let text = run("game-1531927", &[(12, &[(0, 1), (0, 0)], 1)]);
    assert!(text.lines().nth(1).unwrap_or("").starts_with("games: 0 classic, 0 Z, 1 map edited since the game"), "{text}");
    assert!(text.contains("E game-1531927 (listed, not detected): the record shows nothing"), "{text}");
}
