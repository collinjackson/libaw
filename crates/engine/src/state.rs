//! Game state. Coordinates are (x, y) with x across, y down, as AWBW uses them.

#[allow(unused_imports)]
use crate::prelude::*;
use serde::{Deserialize, Serialize};
use alloc::collections::BTreeMap;

pub type PlayerId = u32;
pub type UnitId = u32;

/// Hit points on AWBW's internal 0..=100 scale. Replays only show the displayed value
/// (ceil(hp / 10)), so the engine carries a range that the true value is known to lie in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hp {
    pub lo: u8,
    pub hi: u8,
}

impl Hp {
    pub fn exact(v: u8) -> Hp {
        Hp { lo: v, hi: v }
    }
    /// Every internal value that displays as `d` (1..=10).
    pub fn from_display(d: u8) -> Hp {
        if d == 0 {
            return Hp { lo: 0, hi: 0 };
        }
        Hp { lo: (d - 1) * 10 + 1, hi: d * 10 }
    }
    pub fn display_hi(&self) -> u8 {
        self.hi.div_ceil(10)
    }
    pub fn display_lo(&self) -> u8 {
        self.lo.div_ceil(10)
    }
    /// The displayed value, when it's certain.
    pub fn display(&self) -> Option<u8> {
        (self.display_lo() == self.display_hi()).then(|| self.display_hi())
    }
    pub fn intersect(&self, o: Hp) -> Option<Hp> {
        let lo = self.lo.max(o.lo);
        let hi = self.hi.min(o.hi);
        (lo <= hi).then_some(Hp { lo, hi })
    }
    pub fn add(&self, n: u8) -> Hp {
        Hp { lo: (self.lo + n).min(100), hi: (self.hi + n).min(100) }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Unit {
    pub id: UnitId,
    pub owner: PlayerId,
    pub kind: crate::data::UnitType,
    pub x: u16,
    pub y: u16,
    pub hp: Hp,
    pub fuel: i32,
    pub ammo: i32,
    pub moved: bool,
    /// Stunned by Von Bolt's Ex Machina: can't act in its owner's next turn (AWBW records
    /// units_moved = -1).
    #[serde(default)]
    pub stunned: bool,
    /// The transport carrying this unit, if any.
    pub carried_by: Option<UnitId>,
    pub cargo: Vec<UnitId>,
    pub dived: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Building {
    pub terrain: u16,
    pub owner: Option<PlayerId>,
    /// Capture points left, 20 when untouched.
    pub capture: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Player {
    pub id: PlayerId,
    pub team: String,
    pub co: crate::data::Co,
    pub funds: i64,
    pub eliminated: bool,
    pub order: u32,
    /// Which power is on; serialized as AWBW's players_co_power_on ("N", "Y", "S").
    pub power: crate::data::Power,
    /// CO power meter in AWBW units (funds of damage x 10), and the costs of each power.
    #[serde(default)]
    pub meter: i64,
    #[serde(default)]
    pub cop_cost: i64,
    #[serde(default)]
    pub scop_cost: i64,
    /// Extra attack percent while a power lasts, fixed when it starts (Colin's super:
    /// 3 per 1000 funds).
    #[serde(default)]
    pub power_attack: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct State {
    pub width: u16,
    pub height: u16,
    /// Terrain id per tile, row-major (y * width + x). Buildings carry their own id here too.
    pub terrain: Vec<u16>,
    #[serde(with = "pos_map")]
    pub buildings: BTreeMap<(u16, u16), Building>,
    pub units: BTreeMap<UnitId, Unit>,
    /// In turn order.
    pub players: Vec<Player>,
    pub current: PlayerId,
    pub day: u32,
    /// Funds per income property (AWBW default 1000; a per-game setting).
    pub funds_per_property: i64,
    /// Weather for this turn: 'C' clear, 'R' rain, 'S' snow.
    pub weather: char,
    /// The game's weather setting (AWBW's "Weather" option): what each day's weather is when no
    /// CO power has set it, and what power weather gives way to. The records don't carry it, so
    /// a state read from one is Clear and the replay checker takes the weather from the record.
    /// `rules::set_weather_setting` sets it and today's weather with it.
    #[serde(default)]
    pub weather_setting: WeatherSetting,
    /// Seed for Random weather (`rules::base_weather`). Hidden from players' views, like luck.
    #[serde(default)]
    pub weather_seed: u64,
    /// Movement points set by a CO power this turn (AWBW records them on the Power action).
    pub move_override: BTreeMap<UnitId, u32>,
    /// Whether players may activate CO powers. Off by default ("No CO" play: Carson's bots
    /// don't use powers yet); the replay checker applies recorded powers regardless.
    #[serde(default)]
    pub powers: bool,
    /// Whether the generator offers attacks on pipe seams (not in contract v1, whose bots
    /// treat seams as walls). The simulator applies them either way.
    #[serde(default)]
    pub seams: bool,
    /// Offer Subs diving / Stealths hiding (and surfacing). Off by default: contract v1
    /// bots play without them (banned in v1 tournaments). The simulator applies them either way.
    #[serde(default)]
    pub dives: bool,
    /// Offer deleting an unmoved unit of one's own (no refund). Off by default: it only
    /// widens bot search. The simulator applies it either way.
    #[serde(default)]
    pub deletes: bool,
    /// Fog of war: players see only what `fog::vision` shows them; a move into a hidden
    /// enemy unit stops short (a trap).
    #[serde(default)]
    pub fog: bool,
    /// One player's view of a fog game (`fog::player_view`, or a fog turn file as a bot
    /// receives it): enemy units may be missing, so "no units left" doesn't end the game.
    #[serde(default)]
    pub partial: bool,
    /// Units no one may build in this game (AWBW's per-game unit bans). Default: Stealth and
    /// Black Bomb, which AWBW games ban unless the creator allows them (Collin, 2026-11-08: a
    /// balance rule, not strategy; if a game allows them the bot may build them). The
    /// generator leaves them out; the simulator applies a recorded build either way.
    #[serde(default = "default_bans")]
    pub banned: Vec<crate::data::UnitType>,
    /// Lab units: units a player may build only while owning a Lab (AWBW's per-game "Lab"
    /// restriction, listed beside the bans in a game's settings; a game on a map with Labs may
    /// name Mega Tank and Piperunner, as live game 1771266 does). Default none, as in every league
    /// game: the league list pages show "Lab: None" for all 1160 games on them, and recorded
    /// custom games build both kinds with no Lab owned (team game 1759895: Piperunners and Mega
    /// Tanks from day 3 while its one Lab stayed neutral). The records don't carry the setting.
    /// The generator leaves them out; the simulator applies a recorded build either way.
    #[serde(default)]
    pub lab_units: Vec<crate::data::UnitType>,
    /// Units a player may have at most, carried ones included: at the limit the generator
    /// offers no builds and Sensei's powers spawn no further (the simulator applies a
    /// recorded build either way). The records don't carry the setting, and AWBW's custom
    /// games can raise it (JuggerMaster's reach 60), so the default is no limit; league games
    /// use `rules::LEAGUE_UNIT_LIMIT`.
    #[serde(default = "default_unit_limit")]
    pub unit_limit: Option<u32>,
    /// Capture limit: a player who owns at least this many income properties after
    /// completing a capture wins. Off unless set, as in AWBW's custom games; league games
    /// use `rules::league_capture_limit`. The records don't carry the setting.
    #[serde(default)]
    pub capture_limit: Option<u32>,
    /// libaw's practice campaign (`practice::campaign`): players' production and income set by the
    /// campaign's schedule rather than by their properties. Not an AWBW setting; empty elsewhere.
    /// No `skip_serializing_if` on State's fields: a State also goes through postcard (libaw-arena's
    /// VIEW answer to bots), which has no field names, so a skipped field ends the input early.
    #[serde(default)]
    pub quotas: Vec<Quota>,
    /// The practice campaign's progress (phase, counters, objectives done). None elsewhere.
    #[serde(default)]
    pub campaign: Option<crate::practice::Campaign>,
    /// Haunted production tiles: Bases, Airports and Ports where a map's ghost unit stood (a
    /// predeployed unit of a country nobody plays; AWBW removes it when the game starts). No one
    /// may build there for the whole game, whoever owns it; repairs, resupply, capture and income
    /// are as on any property. Part of the map, so every player sees it, in fog too. The records
    /// don't carry it: `awbw::haunted_from_map` reads it off the map, and a turn file may list it
    /// as `gameState.haunted` (libaw's own key). Default none. The generator offers no build
    /// there and the simulator refuses one.
    /// Last in the struct on purpose: postcard is positional, so a new field goes at the end.
    #[serde(default)]
    pub haunted: Vec<(u16, u16)>,
}

/// A practice campaign's limits on one player: the only units it may build (at any of its
/// buildings, or only at `at` when that's given), and its income each day in place of its
/// properties' funds (None: its properties'; the player's first quota's counts).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Quota {
    pub player: PlayerId,
    pub builds: Vec<crate::data::UnitType>,
    #[serde(default)]
    pub income: Option<i64>,
    /// The buildings this quota is for (empty: all the player's other buildings).
    #[serde(default)]
    pub at: Vec<(u16, u16)>,
}

impl State {
    /// Whether the campaign's quotas (if any) let `who` build `kind` somewhere.
    pub fn quota_allows(&self, who: PlayerId, kind: crate::data::UnitType) -> bool {
        let mine: Vec<&Quota> = self.quotas.iter().filter(|q| q.player == who).collect();
        let general = || mine.iter().filter(|q| q.at.is_empty()).all(|q| q.builds.contains(&kind));
        mine.is_empty() || mine.iter().any(|q| q.builds.contains(&kind) && (!q.at.is_empty() || general()))
    }

    /// Whether the campaign's quotas (if any) let `who` build `kind` at the building at `pos`: the
    /// quotas naming that building if any do, else those for all its buildings.
    pub fn quota_allows_at(&self, who: PlayerId, kind: crate::data::UnitType, pos: (u16, u16)) -> bool {
        let here: Vec<&Quota> = self.quotas.iter().filter(|q| q.player == who && q.at.contains(&pos)).collect();
        if !here.is_empty() { return here.iter().all(|q| q.builds.contains(&kind)); }
        self.quotas.iter().all(|q| q.player != who || !q.at.is_empty() || q.builds.contains(&kind))
    }
}

/// A game's weather setting, as AWBW's game options name them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WeatherSetting {
    #[default]
    Clear,
    Rain,
    Snow,
    /// A new weather each day (`rules::base_weather`).
    Random,
}

impl WeatherSetting {
    /// "clear", "rain", "snow", "random" (any case), or AWBW's codes "C", "R", "S".
    pub fn from_name(n: &str) -> Option<Self> {
        match n.to_ascii_lowercase().as_str() {
            "clear" | "c" => Some(Self::Clear),
            "rain" | "r" => Some(Self::Rain),
            "snow" | "s" => Some(Self::Snow),
            "random" => Some(Self::Random),
            _ => None,
        }
    }
}

pub fn default_unit_limit() -> Option<u32> {
    None
}

pub fn default_bans() -> Vec<crate::data::UnitType> {
    vec![crate::data::UnitType::Stealth, crate::data::UnitType::BlackBomb]
}

impl State {
    /// Whether the tile is a haunted production tile (`State::haunted`): nothing is built there.
    pub fn is_haunted(&self, pos: (u16, u16)) -> bool {
        self.haunted.contains(&pos)
    }
    pub fn terrain_at(&self, x: u16, y: u16) -> u16 {
        if let Some(b) = self.buildings.get(&(x, y)) {
            return b.terrain;
        }
        self.terrain[y as usize * self.width as usize + x as usize]
    }
    pub fn in_bounds(&self, x: i32, y: i32) -> bool {
        // A campaign's part of the map not yet in play is off the map.
        if let Some((rx, ry, rw, rh)) = self.campaign.as_ref().and_then(|c| c.region) {
            return x >= rx as i32 && y >= ry as i32 && x < (rx + rw) as i32 && y < (ry + rh) as i32;
        }
        x >= 0 && y >= 0 && x < self.width as i32 && y < self.height as i32
    }
    /// The visible (not carried) unit standing on a tile.
    pub fn unit_at(&self, x: u16, y: u16) -> Option<&Unit> {
        self.units.values().find(|u| u.x == x && u.y == y && u.carried_by.is_none())
    }
    pub fn player(&self, id: PlayerId) -> Option<&Player> {
        self.players.iter().find(|p| p.id == id)
    }
    pub fn player_mut(&mut self, id: PlayerId) -> Option<&mut Player> {
        self.players.iter_mut().find(|p| p.id == id)
    }
    pub fn team_of(&self, id: PlayerId) -> String {
        self.player(id).map(|p| p.team.clone()).unwrap_or_default()
    }
    /// Same team (a missing player counts as team ""). Compares in place: team_of's clones were
    /// two allocations a call in the bot's hottest loops (2026-11-13 profile).
    pub fn allied(&self, a: PlayerId, b: PlayerId) -> bool {
        a == b || {
            let t = |id| self.player(id).map_or("", |p| p.team.as_str());
            t(a) == t(b)
        }
    }
}

/// JSON maps need string keys: buildings travel as a list of [x, y, building].
mod pos_map {
    use super::Building;
    use alloc::collections::BTreeMap;
    use alloc::vec::Vec;
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    pub fn serialize<S: Serializer>(m: &BTreeMap<(u16, u16), Building>, s: S) -> Result<S::Ok, S::Error> {
        m.iter().map(|(&(x, y), b)| (x, y, b)).collect::<Vec<_>>().serialize(s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<BTreeMap<(u16, u16), Building>, D::Error> {
        Ok(Vec::<(u16, u16, Building)>::deserialize(d)?.into_iter().map(|(x, y, b)| ((x, y), b)).collect())
    }
}
