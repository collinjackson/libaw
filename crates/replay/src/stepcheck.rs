//! Step parity: replay each recorded turn through the simulator's own `sim::step` (the
//! code bots play with), not the checker's hand-applied record, and compare the state it
//! reaches with the next turn file. Luck is searched per attack so the recorded HP come out.
//! The replay itself is the engine's `awbw_actions::replay_turn`; this counts its checks.
//!
//! `awbw-replay --step [--examples N] GAME_DIR...`. Fog games are skipped (cargo and
//! funds are hidden there), as are turns with records the engine has no action for.

use crate::{compare, tag, Ctx, Report, Reports};
use libaw::awbw::{is_fog, items, num, state_from};
use libaw::awbw_actions::{replay_turn, TurnLog};
use libaw::state::*;
use serde_json::Value;
use std::path::Path;

pub fn run(args: &[String]) {
    let mut max_examples = 3;
    let mut dirs = vec![];
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--examples" {
            max_examples = args[i + 1].parse().unwrap();
            i += 2;
        } else {
            dirs.push(args[i].clone());
            i += 1;
        }
    }
    let mut rs = Reports::new(max_examples, false);
    for d in &dirs {
        game(Path::new(d), rs.for_game(Path::new(d)));
    }
    rs.print(None);
}

fn game(dir: &Path, r: &mut Report) {
    let mut files: Vec<_> = std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("turn-") && n.to_string_lossy().ends_with(".json")))
        .collect()).unwrap_or_default();
    files.sort();
    let name = dir.file_name().unwrap().to_string_lossy().to_string();
    let load = |p: &Path| -> Value { serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap() };
    let Some(first) = files.first() else { return };
    let mut cur = load(first);
    // Fog games: the export shows every unit, so the full state steps like any other game;
    // STEP_NO_FOG=1 skips them as before.
    if is_fog(&cur) && std::env::var("STEP_NO_FOG").is_ok() {
        r.skip("game: fog");
        return;
    }
    r.fog = is_fog(&cur);
    r.hidden_units.clear();
    let mut prev: Option<State> = None;
    for i in 0..files.len().saturating_sub(1) {
        let next = load(&files[i + 1]);
        let file = files[i].file_name().unwrap().to_string_lossy().to_string();
        let c = Ctx { game: &name, file: &file };
        match turn(&cur, &next, prev.as_ref(), r, &c) {
            Ok(s) => {
                r.turns += 1;
                let mut rec = state_from(&next);
                rec.weather = s.weather; // weather is drawn by the server
                if compare(&s, &rec, r, &c) {
                    r.turns_clean += 1;
                }
                prev = Some(s);
            }
            Err(why) => {
                r.skip(&format!("turn: {why}"));
                prev = None;
            }
        }
        cur = next;
    }
}

/// Run one turn through `sim::step` (`replay_turn`), counting its checks in the report.
fn turn(cur: &Value, next: &Value, prev: Option<&State>, r: &mut Report, c: &Ctx) -> Result<State, String> {
    r.next_alive = items(&next["gameState"]["units"]).into_iter().map(|u| num(&u["units_id"]) as UnitId).collect();
    let mut log = TurnLog::default();
    let res = replay_turn(cur, next, prev, r.fog, &mut log, &mut |_, _| {});
    for ch in log.checks {
        let detail = ch.detail;
        r.check(ch.name, ch.ok, || tag(c, detail));
    }
    for k in log.tally {
        *r.tally.entry(k).or_default() += 1;
    }
    r.maybe_supplied = log.maybe_supplied;
    res
}
