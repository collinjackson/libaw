//! AWBW's terrain ids for owned buildings, pinned by country, so a Lab and a Port can't be
//! swapped again by accident. The ids were checked against AWBW's own game states (a naval unit
//! is built on a country's Port id: Cobalt Ice 155, Pink Cosmos 162, ... Umber Wilds 223) and the
//! Replay Player's building list (data/replay-player/Buildings.json).
//!
//! Game 1770263 (map Hanga Roa, id 162943) starts with a Cruiser on a Cobalt Ice Lab (15, 4) and
//! one on an Acid Rain Lab (6, 11): the map's predeployed units sit on Labs, and AWBW's own
//! game state says so (ids 154 and 186). That is the map, not a table mix-up.
use libaw::data::{tables, BuildingKind};

/// (first id of the country's block, country): Airport, Base, City, Com Tower, HQ, Lab, Port.
const NEW_COUNTRIES: [(u16, &str); 10] = [
    (149, "Cobalt Ice"), (156, "Pink Cosmos"), (163, "Teal Galaxy"), (170, "Purple Lightning"),
    (181, "Acid Rain"), (188, "White Nova"), (196, "Azure Asteroid"), (203, "Noir Eclipse"),
    (210, "Silver Claw"), (217, "Umber Wilds"),
];

#[test]
fn lab_and_port_ids_by_country() {
    for (first, country) in NEW_COUNTRIES {
        let want = ["Airport", "Base", "City", "ComTower", "HQ", "Lab", "Port"];
        for (i, kind) in want.iter().enumerate() {
            let t = tables().tile(first + i as u16);
            assert_eq!(t.building.map(|b| b.name()), Some(*kind), "{country} id {}", first + i as u16);
        }
        let lab = tables().tile(first + 5);
        assert!(lab.name.starts_with(country) && lab.name.ends_with("Lab"), "{}", lab.name);
    }
    // The older countries' Labs (138..148, by name order) and Ports.
    let labs: Vec<_> = (138..=148).map(|i| tables().tile(i).name).collect();
    assert_eq!(labs, ["Amber Blossom Lab", "Black Hole Lab", "Blue Moon Lab", "Brown Desert Lab", "Green Earth Lab",
        "Grey Sky Lab", "Jade Sun Lab", "Neutral Lab", "Orange Star Lab", "Red Fire Lab", "Yellow Comet Lab"]);
    for (id, name) in [(37, "Neutral Port"), (41, "Orange Star Port"), (46, "Blue Moon Port"), (51, "Green Earth Port"),
        (56, "Yellow Comet Port"), (84, "Red Fire Port"), (89, "Grey Sky Port"), (94, "Black Hole Port"),
        (99, "Brown Desert Port"), (121, "Amber Blossom Port"), (126, "Jade Sun Port")] {
        let t = tables().tile(id);
        assert_eq!((t.name, t.building), (name, Some(BuildingKind::Port)));
    }
    // Com Towers: 127..137 by name order (Neutral at 133).
    let towers: Vec<_> = (127..=137).map(|i| tables().tile(i).name).collect();
    assert_eq!(towers[6], "Neutral Com Tower");
    assert!(towers.iter().all(|n| n.ends_with("Com Tower")));
}
