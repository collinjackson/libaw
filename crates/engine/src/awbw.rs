//! Reading AWBW replay-API turn files (one JSON file per player turn, as saved by
//! awbw_chart's awbw_replay_export.py) into engine state.

#[allow(unused_imports)]
use crate::prelude::*;
use crate::data::tables;
use crate::*;
use serde_json::Value;
use alloc::collections::BTreeMap;

/// PHP arrays come through as either JSON objects or lists. Iterate either.
pub fn items(v: &Value) -> Vec<&Value> {
    match v {
        Value::Object(m) => m.values().collect(),
        Value::Array(a) => a.iter().collect(),
        _ => vec![],
    }
}

/// Whether a turn file comes from a fog-of-war game: its `fog_array` is a grid, written as a
/// list or (PHP arrays again) as an object keyed "0", "1", ...; no fog writes "". A record made
/// from AWBW's replay zip (tools/awbw_zip.py) has no grid to give and writes {"recorded": false}.
pub fn is_fog(turn: &Value) -> bool {
    let fa = &turn["gameState"]["fog_array"];
    fa.is_array() || fa.as_object().is_some_and(|m| !m.is_empty())
}

/// Which AWBW server engine wrote a turn file's actions: `Some(true)` for the "Z" engine AWBW
/// began trialling in 2026, `Some(false)` for the classic PHP engine, `None` when the file has
/// no moved unit to tell by. Z writes a `"type"` field ("Detailed") on the unit of every Move
/// record (and on the units a Power lists); the PHP engine never does. (PHP records before
/// about October 2026 also carry a numeric `"0"` key on built units; Z records never do.)
pub fn z_engine(turn: &Value) -> Option<bool> {
    for a in items(&turn["actions"]) {
        if a["action"] != "Move" {
            continue;
        }
        let unit = &a["unit"];
        // Fog games write the unit once per viewing player: {"<pid>": {...}}.
        let u = if unit.get("units_id").is_some() { Some(unit) } else { items(unit).into_iter().find(|u| u.get("units_id").is_some()) };
        if let Some(u) = u {
            return Some(u.get("type").is_some());
        }
    }
    None
}

pub fn num(v: &Value) -> i64 {
    match v {
        Value::Number(n) => n.as_i64().unwrap_or_else(|| crate::num::round(n.as_f64().unwrap_or(0.0)) as i64),
        Value::String(s) => s.trim().parse::<f64>().map(|f| crate::num::round(f) as i64).unwrap_or(0),
        _ => 0,
    }
}

pub fn opt_num(v: &Value) -> Option<i64> {
    match v {
        Value::Null => None,
        Value::String(s) if s.trim().is_empty() => None,
        _ => Some(num(v)),
    }
}

pub fn hp_display(v: &Value) -> u8 {
    // Displayed HP; fractional values (if any) round up the way AWBW displays them.
    match v {
        Value::Number(n) => crate::num::ceil(n.as_f64().unwrap_or(0.0)) as u8,
        _ => num(v) as u8,
    }
}

/// A unit's HP from a record: its displayed value, or anything alive when the record hides it
/// ("?": Sonja's units, seen by her opponents).
pub fn hp_of(v: &Value) -> Hp {
    if v.as_str() == Some("?") { Hp { lo: 1, hi: 100 } } else { Hp::from_display(hp_display(v)) }
}

pub fn unit_from(v: &Value) -> Unit {
    Unit {
        id: num(&v["units_id"]) as u32,
        owner: num(&v["units_players_id"]) as u32,
        kind: v["units_name"].as_str().and_then(crate::data::UnitType::from_name)
            .unwrap_or_else(|| panic!("unknown unit {}", v["units_name"])),
        x: num(&v["units_x"]) as u16,
        y: num(&v["units_y"]) as u16,
        hp: hp_of(&v["units_hit_points"]),
        fuel: num(&v["units_fuel"]) as i32,
        ammo: num(&v["units_ammo"]) as i32,
        moved: num(&v["units_moved"]) != 0,
        stunned: num(&v["units_moved"]) == -1,
        carried_by: None,
        cargo: [&v["units_cargo1_units_id"], &v["units_cargo2_units_id"]]
            .iter()
            .map(|c| num(c) as u32)
            .filter(|&c| c != 0)
            .collect(),
        // "Y", or "D" in some records (game-1692796, a hidden Stealth burning 8 fuel a day).
        dived: matches!(v["units_sub_dive"].as_str(), Some("Y" | "D")),
    }
}

/// AWBW's country codes and names, as map files and terrain names spell them.
pub const COUNTRIES: [(&str, &str); 20] = [
    ("os", "Orange Star"), ("bm", "Blue Moon"), ("ge", "Green Earth"), ("yc", "Yellow Comet"),
    ("bh", "Black Hole"), ("rf", "Red Fire"), ("gs", "Grey Sky"), ("bd", "Brown Desert"),
    ("ab", "Amber Blossom"), ("js", "Jade Sun"), ("ci", "Cobalt Ice"), ("pc", "Pink Cosmos"),
    ("tg", "Teal Galaxy"), ("pl", "Purple Lightning"), ("ar", "Acid Rain"), ("wn", "White Nova"),
    ("aa", "Azure Asteroid"), ("ne", "Noir Eclipse"), ("sc", "Silver Claw"), ("uw", "Umber Wilds"),
];

/// The codes of a map's playing countries: those owning at least one property on it. `map` is
/// AWBW's map file (`"Terrain Map"[x][y]` terrain ids, `"Predeployed Units"`).
pub fn map_countries(map: &Value) -> Vec<&'static str> {
    let mut out = vec![];
    for col in items(&map["Terrain Map"]) {
        for t in items(col) {
            let Some(info) = tables().try_tile(num(t) as u16) else { continue };
            if info.building.is_none() {
                continue;
            }
            if let Some((code, _)) = COUNTRIES.iter().find(|(_, name)| info.name.starts_with(name)) {
                if !out.contains(code) {
                    out.push(*code);
                }
            }
        }
    }
    out
}

/// A map's ghost units, as `(x, y, country code)`: predeployed units of a country that owns no
/// property on the map, so nobody plays it. AWBW removes them when the game starts; a start made
/// from the map must leave them out.
pub fn ghost_units(map: &Value) -> Vec<(u16, u16, String)> {
    let playing = map_countries(map);
    items(&map["Predeployed Units"]).into_iter()
        .filter_map(|u| {
            let code = u["Country Code"].as_str()?;
            (!playing.contains(&code)).then(|| (num(&u["Unit X"]) as u16, num(&u["Unit Y"]) as u16, code.to_string()))
        })
        .collect()
}

/// A map's haunted production tiles (`State::haunted`): the Bases, Airports and Ports a ghost
/// unit stands on, sorted. A ghost unit on any other tile leaves no mark (an assumption: the
/// rule as players describe it is about production, and the one recorded case, a ghost Carrier
/// on a Sea tile, shows only that the unit is gone).
pub fn haunted_from_map(map: &Value) -> Vec<(u16, u16)> {
    let cols = items(&map["Terrain Map"]);
    let mut out: Vec<(u16, u16)> = ghost_units(map).into_iter()
        .map(|(x, y, _)| (x, y))
        .filter(|&(x, y)| {
            let tid = cols.get(x as usize).map(|c| items(c)).and_then(|c| c.get(y as usize).map(|t| num(t) as u16));
            tid.and_then(|t| tables().try_tile(t)).is_some_and(|i| matches!(i.building,
                Some(crate::data::BuildingKind::Base | crate::data::BuildingKind::Airport | crate::data::BuildingKind::Port)))
        })
        .collect();
    out.sort();
    out.dedup();
    out
}

/// A player's team: `players_team`, or the player's own id when it has none. AWBW gives each
/// player of a no-team game its own id as the team; a player left on team None in a teams game
/// may come with an empty, "None" or "0" team instead, and two such players are not allies.
pub fn team_of(p: &Value) -> String {
    match p["players_team"].as_str().map(str::trim) {
        Some(t) if !t.is_empty() && !t.eq_ignore_ascii_case("none") && t != "0" => t.to_string(),
        _ => num(&p["players_id"]).to_string(),
    }
}

pub fn state_from(turn: &Value) -> State {
    let gs = &turn["gameState"];
    let mut terrain_cells = vec![];
    let (mut w, mut h) = (0u16, 0u16);
    for col in items(&gs["terrain"]) {
        for c in items(col) {
            if c.is_null() {
                continue;
            }
            let (x, y) = (num(&c["tiles_x"]) as u16, num(&c["tiles_y"]) as u16);
            w = w.max(x + 1);
            h = h.max(y + 1);
            terrain_cells.push((x, y, num(&c["terrain_id"]) as u16));
        }
    }
    let mut buildings = BTreeMap::new();
    for col in items(&gs["buildings"]) {
        for b in items(col) {
            if b.is_null() {
                continue;
            }
            let (x, y) = (num(&b["buildings_x"]) as u16, num(&b["buildings_y"]) as u16);
            w = w.max(x + 1);
            h = h.max(y + 1);
            buildings.insert(
                (x, y),
                Building {
                    terrain: num(&b["terrain_id"]) as u16,
                    owner: opt_num(&b["buildings_players_id"]).map(|p| p as u32),
                    capture: num(&b["buildings_capture"]) as i32,
                },
            );
        }
    }
    let mut terrain = vec![1u16; w as usize * h as usize];
    for (x, y, t) in terrain_cells {
        terrain[y as usize * w as usize + x as usize] = t;
    }
    let mut units: BTreeMap<UnitId, Unit> = BTreeMap::new();
    for u in items(&gs["units"]) {
        let u = unit_from(u);
        units.insert(u.id, u);
    }
    let carriers: Vec<(UnitId, Vec<UnitId>)> =
        units.values().map(|u| (u.id, u.cargo.clone())).collect();
    for (t, cargo) in carriers {
        for c in cargo {
            if let Some(cu) = units.get_mut(&c) {
                cu.carried_by = Some(t);
            }
        }
    }
    // Player funds live in the top-level list; team/CO in gameState.players.
    let mut players: Vec<Player> = items(&gs["players"])
        .into_iter()
        .map(|p| Player {
            id: num(&p["players_id"]) as u32,
            team: team_of(p),
            // A CO name the table doesn't know plays as No CO (no abilities), as before.
            co: p["co_name"].as_str().and_then(crate::data::Co::from_name)
                .unwrap_or(crate::data::Co::NoCO),
            funds: num(&p["players_funds"]),
            eliminated: p["players_eliminated"].as_str() == Some("Y"),
            order: num(&p["players_order"]) as u32,
            power: p["players_co_power_on"].as_str().and_then(crate::data::Power::from_name).unwrap_or_default(),
            meter: num(&p["players_co_power"]),
            cop_cost: num(&p["players_co_max_power"]),
            scop_cost: num(&p["players_co_max_spower"]),
            power_attack: 0,
        })
        .collect();
    for p in items(&turn["players"]) {
        let id = num(&p["id"]) as u32;
        if let Some(pl) = players.iter_mut().find(|q| q.id == id) {
            pl.funds = num(&p["funds"]);
            if pl.order == 0 {
                pl.order = num(&p["order"]) as u32;
            }
        }
    }
    players.sort_by_key(|p| p.order);
    let current = num(&gs["currentTurnPId"]) as u32;
    let mut s = State {
        powers: false,
        seams: false,
        dives: false,
        banned: crate::state::default_bans(),
        lab_units: vec![],
        haunted: items(&gs["haunted"]).into_iter()
            .filter(|p| p[0].is_number() && p[1].is_number())
            .map(|p| (num(&p[0]) as u16, num(&p[1]) as u16)).collect(),
        // A game's unit limit (libaw's own key, as "haunted"): AWBW's per-player cap, which the
        // replay's turn files don't carry; a referee or client that knows the setting adds it.
        unit_limit: gs["unit_limit"].as_u64().filter(|&n| n > 0).map(|n| n as u32).or_else(crate::state::default_unit_limit),
        capture_limit: None,
        quotas: vec![], campaign: None,
        deletes: false,
        fog: gs["fog_array"].is_array() || gs["fog_array"].is_object(),
        partial: gs["fog_array"].is_array() || gs["fog_array"].is_object(),
        width: w,
        height: h,
        terrain,
        buildings,
        units,
        players,
        current,
        day: num(&turn["day"]) as u32,
        funds_per_property: 1000,
        move_override: BTreeMap::new(),
        weather_setting: crate::state::WeatherSetting::Clear,
        weather_seed: 0,
        weather: gs["gameWeather"]["code"].as_str().and_then(|c| c.chars().next()).unwrap_or('C'),
    };
    // Funds per property: a player's income over its income properties, the current player's
    // first. Early on the current player may have no income yet (only an HQ that AWBW lists
    // with income 0, game-1659025 day 2): then take the first other player that has some.
    let mut ps = items(&gs["players"]);
    ps.sort_by_key(|p| num(&p["players_id"]) as u32 != current);
    for p in ps {
        let pid = num(&p["players_id"]) as u32;
        let n = s.buildings.values()
            .filter(|b| b.owner == Some(pid) && crate::rules::is_income_property(b.terrain))
            .count() as i64;
        let inc = num(&p["players_income"]);
        if n > 0 && inc > 0 && inc % n == 0 {
            let co = p["co_name"].as_str().unwrap_or("");
            s.funds_per_property = inc / n - crate::co::property_fund_increase(co);
            break;
        }
    }
    let _ = tables();
    s
}

// ---------------------------------------------------------------------------------------
// Writing: engine state -> AWBW turn-file JSON, so the referee can send any position to a
// bot that reads AWBW's format (docs/eval-harness/CONTRACT.md).

use crate::actions::{Action, Then};
use serde_json::{json, Map};

/// `s` as an AWBW turn file. `template` is a turn file of the same game (usually the one the
/// game started from): it supplies the terrain and per-player fields the engine doesn't
/// model (country, CO meter, portraits). Units, buildings, funds, powers, the player to move,
/// day and weather come from `s`. AWBW's derived indexes (`unit_map`, `players_units`, ...)
/// are dropped rather than left stale; the contract only promises the core keys.
pub fn to_turn_json(s: &State, template: &Value) -> Value {
    let mut v = template.clone();
    if !v["gameState"].is_object() {
        v["gameState"] = json!({});
    }
    let tgs = &template["gameState"];
    let tplayers: Vec<&Value> = items(&tgs["players"]);
    let tp = |id: PlayerId| tplayers.iter().find(|p| num(&p["players_id"]) as u32 == id).copied();
    let country = |id: PlayerId| tp(id).and_then(|p| p["countries_name"].as_str()).unwrap_or("").to_string();
    let ccode = |id: PlayerId| tp(id).and_then(|p| p["countries_code"].as_str()).unwrap_or("").to_string();

    // Units: keep each unit's template object (extra fields), else one of its kind, else any.
    let tunits: Vec<&Value> = items(&tgs["units"]);
    let by_id: BTreeMap<u32, &Value> = tunits.iter().map(|u| (num(&u["units_id"]) as u32, *u)).collect();
    let mut units = Map::new();
    for u in s.units.values() {
        let base = by_id.get(&u.id).copied()
            .or_else(|| tunits.iter().find(|t| t["units_name"].as_str() == Some(u.kind.name())).copied())
            .or_else(|| tunits.first().copied());
        let mut o = base.cloned().unwrap_or_else(|| json!({}));
        let info = tables().unit(u.kind);
        let (x, y) = match u.carried_by.and_then(|t| s.units.get(&t)) {
            Some(t) => (t.x, t.y),
            None => (u.x, u.y),
        };
        let cargo = |i: usize| u.cargo.get(i).copied().unwrap_or(0);
        let fields = json!({
            "units_id": u.id, "units_players_id": u.owner, "units_name": u.kind,
            "units_movement_points": info.r#move, "units_vision": info.vision,
            "units_fuel": u.fuel, "units_fuel_per_turn": info.fuel_per_turn,
            "units_sub_dive": if u.dived { "Y" } else { "N" }, "units_ammo": u.ammo,
            "units_short_range": info.range[0], "units_long_range": info.range[1],
            "units_second_weapon": if info.second_weapon { "Y" } else { "N" },
            "units_cost": info.cost, "units_movement_type": info.move_type,
            "units_x": x, "units_y": y, "units_moved": if u.stunned { -1 } else { u.moved as i32 },
            "units_hit_points": u.hp.display_hi(),
            "units_cargo1_units_id": cargo(0), "units_cargo2_units_id": cargo(1),
            "units_carried": if u.carried_by.is_some() { "Y" } else { "N" },
            "countries_code": ccode(u.owner),
        });
        if let (Value::Object(o), Value::Object(f)) = (&mut o, fields) {
            o.extend(f);
        }
        units.insert(u.id.to_string(), o);
    }

    // Buildings, nested x -> y like AWBW's. Tile ids carry the owner's country.
    let tb: BTreeMap<(u16, u16), &Value> = items(&tgs["buildings"]).into_iter()
        .flat_map(items).filter(|b| !b.is_null())
        .map(|b| ((num(&b["buildings_x"]) as u16, num(&b["buildings_y"]) as u16), b)).collect();
    let mut cols: BTreeMap<u16, Map<String, Value>> = BTreeMap::new();
    for (&(x, y), b) in &s.buildings {
        let mut o = tb.get(&(x, y)).map(|v| (*v).clone()).unwrap_or_else(|| json!({}));
        let tid = owned_tile(b.terrain, b.owner.map(&country).as_deref());
        let f = json!({
            "buildings_x": x, "buildings_y": y, "buildings_capture": b.capture,
            "buildings_players_id": b.owner, "terrain_id": tid.to_string(),
            "terrain_name": tables().tile(tid).name,
            "buildings_team": b.owner.map(|o| s.team_of(o)),
            "countries_code": b.owner.map(&ccode).unwrap_or_default(),
        });
        if let (Value::Object(o), Value::Object(f)) = (&mut o, f) {
            o.extend(f);
        }
        cols.entry(x).or_default().insert(y.to_string(), o);
    }

    // Players: funds, power, elimination, income (from which the reader derives funds per
    // property).
    let income = |p: &Player| {
        let n = s.buildings.values()
            .filter(|b| b.owner == Some(p.id) && crate::rules::is_income_property(b.terrain)).count() as i64;
        n * (s.funds_per_property + crate::co::property_fund_increase(&p.co))
    };
    let mut gplayers = Map::new();
    for p in &s.players {
        let mut o = tp(p.id).cloned().unwrap_or_else(|| json!({}));
        let f = json!({
            "players_id": p.id, "players_team": p.team, "co_name": p.co, "players_funds": p.funds,
            "players_eliminated": if p.eliminated { "Y" } else { "N" }, "players_order": p.order,
            "players_co_power_on": p.power, "players_income": income(p),
            "players_co_power": p.meter, "players_co_max_power": p.cop_cost, "players_co_max_spower": p.scop_cost,
        });
        if let (Value::Object(o), Value::Object(f)) = (&mut o, f) {
            o.extend(f);
        }
        gplayers.insert(p.id.to_string(), o);
    }
    let tops: Vec<Value> = s.players.iter().map(|p| {
        let mut o = items(&template["players"]).into_iter()
            .find(|q| num(&q["id"]) as u32 == p.id).cloned().unwrap_or_else(|| json!({}));
        let f = json!({"id": p.id, "funds": p.funds, "order": p.order, "team": p.team,
            "eliminated": if p.eliminated { "Y" } else { "N" }, "co_power_on": p.power});
        if let (Value::Object(o), Value::Object(f)) = (&mut o, f) {
            o.extend(f);
        }
        o
    }).collect();

    let gs = v["gameState"].as_object_mut().expect("template has gameState");
    // No map in the template (a libaw-made game, such as practice): the terrain from the state, as
    // AWBW's columns of tiles (state_from reads it back).
    if !gs.get("terrain").is_some_and(|t| t.is_object() || t.is_array()) {
        let mut tcols = Map::new();
        for x in 0..s.width {
            let mut col = Map::new();
            for y in 0..s.height {
                let tid = s.terrain_at(x, y);
                col.insert(y.to_string(), json!({"tiles_x": x, "tiles_y": y, "terrain_id": tid, "terrain_name": tables().tile(tid).name}));
            }
            tcols.insert(x.to_string(), Value::Object(col));
        }
        gs.insert("terrain".into(), Value::Object(tcols));
    }
    for k in ["unit_map", "players_units", "players_units_count", "players_buildings"] {
        gs.remove(k);
    }
    gs.insert("units".into(), Value::Object(units));
    gs.insert("buildings".into(), Value::Object(
        cols.into_iter().map(|(x, m)| (x.to_string(), Value::Object(m))).collect()));
    gs.insert("players".into(), Value::Object(gplayers));
    gs.insert("currentTurnPId".into(), json!(s.current));
    // Haunted production tiles (libaw's own key, `State::haunted`), only when the game has any:
    // every other game's file is as it was.
    if s.haunted.is_empty() {
        gs.remove("haunted");
    } else {
        let mut h = s.haunted.clone();
        h.sort();
        h.dedup();
        gs.insert("haunted".into(), json!(h));
    }
    // The unit limit (libaw's own key), only when the game has one.
    match s.unit_limit {
        Some(n) => { gs.insert("unit_limit".into(), json!(n)); }
        None => { gs.remove("unit_limit"); }
    }
    // Fog: AWBW's grid of the player to move's vision ([x][y] counts); "" without fog.
    let fog = if s.fog {
        let v = crate::fog::vision(s, s.current);
        json!((0..s.width as usize).map(|x| (0..s.height as usize).map(|y| v[y * s.width as usize + x]).collect::<Vec<u8>>()).collect::<Vec<_>>())
    } else {
        json!("")
    };
    gs.insert("fog_array".into(), fog);
    let mut weather = tgs["gameWeather"].clone();
    if !weather.is_object() {
        weather = json!({});
    }
    weather["code"] = json!(s.weather.to_string());
    gs.insert("gameWeather".into(), weather);
    v["day"] = json!(s.day);
    v["players"] = Value::Array(tops);
    v
}

/// The tile id for building `tid` owned by the country named `country` (None: neutral).
/// A captured HQ becomes the captor's city, as on AWBW.
pub fn owned_tile(tid: u16, country: Option<&str>) -> u16 {
    let t = tables().tile(tid);
    let Some(kind) = t.building else { return tid };
    if matches!(kind, crate::data::BuildingKind::Missile | crate::data::BuildingKind::PipeSeam) {
        return tid;
    }
    let prefix = country.unwrap_or("Neutral");
    if t.name.starts_with(prefix) {
        return tid;
    }
    let want = if kind == crate::data::BuildingKind::HQ { crate::data::BuildingKind::City } else { kind };
    tables().terrains()
        .filter(|i| i.building == Some(want) && i.name.starts_with(prefix))
        .map(|i| i.id).min().unwrap_or(tid)
}

/// What the turn files can show of a state, as one comparable string: positions, displayed
/// HP, fuel, ammo, flags, cargo, buildings, funds, powers, turn. Round-trip tests compare it.
pub fn fingerprint(s: &State) -> String {
    let mut out = format!("cur {} day {} weather {}\n", s.current, s.day, s.weather);
    for p in &s.players {
        out += &format!("p {} {} {} {} {} {}\n", p.id, p.team, p.co, p.funds, p.power, p.eliminated);
    }
    for u in s.units.values() {
        // A carried unit's own x/y isn't shown; it rides at its transport's tile.
        let (x, y) = u.carried_by.and_then(|t| s.units.get(&t)).map(|t| (t.x, t.y)).unwrap_or((u.x, u.y));
        out += &format!("u {} {} {} {},{} hp{} f{} a{} m{} c{:?} in{:?} d{}\n", u.id, u.owner, u.kind,
            x, y, u.hp.display_hi(), u.fuel, u.ammo, u.moved, u.cargo, u.carried_by, u.dived);
    }
    for (p, b) in &s.buildings {
        out += &format!("b {:?} {:?} {} {}\n", p, b.owner, b.capture, tables().tile(b.terrain).building.map_or("", |k| k.name()));
    }
    out += &format!("fpp {}\n", s.funds_per_property);
    out
}

// ---------------------------------------------------------------------------------------
// The contract's action format <-> engine actions.

fn xy(v: &Value) -> Option<(u16, u16)> {
    let a = v.as_array()?;
    Some((a.first()?.as_u64()? as u16, a.get(1)?.as_u64()? as u16))
}

pub fn action_to_contract(a: &Action) -> Value {
    match a {
        Action::EndTurn => json!({"type": "end_turn"}),
        // Not in contract v1 (No CO play); a v2 addition if Carson's bots gain powers.
        Action::Power { kind } => json!({"type": "power", "power": kind}),
        Action::Build { at, kind } => json!({"type": "build", "at": [at.0, at.1], "unit": kind}),
        Action::Move { unit, path, then } => {
            let then = match then {
                Then::Wait => json!({"type": "wait"}),
                Then::Attack { target } => json!({"type": "attack", "target": [target.0, target.1]}),
                // Not in contract v1 (its bots treat seams as walls).
                Then::AttackSeam { target } => json!({"type": "attack_seam", "target": [target.0, target.1]}),
                Then::Capture => json!({"type": "capture"}),
                Then::Load => json!({"type": "load"}),
                Then::Join => json!({"type": "join"}),
                Then::Supply => json!({"type": "supply"}),
                // Not in contract v1 either.
                Then::Hide => json!({"type": "hide"}),
                Then::Unhide => json!({"type": "unhide"}),
                Then::Delete => json!({"type": "delete"}),
                Then::Launch { target } => json!({"type": "launch", "target": [target.0, target.1]}),
                Then::Repair { target } => json!({"type": "repair", "target": [target.0, target.1]}),
                Then::Unload { cargo, to } => json!({"type": "unload", "cargo_id": cargo, "to": [to.0, to.1]}),
            };
            json!({"type": "move", "unit_id": unit,
                   "path": path.iter().map(|p| json!([p.0, p.1])).collect::<Vec<_>>(), "then": then})
        }
    }
}

/// A contract reply as one of the legal actions in `s`. A move matches a legal move of the
/// same unit to the same tile with the same follow-up; when its path differs from the
/// engine's (several cheapest paths), the reply's path is kept if it's a valid path. Err
/// says why the reply isn't legal here.
pub fn action_from_contract(s: &State, v: &Value) -> Result<Action, String> {
    let legal = crate::actions::legal_actions(s);
    match v["type"].as_str() {
        Some("end_turn") => Ok(Action::EndTurn),
        Some("power") => {
            let kind = v["power"].as_str().and_then(crate::data::Power::from_name).ok_or("power: bad kind") ?;
            let a = Action::Power { kind };
            legal.contains(&a).then_some(a).ok_or_else(|| "power: not ready".into())
        }
        Some("build") => {
            let at = xy(&v["at"]).ok_or("build: bad at")?;
            let kind = v["unit"].as_str().ok_or("build: no unit")?;
            let kind = crate::data::UnitType::from_name(kind).ok_or_else(|| format!("build: unknown unit {kind:?}"))?;
            let a = Action::Build { at, kind };
            legal.contains(&a).then_some(a).ok_or_else(|| "build: not legal here".into())
        }
        Some("move") => {
            let unit = v["unit_id"].as_u64().ok_or("move: no unit_id")? as u32;
            // A path, or just the destination (`to`): then the engine's cheapest path is used.
            let path: Vec<(u16, u16)> = match v["path"].as_array() {
                Some(a) => a.iter().map(xy).collect::<Option<_>>().ok_or("move: bad path")?,
                None => vec![],
            };
            let end = match path.last() {
                Some(&e) => e,
                None => xy(&v["to"]).ok_or("move: no path (or to)")?,
            };
            let t = &v["then"];
            let then = match t["type"].as_str() {
                Some("wait") => Then::Wait,
                Some("attack") => Then::Attack { target: xy(&t["target"]).ok_or("attack: bad target")? },
                Some("attack_seam") => Then::AttackSeam { target: xy(&t["target"]).ok_or("attack_seam: bad target")? },
                Some("capture") => Then::Capture,
                Some("load") => Then::Load,
                Some("join") => Then::Join,
                Some("supply") => Then::Supply,
                Some("hide") => Then::Hide,
                Some("unhide") => Then::Unhide,
                Some("delete") => Then::Delete,
                Some("launch") => Then::Launch { target: xy(&t["target"]).ok_or("launch: bad target")? },
                Some("repair") => Then::Repair { target: xy(&t["target"]).ok_or("repair: bad target")? },
                Some("unload") => Then::Unload {
                    cargo: t["cargo_id"].as_u64().ok_or("unload: no cargo_id")? as u32,
                    to: xy(&t["to"]).ok_or("unload: bad to")?,
                },
                other => return Err(format!("move: unknown then {other:?}")),
            };
            let m = legal.iter().find(|a| matches!(a, Action::Move { unit: u, path: p, then: th }
                if *u == unit && p.last() == Some(&end) && *th == then))
                .ok_or_else(|| format!("move: not legal here ({unit} to {end:?}, {then:?})"))?;
            let Action::Move { path: lp, .. } = m else { unreachable!() };
            let keep = !path.is_empty() && path[0] == lp[0] && path_ok(s, unit, &path, lp);
            Ok(Action::Move { unit, path: if keep { path } else { lp.clone() }, then })
        }
        other => Err(format!("unknown type {other:?}")),
    }
}

/// A given path is usable if it's connected, passes no enemy, and is within the unit's movement
/// and fuel (a player may trace a longer way round than the engine's cheapest path, as on AWBW).
fn path_ok(s: &State, unit: UnitId, path: &[(u16, u16)], best: &[(u16, u16)]) -> bool {
    let Some(u) = s.units.get(&unit) else { return false };
    // A transport that has moved unloads where it stands.
    if u.moved {
        return path == best;
    }
    let limit = crate::rules::movement_range(s, u).min(u.fuel.max(0) as u32);
    let seen = crate::fog::vision(s, u.owner);
    let cost = |p: &[(u16, u16)]| -> Option<u32> {
        let mut c = 0;
        for w in p.windows(2) {
            if crate::rules::dist(w[0], w[1]) != 1 || !s.in_bounds(w[1].0 as i32, w[1].1 as i32) {
                return None;
            }
            if blocks(s, u, &seen, w[1]) {
                return None;
            }
            c += crate::rules::step_cost(s, u, s.terrain_at(w[1].0, w[1].1))?;
        }
        Some(c)
    };
    matches!((cost(path), cost(best)), (Some(a), Some(b)) if a <= b.max(limit))
}

/// An enemy the mover can see stops a planned path; one it can't (in fog, or a hidden Sub or
/// Stealth) doesn't: the move is played and the unit is trapped there (`fog::trap`, in `sim`).
fn blocks(s: &State, u: &Unit, seen: &[u8], at: (u16, u16)) -> bool {
    s.unit_at(at.0, at.1).is_some_and(|o| !s.allied(o.owner, u.owner)
        && !crate::fog::concealed(s, o, u.owner)
        && !(s.fog && seen.get(at.1 as usize * s.width as usize + at.0 as usize).is_some_and(|&v| v == 0)))
}

/// Whether `path` (from the unit's square) is one the unit may take this turn (`path_ok`), and its
/// cost: a page tracing a path checks each step with this.
pub fn path_check(s: &State, unit: UnitId, path: &[(u16, u16)]) -> Option<u32> {
    let u = s.units.get(&unit)?;
    if path.first() != Some(&(u.x, u.y)) || u.moved && path.len() > 1 { return None; }
    let limit = crate::rules::movement_range(s, u).min(u.fuel.max(0) as u32);
    let seen = crate::fog::vision(s, u.owner);
    let mut c = 0;
    for w in path.windows(2) {
        if crate::rules::dist(w[0], w[1]) != 1 || !s.in_bounds(w[1].0 as i32, w[1].1 as i32) || blocks(s, u, &seen, w[1]) { return None; }
        c += crate::rules::step_cost(s, u, s.terrain_at(w[1].0, w[1].1))?;
    }
    (c <= limit).then_some(c)
}

#[cfg(test)]
mod record_kind_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn z_records_are_told_by_the_type_field_on_moved_units() {
        let turn = |unit: Value| json!({"actions": [{"action": "Build", "newUnit": {"units_id": 1}}, {"action": "Move", "unit": unit}]});
        assert_eq!(z_engine(&turn(json!({"type": "Detailed", "units_id": 7}))), Some(true));
        assert_eq!(z_engine(&turn(json!({"units_id": 7}))), Some(false));
        // Fog: one copy per viewing player.
        assert_eq!(z_engine(&turn(json!({"4107457": {"type": "Detailed", "units_id": 7}}))), Some(true));
        assert_eq!(z_engine(&json!({"actions": [{"action": "Build", "newUnit": {"units_id": 1}}]})), None);
    }

    #[test]
    fn a_fog_grid_may_be_a_list_or_an_object() {
        let fog = |fa: Value| is_fog(&json!({"gameState": {"fog_array": fa}}));
        assert!(fog(json!([[1, 0], [0, 1]])));
        assert!(fog(json!({"0": [1, 0], "1": [0, 1]})));
        assert!(!fog(json!("")));
        assert!(!fog(json!({})));
        assert!(fog(json!({"recorded": false})));
    }
}

#[cfg(test)]
mod traced_path_tests {
    use super::*;
    use serde_json::json;

    fn apc_and_hidden_infantry() -> State {
        let mut s = crate::practice::sandbox("No CO", "No CO");
        s.fog = true;
        let mut t = s.units[&1].clone();
        s.units.retain(|_, u| u.owner != 1);
        t.id = 50; t.kind = crate::data::UnitType::APC; t.x = 0; t.y = 10;
        t.fuel = 70; t.ammo = 9;
        s.units.insert(50, t);
        let mut e = s.units[&3].clone();
        e.id = 51; e.x = 0; e.y = 8;
        s.units.insert(51, e);
        s
    }

    #[test]
    fn a_traced_path_is_kept_and_an_unseen_enemy_on_it_traps_the_unit() {
        let mut s = apc_and_hidden_infantry();
        assert_eq!(crate::fog::vision(&s, 1)[8 * s.width as usize], 0, "(0,8) is out of sight");
        // The way round (longer than the cheapest path) is kept as traced.
        let round = json!({"type": "move", "unit_id": 50, "path": [[0,10],[1,10],[1,9],[1,8],[1,7],[0,7]], "then": {"type": "wait"}});
        let Action::Move { path, .. } = action_from_contract(&s, &round).unwrap() else { panic!() };
        assert_eq!(path.len(), 6);
        // Straight through the unseen Infantry: kept, and the APC stops in front of it.
        let through = json!({"type": "move", "unit_id": 50, "path": [[0,10],[0,9],[0,8],[0,7]], "then": {"type": "wait"}});
        let a = action_from_contract(&s, &through).unwrap();
        let Action::Move { path, .. } = &a else { panic!() };
        assert_eq!(path.len(), 4);
        crate::sim::step(&mut s, &a, &mut |lo: i32, _| lo).unwrap();
        assert_eq!((s.units[&50].x, s.units[&50].y), (0, 9), "trapped");
        assert!(s.units[&50].moved);
        // Without fog the Infantry is seen: that path isn't taken (the engine's own is).
        let mut c = apc_and_hidden_infantry();
        c.fog = false;
        let Action::Move { path, .. } = action_from_contract(&c, &through).unwrap() else { panic!() };
        assert!(!path.contains(&(0, 8)));
        assert!(path_check(&c, 50, &[(0, 10), (0, 9), (0, 8)]).is_none());
        assert_eq!(path_check(&c, 50, &[(0, 10), (1, 10), (1, 9)]), Some(2));
        assert!(path_check(&c, 50, &[(0, 10), (1, 10), (1, 9), (1, 8), (1, 7), (2, 7), (3, 7), (4, 7)]).is_none(), "past the APC's 6 moves");
    }
}

#[cfg(test)]
mod turn_file_tests {
    #[test]
    fn a_practice_state_writes_a_turn_file_without_a_template() {
        let s = crate::practice::campaign_start();
        let t = super::to_turn_json(&s, &serde_json::json!({}));
        let back = super::state_from(&t);
        assert_eq!(back.units.len(), s.units.len());
        assert_eq!(back.terrain, s.terrain);
    }

    #[test]
    fn a_player_without_a_team_is_its_own_team() {
        use serde_json::json;
        let team = |t: serde_json::Value| super::team_of(&json!({"players_id": 42, "players_team": t}));
        for none in [json!(""), json!("  "), json!(null), json!("None"), json!("none"), json!("0")] {
            assert_eq!(team(none.clone()), "42", "{none}");
        }
        assert_eq!(super::team_of(&json!({"players_id": 42})), "42");
        assert_eq!(team(json!("A")), "A");
        assert_eq!(team(json!("3899992")), "3899992");
    }
}
