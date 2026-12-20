# The replay checker

`awbw-replay` plays recorded AWBW games through the engine and reports every place the two
disagree. Each game is a folder with one JSON file per player turn: the state at the start of the
turn and the actions taken in it. The checker applies the actions, checking each against the rules,
then compares the result with the next file's state.

    ./target/release/awbw-replay DATA/replays/game-* --examples 3   # per-check mismatches
    ./target/release/awbw-replay --step DATA/replays/game-*          # through the simulator, action by action

The report gives, per check, how many passed and failed (`move.fuel_after  1097614 ok  4 bad`),
`all checks`, the match rate over them, and up to `--examples N` failures per check. Its first
line names the engine version (`engine: libaw 0.2.0`; `awbw-replay --version` prints it alone).
A MINOR version bump can change which games match ([CHANGELOG.md](../CHANGELOG.md)), so keep
results with the version that made them.

Some games are scored apart, after the main totals and out of them:

- **Z games** (lines starting `Z `): games on AWBW's new "Z" server engine. The classic engine's
  records set the rules ([rule findings](awbw-rule-findings.md#awbws-z-engine)).
- **Map edited since the game** (lines starting `E `): see below.

## Map edited since the game

AWBW's records carry a game's buildings and units but not its terrain, so the checker reads the
map as it is today. When the author has edited the map since, an old game looks wrong: Infantry
walk through what is now Sea, or pay 2 for a tile that is now Plain. Those are not engine
mismatches. The checker finds such games from the record itself, lists each with the tiles and the
first evidence, and leaves them out of the totals:

    games: 5449 classic, 0 Z, 57 map edited since the game (...)
    ...
    == Map edited since the game (not in the totals above): 57 games (54 listed and detected, 3 listed only, 0 detected only)
    E game-1531927 (listed and detected): high: (5,0): Sea today; the record fits Mountain or River (2 moves); ...; first evidence: day 5, seat 3553849, Move: Infantry (6,0)->(5,0)->(4,0) spent 3 fuel; moves explained 3, not explained 0

The match rate is defined as before, over the games that are left.

**What counts as evidence.** It has to be tied to tiles, so that an engine bug is not passed off
as a map edit:

1. **Buildings** (`certain`). The record lists the game's buildings. The map has a building where
   the record has none, or the record has one where the map has other terrain. No rule is involved.
2. **A tile the unit can't enter** (`high`). A recorded move crosses or stops on a tile that today
   is closed to it by a rule nobody doubts: foot soldiers and vehicles on Sea or Reef, vehicles on
   Mountain or River, ships and Landers on Plain, Wood, Mountain, River or Road. The detector keeps
   this short list itself and does not ask the engine, so a tile the engine wrongly closes is not
   evidence. One other terrain on that tile must also explain the fuel the move spent.
3. **A cost that fits another terrain** (`high`). A move spent fuel that today's terrain on its
   path can't explain, and one other terrain on one tile explains it exactly. For every terrain
   on the path, another unit of the same type must have crossed another tile of that terrain in
   the same player turn at the cost the engine expects. That is what keeps a wrong cost in the
   engine (for a unit type, a CO, a power, a weather) out: if the engine's cost were wrong, no
   such move would check out, and the blame can't be moved to the tile beside it on the path.
   The tile needs two such moves in two different player turns, and no contradicted move in the
   game may be left unexplained or unconfirmed.

In every case one terrain per tile has to explain all the moves across that tile, including the
ones that already check out. Anything less is printed as `map edit possible (not flagged)` and the
game stays in the totals.

**What is left out.** A unit that only starts on a tile it can't enter (maps may predeploy units
anywhere). Trapped moves in fog. Units an APC may have supplied (their fuel is uncertain).
Piperunners. Moves over pipes, pipe seams, rubble and teleport tiles (seams break during a game).
Movement range, so a CO's movement bonus is never evidence. Damage: a defender on an edited tile
gets other terrain stars, but luck could explain the same record.

**Limits.**

- An edit that no recorded move shows is not found: a tile nobody crossed, or one terrain swapped
  for another that costs every unit that crossed it the same (Plain and Road for Infantry).
- A single odd move is not enough (rule 3 needs two turns), so a game with one stays a mismatch.
  So does a unit on a tile the short list in rule 2 doesn't cover (a ship on a Bridge).
- The terrains named are the ones that fit the moves seen ("Mountain or River"), not a
  reconstruction of the old map. The game's other checks (damage, vision) are not re-run on them.
- An engine bug can still pass as an edit if it depends on something the confirming move does
  not share (the unit's HP, say), hits one tile in two turns, and no other unit of that type
  crossed the tile. Tried with seven made-up engine cost bugs on 2,353 recorded games: six were
  never taken for an edit; one that depended on unit HP was, in 3 games, while 1,865 games
  printed `map edit possible`. So a run with many `possible` lines, or the same terrain flagged
  across many maps, means an engine bug, not edits.
- Buildings: in records made from AWBW's replay files by `tools/awbw_zip.py`, both directions
  show. In records fetched from the replay API only a building the map has and the record lacks
  shows (the API leaves the tiles of the game's buildings out of the terrain).

**When the detector is not sure: read the map's page.** If a recorded move looks illegal on
today's map and the report says `map edit possible`, or nothing, look at the comments on the
map's page on AWBW before treating it as an engine bug. Authors usually announce terrain changes
there, with a date. A comment dated after the game that explains the move is enough to add the
game to the hand list, with a line saying what changed. This is a step for a person: the checker
and CI never fetch a map's page or anything else from AWBW.

**The hand list.** `metrics/map-edited-games.txt` names games known to be on edited maps. A listed
game is scored as map-edited whether or not the detector finds it; the report says which were
`listed and detected`, `listed, not detected` or `detected, not listed`. `--no-map-edit-detect`
uses the list alone. The `--step` check has no map-edit pass.
