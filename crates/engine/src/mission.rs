//! Missions: a scripted game as data (JSON, `docs/missions.md`). A mission gives a map (the
//! practice legend), the players, the starting units, what the player may build, the opponent's
//! phases (whether it moves, what it builds, its income and CO), objectives (shown when a
//! condition holds, paid and unlocking units when their goal is met), and triggers: when a
//! condition holds at a given moment, effects run (news for the orders, a CO line, a phase change,
//! units arriving, funds, unlocks, part of the map revealed). `practice` runs them; every rule of
//! play is still `sim::step`'s. Evaluation is deterministic: triggers in file order, objectives in
//! file order, no randomness.

use crate::data::UnitType;
use crate::prelude::*;
use crate::state::{PlayerId, State, Unit};
use alloc::borrow::Cow;
use alloc::boxed::Box;
use serde::{Deserialize, Serialize};

/// The missions built into libaw (`crates/engine/missions/*.json`).
const BUILTIN: &[&str] = &[include_str!("../missions/hard-rain.json"), include_str!("../missions/takeover.json")];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mission {
    /// "libaw-mission", and the format's version (1).
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub version: u32,
    pub id: String,
    pub title: String,
    /// The rules' revision: raised whenever the mission changes in a way that changes how a game
    /// plays out, so a run recorded under an older revision is refused by name (`runcheck`), not
    /// replayed into a wrong result.
    #[serde(default = "first")]
    pub revision: u32,
    /// The map's rows in the practice legend (`practice`'s `terrain_of`; `r` roads join up).
    pub map: Vec<String>,
    /// Where a page anchors the map's structures (the megabase picture); informational.
    #[serde(default)]
    pub origin: (u16, u16),
    /// The part of the map in play at the start (x, y, w, h); None: all of it.
    #[serde(default)]
    pub region: Option<(u16, u16, u16, u16)>,
    #[serde(default)]
    pub megabase: Option<Megabase>,
    /// Players 1, 2, ... in turn order.
    pub players: Vec<MissionPlayer>,
    pub units: Vec<MissionUnit>,
    /// What player 1 builds from the start (objectives and `unlock` add more).
    pub builds: Vec<UnitType>,
    /// The opponent's (player 2's) phases; the game starts in phase 0.
    pub phases: Vec<Phase>,
    #[serde(default)]
    pub objectives: Vec<Objective>,
    #[serde(default)]
    pub triggers: Vec<Trigger>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Megabase {
    /// Its tiles (x, y, w, h), and its doors (production points; taking one takes the megabase).
    pub at: (u16, u16, u16, u16),
    pub doors: Vec<(u16, u16)>,
    /// Each door's hit points while it is sealed (a phase without `doors_open`). The player's units
    /// attack a sealed door as they would a pipe seam (the same damage, no luck); at 0 it is broken
    /// open and can be captured. 0: sealed doors can't be damaged.
    #[serde(default)]
    pub door_hp: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MissionPlayer {
    pub co: String,
    pub funds: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MissionUnit {
    pub owner: PlayerId,
    pub kind: UnitType,
    pub at: (u16, u16),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Phase {
    /// Whether the opponent moves (else it only ends its turns).
    pub acts: bool,
    /// What it may build (None: anything), and its income a day (None: its properties').
    #[serde(default)]
    pub builds: Option<Vec<UnitType>>,
    #[serde(default)]
    pub income: Option<i64>,
    pub co: String,
    /// Whether the megabase's doors can be captured in this phase.
    #[serde(default)]
    pub doors_open: bool,
    /// Build lists for particular buildings, in place of `builds` there.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub builds_at: Vec<BuildsAt>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuildsAt {
    pub at: Vec<(u16, u16)>,
    pub builds: Vec<UnitType>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Objective {
    pub id: u8,
    pub text: String,
    #[serde(default)]
    pub reward: i64,
    #[serde(default)]
    pub unlocks: Vec<UnitType>,
    /// In the orders while this holds (once shown, the page keeps it).
    #[serde(default = "always")]
    pub show: Cond,
    /// Done (paid, unlocks) when this holds; None: the game's own win (shown, never paid).
    #[serde(default)]
    pub goal: Option<Cond>,
}

fn always() -> Cond { Cond::Always }
fn first() -> u32 { 1 }

/// A condition on the game. JSON: `"always"`, `{"day": 3}`, `{"all": [...]}`, ...
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Cond {
    Always,
    Never,
    /// Player 1's turn, on day `n` or later.
    Day(u32),
    /// Player 2 units player 1 has destroyed, silos player 1 has launched.
    Kills(u32),
    Launches(u32),
    /// The phase is at least `n`, or exactly `n`.
    Phase(u8),
    PhaseIs(u8),
    /// Player 1 owns the building at (x, y).
    Captured((u16, u16)),
    /// The trigger has fired; every unit it brought is gone (it has fired).
    Fired(String),
    Wiped(String),
    /// The objective is done.
    Done(u8),
    /// The action just played destroyed a unit (of `owner`, of `kind`); after actions only.
    Destroyed {
        #[serde(default)]
        owner: Option<PlayerId>,
        #[serde(default)]
        kind: Option<UnitType>,
    },
    /// A unit of `owner` (of `kind`) stands in the area (x, y, w, h).
    Enters {
        area: (u16, u16, u16, u16),
        owner: PlayerId,
        #[serde(default)]
        kind: Option<UnitType>,
    },
    All(Vec<Cond>),
    Any(Vec<Cond>),
    Not(Box<Cond>),
}

/// When a trigger is checked.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum When {
    /// At the start of player 1's turn.
    #[default]
    TurnStart,
    /// At the start of player 2's turn.
    EnemyTurnStart,
    /// After every action.
    Action,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trigger {
    pub id: String,
    #[serde(default)]
    pub at: When,
    pub when: Cond,
    pub effects: Vec<Effect>,
    /// Fires every time its condition holds (else once).
    #[serde(default)]
    pub repeat: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Effect {
    /// A line in the orders, and the opponent CO's line (shown by the page).
    News(String),
    Line(String),
    /// The opponent enters phase `n` (its CO, builds and income).
    Phase(u8),
    /// A player's CO changes.
    Co { player: PlayerId, name: String },
    /// Units arrive (already moved).
    Spawn(Spawn),
    Funds { player: PlayerId, amount: i64 },
    /// Player 1 may build these from now on.
    Unlock(Vec<UnitType>),
    /// The area in play becomes `region` (None: the whole map); buildings change hands.
    Reveal {
        region: Option<(u16, u16, u16, u16)>,
        #[serde(default)]
        grants: Vec<Grant>,
    },
    /// Units of `owner` on `tiles` ("doors": the megabase's) lose `amount` HP (of 100), never below
    /// `min`; `news` for the orders when any are hit ("{n}": how many).
    Damage { owner: PlayerId, tiles: Tiles, amount: i32, #[serde(default = "one_hp")] min: i32, #[serde(default)] news: Option<String> },
    /// Units of `owner` on `tiles` leave the game (withdrawn, not destroyed: no kill is counted),
    /// with anything they carry.
    Remove { owner: PlayerId, tiles: Tiles },
}

fn one_hp() -> i32 { 10 }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tiles {
    Doors,
    #[serde(untagged)]
    List(Vec<(u16, u16)>),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spawn {
    pub owner: PlayerId,
    pub units: Vec<SpawnUnit>,
    /// They come out of the megabase's doors: each on a free door (the nearest to its square), and
    /// none when every door is taken. Else each on its square, or the nearest free one.
    #[serde(default)]
    pub from_doors: bool,
    /// What the orders say when they arrive ("{units}" is replaced by the list, "a Tank and a
    /// B-Copter"); when other players' units on the doors keep them all in; when the owner's own
    /// units fill the doors.
    #[serde(default)]
    pub news: Option<String>,
    #[serde(default)]
    pub blocked: Option<String>,
    #[serde(default)]
    pub crowded: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpawnUnit {
    pub kind: UnitType,
    pub at: (u16, u16),
    #[serde(default)]
    pub cargo: Vec<UnitType>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    pub at: (u16, u16),
    pub terrain: u16,
    pub owner: Option<PlayerId>,
}

impl Mission {
    /// A mission from its JSON, checked: a rectangular map, at least one phase, phases and ids
    /// that exist where they're named, unique ids.
    pub fn parse(json: &str) -> Result<Mission, String> {
        let m: Mission = serde_json::from_str(json).map_err(|e| format!("mission: {e}"))?;
        m.check()?;
        Ok(m)
    }

    fn check(&self) -> Result<(), String> {
        let w = self.map.first().map_or(0, |r| r.chars().count());
        if w == 0 || self.map.iter().any(|r| r.chars().count() != w) { return Err(format!("{}: the map must be rectangular", self.id)); }
        if self.phases.is_empty() { return Err(format!("{}: no phases", self.id)); }
        if self.players.len() < 2 { return Err(format!("{}: two players needed", self.id)); }
        let (h, w) = (self.map.len() as u16, w as u16);
        let inside = |(x, y): (u16, u16)| x < w && y < h;
        let mut ids: Vec<&str> = vec![];
        for t in &self.triggers {
            if ids.contains(&t.id.as_str()) { return Err(format!("{}: trigger {} twice", self.id, t.id)); }
            ids.push(&t.id);
        }
        let mut oids: Vec<u8> = vec![];
        for o in &self.objectives {
            if oids.contains(&o.id) { return Err(format!("{}: objective {} twice", self.id, o.id)); }
            oids.push(o.id);
        }
        let mut conds: Vec<&Cond> = self.objectives.iter().flat_map(|o| core::iter::once(&o.show).chain(o.goal.iter())).collect();
        conds.extend(self.triggers.iter().map(|t| &t.when));
        let mut bad = None;
        for c in conds {
            c.visit(&mut |c| match c {
                Cond::Fired(t) | Cond::Wiped(t) if !ids.contains(&t.as_str()) => bad = Some(format!("no trigger {t}")),
                Cond::Done(o) if !oids.contains(o) => bad = Some(format!("no objective {o}")),
                Cond::Phase(p) | Cond::PhaseIs(p) if *p as usize >= self.phases.len() => bad = Some(format!("no phase {p}")),
                Cond::Captured(at) if !inside(*at) => bad = Some(format!("{at:?} is off the map")),
                _ => {}
            });
        }
        for t in &self.triggers {
            for e in &t.effects {
                match e {
                    Effect::Phase(p) if *p as usize >= self.phases.len() => bad = Some(format!("no phase {p}")),
                    Effect::Spawn(sp) if sp.units.iter().any(|u| !inside(u.at)) => bad = Some(format!("{}: a spawn off the map", t.id)),
                    Effect::Spawn(sp) if sp.from_doors && self.megabase.is_none() => bad = Some(format!("{}: doors but no megabase", t.id)),
                    _ => {}
                }
            }
        }
        if self.units.iter().any(|u| !inside(u.at)) { bad = Some("a unit off the map".into()); }
        if self.megabase.as_ref().is_some_and(|b| b.door_hp < 0 || b.doors.iter().any(|d| !inside(*d))) { bad = Some("a bad megabase door".into()); }
        bad.map_or(Ok(()), |b| Err(format!("{}: {b}", self.id)))
    }

    /// The trigger that puts the opponent in phase `p`, if any.
    pub fn phase_trigger(&self, p: u8) -> Option<&Trigger> {
        self.triggers.iter().find(|t| t.effects.contains(&Effect::Phase(p)))
    }
}

impl Trigger {
    pub fn news(&self) -> &str { self.effects.iter().find_map(|e| if let Effect::News(n) = e { Some(n.as_str()) } else { None }).unwrap_or("") }
    pub fn line(&self) -> &str { self.effects.iter().find_map(|e| if let Effect::Line(n) = e { Some(n.as_str()) } else { None }).unwrap_or("") }
    pub fn changes_phase(&self) -> bool { self.effects.iter().any(|e| matches!(e, Effect::Phase(_))) }
    pub fn reveals(&self) -> bool { self.effects.iter().any(|e| matches!(e, Effect::Reveal { .. })) }
}

impl Cond {
    fn visit(&self, f: &mut impl FnMut(&Cond)) {
        f(self);
        match self {
            Cond::All(v) | Cond::Any(v) => v.iter().for_each(|c| c.visit(f)),
            Cond::Not(c) => c.visit(f),
            _ => {}
        }
    }

    /// The highest phase the condition names (a page groups objectives by it).
    pub fn phase(&self) -> u8 {
        let mut p = 0;
        self.visit(&mut |c| if let Cond::Phase(n) | Cond::PhaseIs(n) = c { p = p.max(*n) });
        p
    }
}

/// The game a condition is checked against: the state, the campaign's counters, the units the
/// action just played destroyed (after actions; empty at turn starts).
pub struct Ctx<'a> {
    pub s: &'a State,
    pub c: &'a crate::practice::Campaign,
    pub lost: &'a [Unit],
}

impl Cond {
    pub fn holds(&self, x: &Ctx) -> bool {
        use crate::practice::PLAYER;
        let (s, c) = (x.s, x.c);
        match self {
            Cond::Always => true,
            Cond::Never => false,
            Cond::Day(n) => s.current == PLAYER && s.day >= *n,
            Cond::Kills(n) => c.kills >= *n,
            Cond::Launches(n) => c.launches >= *n,
            Cond::Phase(n) => c.phase >= *n,
            Cond::PhaseIs(n) => c.phase == *n,
            Cond::Captured(at) => s.buildings.get(at).and_then(|b| b.owner) == Some(PLAYER),
            Cond::Fired(t) => c.events.contains(t),
            Cond::Wiped(t) => c.events.contains(t) && !c.marked.iter().any(|(m, id)| m == t && s.units.contains_key(id)),
            Cond::Done(o) => c.done.contains(o),
            Cond::Destroyed { owner, kind } => x.lost.iter().any(|u| owner.is_none_or(|o| u.owner == o) && kind.is_none_or(|k| u.kind == k)),
            Cond::Enters { area: (ax, ay, aw, ah), owner, kind } => s.units.values().any(|u| u.owner == *owner && u.carried_by.is_none()
                && kind.is_none_or(|k| u.kind == k) && u.x >= *ax && u.x < ax + aw && u.y >= *ay && u.y < ay + ah),
            Cond::All(v) => v.iter().all(|c| c.holds(x)),
            Cond::Any(v) => v.iter().any(|c| c.holds(x)),
            Cond::Not(c) => !c.holds(x),
        }
    }
}

#[cfg(feature = "std")]
fn builtin() -> &'static [Mission] {
    static ALL: std::sync::OnceLock<Vec<Mission>> = std::sync::OnceLock::new();
    ALL.get_or_init(|| BUILTIN.iter().map(|j| Mission::parse(j).expect("a built-in mission")).collect())
}

/// A built-in mission by id.
pub fn get(id: &str) -> Option<Cow<'static, Mission>> {
    #[cfg(feature = "std")]
    { builtin().iter().find(|m| m.id == id).map(Cow::Borrowed) }
    #[cfg(not(feature = "std"))]
    { BUILTIN.iter().filter_map(|j| Mission::parse(j).ok()).find(|m| m.id == id).map(Cow::Owned) }
}

/// The built-in missions' ids.
pub fn ids() -> Vec<String> {
    BUILTIN.iter().filter_map(|j| Mission::parse(j).ok()).map(|m| m.id).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_missions_parse_and_check() {
        assert_eq!(ids(), vec![String::from("hard-rain"), String::from("takeover")]);
        let m = get("hard-rain").unwrap();
        assert_eq!(m.format, "libaw-mission");
        assert!(m.phase_trigger(1).is_some());
    }

    #[test]
    fn bad_missions_are_refused() {
        let ok = include_str!("../missions/hard-rain.json");
        let bad = |from: &str, to: &str| Mission::parse(&ok.replacen(from, to, 1)).unwrap_err();
        assert!(bad("\"fired\": \"landing\"", "\"fired\": \"nope\"").contains("no trigger nope"));
        assert!(bad("{ \"phase\": 5 },", "{ \"phase\": 9 },").contains("no phase 9"));
        assert!(bad("\"~~~~~~~|~~~~~\",", "\"~~~~\",").contains("rectangular"));
        assert!(bad("\"title\"", "\"titel\"").contains("unknown field"));
    }

    #[test]
    fn conditions_combine() {
        let s = crate::practice::campaign_start();
        let c = s.campaign.clone().unwrap();
        let x = Ctx { s: &s, c: &c, lost: &[] };
        assert!(Cond::Day(1).holds(&x) && !Cond::Day(2).holds(&x));
        assert!(Cond::Any(vec![Cond::Never, Cond::PhaseIs(0)]).holds(&x));
        assert!(!Cond::All(vec![Cond::Always, Cond::Not(Box::new(Cond::Always))]).holds(&x));
        assert!(Cond::Enters { area: (4, 10, 1, 1), owner: 1, kind: Some(UnitType::Infantry) }.holds(&x));
        assert!(!Cond::Enters { area: (0, 0, 2, 2), owner: 1, kind: None }.holds(&x));
        let lost = [s.units.values().find(|u| u.owner == 2).unwrap().clone()];
        assert!(Cond::Destroyed { owner: Some(2), kind: None }.holds(&Ctx { s: &s, c: &c, lost: &lost }));
        let j: Cond = serde_json::from_str(r#"{"all": [{"phase": 3}, {"captured": [7, 14]}, "always"]}"#).unwrap();
        assert_eq!(j.phase(), 3);
    }
}
