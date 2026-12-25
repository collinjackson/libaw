//! Haunted production tiles (`State::haunted`): a map's ghost unit (a predeployed unit of a
//! country nobody plays) is gone when the game starts, and the Base, Airport or Port it stood on
//! builds nothing for the rest of the game, whoever owns it. Repairs, resupply, capture and
//! income there are as on any property. The rule is a player's description (docs/awbw-rule-findings.md).
use libaw::actions::{build_menu, builds, is_legal, legal_actions, Action, Then};
use libaw::awbw::{fingerprint, ghost_units, haunted_from_map, state_from, to_turn_json};
use libaw::data::{tables, BuildingKind, UnitType};
use libaw::state::{Hp, State, Unit};
use serde_json::json;

fn terrain(name: &str) -> u16 {
    tables().terrains().find(|t| t.name == name).unwrap_or_else(|| panic!("{name}")).id
}

/// A recorded position with funds to spend and one of the mover's Bases emptied.
fn position() -> (State, (u16, u16)) {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/eval-harness/test-states");
    let mut paths: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.path()).collect();
    paths.sort();
    let turn: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&paths[0]).unwrap()).unwrap();
    let mut s = state_from(&turn);
    let me = s.current;
    s.player_mut(me).unwrap().funds = 100_000;
    let base = *s.buildings.iter()
        .find(|(_, b)| b.owner == Some(me) && tables().tile(b.terrain).building == Some(BuildingKind::Base))
        .expect("a Base").0;
    s.units.retain(|_, u| (u.x, u.y) != base);
    (s, base)
}

fn unit(id: u32, owner: u32, kind: &str, at: (u16, u16), hp: u8) -> Unit {
    let k = UnitType::from(kind);
    Unit { id, owner, kind: k, x: at.0, y: at.1, hp: Hp::exact(hp), fuel: 1, ammo: 0, moved: false,
           stunned: false, carried_by: None, cargo: vec![], dived: false }
}

#[test]
fn nothing_is_built_on_a_haunted_tile() {
    let (mut s, base) = position();
    let inf = UnitType::from("Infantry");
    let build = Action::Build { at: base, kind: inf };
    assert!(s.haunted.is_empty(), "a recorded position has none");
    assert!(is_legal(&s, &build));
    let others = builds(&s).into_iter().filter(|(p, _)| *p != base).count();

    s.haunted = vec![base];
    assert!(!is_legal(&s, &build));
    assert!(!builds(&s).iter().any(|(p, _)| *p == base), "no unit of any kind");
    assert!(!legal_actions(&s).iter().any(|a| matches!(a, Action::Build { at, .. } if *at == base)));
    assert!(build_menu(&s, base).is_empty());
    assert_eq!(builds(&s).into_iter().filter(|(p, _)| *p != base).count(), others, "other buildings as before");
    // The simulator refuses it too (unlike a ban, this is not a setting the records leave out).
    let funds = s.player(s.current).unwrap().funds;
    let err = libaw::sim::step(&mut s.clone(), &build, &mut |l, h| (l + h) / 2).unwrap_err();
    assert!(err.contains("haunted"), "{err}");
    assert_eq!(s.player(s.current).unwrap().funds, funds);
}

#[test]
fn a_haunted_tile_stays_haunted_under_a_new_owner() {
    let (mut s, base) = position();
    s.haunted = vec![base];
    let me = s.current;
    let other = s.players.iter().map(|p| p.id).find(|&p| !s.allied(p, me)).unwrap();
    s.buildings.get_mut(&base).unwrap().owner = Some(other);
    s.current = other;
    s.player_mut(other).unwrap().funds = 100_000;
    assert!(!builds(&s).iter().any(|(p, _)| *p == base));
    s.haunted.clear();
    assert!(builds(&s).iter().any(|(p, _)| *p == base), "the same Base, not haunted, builds for its new owner");
}

/// Everything but building is the same with and without the haunting: a damaged, low-fuel unit
/// waiting on the Base is repaired and resupplied and its owner is paid for the Base at the turn
/// start, and an enemy soldier captures it.
#[test]
fn repair_resupply_income_and_capture_are_unchanged() {
    let (mut plain, base) = position();
    let me = plain.current;
    let other = plain.players.iter().map(|p| p.id).find(|&p| !plain.allied(p, me)).unwrap();
    let id = plain.units.keys().max().unwrap() + 1;
    plain.units.insert(id, unit(id, me, "Tank", base, 45));
    let mut haunted = plain.clone();
    haunted.haunted = vec![base];
    for s in [&mut plain, &mut haunted] {
        let before = s.player(me).unwrap().funds;
        loop {
            libaw::sim::end_turn(s).unwrap();
            if s.current == me { break; }
        }
        let tank = &s.units[&id];
        assert_eq!((tank.hp.lo, tank.fuel, tank.ammo), (65, tables().unit(tank.kind).fuel as i32, tables().unit(tank.kind).ammo as i32));
        assert!(s.player(me).unwrap().funds > before, "income, less the repair");
    }
    assert_eq!(fingerprint(&plain), fingerprint(&haunted));

    // Capture: the other player's Infantry stands on the Base and captures it twice.
    for s in [&mut plain, &mut haunted] {
        s.units.remove(&id);
        s.units.insert(id, unit(id, other, "Infantry", base, 100));
        s.units.get_mut(&id).unwrap().fuel = 99;
        for round in 0..2 {
            while s.current != other { libaw::sim::end_turn(s).unwrap(); }
            let cap = Action::Move { unit: id, path: vec![base], then: Then::Capture };
            assert!(is_legal(s, &cap));
            libaw::sim::step(s, &cap, &mut |l, h| (l + h) / 2).unwrap();
            if round == 0 { libaw::sim::end_turn(s).unwrap(); }
        }
        assert_eq!(s.buildings[&base].owner, Some(other));
    }
    assert_eq!(fingerprint(&plain), fingerprint(&haunted));
    assert!(haunted.is_haunted(base), "still haunted after the capture");
}

#[test]
fn haunted_tiles_travel_in_turn_files_and_state_json() {
    let (mut s, base) = position();
    // None: no key at all, so files and observations of every other game are unchanged.
    let plain = to_turn_json(&s, &json!({}));
    assert!(plain["gameState"].get("haunted").is_none());
    assert!(state_from(&plain).haunted.is_empty());
    assert!(String::from_utf8(libaw::obs::observation_bytes(&s, s.current, &Default::default())).unwrap().find("haunted").is_none());

    s.haunted = vec![(9, 9), base, base];
    let mut want = vec![(9, 9), base];
    want.sort();
    let turn = to_turn_json(&s, &json!({}));
    assert_eq!(state_from(&turn).haunted, want, "sorted, no repeats");
    // A player's view keeps them (the map is public), and so does the observation a bot is sent.
    let view = libaw::fog::player_view(&s, s.current);
    assert_eq!(view.haunted, s.haunted);
    let obs = libaw::obs::observation(&s, s.current, &Default::default());
    assert_eq!(state_from(&obs["state"]).haunted, want);

    // State JSON: the field round-trips, and a state saved before the field existed reads as none.
    let mut v = serde_json::to_value(&s).unwrap();
    assert_eq!(serde_json::from_value::<State>(v.clone()).unwrap().haunted, s.haunted);
    v.as_object_mut().unwrap().remove("haunted");
    assert!(serde_json::from_value::<State>(v).unwrap().haunted.is_empty());
}

/// A map file as AWBW serves it. Orange Star and Blue Moon own properties, so they play; Green
/// Earth and Jade Sun own none, so their units are ghosts.
#[test]
fn ghost_units_haunt_the_production_tiles_they_stand_on() {
    let t = terrain;
    let (plain, sea) = (t("Plain"), t("Sea"));
    // "Terrain Map"[x][y]: five columns of three tiles.
    let map = json!({
        "Name": "test", "Size X": 5, "Size Y": 3,
        "Terrain Map": [
            [t("Orange Star HQ"), t("Orange Star Base"), plain],
            [t("Neutral Base"), t("Neutral Airport"), t("Neutral Port")],
            [t("Neutral City"), plain, sea],
            [t("Orange Star Base"), t("Neutral Base"), t("Neutral Lab")],
            [t("Blue Moon HQ"), t("Blue Moon Base"), plain],
        ],
        "Predeployed Units": [
            {"Unit ID": 1, "Unit X": 0, "Unit Y": 1, "Unit HP": 10, "Country Code": "os"},  // a player's own
            {"Unit ID": 1, "Unit X": 1, "Unit Y": 0, "Unit HP": 10, "Country Code": "ge"},  // neutral Base
            {"Unit ID": 1, "Unit X": 1, "Unit Y": 1, "Unit HP": 10, "Country Code": "ge"},  // neutral Airport
            {"Unit ID": 1, "Unit X": 1, "Unit Y": 2, "Unit HP": 10, "Country Code": "js"},  // neutral Port
            {"Unit ID": 1, "Unit X": 2, "Unit Y": 0, "Unit HP": 10, "Country Code": "ge"},  // a City: no mark
            {"Unit ID": 1, "Unit X": 2, "Unit Y": 1, "Unit HP": 10, "Country Code": "ge"},  // a Plain: no mark
            {"Unit ID": 1, "Unit X": 3, "Unit Y": 0, "Unit HP": 10, "Country Code": "ge"},  // a player's Base
            {"Unit ID": 1, "Unit X": 3, "Unit Y": 2, "Unit HP": 10, "Country Code": "ge"},  // a Lab: no mark
            {"Unit ID": 1, "Unit X": 4, "Unit Y": 1, "Unit HP": 10, "Country Code": "bm"},  // a player's own
        ],
    });
    assert_eq!(libaw::awbw::map_countries(&map), vec!["os", "bm"]);
    assert_eq!(ghost_units(&map).len(), 7);
    assert!(ghost_units(&map).iter().all(|(_, _, c)| c == "ge" || c == "js"));
    assert_eq!(haunted_from_map(&map), vec![(1, 0), (1, 1), (1, 2), (3, 0)]);
    // A map with no ghost units (nearly every map) has none.
    let mut none = map.clone();
    none["Predeployed Units"].as_array_mut().unwrap().retain(|u| matches!(u["Country Code"].as_str(), Some("os" | "bm")));
    assert!(ghost_units(&none).is_empty() && haunted_from_map(&none).is_empty());
}

/// The unit limit travels in turn files as libaw's own key, like the haunted tiles (16 FFA Storm
/// Atoll test games play with AWBW's 100-unit limit); without one, files are as they were.
#[test]
fn the_unit_limit_travels_in_turn_files() {
    let (mut s, base) = position();
    let plain = to_turn_json(&s, &json!({}));
    assert!(plain["gameState"].get("unit_limit").is_none());
    assert_eq!(state_from(&plain).unit_limit, None);
    let me = s.current;
    let have = s.units.values().filter(|u| u.owner == me).count() as u32;
    s.unit_limit = Some(have);
    let back = state_from(&to_turn_json(&s, &json!({})));
    assert_eq!(back.unit_limit, Some(have));
    // At the limit the mover's Base builds nothing.
    assert!(!legal_actions(&back).iter().any(|a| matches!(a, Action::Build { at, .. } if *at == base)));
    s.unit_limit = Some(have + 1);
    assert!(legal_actions(&state_from(&to_turn_json(&s, &json!({})))).iter().any(|a| matches!(a, Action::Build { at, .. } if *at == base)));
}

/// Published referee records commit to `view::state_hash`, so `haunted`, added after them, is left
/// out of the hash while it's empty: the hash of a state without haunted tiles is the one libaw gave
/// before the field existed (its JSON without the key). A haunted tile changes it.
#[test]
fn an_empty_haunted_list_leaves_the_state_hash_as_before() {
    let (mut s, base) = position();
    let fnv = |bytes: &[u8]| {
        let mut h: u64 = 0xcbf29ce484222325;
        for &b in bytes {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        format!("{h:016x}")
    };
    let json = String::from_utf8(serde_json::to_vec(&s).unwrap()).unwrap();
    assert!(json.ends_with(",\"haunted\":[]}"), "haunted is last in State");
    let before = format!("{}}}", &json[..json.len() - ",\"haunted\":[]}".len()]);
    assert_eq!(libaw::view::state_hash(&s), fnv(before.as_bytes()));
    s.haunted.push(base);
    assert_ne!(libaw::view::state_hash(&s), fnv(before.as_bytes()));
    assert_eq!(libaw::view::state_hash(&s), fnv(&serde_json::to_vec(&s).unwrap()));
}
