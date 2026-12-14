//! Checking a recorded campaign run: a page that played a built-in mission (`practice`) records
//! every action of the game, both sides', with the seed of each action's luck. Replaying that
//! record through the engine tells whether the run really ended in a win for the player, and on
//! which day, so a leaderboard never has to trust the page's word for it.
//!
//! The record: `{"mission": "hard-rain", "revision": 2, "log": [[action, seed], ...]}`, where `revision` is
//! the mission's rules revision the page played (`Mission::revision`; another one is refused), `action` is the
//! page's action JSON (the contract form) and `seed` the luck seed the page rolled that action
//! with ("random" luck, `luck_rng`). The replay does what the page's engine does after each
//! action: the step, the mission's after-action rules, and the turn-start rules when the turn
//! changes hands. The opponent's moves are checked to be legal steps, but not to be any
//! particular bot's: a record proves the game was played by the rules, not who chose the moves.

use crate::actions::{legal_actions, is_legal, Action};
use crate::awbw::{action_from_contract, path_check};
use crate::practice::{self, PLAYER};
use crate::prelude::*;
use crate::state::State;
use serde_json::Value;

/// The most actions a run may hold (a whole campaign is a few hundred).
pub const MAX_ACTIONS: usize = 6000;

/// How a refusal for the mission's revision starts (a host words its own message from it).
pub const STALE: &str = "played under another revision of the mission's rules";

/// A built-in mission's revision (0: no such mission).
pub fn revision(id: &str) -> u32 { crate::mission::get(id).map_or(0, |m| m.revision) }

/// What a replayed run came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    /// The player won (no moves follow the winning one).
    pub won: bool,
    /// The game's day when it ended.
    pub day: u32,
    pub actions: usize,
}

/// The page's luck for one action: a seeded generator, as the planner's "random" luck.
pub fn luck_rng(seed: u32) -> impl FnMut() -> u32 {
    let mut r = (seed as u64).wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    move || { r = r.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (r >> 33) as u32 }
}

fn roundtrip(s: &State) -> Result<State, String> {
    serde_json::from_str(&serde_json::to_string(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Whether the player's action is one the page could have offered: a legal action, or a move
/// along a traced path (`path_check`) to the end square of a legal move of the same unit.
fn player_may(s: &State, a: &Action) -> bool {
    if is_legal(s, a) { return true; }
    let Action::Move { unit, path, then } = a else { return false };
    let Some(end) = path.last() else { return false };
    path_check(s, *unit, path).is_some()
        && legal_actions(s).iter().any(|l| matches!(l, Action::Move { unit: u, path: p, then: t } if u == unit && t == then && p.last() == Some(end)))
}

/// Replays `run` (see the module) from the start of its mission. Errors name the first action
/// that isn't playable, or a record that is malformed or runs past the end of the game.
pub fn verify(run: &Value) -> Result<Outcome, String> {
    let id = run["mission"].as_str().ok_or("no mission")?;
    let log = run["log"].as_array().ok_or("no log")?;
    if log.len() > MAX_ACTIONS { return Err(format!("more than {MAX_ACTIONS} actions")); }
    let mut s = practice::mission_start(id).ok_or_else(|| format!("no mission {id:?}"))?;
    // A run played under another revision of the mission's rules would replay into a different
    // game: it is refused by name. A record without the field is from before revisions (1).
    let (ran, now) = (run.get("revision").map_or(Some(1), |v| v.as_u64()).ok_or("bad revision")?, revision(id));
    if ran != now as u64 { return Err(format!("{STALE}: the run is revision {ran}, the mission is now revision {now}")); }
    for (i, entry) in log.iter().enumerate() {
        let at = |m: &str| format!("action {i}: {m}");
        if crate::sim::winner(&s).is_some() { return Err(at("the game was already over")); }
        let pair = entry.as_array().filter(|p| p.len() == 2).ok_or_else(|| at("not [action, seed]"))?;
        let seed = pair[1].as_u64().filter(|&n| n <= u32::MAX as u64).ok_or_else(|| at("bad seed"))? as u32;
        let a = action_from_contract(&s, &pair[0]).map_err(|e| at(&e))?;
        if s.current == PLAYER && !player_may(&s, &a) { return Err(at("not a move the player could make")); }
        let before = s.clone();
        let mut next = luck_rng(seed);
        let mut roll = |lo: i32, hi: i32| crate::co::roll_luck(lo, hi, &mut next);
        crate::sim::step(&mut s, &a, &mut roll).map_err(|e| at(&e))?;
        s = roundtrip(&s)?;
        practice::campaign_after(&before, &a, &mut s);
        s = roundtrip(&s)?;
        if s.current != before.current {
            practice::campaign_turn_start(&mut s);
            s = roundtrip(&s)?;
        }
    }
    let winner = crate::sim::winner(&s);
    Ok(Outcome { won: winner.as_deref() == Some(&PLAYER.to_string()), day: s.day, actions: log.len() })
}
