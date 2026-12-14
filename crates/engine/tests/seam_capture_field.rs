//! A pipe seam keeps its HP (99 when whole) in its building's capture field, and its rubble keeps
//! the seam's last HP there until a unit stops on it, when it shows 20 like any building. What the
//! records show: an Infantry unloaded onto rubble at 49 resets it to 20 (game-1648103 day 8), and
//! a unit lost on a whole seam leaves its 99 (game-1609592 day 7: a predeployed Black Boat sunk
//! there). Together: 112 -> 11 capture-field misses over 5,506 recorded games.
use libaw::actions::{Action, Then};
use libaw::data::tables;
use libaw::{sim, Building, Hp, Player, State, Unit};
use std::collections::BTreeMap;

const PLAIN: u16 = 1;
const SEAM: u16 = 113;
const RUBBLE: u16 = 115;

fn unit(id: u32, kind: &str, x: u16) -> Unit {
    let info = tables().unit(kind);
    Unit { id, owner: 1, kind: kind.into(), x, y: 0, hp: Hp::exact(100), fuel: info.fuel as i32, ammo: info.ammo as i32,
        moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false }
}

/// 3x1: [Plain][HPipe Rubble, field 49][Pipe Seam, 99 HP]. Orange Star to move.
fn board() -> State {
    let p = |id| Player { id, team: id.to_string(), co: "Andy".into(), funds: 0, eliminated: false, order: id, power: "N".into(),
        meter: 0, cop_cost: 270000, scop_cost: 540000, power_attack: 0 };
    let mut buildings = BTreeMap::new();
    buildings.insert((1, 0), Building { terrain: RUBBLE, owner: None, capture: 49 });
    buildings.insert((2, 0), Building { terrain: SEAM, owner: None, capture: 99 });
    State {
        width: 3, height: 1, terrain: vec![PLAIN, RUBBLE, SEAM], buildings, units: BTreeMap::new(), players: vec![p(1), p(2)],
        current: 1, day: 2, funds_per_property: 1000, weather: 'C', weather_setting: Default::default(), weather_seed: 0,
        move_override: BTreeMap::new(), powers: false, seams: true, dives: false, deletes: false, fog: false, partial: false,
        banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None, capture_limit: None, quotas: vec![], campaign: None,
    }
}

#[test]
fn a_unit_unloaded_onto_rubble_resets_its_field_to_20() {
    let mut s = board();
    let mut apc = unit(1, "APC", 0);
    apc.cargo = vec![2];
    let mut inf = unit(2, "Infantry", 0);
    inf.carried_by = Some(1);
    s.units.insert(1, apc);
    s.units.insert(2, inf);
    let drop = Action::Move { unit: 1, path: vec![(0, 0)], then: Then::Unload { cargo: 2, to: (1, 0) } };
    sim::step(&mut s, &drop, &mut |l, _| l).unwrap();
    assert_eq!((s.units[&2].x, s.units[&2].y), (1, 0));
    assert_eq!(s.buildings[&(1, 0)].capture, 20);
}

#[test]
fn a_unit_lost_on_a_whole_seam_leaves_its_hp() {
    let mut s = board();
    s.units.insert(1, unit(1, "Black Boat", 2));
    sim::remove_unit(&mut s, 1);
    assert_eq!(s.buildings[&(2, 0)].capture, 99);
}

/// Seam attacks spend ammo past 0. A Mech below 0 has only its machine gun, which barely
/// scratches a seam (game-1737866 day 13: a 5 HP Mech at -1 ammo did nothing to a seam at 89).
#[test]
fn a_mech_out_of_ammo_hits_a_seam_with_its_machine_gun() {
    let s = board();
    let mut m = unit(1, "Mech", 1);
    m.hp = Hp::exact(50);
    m.ammo = 3;
    assert_eq!(sim::seam_damage(&s, &m), Some(7), "bazooka: 15 x 5/10");
    m.ammo = -1;
    assert_eq!(sim::seam_damage(&s, &m), Some(0), "machine gun");
}
