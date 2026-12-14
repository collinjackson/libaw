//! A player with several HQs is out as soon as any one of them is captured (a player's
//! description of AWBW's rule, docs/awbw-rule-findings.md B27). It is not like Labs on a map with
//! no HQs, where only the last Lab counts (A4; `losing_the_last_lab_on_a_map_without_hqs_eliminates`
//! in parity_turns.rs).
use libaw::actions::{Action, Then};
use libaw::data::{tables, BuildingKind};
use libaw::state::{Building, Hp, Player, State, Unit};
use libaw::sim;
use std::collections::BTreeMap;

fn terrain(name: &str) -> u16 {
    tables().terrains().find(|t| t.name == name).unwrap_or_else(|| panic!("{name}")).id
}

fn unit(id: u32, owner: u32, kind: &str, x: u16, y: u16) -> Unit {
    let info = tables().unit(kind);
    Unit { id, owner, kind: kind.into(), x, y, hp: Hp::exact(100), fuel: info.fuel as i32, ammo: info.ammo as i32,
        moved: false, stunned: false, carried_by: None, cargo: vec![], dived: false }
}

/// 6x1: [OS HQ][OS HQ][OS Lab][OS City][Plain][BM HQ]. Blue Moon to move, with an Infantry on the
/// second Orange Star HQ, on the Lab and on the City; Orange Star has a Tank on the Plain.
/// `third`: a Green Earth player with a unit, so the game goes on after Orange Star is out.
fn board(third: bool) -> State {
    let p = |id: u32| Player { id, team: id.to_string(), co: "Andy".into(), funds: 0, eliminated: false, order: id, power: "N".into(),
        meter: 0, cop_cost: 270000, scop_cost: 540000, power_attack: 0 };
    let row = [terrain("Orange Star HQ"), terrain("Orange Star HQ"), terrain("Orange Star Lab"), terrain("Orange Star City"), terrain("Plain"), terrain("Blue Moon HQ")];
    let mut buildings = BTreeMap::new();
    for (i, &t) in row.iter().enumerate() {
        if i != 4 {
            buildings.insert((i as u16, 0), Building { terrain: t, owner: Some(if i == 5 { 2 } else { 1 }), capture: 20 });
        }
    }
    let mut players = vec![p(1), p(2)];
    if third { players.push(p(3)); }
    let mut s = State {
        width: 6, height: 1, terrain: row.to_vec(), buildings, units: BTreeMap::new(),
        players, current: 2, day: 5, funds_per_property: 1000, weather: 'C',
        weather_setting: Default::default(), weather_seed: 0, move_override: BTreeMap::new(), powers: false, seams: false,
        dives: false, deletes: false, fog: false, partial: false, banned: vec![], lab_units: vec![], haunted: vec![], unit_limit: None,
        capture_limit: None, quotas: vec![], campaign: None,
    };
    s.units.insert(10, unit(10, 1, "Tank", 4, 0));
    for (id, x) in [(20, 1), (21, 2), (22, 3)] {
        s.units.insert(id, unit(id, 2, "Infantry", x, 0));
    }
    if third { s.units.insert(30, unit(30, 3, "Infantry", 5, 0)); s.units.remove(&22); }
    s
}

fn capture(s: &mut State, id: u32) {
    let at = (s.units[&id].x, s.units[&id].y);
    sim::step(s, &Action::Move { unit: id, path: vec![at], then: Then::Capture }, &mut |l, _| l).unwrap();
}

fn kind(s: &State, at: (u16, u16)) -> Option<BuildingKind> {
    tables().tile(s.buildings[&at].terrain).building
}

#[test]
fn capturing_one_of_two_hqs_eliminates_the_player() {
    let mut s = board(false);
    // Half way: nobody is out while the capture is under way.
    capture(&mut s, 20);
    assert_eq!(s.buildings[&(1, 0)].capture, 10);
    assert!(!s.player(1).unwrap().eliminated && sim::winner(&s).is_none());
    s.units.get_mut(&20).unwrap().moved = false;
    capture(&mut s, 20);
    // Out, though the first HQ was never touched.
    assert!(s.player(1).unwrap().eliminated);
    assert_eq!(sim::winner(&s).as_deref(), Some("2"));
    assert!(s.units.values().all(|u| u.owner != 1), "the loser's units are gone");
    // The captured HQ is the captor's City, as any captured HQ.
    assert_eq!((kind(&s, (1, 0)), s.buildings[&(1, 0)].owner), (Some(BuildingKind::City), Some(2)));
    // The engine's assumption for the rest (no recording shows it): the loser's other properties
    // pass to the captor as they are, the untouched HQ still an HQ.
    assert_eq!((kind(&s, (0, 0)), s.buildings[&(0, 0)].owner), (Some(BuildingKind::HQ), Some(2)));
    assert!(s.buildings.values().all(|b| b.owner == Some(2)));
}

#[test]
fn a_lab_or_city_lost_while_holding_an_hq_eliminates_nobody() {
    let mut s = board(false);
    for id in [21, 22] {
        capture(&mut s, id);
        s.units.get_mut(&id).unwrap().moved = false;
        capture(&mut s, id);
    }
    // Orange Star's only Lab and a City are Blue Moon's now; with HQs held, the Lab rule (A4) is not in play.
    assert_eq!((s.buildings[&(2, 0)].owner, s.buildings[&(3, 0)].owner), (Some(2), Some(2)));
    assert!(!s.player(1).unwrap().eliminated && sim::winner(&s).is_none());
    assert!(s.units.contains_key(&10));
}

#[test]
fn the_game_goes_on_for_the_others_after_an_hq_capture() {
    let mut s = board(true);
    capture(&mut s, 20);
    s.units.get_mut(&20).unwrap().moved = false;
    capture(&mut s, 20);
    assert!(s.player(1).unwrap().eliminated && !s.player(3).unwrap().eliminated);
    assert!(sim::winner(&s).is_none(), "Blue Moon and Green Earth play on");
    // Orange Star's turn is skipped from here on.
    sim::end_turn(&mut s).unwrap();
    assert_eq!(s.current, 3);
    sim::end_turn(&mut s).unwrap();
    assert_eq!(s.current, 2);
}
