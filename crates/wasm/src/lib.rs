//! The engine for the play-a-bot page, as WebAssembly for a server-side function. Every call
//! takes and returns JSON text; the game state travels with each request (the page holds it).

use libaw::actions::{legal_actions, Action};
use libaw::awbw::{action_from_contract, action_to_contract, state_from};
use libaw::view::{describe, frame, log_header};
use libaw::{baseline, sim, Hp, State};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn rng(seed: u32) -> impl FnMut() -> u32 {
    let mut r = (seed as u64).wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    move || { r = r.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (r >> 33) as u32 }
}

fn err(e: impl std::fmt::Display) -> String {
    json!({"error": e.to_string()}).to_string()
}

fn load(state: &str) -> Result<State, String> {
    serde_json::from_str(state).map_err(|e| format!("bad state: {e}"))
}

fn done(s: &State, extra: Value) -> String {
    let mut v = json!({"state": s, "frame": frame(s, ""), "winner": sim::winner(s)});
    if let (Value::Object(o), Value::Object(e)) = (&mut v, extra) {
        o.extend(e);
    }
    v.to_string()
}

/// A new game from an AWBW turn file (a map's day-1 start).
#[wasm_bindgen]
pub fn start(turn_file: &str) -> String {
    let v: Value = match serde_json::from_str(turn_file) { Ok(v) => v, Err(e) => return err(e) };
    let mut s = state_from(&v);
    for u in s.units.values_mut() {
        u.hp = Hp::exact(u.hp.hi);
    }
    done(&s, json!({"header": log_header(&s, "")}))
}

/// A new game with chosen COs: `opts` is {"cos": [first player's, second's], "powers": bool,
/// "weather"?: "clear" | "rain" | "snow" | "random"}.
/// "No CO" (or an unknown name) plays without a CO; powers need `powers` and a CO.
#[wasm_bindgen]
pub fn start_with(turn_file: &str, opts: &str) -> String {
    let v: Value = match serde_json::from_str(turn_file) { Ok(v) => v, Err(e) => return err(e) };
    let o: Value = serde_json::from_str(opts).unwrap_or(json!({}));
    let mut s = state_from(&v);
    for u in s.units.values_mut() {
        u.hp = Hp::exact(u.hp.hi);
    }
    for (i, p) in s.players.iter_mut().enumerate() {
        if let Some(co) = o["cos"][i].as_str() {
            let (c, sc) = libaw::co::power_base(co).unwrap_or((0, 0));
            p.co = if c == 0 { libaw::data::Co::NoCO } else { libaw::data::Co::from_name(co).unwrap_or(libaw::data::Co::NoCO) };
            p.cop_cost = c;
            p.scop_cost = sc;
            p.meter = 0;
            p.power = "N".into();
        }
    }
    s.powers = o["powers"].as_bool().unwrap_or(true);
    // "weather": the game's setting ("clear", "rain", "snow", "random"); "weather_seed" for Random.
    if let Some(w) = o["weather"].as_str().and_then(libaw::WeatherSetting::from_name) {
        libaw::rules::set_weather_setting(&mut s, w, o["weather_seed"].as_u64().unwrap_or(0));
    }
    done(&s, json!({"header": log_header(&s, "")}))
}

/// The COs a game can use, "No CO" first: [{name, powers: "full" | "partial" | "none"}].
#[wasm_bindgen]
pub fn cos() -> String {
    json!(libaw::co::roster().into_iter().map(|(n, st)| json!({"name": n, "powers": st})).collect::<Vec<_>>()).to_string()
}

/// Legal actions for the player to move, in the contract's format, with labels.
#[wasm_bindgen]
pub fn legal(state: &str) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let out: Vec<Value> = legal_actions(&s).iter()
        .map(|a| json!({"action": action_to_contract(a), "label": describe(&s, a)})).collect();
    json!({"actions": out}).to_string()
}

/// Where a unit can move and what it could fire on (`actions::reach`): {"moves": [[x, y]...], "attack": [...]}.
#[wasm_bindgen]
pub fn reach(state: &str, unit_id: u32) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let Some(u) = s.units.get(&unit_id) else { return err(format!("no unit {unit_id}")) };
    let (moves, attack) = libaw::actions::reach(&s, u);
    json!({"moves": moves, "attack": attack}).to_string()
}

/// What a unit may do after moving to (x, y) (its own tile: no move), as the menu there would
/// offer it (`actions::options_at`): {"options": [then, ...]}, each `then` in the contract's format.
#[wasm_bindgen]
pub fn options(state: &str, unit_id: u32, x: u16, y: u16) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let Some(u) = s.units.get(&unit_id) else { return err(format!("no unit {unit_id}")) };
    let out: Vec<Value> = libaw::actions::options_at(&s, u, (x, y)).into_iter()
        .map(|then| action_to_contract(&Action::Move { unit: unit_id, path: vec![(x, y)], then })["then"].clone()).collect();
    json!({"options": out}).to_string()
}

/// The build menu of the building at (x, y) (`actions::build_menu`): {"units": [{"unit", "cost"}, ...]},
/// cheapest first, at its owner's prices.
#[wasm_bindgen]
pub fn build_menu(state: &str, x: u16, y: u16) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let out: Vec<Value> = libaw::actions::build_menu(&s, (x, y)).into_iter().map(|(u, c)| json!({"unit": u, "cost": c})).collect();
    json!({"units": out}).to_string()
}

/// Apply one action (contract format) for the player to move, if legal.
#[wasm_bindgen]
pub fn act(state: &str, action: &str, seed: u32) -> String {
    let mut s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let v: Value = match serde_json::from_str(action) { Ok(v) => v, Err(e) => return err(e) };
    let a = match action_from_contract(&s, &v) { Ok(a) => a, Err(e) => return err(e) };
    let label = describe(&s, &a);
    let mut next = rng(seed);
    let mut roll = |lo: i32, hi: i32| libaw::co::roll_luck(lo, hi, &mut next);
    if let Err(e) = sim::step(&mut s, &a, &mut roll) {
        return err(e);
    }
    done(&s, json!({"label": label}))
}

/// Play the bot's whole turn: `level` is "random" or "greedy". Returns a frame per action.
#[wasm_bindgen]
pub fn bot_turn(state: &str, level: &str, seed: u32) -> String {
    let mut s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let mut next = rng(seed);
    let me = s.current;
    let mut frames = vec![];
    for _ in 0..300 {
        if sim::winner(&s).is_some() || s.current != me {
            break;
        }
        // Greedy also reports its top candidates, so the page can show why it moved.
        let (a, why) = match level {
            "greedy" => {
                let r = baseline::ranked(&s);
                let why: Vec<Value> = r.iter().take(3).map(|(g, c)| json!({"label": describe(&s, c), "score": (g * 10.0).round() / 10.0})).collect();
                (r.into_iter().next().map(|(_, a)| a).unwrap_or(Action::EndTurn), why)
            }
            _ => (baseline::random(&s, &mut next), vec![]),
        };
        let label = describe(&s, &a);
        let mut roll = |lo: i32, hi: i32| libaw::co::roll_luck(lo, hi, &mut next);
        if sim::step(&mut s, &a, &mut roll).is_err() {
            let _ = sim::end_turn(&mut s);
        }
        let mut f = frame(&s, &label);
        if !why.is_empty() {
            f["why"] = json!(why);
        }
        frames.push(f);
        if a == Action::EndTurn {
            break;
        }
    }
    if s.current == me && sim::winner(&s).is_none() {
        let _ = sim::end_turn(&mut s);
        frames.push(frame(&s, "end turn"));
    }
    done(&s, json!({"frames": frames}))
}

// ---------- the move planner (web/planner.html): the whole engine runs in the page ----------

/// A luck roll by planner mode. Rolls come in attack order (the strike, then the counter;
/// Sonja's Counter Break reverses them, and "best"/"worst" then favour the wrong side).
/// "best": the mover's strike rolls high and the counter low; "worst" the reverse;
/// "average": the middle of the range (rounded down); anything else rolls with the seed.
fn planner_roll(mode: &str, seed: u32) -> impl FnMut(i32, i32) -> i32 + '_ {
    let mut next = rng(seed);
    let mut n = 0u32;
    move |lo: i32, hi: i32| {
        n += 1;
        let first = n % 2 == 1;
        match mode {
            "best" => if first { hi } else { lo },
            "worst" => if first { lo } else { hi },
            "average" => (lo + hi).div_euclid(2),
            _ => libaw::co::roll_luck(lo, hi, &mut next),
        }
    }
}

/// Apply one action with the planner's luck mode ("random", "average", "best", "worst").
#[wasm_bindgen]
pub fn act_luck(state: &str, action: &str, mode: &str, seed: u32) -> String {
    let mut s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let v: Value = match serde_json::from_str(action) { Ok(v) => v, Err(e) => return err(e) };
    let a = match action_from_contract(&s, &v) { Ok(a) => a, Err(e) => return err(e) };
    let label = describe(&s, &a);
    let mut roll = planner_roll(mode, seed);
    if let Err(e) = sim::step(&mut s, &a, &mut roll) {
        return err(e);
    }
    done(&s, json!({"label": label}))
}

/// The server's `preview` (docs/socket-api.md): an attack played on copies at the lowest and the
/// highest luck rolls, as HP after. Nothing changes.
#[wasm_bindgen]
pub fn preview(state: &str, action: &str) -> String {
    use libaw::actions::Then;
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let v: Value = match serde_json::from_str(action) { Ok(v) => v, Err(e) => return err(e) };
    let a = match action_from_contract(&s, &v) { Ok(a) => a, Err(e) => return err(e) };
    let Action::Move { unit, then: Then::Attack { target }, .. } = &a else { return err("preview takes a move that attacks") };
    let Some(def) = s.unit_at(target.0, target.1).map(|u| u.id) else { return err("no unit at the target") };
    let hp = |s: &State, id| s.units.get(&id).map_or(0, |u| u.hp.hi);
    let run = |high: bool| -> Result<Value, String> {
        let mut t = s.clone();
        let mut roll = |lo: i32, hi: i32| if high { hi } else { lo };
        sim::step(&mut t, &a, &mut roll)?;
        Ok(json!({"attacker_hp": hp(&t, *unit), "defender_hp": hp(&t, def)}))
    };
    match (run(false), run(true)) {
        (Ok(low), Ok(high)) => json!({"type": "preview", "target": [target.0, target.1], "attacker_hp": hp(&s, *unit),
            "defender_hp": hp(&s, def), "low_luck": low, "high_luck": high}).to_string(),
        (Err(e), _) | (_, Err(e)) => err(e),
    }
}

/// Each player's income at their next turn start: {"<player id>": funds}.
#[wasm_bindgen]
pub fn income(state: &str) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let m: serde_json::Map<String, Value> = s.players.iter().map(|p| {
        let n = s.buildings.values().filter(|b| b.owner == Some(p.id) && libaw::rules::is_income_property(b.terrain)).count() as i64;
        (p.id.to_string(), json!(n * (s.funds_per_property + libaw::co::property_fund_increase(&p.co))))
    }).collect();
    Value::Object(m).to_string()
}

/// A position from an AWBW turn file as it stands (HP ranges kept, unlike `start`), for planning
/// the turn of a game in progress.
#[wasm_bindgen]
pub fn position(turn_file: &str) -> String {
    let v: Value = match serde_json::from_str(turn_file) { Ok(v) => v, Err(e) => return err(e) };
    let s = state_from(&v);
    done(&s, json!({"header": log_header(&s, "")}))
}

/// The position as an AWBW turn file (the bot contract's state), using the turn file the planner
/// loaded as the template for what the engine doesn't model.
#[wasm_bindgen]
pub fn turn_file(state: &str, template: &str) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let t: Value = match serde_json::from_str(template) { Ok(v) => v, Err(e) => return err(e) };
    libaw::awbw::to_turn_json(&s, &t).to_string()
}

/// The engine's greedy baseline's next action for the player to move, in the contract format.
#[wasm_bindgen]
pub fn bot_move(state: &str) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let a = baseline::ranked(&s).into_iter().next().map(|(_, a)| a).unwrap_or(Action::EndTurn);
    json!({"action": action_to_contract(&a), "label": describe(&s, &a)}).to_string()
}

#[cfg(test)]
mod planner_tests {
    use super::*;

    #[test]
    fn best_rolls_high_then_low() {
        let mut r = planner_roll("best", 1);
        assert_eq!((r(0, 9), r(0, 9)), (9, 0));
        let mut w = planner_roll("worst", 1);
        assert_eq!((w(0, 9), w(0, 9)), (0, 9));
        let mut a = planner_roll("average", 1);
        assert_eq!(a(-10, 9), -1);
    }
}

/// What player `pid`'s power `kind` ("Y" or "S") does as it's activated, for a viewer's power
/// animation: {"state": the board after its instant effects (HP, fuel, missiles, new units,
/// units that may act again), "boosted": ids of pid's units on the board (not carried) that the
/// power works on beyond every power's +10% (`co::power_boosts`)}. The meter isn't checked, and
/// missiles aim as the engine aims them (a record's own targets may differ).
#[wasm_bindgen]
pub fn power_effect(state: &str, pid: u32, kind: &str) -> String {
    let mut s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let Some(k) = libaw::data::Power::from_name(kind).filter(|k| *k != libaw::data::Power::None) else { return err(format!("bad power {kind}")) };
    let Some(p) = s.player(pid) else { return err(format!("no player {pid}")) };
    let co = p.co.clone();
    let mut boosted: Vec<u32> = s.units.values()
        .filter(|u| u.owner == pid && u.carried_by.is_none() && libaw::co::power_boosts(&co, k, u.kind.clone()))
        .map(|u| u.id).collect();
    boosted.sort_unstable();
    sim::power_effects_at(&mut s, pid, k, None);
    if let Some(p) = s.player_mut(pid) { p.power = k; }
    json!({"state": s, "boosted": boosted}).to_string()
}

/// What player `pid` (and their team) may see (`fog::player_view`): {"state": the view,
/// "vision": per-tile counts of what sees it (row-major), or null without fog}. Dived Subs and
/// hidden Stealths out of sight are gone from the view and an enemy Sonja's HP is "?", fog or not.
/// `fog`: true applies fog rules to a game without them (what the team could see if it had fog).
#[wasm_bindgen]
pub fn view(state: &str, pid: u32, fog: bool) -> String {
    let mut s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    s.fog |= fog;
    let v = libaw::fog::player_view(&s, pid);
    let vision = if s.fog { json!(libaw::fog::vision(&s, pid)) } else { Value::Null };
    json!({"state": v, "vision": vision}).to_string()
}

/// The practice sandbox (`libaw::practice`): day 1 of an original small map, the first player
/// with factories, funds and units, the second player's units standing in reach as targets.
/// `opts`: {"co": name, "target_co": name}, {"campaign": true} (`practice::campaign_start`: the
/// escalating game; `practice_campaign` describes it as it goes), or {"mission": id} (a built-in
/// mission, `libaw::mission`).
#[wasm_bindgen]
pub fn practice_start(opts: &str) -> String {
    let o: Value = serde_json::from_str(opts).unwrap_or(json!({}));
    let s = if let Some(id) = o["mission"].as_str() {
        match libaw::practice::mission_start(id) { Some(s) => s, None => return err(format!("no mission {id:?}")) }
    } else if o["campaign"].as_bool() == Some(true) { libaw::practice::campaign_start() }
        else { libaw::practice::sandbox(o["co"].as_str().unwrap_or("No CO"), o["target_co"].as_str().unwrap_or("No CO")) };
    let (x, y, w, h) = match libaw::practice::mission_of(&s) {
        Some(m) => match &m.megabase { Some(b) => b.at, None => (0, 0, 0, 0) },
        None => libaw::practice::MEGABASE,
    };
    let structures = if w == 0 { json!([]) } else { json!([{"kind": "megabase", "x": x, "y": y, "w": w, "h": h, "doors": libaw::practice::doors(&s)}]) };
    done(&s, json!({"player": libaw::practice::PLAYER, "targets": libaw::practice::TARGETS, "funds": libaw::practice::FUNDS,
        "structures": structures}))
}

/// At the start of each turn of a practice game (`practice::turn_start`): the megabase's free
/// units on Black Hole's first turn; in the campaign (`practice::campaign_turn_start`), a new
/// phase, objectives done or newly shown. Returns {"state", "built": [unit names], "campaign":
/// report or null}.
#[wasm_bindgen]
pub fn practice_turn_start(state: &str) -> String {
    let mut s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    if s.campaign.is_some() {
        let r = libaw::practice::campaign_turn_start(&mut s);
        return json!({"state": s, "built": r.built, "campaign": r}).to_string();
    }
    let built = libaw::practice::turn_start(&mut s);
    json!({"state": s, "built": built, "campaign": null}).to_string()
}

/// After each action of the campaign (`practice::campaign_after`): kills and launches counted,
/// objectives done (funds wired). Returns {"state", "report", "winner"}.
#[wasm_bindgen]
pub fn practice_after(before: &str, action: &str, after: &str) -> String {
    let b = match load(before) { Ok(s) => s, Err(e) => return err(e) };
    let mut a = match load(after) { Ok(s) => s, Err(e) => return err(e) };
    let v: Value = match serde_json::from_str(action) { Ok(v) => v, Err(e) => return err(e) };
    let act = match action_from_contract(&b, &v) { Ok(x) => x, Err(e) => return err(e) };
    let r = libaw::practice::campaign_after(&b, &act, &mut a);
    let w = libaw::sim::winner(&a);
    json!({"state": a, "report": r, "winner": w}).to_string()
}

/// The campaign as the page shows it: Black Hole's phase (its news and Sturm's line) and whether
/// it acts, the objectives (text, reward, shown, done), and Orange Star's locked units with what
/// unlocks each. Null outside the campaign.
#[wasm_bindgen]
pub fn practice_campaign(state: &str) -> String {
    use libaw::practice as p;
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let (Some(c), Some(m)) = (&s.campaign, p::mission_of(&s)) else { return "null".into() };
    let ph = &m.phases[c.phase as usize];
    let trig = |i: usize| m.phase_trigger(i as u8);
    // Each door now: sealed (with its hit points left, when it can be damaged), open (the phase
    // opened them: the boss did) or broken (the player's units broke it open).
    let door_states: Vec<Value> = p::doors(&s).iter().enumerate().map(|(i, &d)| {
        let hp = c.door_hp.get(i).copied();
        let state = if hp == Some(0) { "broken" } else if p::sealed(&s, d) { "sealed" } else { "open" };
        json!({"at": d, "state": state, "hp": hp})
    }).collect();
    json!({"mission": m.id, "title": m.title, "revision": m.revision, "phase": c.phase, "acts": ph.acts,
        "door_hp": m.megabase.as_ref().map_or(0, |b| b.door_hp), "door_states": door_states,
        "megabase": m.megabase.as_ref().map(|b| json!({"x": b.at.0, "y": b.at.1, "w": b.at.2, "h": b.at.3})),
        "news": trig(c.phase as usize).map_or("", |t| t.news()), "line": trig(c.phase as usize).map_or("", |t| t.line()),
        "kills": c.kills, "launches": c.launches,
        "doors_open": ph.doors_open, "doors": p::doors(&s),
        // The part of the map in play ({x, y, w, h}; null: all), for the page's camera.
        "region": c.region.map(|(x, y, w, h)| json!({"x": x, "y": y, "w": w, "h": h})),
        "reveal_phase": (0..m.phases.len()).position(|i| trig(i).is_some_and(|t| t.reveals())),
        "phases": (0..m.phases.len()).map(|i| json!({"news": trig(i).map_or("", |t| t.news()), "line": trig(i).map_or("", |t| t.line()), "doors_open": m.phases[i].doors_open})).collect::<Vec<_>>(),
        // Other triggers with words for the page: their news and the CO's line, by id.
        "events": m.triggers.iter().filter(|t| !t.changes_phase() && (!t.news().is_empty() || !t.line().is_empty()))
            .map(|t| json!({"id": t.id, "news": t.news(), "line": t.line()})).collect::<Vec<_>>(),
        // equipment: completing it unlocks something not yet buildable (the page says only that).
        "objectives": m.objectives.iter().map(|o| json!({"id": o.id, "text": o.text, "reward": o.reward,
            "shown": p::shown(&s, o), "done": c.done.contains(&o.id), "phase": o.show.phase(),
            "equipment": !c.done.contains(&o.id) && o.unlocks.iter().any(|&k| !s.quota_allows(p::PLAYER, k))})).collect::<Vec<_>>(),
        "locked": p::campaign_locked(&s).into_iter().map(|(k, why)| json!({"kind": k, "hint": why})).collect::<Vec<_>>()}).to_string()
}

/// After each action of a practice game (`practice::keep_going`): no one is out, and the targets
/// come back when all are gone (or each turn with "respawn"). `opts`: {"player", "new_turn",
/// "respawn", "funds"?}. Returns {"state", "respawned", "winner"}.
#[wasm_bindgen]
pub fn practice_keep_going(state: &str, start: &str, opts: &str) -> String {
    let mut s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let st = match load(start) { Ok(s) => s, Err(e) => return err(e) };
    let o: Value = serde_json::from_str(opts).unwrap_or(json!({}));
    let player = o["player"].as_u64().unwrap_or(libaw::practice::PLAYER as u64) as u32;
    let restock = libaw::practice::Restock { respawn: o["respawn"].as_bool().unwrap_or(false), funds: o["funds"].as_i64() };
    let respawned = libaw::practice::keep_going(&mut s, &st, player, o["new_turn"].as_bool().unwrap_or(false), restock);
    json!({"state": s, "respawned": respawned, "winner": sim::winner(&s)}).to_string()
}

/// Every unit against every unit (`practice::matchup`): damage % at the lowest and highest luck,
/// full HP on plain, with `state`'s COs and powers, `attacker`'s units hitting `defender`'s.
/// Returns {"units": [names], "damage": {attacker: {defender: [lo, hi]}}} (pairs that can't fight left out).
#[wasm_bindgen]
pub fn matchups(state: &str, attacker: u32, defender: u32) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let all = libaw::data::UnitType::ALL;
    let mut table = serde_json::Map::new();
    for a in all {
        let mut row = serde_json::Map::new();
        for d in all {
            if let Some((lo, hi)) = libaw::practice::matchup(&s, attacker, a, defender, d) {
                row.insert(d.name().into(), json!([lo, hi]));
            }
        }
        table.insert(a.name().into(), Value::Object(row));
    }
    json!({"units": all.iter().map(|u| u.name()).collect::<Vec<_>>(), "damage": table}).to_string()
}

/// A turn's start (a storyboard's `start`) with its first `steps` played by the engine
/// (`storyboard::advance`): the replay viewer's place as a state to plan on. Returns {"state",
/// "notes": [steps it couldn't play or match, as text]}.
#[wasm_bindgen]
pub fn plan_start(start: &str, steps: &str) -> String {
    let s = match load(start) { Ok(s) => s, Err(e) => return err(e) };
    let st: Vec<Value> = match serde_json::from_str(steps) { Ok(v) => v, Err(e) => return err(e) };
    let (s, notes) = libaw::storyboard::advance(&s, &st);
    json!({"state": s, "notes": notes, "winner": sim::winner(&s)}).to_string()
}

/// The storyboard steps (docs/storyboard.md) for one engine action, from the states before and
/// after it (`storyboard::steps_of_action`): a page records its own turns as storyboards (a reel).
#[wasm_bindgen]
pub fn story_steps(before: &str, action: &str, after: &str) -> String {
    let b = match load(before) { Ok(s) => s, Err(e) => return err(e) };
    let a = match load(after) { Ok(s) => s, Err(e) => return err(e) };
    let v: Value = match serde_json::from_str(action) { Ok(v) => v, Err(e) => return err(e) };
    let act = match action_from_contract(&b, &v) { Ok(a) => a, Err(e) => return err(e) };
    Value::Array(libaw::storyboard::steps_of_action(&b, &act, &a)).to_string()
}

/// A storyboard of one turn: its start, the steps played (story_steps), names and countries.
#[wasm_bindgen]
pub fn story_doc(start: &str, steps: &str, names: &str, countries: &str) -> String {
    let s = match load(start) { Ok(s) => s, Err(e) => return err(e) };
    let n: serde_json::Map<String, Value> = serde_json::from_str(names).unwrap_or_default();
    let c: serde_json::Map<String, Value> = serde_json::from_str(countries).unwrap_or_default();
    let mut doc = libaw::storyboard::engine_turn(&s, &n, &c);
    doc["steps"] = serde_json::from_str(steps).unwrap_or(json!([]));
    doc.to_string()
}

/// Whether a traced path (from the unit's square, [[x, y], ...]) is one the unit may take this
/// turn, its cost and the unit's limit (movement, or fuel if less): {"ok", "cost", "limit"}
/// (`awbw::path_check`).
#[wasm_bindgen]
pub fn path_check(state: &str, unit: u32, path: &str) -> String {
    let s = match load(state) { Ok(s) => s, Err(e) => return err(e) };
    let p: Vec<(u16, u16)> = serde_json::from_str::<Vec<[u16; 2]>>(path).unwrap_or_default().into_iter().map(|[x, y]| (x, y)).collect();
    let c = libaw::awbw::path_check(&s, unit, &p);
    let limit = s.units.get(&unit).map(|u| libaw::rules::movement_range(&s, u).min(u.fuel.max(0) as u32));
    json!({"ok": c.is_some(), "cost": c, "limit": limit}).to_string()
}
