//! A Piperunner the map puts on a city (it can't drive onto one) is repaired and resupplied
//! there like any ground vehicle: +2 HP and ammo back to 9 in games 1584226, 1754025, 1746365,
//! 1766906 and 1769307. Bases repair it too; airports and ports don't.
use libaw::data::tables;
use libaw::rules::services;

fn terrain(name: &str) -> u16 {
    tables().terrains().find(|t| t.name == name).unwrap_or_else(|| panic!("{name}")).id
}

#[test]
fn cities_and_bases_service_a_piperunner() {
    let pipe = libaw::data::UnitType::from("Piperunner");
    for (t, want) in [("Neutral City", true), ("Orange Star City", true), ("Orange Star Base", true),
        ("Orange Star Airport", false), ("Orange Star Port", false)] {
        assert_eq!(services(terrain(t), pipe), want, "{t}");
    }
}
