//! A ship a map predeploys on land (AWBW's map editor allows it: map 191077 puts a Cruiser on each
//! HQ). What AWBW game 1778559 shows over 16 days: the Cruiser never moves, its HQ never repairs
//! or resupplies it (10 HP stayed 7, then 4, across many of its owner's turns), and it burns 1 fuel
//! a day like any ship. Its HQ can't be captured while it stands there.
use libaw::actions::{reachable, unit_actions, Action, Then};
use libaw::{sim, Building, Hp, Player, State, Unit};
use std::collections::BTreeMap;

const PLAIN: u16 = 1;
const OS_HQ: u16 = 42;
const BM_HQ: u16 = 47;

fn unit(id: u32, owner: u32, kind: &str, x: u16, y: u16, hp: u8) -> Unit {
    let info = libaw::data::tables().unit(kind);
    Unit { id, owner, kind: kind.into(), x, y, hp: Hp::exact(hp), fuel: info.fuel as i32, ammo: info.ammo as i32,
        moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false }
}

/// 4x1: [OS HQ with a 7 HP OS Cruiser][Plain][Plain][BM HQ]; Orange Star to move.
fn board() -> State {
    let p = |id| Player { id, team: id.to_string(), co: "Andy".into(), funds: 0, eliminated: false, order: id, power: "N".into(),
        meter: 0, cop_cost: 270000, scop_cost: 540000, power_attack: 0 };
    let mut buildings = BTreeMap::new();
    buildings.insert((0, 0), Building { terrain: OS_HQ, owner: Some(1), capture: 20 });
    buildings.insert((3, 0), Building { terrain: BM_HQ, owner: Some(2), capture: 20 });
    let mut s = State {
        width: 4, height: 1, terrain: vec![OS_HQ, PLAIN, PLAIN, BM_HQ], buildings, units: BTreeMap::new(), players: vec![p(1), p(2)],
        current: 1, day: 2, funds_per_property: 1000, weather: 'C', weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(), powers: false,
        seams: false, dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None, capture_limit: None, quotas: vec![], campaign: None,
    };
    s.units.insert(1, unit(1, 1, "Cruiser", 0, 0, 70));
    s
}

#[test]
fn a_cruiser_on_an_hq_cant_move() {
    let s = board();
    let u = &s.units[&1];
    assert_eq!(reachable(&s, u).keys().copied().collect::<Vec<_>>(), vec![(0, 0)]);
    for a in unit_actions(&s, 1) {
        if let Action::Move { path, .. } = &a {
            assert_eq!(path, &vec![(0, 0)], "{a:?}");
        }
    }
}

#[test]
fn an_hq_neither_repairs_nor_resupplies_a_ship_and_the_ship_burns_a_fuel_a_day() {
    let mut s = board();
    s.units.get_mut(&1).unwrap().ammo = 5;
    let fuel = s.units[&1].fuel;
    sim::end_turn(&mut s).unwrap(); // Blue Moon's turn
    sim::end_turn(&mut s).unwrap(); // Orange Star's again: day 3
    let u = &s.units[&1];
    assert_eq!(u.hp, Hp::exact(70));
    assert_eq!(u.ammo, 5);
    assert_eq!(u.fuel, fuel - 1);
}

#[test]
fn an_hq_under_a_ship_cant_be_captured() {
    let mut s = board();
    s.units.insert(2, unit(2, 2, "Infantry", 1, 0, 100));
    s.current = 2;
    assert!(!unit_actions(&s, 2).iter().any(|a| matches!(a, Action::Move { path, then: Then::Capture, .. } if path.last() == Some(&(0, 0)))));
}
