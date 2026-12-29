//! The match runner's MATCH_ILLEGAL_WAITS=1: an illegal move makes the unit wait and the turn goes on.
//! Each test runs `awbw-replay --match` on a small made-up board against a scripted HTTP agent.
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::time::Duration;

/// All Plain, w by h. Units: (id, player, type, x, y). Player 1 moves first.
fn board(w: u16, h: u16, units: &[(u32, u32, &str, u16, u16)]) -> Value {
    let terrain: serde_json::Map<String, Value> = (0..w).map(|x| (x.to_string(), Value::Object((0..h)
        .map(|y| (y.to_string(), json!({"tiles_x": x, "tiles_y": y, "terrain_id": 1}))).collect()))).collect();
    let units: serde_json::Map<String, Value> = units.iter().map(|&(id, p, kind, x, y)| (id.to_string(), json!({
        "units_id": id, "units_players_id": p, "units_name": kind, "units_x": x, "units_y": y, "units_hit_points": 10,
        "units_fuel": 70, "units_ammo": 9, "units_moved": 0}))).collect();
    let player = |id: u32| json!({"players_id": id, "players_team": id.to_string(), "co_name": "Andy", "players_funds": 0,
        "players_eliminated": "N", "players_order": id});
    json!({"day": 1, "players": [], "gameState": {"terrain": terrain, "buildings": {}, "fog_array": "", "currentTurnPId": 1,
        "units": units, "players": {"1": player(1), "2": player(2)}}})
}

/// What the scripted agent does with a request.
enum Reply {
    Say(Value),
    Fail,
    Hang,
}

struct Run {
    result: Value,
    strikes: Vec<Value>,
    turns: Vec<Value>,
}

impl Run {
    fn did(&self) -> Vec<&str> {
        self.strikes.iter().map(|x| x["did"].as_str().unwrap_or("-")).collect()
    }
    fn col(&self, k: &str) -> Vec<Value> {
        self.strikes.iter().map(|x| x[k].clone()).collect()
    }
    fn steps(&self, turn: usize) -> &Value {
        &self.turns[turn]["steps"]
    }
}

/// One game: player 1 gives `script`'s answers in order, then ends its turns; player 2 only ends its turns.
fn play(name: &str, start: &Value, script: Vec<Reply>, days: u32, env: &[(&str, &str)]) -> Run {
    let dir = std::env::temp_dir().join(format!("illegal-waits-{}-{name}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = |f: &str| dir.join(f).to_string_lossy().to_string();
    std::fs::write(file("start.json"), start.to_string()).unwrap();
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}#bot", server.local_addr().unwrap());
    std::thread::spawn(move || {
        let mut script = script.into_iter();
        for c in server.incoming() {
            let mut c = BufReader::new(c.unwrap());
            let (mut line, mut len) = (String::new(), 0);
            while c.read_line(&mut line).unwrap() > 2 {
                if let Some(v) = line.to_lowercase().strip_prefix("content-length:") { len = v.trim().parse().unwrap(); }
                line.clear();
            }
            let mut body = vec![0; len];
            c.read_exact(&mut body).unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap();
            let end = Reply::Say(json!({"type": "end_turn"}));
            let (status, text) = match if body["player_id"] == 1 { script.next().unwrap_or(end) } else { end } {
                Reply::Say(v) => ("200 OK", v.to_string()),
                Reply::Fail => ("500 Internal Server Error", "{}".into()),
                Reply::Hang => { std::thread::sleep(Duration::from_millis(1500)); ("200 OK", "{}".into()) }
            };
            let _ = write!(c.get_mut(), "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
        }
    });
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_awbw-replay"));
    cmd.args(["--match", &file("start.json"), &url, &url, "1", &days.to_string(), "7"])
        .env_remove("MATCH_FOG").env_remove("MATCH_ILLEGAL_WAITS")
        .env("MATCH_STRIKES", file("strikes")).env("MATCH_STORYBOARD", file("story")).env("MATCH_SECRET", "1");
    let out = cmd.envs(env.iter().copied()).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let lines = |f: &str| std::fs::read_to_string(file(f)).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect::<Vec<Value>>();
    let run = Run { result: serde_json::from_slice(&out.stdout).unwrap(), strikes: lines("strikes"), turns: lines("story") };
    let _ = std::fs::remove_dir_all(&dir);
    run
}

const ON: (&str, &str) = ("MATCH_ILLEGAL_WAITS", "1");

/// A move with an attack on an empty tile: never legal.
fn bad_attack(unit: u32, path: &[(u16, u16)]) -> Value {
    json!({"type": "move", "unit_id": unit, "path": path, "then": {"type": "attack", "target": [0, 2]}})
}
fn bad_build() -> Value {
    json!({"type": "build", "at": [0, 0], "unit": "Infantry"})
}
fn say(v: Vec<Value>) -> Vec<Reply> {
    v.into_iter().map(Reply::Say).collect()
}
fn small() -> Value {
    board(12, 3, &[(1, 1, "Tank", 0, 1), (2, 1, "Infantry", 0, 0), (3, 2, "Tank", 11, 1)])
}

#[test]
fn illegal_moves_wait_the_rest_are_ignored_and_the_sixth_ends_the_turn() {
    let sent = vec![
        bad_attack(1, &[(0, 1), (1, 1), (2, 1)]), // a legal path: the Tank goes to (2,1)
        bad_attack(2, &[(0, 0), (5, 0)]),         // no path: the Infantry waits where it is
        bad_attack(2, &[(0, 0), (1, 0)]),         // it has waited: nothing to do
        bad_build(),
        json!({"type": "power", "power": "Y"}),
        bad_attack(3, &[(11, 1)]),                // the sixth (the other side's unit)
        json!({"type": "end_turn"}),              // never asked for: player 2 is up, then the day limit
    ];
    let r = play("rules", &small(), say(sent.clone()), 1, &[ON]);
    assert_eq!(r.did(), ["waited", "waited", "ignored", "ignored", "ignored", "ended"]);
    assert_eq!(r.col("action"), sent[..6], "the answers as sent");
    assert!(r.strikes.iter().all(|x| x["kind"] == "illegal" && x["turn"] == 0 && x["day"] == 1 && x["player"] == 1));
    assert_eq!(json!(r.col("step")), json!([0, 1, 2, 2, 2, 2]), "an ignored answer is not an action");
    assert_eq!(json!(r.col("story_step")), json!([1, 1, 1, 1, 1, 1]), "a wait in place has no step of its own");
    assert_eq!(r.steps(0), &json!([
        {"type": "move", "unit_id": 1, "path": [[0, 1], [1, 1], [2, 1]], "trapped": false}, {"type": "end", "next": 2}]));
    assert_eq!(r.result["illegal"], json!([6, 0]));
    assert_eq!(r.result["actions"], json!([3, 1]), "two waits and the end");
    assert_eq!(r.result["errors"], json!([0, 0]));
    // The next request shows the Tank moved and used up.
    let tank = &r.strikes[1]["state"]["gameState"]["units"]["1"];
    assert_eq!((&tank["units_x"], &tank["units_moved"]), (&json!(2), &json!(1)), "{tank}");
}

#[test]
fn a_path_is_kept_only_if_the_unit_may_take_it_and_stop_there() {
    let on = |name: &str, v: Value| play(name, &small(), say(vec![v]), 1, &[ON]);
    let moved_to = |r: &Run| r.steps(0)[0]["path"].as_array().and_then(|p| p.last().cloned());
    // Onto a friend, off the map, past its movement, from somewhere else, or through nonsense: in place.
    for (k, path) in [json!([[0, 1], [0, 0]]), json!([[0, 1], [0, 2], [0, 3]]), json!([[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1]]),
        json!([[1, 1], [2, 1]]), json!([[0, 1], "x"]), json!([[0, 1], [65537, 1]])].into_iter().enumerate() {
        let r = on(&format!("path{k}"), json!({"type": "move", "unit_id": 1, "path": path, "then": {"type": "capture"}}));
        assert_eq!((r.did(), moved_to(&r)), (vec!["waited"], None), "{path}");
    }
    // A destination alone takes the engine's path; an unknown order still names a unit and a path.
    let r = on("to", json!({"type": "move", "unit_id": 1, "to": [3, 1], "then": {"type": "capture"}}));
    assert_eq!((r.did(), moved_to(&r)), (vec!["waited"], Some(json!([3, 1]))));
    let r = on("then", json!({"type": "move", "unit_id": 1, "path": [[0, 1], [1, 1]], "then": {"type": "dance"}}));
    assert_eq!((r.did(), moved_to(&r)), (vec!["waited"], Some(json!([1, 1]))));
    // No such unit, no unit.
    for (k, v) in [json!({"type": "move", "unit_id": 99, "path": [[0, 1]]}), json!({"type": "move"}), json!({"type": "dance"})].into_iter().enumerate() {
        assert_eq!(on(&format!("nobody{k}"), v).did(), ["ignored"]);
    }
}

#[test]
fn five_illegal_answers_are_allowed_every_turn() {
    let mut day = vec![bad_build(); 5];
    day.push(json!({"type": "end_turn"}));
    let r = play("five", &small(), say([day.clone(), day].concat()), 2, &[ON]);
    assert_eq!(r.did(), ["ignored"; 10]);
    assert_eq!(json!(r.col("turn")), json!([0, 0, 0, 0, 0, 2, 2, 2, 2, 2]));
    assert_eq!((&r.result["illegal"], &r.result["actions"]), (&json!([10, 0]), &json!([2, 2])));
}

#[test]
fn an_error_a_timeout_or_a_reply_that_is_no_action_ends_the_turn() {
    let go = || Reply::Say(bad_attack(1, &[(0, 1), (1, 1)]));
    for (name, reply, kind) in [("fail", Reply::Fail, "error"), ("hang", Reply::Hang, "error"),
        ("noaction", Reply::Say(json!({"hello": 1})), "illegal"), ("text", Reply::Say(json!("wait")), "illegal")] {
        let r = play(name, &small(), vec![go(), reply], 1, &[ON, ("MATCH_HTTP_TIMEOUT", "1")]);
        assert_eq!(r.did(), ["waited", "ended"], "{name}");
        assert_eq!(r.strikes[1]["kind"], kind, "{name}");
        assert_eq!((&r.strikes[1]["step"], &r.strikes[1]["story_step"]), (&json!(1), &json!(1)), "{name}");
        assert_eq!(r.steps(0).as_array().unwrap().len(), 2, "{name}: the move and the end");
    }
}

#[test]
fn in_fog_the_path_is_judged_on_what_the_player_sees() {
    // The enemy at (5,1) is out of the Tank's sight (3) and on its path.
    let b = |enemy: u16| board(12, 3, &[(1, 1, "Tank", 0, 1), (3, 2, "Tank", enemy, 1)]);
    let through = || say(vec![bad_attack(1, &[(0, 1), (1, 1), (2, 1), (3, 1), (4, 1), (5, 1), (6, 1)]), bad_build()]);
    let fog = play("fog", &b(5), through(), 1, &[ON, ("MATCH_FOG", "1")]);
    assert_eq!(fog.did(), ["waited", "ignored"]);
    assert_eq!(fog.steps(0)[0], json!({"type": "move", "unit_id": 1, "path": [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1]], "trapped": true}));
    // Nothing the bot or the log of it is told differs from a board with that enemy elsewhere.
    let far = play("far", &b(11), through(), 1, &[ON, ("MATCH_FOG", "1")]);
    assert_eq!(fog.strikes[0], far.strikes[0]);
    // In sight (no fog) it blocks the path: the Tank waits in place.
    let clear = play("clear", &b(5), through(), 1, &[ON]);
    assert_eq!((clear.did()[0], &clear.strikes[0]["story_step"]), ("waited", &json!(0)));
    assert_eq!(clear.steps(0).as_array().unwrap().len(), 1, "only the end");
}

#[test]
fn a_turn_still_ends_at_300_actions() {
    let mut units: Vec<(u32, u32, &str, u16, u16)> = (0..310u16).map(|i| (i as u32 + 1, 1, "Infantry", i % 20, i / 20)).collect();
    units.push((900, 2, "Tank", 19, 19));
    let wait = |id: u32| { let (_, _, _, x, y) = units[id as usize - 1]; json!({"type": "move", "unit_id": id, "path": [[x, y]], "then": {"type": "wait"}}) };
    // 298 waits, an illegal build (no action), two illegal moves (actions 299 and 300), and one more.
    let mut sent: Vec<Value> = (1..=298).map(wait).collect();
    sent.push(bad_build());
    sent.extend([299, 300, 301].map(|id| bad_attack(id, &[(999, 999)])));
    let r = play("cap", &board(20, 20, &units), say(sent), 1, &[ON]);
    assert_eq!(r.did(), ["ignored", "waited", "waited", "ended"]);
    assert_eq!(json!(r.col("step")), json!([298, 298, 299, 300]));
    assert_eq!((&r.result["actions"], &r.result["forced_ends"]), (&json!([301, 1]), &json!([1, 0])));
}

#[test]
fn off_an_illegal_action_ends_the_turn() {
    for env in [vec![], vec![("MATCH_ILLEGAL_WAITS", "0")]] {
        let r = play(&format!("off{}", env.len()), &small(), say(vec![bad_attack(1, &[(0, 1), (1, 1)])]), 1, &env);
        assert_eq!(r.steps(0), &json!([{"type": "end", "next": 2}]));
        assert_eq!((&r.result["illegal"], &r.result["actions"]), (&json!([1, 0]), &json!([1, 1])));
        let keys: Vec<&String> = r.strikes[0].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["action", "day", "kind", "legal", "message", "player", "seat", "state", "step", "turn"], "no new fields");
    }
}
