//! `awbw-replay --map-check MAP.json`: what a site needs to know before playing bots on an AWBW map
//! (AWBW's map file: `"Terrain Map"[x][y]` terrain ids, `"Predeployed Units"`), as one JSON object:
//!
//!   {"ok": true, "name", "width", "height", "armies": [{"code", "country", "hq", "labs", "properties",
//!    "units"}], "ghost_units": N, "errors": []}
//!
//! `armies` are the playing countries in turn order (those owning a property; `awbw::map_countries`),
//! each with its HQs, Labs, income properties (HQ, City, Base, Airport, Port) and predeployed units.
//! `errors` lists what the engine can't play: an unknown terrain id or unit id, a ragged map, a unit
//! off the map. `ok` is `errors` being empty. Policy (how many armies, how big) is the caller's.

use libaw::awbw::{ghost_units, items, map_countries, num, COUNTRIES};
use libaw::data::{tables, BuildingKind};
use serde_json::{json, Value};

const UNITS: &str = include_str!("../../../data/units.json");

pub fn check(map: &Value) -> Value {
    let mut errors: Vec<String> = vec![];
    let cols = items(&map["Terrain Map"]);
    let width = cols.len();
    let height = cols.first().map(|c| items(c).len()).unwrap_or(0);
    if width == 0 || height == 0 {
        errors.push("the map has no terrain".into());
    }
    let mut unknown = std::collections::BTreeSet::new();
    // Turn order is AWBW's country order (COUNTRIES), not the order they appear on the map.
    let mut playing = map_countries(map);
    playing.sort_by_key(|code| COUNTRIES.iter().position(|(c, _)| c == code));
    // (hq, properties, units, labs) per playing country code
    let mut counts: Vec<(usize, usize, usize, usize)> = vec![(0, 0, 0, 0); playing.len()];
    for (x, col) in cols.iter().enumerate() {
        let col = items(col);
        if col.len() != height {
            errors.push(format!("column {x} has {} tiles, not {height}", col.len()));
        }
        for t in col {
            let id = num(t);
            let Some(info) = u16::try_from(id).ok().and_then(|i| tables().try_tile(i)) else {
                unknown.insert(id);
                continue;
            };
            let Some(kind) = info.building else { continue };
            let Some(i) = playing.iter().position(|code| {
                COUNTRIES.iter().any(|(c, name)| c == code && info.name.starts_with(name))
            }) else { continue };
            if kind == BuildingKind::HQ {
                counts[i].0 += 1;
            }
            if kind == BuildingKind::Lab {
                counts[i].3 += 1;
            }
            if matches!(kind, BuildingKind::HQ | BuildingKind::City | BuildingKind::Base | BuildingKind::Airport | BuildingKind::Port) {
                counts[i].1 += 1;
            }
        }
    }
    if !unknown.is_empty() {
        errors.push(format!("terrain the engine doesn't know: {}", unknown.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ")));
    }
    let units: Value = serde_json::from_str(UNITS).expect("data/units.json");
    let unit_ids: Vec<i64> = units.as_object().map(|o| o.values().map(|u| num(&u["id"])).collect()).unwrap_or_default();
    let ghosts = ghost_units(map).len();
    for u in items(&map["Predeployed Units"]) {
        let (x, y) = (num(&u["Unit X"]), num(&u["Unit Y"]));
        if x < 0 || y < 0 || x as usize >= width || y as usize >= height {
            errors.push(format!("a unit off the map at {x},{y}"));
        }
        if !unit_ids.contains(&num(&u["Unit ID"])) {
            errors.push(format!("a unit the engine doesn't know (id {}) at {x},{y}", num(&u["Unit ID"])));
        }
        if let Some(i) = u["Country Code"].as_str().and_then(|c| playing.iter().position(|p| *p == c)) {
            counts[i].2 += 1;
        }
    }
    let armies: Vec<Value> = playing.iter().zip(&counts).map(|(code, (hq, props, n, labs))| {
        let country = COUNTRIES.iter().find(|(c, _)| c == code).map(|(_, n)| *n).unwrap_or("");
        json!({"code": code, "country": country, "hq": hq, "properties": props, "units": n, "labs": labs})
    }).collect();
    json!({"ok": errors.is_empty(), "name": map["Name"].as_str(), "width": width, "height": height,
           "armies": armies, "ghost_units": ghosts, "errors": errors})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_armies_and_flags_unknown_tiles() {
        // 3 columns x 2 rows: a Blue Moon HQ (47), an Orange Star City (38) and HQ (42), plains (1).
        // Orange Star moves first though Blue Moon's HQ comes first on the map.
        let m = json!({"Name": "t", "Terrain Map": [[47, 1], [38, 1], [42, 1]],
                       "Predeployed Units": [{"Unit ID": 1, "Unit X": 0, "Unit Y": 1, "Country Code": "bm"}]});
        let v = check(&m);
        assert_eq!(v["ok"], true, "{v}");
        assert_eq!(v["width"], 3);
        assert_eq!(v["height"], 2);
        let a = v["armies"].as_array().unwrap();
        assert_eq!(a.len(), 2);
        assert_eq!((a[0]["code"].as_str(), a[0]["hq"].as_i64(), a[0]["properties"].as_i64()), (Some("os"), Some(1), Some(2)));
        assert_eq!((a[1]["code"].as_str(), a[1]["units"].as_i64()), (Some("bm"), Some(1)));
        let bad = check(&json!({"Terrain Map": [[42, 9999], [47, 1]], "Predeployed Units": []}));
        assert_eq!(bad["ok"], false);
        assert!(bad["errors"][0].as_str().unwrap().contains("9999"));
    }
}
