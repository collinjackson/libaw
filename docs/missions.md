# Mission format

A mission is a scripted single-player game as one JSON file, run by libaw (`crates/engine/src/mission.rs`,
driven by `practice::campaign_turn_start` and `practice::campaign_after`). The rules of play are unchanged:
every move is still `sim::step`. A mission adds a schedule around the game: what each side may build,
objectives that pay and unlock units, and triggers that change the game when a condition holds.
Evaluation is deterministic (file order, no randomness), so the same moves always give the same game.

Built-in missions live in `crates/engine/missions/` and are listed in `mission.rs` (`BUILTIN`): `hard-rain` and `takeover` (no spoilers here: the files tell all). A page
starts one with `practice_start({"mission": "<id>"})`, and `practice_campaign(state)` describes it as it goes.

## Top level

| Field | Meaning |
|---|---|
| `format`, `version` | `"libaw-mission"`, `1` |
| `id`, `title` | Short id, and the name the page shows |
| `revision` | The rules' revision (default 1). Raise it whenever a change to the mission changes how a game plays out: a run recorded under another revision is refused by name instead of being replayed into a wrong result |
| `map` | Rows of characters in the practice legend (`.` plain, `f` wood, `m` mountain, `r` road, `~` sea, `s` shoal, `n` city, `a` airport, `q` port, `H` HQ, `B` base, `S` silo, `M` megabase wall, `K` megabase door, `b` opponent's base, `y` opponent's city, `|` pipe, `J` pipe bend (west and north), `=` pipe seam...). Roads join up by themselves |
| `region` | `[x, y, w, h]` in play at the start, or `null` for the whole map. Outside it nothing moves, fires or earns |
| `megabase` | `{"at": [x, y, w, h], "doors": [[x, y], ...], "door_hp": 99}`. Doors produce units; taking one takes the megabase. While a phase keeps the doors sealed, each has `door_hp` hit points (0 or absent: it can't be damaged). The player's units attack a sealed door as they would a pipe seam (the `attack_seam` action: the damage they would do to a Neotank, no luck, no counterattack); at 0 it is broken open and can be captured whatever the phase says. The opponent never attacks its own doors. A unit may start on a megabase wall square (a gun on the roof): nothing can enter or leave a wall, so it stays and fires from there |
| `players` | `[{"co": "No CO", "funds": 8000}, ...]` for players 1, 2... in turn order. Player 1 is the human |
| `units` | `[{"owner": 1, "kind": "Infantry", "at": [x, y]}, ...]` |
| `builds` | Unit kinds player 1 may build from the start |
| `phases` | The opponent's phases, starting in phase 0: `{"acts": bool, "builds": [kinds] or null (anything), "income": G a day or null (its properties'), "co": name, "doors_open": bool, "builds_at": [{"at": [[x, y], ...], "builds": [kinds]}]}`. `builds_at` gives particular buildings their own list |
| `objectives` | See below |
| `triggers` | See below |

## Conditions

A condition is a JSON value:

- `"always"`, `"never"`
- `{"day": n}`: player 1's turn, day `n` or later
- `{"kills": n}`, `{"launches": n}`: opponent units player 1 has destroyed, silos launched
- `{"phase": n}` (at least), `{"phase_is": n}` (exactly)
- `{"captured": [x, y]}`: player 1 owns that building
- `{"done": id}`: that objective is done
- `{"fired": "trigger"}`; `{"wiped": "trigger"}`: every unit that trigger brought is gone
- `{"destroyed": {"owner": 2, "kind": "Tank"}}`: the action just played destroyed such a unit (both fields optional; after-action triggers)
- `{"enters": {"area": [x, y, w, h], "owner": 1, "kind": "Mech"}}`: such a unit stands in the area (`kind` optional)
- `{"all": [...]}`, `{"any": [...]}`, `{"not": ...}`

## Objectives

`{"id": 1, "text": "...", "reward": 2000, "unlocks": ["Tank"], "show": <condition>, "goal": <condition>}`

An objective is in the orders while `show` holds (default `"always"`). When `goal` holds it is done once:
`reward` goes to player 1 and `unlocks` join its build list. A `goal` of `null` marks the game's own win
condition, shown but never paid.

## Triggers

`{"id": "name", "at": "turn_start", "when": <condition>, "effects": [...], "repeat": false}`

`at` is when it's checked: `turn_start` (player 1's turn starts, the default), `enemy_turn_start`, or
`action` (after every action). A trigger fires once unless `repeat` is true. Triggers are checked in file
order, so one can enable the next in the same moment (phase triggers usually guard with `phase_is`).

Effects run in order:

- `{"news": "..."}`: a line in the page's orders. `{"line": "..."}`: what the opponent's CO says
- `{"phase": n}`: the opponent enters phase `n` (its CO, builds and income)
- `{"co": {"player": 2, "name": "Sturm"}}`
- `{"spawn": {"owner": 2, "units": [{"kind": "Lander", "at": [x, y], "cargo": ["Infantry"]}], "from_doors": false, "news": "...{units}...", "blocked": "..."}}`:
  units arrive, already moved, each on its square or the nearest free one. With `from_doors` they come out
  of free megabase doors, and none when every door is taken. `news` is added to the orders when any arrive
  (`{units}` lists them); `blocked` when other players' units on the doors kept them all in, `crowded` when
  the owner's own units did
- `{"funds": {"player": 1, "amount": 3000}}`
- `{"unlock": ["Fighter"]}`: player 1 may build these
- `{"reveal": {"region": null, "grants": [{"at": [x, y], "terrain": 94, "owner": 2}]}}`: the area in play
  changes, and buildings change hands
- `{"damage": {"owner": 1, "tiles": "doors" or [[x, y]...], "amount": 20, "min": 10, "news": "...{n}..."}}`:
  units there lose HP (of 100), never below `min`; `news` when any are hit
- `{"remove": {"owner": 2, "tiles": [[x, y]...]}}`: units there leave the game with anything they carry
  (withdrawn, not destroyed: no kill is counted)

Missions are checked on load (`Mission::parse`): a rectangular map, unknown fields refused, and every
trigger, objective and phase that's named must exist.

## Run records and the verifier

A page that plays a mission can record the run (`LocalConn.runRecord()` in `web/js/local.js`):
`{"mission": "hard-rain", "revision": 2, "log": [[action, seed], ...]}`, every action of the game in order (both
sides'; undone ones are left out), each with the luck seed the page rolled it with ("random" luck), and
the mission's `revision` as the page's engine has it (absent: 1).
`libaw::runcheck::verify` replays it from the mission's start exactly as the page's engine does (the
step, `campaign_after`, `campaign_turn_start` when the turn changes hands) and returns whether the
player won and on which day; `awbw-replay --verify-run` does the same from stdin. A move the player
could not have made (not legal, and not a traced path to a legal move's end square), a bad seed, a
move after the game's end, an unknown mission or another revision of the mission's rules is an error
(the last one says so, and `awbw-replay --verify-run` marks it `"stale": true`: the run isn't wrong, it
was played under rules the verifier no longer has). The opponent's moves are checked to be
legal steps, not to be any particular bot's: a record proves the game was played by the rules, not
who chose the moves. A host uses it to rank runs by day without trusting the page's day count.
