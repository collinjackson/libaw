//! Lab units (`State::lab_units`, AWBW's per-game "Lab" setting): a player builds them only
//! while owning a Lab. Off by default, as in league games; a recorded build applies either way.
use libaw::actions::{build_menu, is_legal, Action};
use libaw::data::UnitType;
use libaw::state::Building;

#[test]
fn lab_units_need_a_lab_of_ones_own() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/eval-harness/test-states");
    // A test state with one of the mover's Bases emptied (state_from leaves no Labs owned on
    // these maps).
    let mut paths: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.path()).collect();
    paths.sort();
    let turn: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&paths[0]).unwrap()).unwrap();
    let mut s = libaw::awbw::state_from(&turn);
    let me = s.current;
    s.players.iter_mut().find(|p| p.id == me).unwrap().funds = 100_000;
    let base = *s.buildings.iter()
        .find(|(_, b)| b.owner == Some(me) && libaw::data::tables().tile(b.terrain).building == Some(libaw::data::BuildingKind::Base))
        .expect("a Base").0;
    s.units.retain(|_, u| (u.x, u.y) != base);
    let (mega, pipe) = (UnitType::from("Mega Tank"), UnitType::from("Piperunner"));
    let build = |k| Action::Build { at: base, kind: k };
    // Setting off (the default): every unit as before.
    assert!(s.lab_units.is_empty());
    assert!(is_legal(&s, &build(mega)) && is_legal(&s, &build(pipe)));

    s.lab_units = vec![mega, pipe];
    assert!(!is_legal(&s, &build(mega)) && !is_legal(&s, &build(pipe)));
    assert!(is_legal(&s, &build(UnitType::from("Tank"))), "other units unaffected");
    assert!(!build_menu(&s, base).iter().any(|(k, _)| *k == mega || *k == pipe));

    // A Lab owned by someone else doesn't help.
    let spot = (0..s.width).flat_map(|x| (0..s.height).map(move |y| (x, y)))
        .find(|p| !s.buildings.contains_key(p) && s.unit_at(p.0, p.1).is_none()).unwrap();
    let other = s.players.iter().map(|p| p.id).find(|&p| p != me).unwrap();
    s.buildings.insert(spot, Building { terrain: 145, owner: Some(other), capture: 20 });
    assert!(!is_legal(&s, &build(mega)));
    // Our own Lab does.
    s.buildings.get_mut(&spot).unwrap().owner = Some(me);
    assert!(is_legal(&s, &build(mega)) && is_legal(&s, &build(pipe)));
    assert!(build_menu(&s, base).iter().any(|(k, _)| *k == mega));

    // The simulator still applies a recorded build without a Lab (the records don't carry
    // the setting).
    s.buildings.remove(&spot);
    libaw::sim::step(&mut s, &build(mega), &mut |l, h| (l + h) / 2).expect("recorded build applies");
    assert!(s.unit_at(base.0, base.1).is_some_and(|u| u.kind == mega));
}
