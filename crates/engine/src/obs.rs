//! Canonical observations: the exact bytes a referee sends a seat for one decision, so that anyone
//! can recompute them from the game's public record and compare their hash with the one the seat
//! signed (libaw-arena's `arena rerun`, docs/verified-bots.md there).
//!
//! An observation is a function of the true state and the seat alone, plus the few settings the
//! referee announces (the game id and the time per decision). Nothing in it comes from outside the
//! engine: no AWBW template, no usernames, no referee-side labels. The format is
//! [`OBS_VERSION`], specified in libaw-arena's docs/observations.md, and serialized with
//! [`canonical_json`].
//!
//! The object, before serialization:
//!
//! ```text
//! {"obs": "libaw-obs-v1", "game": GAME, "player_id": PID,
//!  "powers": BOOL, "dives": BOOL, "banned": [UNIT, ...], "lab_units": [UNIT, ...],
//!  "think_ms": N, "turn_ms": N (only when the game has a turn budget),
//!  "state": <awbw::to_turn_json of fog::player_view(state, PID), with an empty template>}
//! ```
//!
//! `banned` and `lab_units` are unit names, sorted. In `state`, `fog_array` is `[]` when the
//! view is partial (fog of war, or a dived or hidden unit left out) and `""` otherwise. A game
//! with haunted production tiles (`State::haunted`) lists them in `state` as
//! `gameState.haunted`, sorted `[x, y]` pairs; a game with none has no such key, so its
//! observations are byte for byte what they were before the key existed.

#[allow(unused_imports)]
use crate::prelude::*;
use crate::*;
use serde_json::{json, Value};

/// The version string every canonical observation carries in its `"obs"` field.
pub const OBS_VERSION: &str = "libaw-obs-v1";

/// What the referee announces with every observation, besides the state.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ObsSettings {
    /// The game id the seat was launched for (a sealed seat's loader refuses any other).
    pub game: String,
    /// Time per decision, in milliseconds.
    pub think_ms: u64,
    /// A whole-turn budget, in milliseconds, when the game has one.
    pub turn_ms: Option<u64>,
}

/// The observation for `pid` in the true state `s`, as a JSON value. Fog and concealment are
/// applied here (`fog::player_view`), so callers pass the referee's full state.
pub fn observation(s: &State, pid: PlayerId, set: &ObsSettings) -> Value {
    let view = crate::fog::player_view(s, pid);
    let mut turn = crate::awbw::to_turn_json(&view, &json!({}));
    if view.partial {
        turn["gameState"]["fog_array"] = json!([]);
    }
    let names = |v: &[data::UnitType]| {
        let mut n: Vec<String> = v.iter().map(|u| u.name().to_string()).collect();
        n.sort();
        n.dedup();
        n
    };
    let mut o = json!({
        "obs": OBS_VERSION, "game": set.game, "player_id": pid,
        "powers": view.powers, "dives": view.dives,
        "banned": names(&view.banned), "lab_units": names(&view.lab_units),
        "think_ms": set.think_ms, "state": turn,
    });
    if let Some(t) = set.turn_ms {
        o["turn_ms"] = json!(t);
    }
    o
}

/// The observation's bytes: [`observation`] through [`canonical_json`]. This is what the referee
/// sends as the request body, and what the seat's transcript commits to (its SHA-256).
pub fn observation_bytes(s: &State, pid: PlayerId, set: &ObsSettings) -> Vec<u8> {
    canonical_json(&observation(s, pid, set)).expect("observations hold no fractional numbers").into_bytes()
}

/// Canonical JSON: RFC 8259 JSON with no whitespace between tokens, object members sorted by the
/// UTF-8 bytes of their keys, numbers as integers only (decimal, no sign on non-negative numbers,
/// no leading zeros, no fraction or exponent), and strings escaped minimally: `\"` and `\\`, the
/// short forms `\b \t \n \f \r`, `\u00xx` (lowercase hex) for the other characters below U+0020,
/// and every other character as its UTF-8 bytes. The same rules as RFC 8785 (JCS) for documents
/// without fractional numbers. A fractional number is an error.
pub fn canonical_json(v: &Value) -> Result<String, String> {
    let mut out = String::new();
    write(v, &mut out)?;
    Ok(out)
}

fn write(v: &Value, out: &mut String) -> Result<(), String> {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                out.push_str(&i.to_string());
            } else if let Some(u) = n.as_u64() {
                out.push_str(&u.to_string());
            } else {
                return Err(format!("canonical JSON has no fractional numbers ({n})"));
            }
        }
        Value::String(s) => string(s, out),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write(x, out)?;
            }
            out.push(']');
        }
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
            out.push('{');
            for (i, k) in keys.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                string(k, out);
                out.push(':');
                write(&m[k], out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

fn string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_json_sorts_and_escapes() {
        let v: Value = serde_json::from_str(r#"{"b": [1, -2, {"z": null, "a": true}], "a": "q\"\\\n\u0001é", "é": 0}"#).unwrap();
        assert_eq!(canonical_json(&v).unwrap(), "{\"a\":\"q\\\"\\\\\\n\\u0001é\",\"b\":[1,-2,{\"a\":true,\"z\":null}],\"é\":0}");
        assert!(canonical_json(&json!({"x": 1.5})).is_err());
        assert_eq!(canonical_json(&json!(u64::MAX)).unwrap(), "18446744073709551615");
    }
}
