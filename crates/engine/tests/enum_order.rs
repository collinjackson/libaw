//! UnitType and Co numbers are a public ABI (libaw-arena bot records, recorded games): they are
//! the names in byte-sorted order. This pins that, so a change in how build.rs reads the data
//! can't renumber them silently.
use libaw::data::{Co, UnitType};

#[test]
fn unit_types_are_byte_sorted() {
    let names: Vec<&str> = UnitType::ALL.iter().map(|u| u.name()).collect();
    let mut sorted = names.clone();
    sorted.sort();
    assert_eq!(names, sorted);
    assert_eq!(UnitType::ALL.len(), 25);
    assert_eq!(UnitType::from_name("APC").map(|u| u as u8), Some(0));
    assert_eq!(UnitType::from_name("Anti-Air").map(|u| u as u8), Some(1));
    assert_eq!(UnitType::from_name("Infantry").map(|u| u as u8), Some(11));
    assert_eq!(UnitType::from_name("Tank").map(|u| u as u8), Some(24));
}

#[test]
fn cos_are_byte_sorted() {
    let names: Vec<&str> = Co::ALL.iter().map(|c| c.name()).collect();
    let mut sorted = names.clone();
    sorted.sort();
    assert_eq!(names, sorted);
}
