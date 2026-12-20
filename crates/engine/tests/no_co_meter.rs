//! No CO has no powers, so its power meter never charges: AWBW's records keep it at 0 through
//! every fight (e.g. "No CO" games 1331723 and 1344373, whose meters stayed 0 while the engine
//! charged them). A CO's meter still charges.
use libaw::practice::sandbox;
use libaw::sim::charge;

fn meters_after_a_fight(co: &str) -> Vec<i64> {
    let mut s = sandbox(co, co);
    let mine = s.units.values().find(|u| u.owner == s.players[0].id).unwrap().clone();
    let theirs = s.units.values().find(|u| u.owner == s.players[1].id).unwrap().clone();
    charge(&mut s, &mine, 2, &theirs, 5);
    s.players.iter().map(|p| p.meter).collect()
}

#[test]
fn no_co_meter_stays_at_zero() {
    assert_eq!(meters_after_a_fight("No CO"), vec![0, 0]);
}

#[test]
fn a_co_meter_still_charges() {
    assert!(meters_after_a_fight("Andy").iter().all(|&m| m > 0));
}
