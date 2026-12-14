//! Sensei's powers, as AWBW's CO page states them and its records show: Copter Command ("Y")
//! puts 9 HP unwaited Infantry, Airborne Assault ("S") 9 HP unwaited Mechs, on every owned,
//! empty city. Not on HQs, bases or other properties, not on a city a unit stands on, not on
//! anyone else's city. The units go down row by row (ascending ids in that order, as the
//! records number them) and stop at the game's unit limit. Checked against 2,852 recorded
//! Sensei powers in high-funds games (`power.spawn` in awbw-replay).
use libaw::actions::{unit_actions, Action};
use libaw::data::tables;
use libaw::{sim, Building, Hp, Player, State, Unit};
use std::collections::BTreeMap;

fn terrain(name: &str) -> u16 {
    tables().terrains().find(|t| t.name == name).unwrap_or_else(|| panic!("{name}")).id
}

fn unit(id: u32, owner: u32, kind: &str, x: u16, y: u16) -> Unit {
    let info = tables().unit(kind);
    Unit { id, owner, kind: kind.into(), x, y, hp: Hp::exact(100), fuel: info.fuel as i32, ammo: info.ammo as i32,
        moved: true, stunned: false, carried_by: None, cargo: vec![], dived: false }
}

/// 7x2. Row 0: OS City, OS City (an OS Tank on it), BM City, OS HQ, OS Base, OS Airport, OS City.
/// Row 1: OS City, then plains, BM HQ at the end. Orange Star (Sensei, meter full) to move.
fn board() -> State {
    let p = |id, co: &str| Player { id, team: id.to_string(), co: co.into(), funds: 0, eliminated: false, order: id, power: "N".into(),
        meter: 540000, cop_cost: 180000, scop_cost: 540000, power_attack: 0 };
    let plain = terrain("Plain");
    let (os_city, bm_city) = (terrain("Orange Star City"), terrain("Blue Moon City"));
    let row0 = [os_city, os_city, bm_city, terrain("Orange Star HQ"), terrain("Orange Star Base"), terrain("Orange Star Airport"), os_city];
    let row1 = [os_city, plain, plain, plain, plain, plain, terrain("Blue Moon HQ")];
    let mut buildings = BTreeMap::new();
    for (i, &t) in row0.iter().chain(row1.iter()).enumerate() {
        if t != plain {
            let owner = if t == bm_city || i == 13 { 2 } else { 1 };
            buildings.insert(((i % 7) as u16, (i / 7) as u16), Building { terrain: t, owner: Some(owner), capture: 20 });
        }
    }
    let mut s = State {
        width: 7, height: 2, terrain: row0.iter().chain(row1.iter()).copied().collect(), buildings, units: BTreeMap::new(),
        players: vec![p(1, "Sensei"), p(2, "Andy")], current: 1, day: 5, funds_per_property: 1000, weather: 'C',
        weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(), powers: true, seams: false,
        dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None,
        capture_limit: None, quotas: vec![], campaign: None,
    };
    s.units.insert(10, unit(10, 1, "Tank", 1, 0));
    s.units.insert(20, unit(20, 2, "Infantry", 5, 1));
    s
}

fn spawned(before: &State, after: &State) -> Vec<Unit> {
    let mut v: Vec<Unit> = after.units.values().filter(|u| !before.units.contains_key(&u.id)).cloned().collect();
    v.sort_by_key(|u| u.id);
    v
}

fn check(power: &str, kind: &str) {
    let s0 = board();
    let mut s = s0.clone();
    sim::step(&mut s, &Action::Power { kind: libaw::data::AsPower::as_power(power) }, &mut |l, _| l).unwrap();
    let new = spawned(&s0, &s);
    // Owned, empty cities only, in row order with ascending ids: (0,0), (6,0), (0,1).
    let sites: Vec<(u16, u16)> = new.iter().map(|u| (u.x, u.y)).collect();
    assert_eq!(sites, vec![(0, 0), (6, 0), (0, 1)], "{power}");
    for u in &new {
        let info = tables().unit(kind);
        assert_eq!(u.kind, kind, "{power}");
        assert_eq!(u.owner, 1);
        assert_eq!(u.hp, Hp::exact(90), "{power}: 9 HP");
        assert_eq!((u.fuel, u.ammo), (info.fuel as i32, info.ammo as i32), "{power}: full fuel and ammo");
        assert!(!u.moved, "{power}: unwaited");
        assert!(unit_actions(&s, u.id).iter().any(|a| matches!(a, Action::Move { .. })), "{power}: can act this turn");
    }
    // The Tank's city stays as it was.
    assert_eq!(s.units.values().filter(|u| (u.x, u.y) == (1, 0)).count(), 1);
}

#[test]
fn copter_command_puts_9hp_infantry_on_every_owned_empty_city() {
    check("Y", "Infantry");
}

#[test]
fn airborne_assault_puts_9hp_mechs_on_every_owned_empty_city() {
    check("S", "Mech");
}

#[test]
fn the_spawn_stops_at_the_unit_limit_row_by_row() {
    let s0 = board();
    let mut s = s0.clone();
    s.unit_limit = Some(3); // the Tank and two more
    sim::step(&mut s, &Action::Power { kind: libaw::data::AsPower::as_power("Y") }, &mut |l, _| l).unwrap();
    let sites: Vec<(u16, u16)> = spawned(&s0, &s).iter().map(|u| (u.x, u.y)).collect();
    assert_eq!(sites, vec![(0, 0), (6, 0)]);
}
