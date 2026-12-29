# Changelog

All notable changes to libaw are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and libaw uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) with one version for the whole
workspace (engine, replay checker, server and WebAssembly crates).

## Versioning

libaw is a rules engine, so the version says whether a game can come out differently:

- **MINOR** (0.x.0): any change that can change the result of a game or a replay check. Rule
  fixes, damage and luck, movement, vision, CO powers, new mechanics. Breaking API changes also
  bump MINOR while libaw is below 1.0.
- **PATCH** (0.x.y): changes that can't. Tooling, docs, faster code with identical results,
  new APIs that leave existing behavior alone.

Why it matters: a rated game, and anyone rerunning it to check the referee, must use the same
rules. A rated game names the engine version it was played under, and a rerun uses that version.
Replay-check results are kept with the version that made them (`awbw-replay --version`; the
checker's report starts with `engine: libaw X.Y.Z`).

Each rule-fix entry says the rule in plain words, the replay evidence (aggregate numbers, or a
public AWBW game ID), and the change in replay match rate when it was measured.

## [Unreleased]

### Docs and metrics

- **Random-sample match rate** ([docs/wild.md](docs/wild.md), `tools/wild.py`): each release
  scored on one fixed random sample of 827 AWBW games (798 checkable). Share of games with no
  mismatched turn: 58% at v0.1.2, 66% at v0.1.6 to v0.1.9, 82% at v0.1.10 and v0.2.0.

### Rules (checked against recorded games)

- **No CO has no power meter:** fights don't charge it; it stays at 0. AWBW's records of "No CO"
  games keep it at 0 (e.g. 1331723, 1344373). In a sample of 2,900 games from August 2024 on,
  this was the most common first mismatch (11 games); all 11 now match.

### Tools and APIs

- `awbw-replay --legal`: a turn file on stdin gives the legal actions of the player to move, with each
  build's cost and each attack's damage and counter ranges, or the position after one of them. For
  servers that offer a bot choices rather than ask it for an action.
- Match runner (`awbw-replay --match`): `MATCH_STRIKES=FILE` writes one JSON line per refused
  reply (an illegal action, or an agent error): the seat, day, storyboard turn and step, the
  engine's reason, the action sent, the number of legal actions and the turn file the agent saw.
  For tracking down where a bot's rules disagree with the engine's.
- Match runner: `MATCH_ILLEGAL_WAITS=1` keeps a bot's turn going after an illegal action (off by
  default, and then nothing changes). An illegal move makes its unit wait, at the end of the path
  it asked for when it may stop there, else in place; an illegal build or power is ignored and the
  bot is asked again. The 6th illegal answer in a turn ends it. Each is still counted and in
  `MATCH_STRIKES`, with what the referee did (`did`) and where in the turn's storyboard
  (`story_step`).
- Replay zips (`tools/awbw_zip.py`) with the word `Array` where an action should be (AWBW lost
  the action when it saved the replay; seen in games from 2022 to January 2024, e.g. 995769)
  now read: the action becomes `{"action": "Lost"}` and the checker skips that one turn ("the
  replay lost an action") instead of the whole game failing to convert. In a sample of 827
  mirrored games, this made 22 games checkable.
- Replay zips that split a player's turn over two lines (the rest of the turn, often one action
  or a tag game's Tag, on a line of its own numbered with the next day; e.g. 1271380, 1386777)
  read: the lines are joined when the result lines up with the snapshots turn by turn, instead
  of failing with "N snapshots but N+1 turns". An End whose turn-change info is an error message
  and a Build of a null unit also become lost actions. In a sample of 2,900 games from August
  2024 on, this made 8 more games checkable.
- Replay zips where a booted player's turn has a snapshot but no line of actions: every later turn
  was read against the wrong snapshot when the counts still fit (one snapshot more than turns, as
  in a game still going). Turns are now matched by player and day, not only counted. In a sample of
  40 finished free-for-alls with many players, this changed 15.

## [0.2.0] - 2026-12-20

The first tagged release. It covers everything since the project began (2026-11-04).

At this release, **all 15,021 compared turns in 504 recorded AWBW games match (100%)**, across
six fixed sets of public games (Global League standard and fog, plus team games), with
6,847,513 individual checks passing. The first commit matched 84% of turns on the sets that
existed then. Every recorded move, attack, capture, build and Pipe Seam attack is offered by
the legal-action generator, and all 1,367 recorded CO power activations reproduce.
On a wider set of 5,448 recorded games (standard, high-funds, fog and team), 99.999% of about 71
million checks match (measured 2026-12-13; see the README).

### Rules (checked against recorded games)

- **Combat:** the damage formula in exact integer arithmetic that gives AWBW's results, including
  its rounding to one decimal; machine-gun damage when out of ammo; counterattacks, including
  Sonja's Counter Break (defender strikes first); Pipe Seam damage and rubble (all 2,241 recorded
  seam hits match); terrain defense kinds (a bridge isn't a road, an empty silo isn't a plain).
- **Movement and weather:** weather move costs, Sturm's flat move cost, Drake's naval range,
  Sami's transport bonus, transports dropping cargo in place, fuel use and crashes (an adjacent
  APC refuels first), dived Subs and hidden Stealths.
- **Economy and turn start:** income, property repairs (exact HP, all or nothing, at the owner's
  CO price), resupply before sinking, Join refunds, War Bonds, Black Boat repairs, supply that
  reaches cargo, unit and capture limits, per-game unit bans.
- **CO powers:** day-to-day abilities for every CO, the power meter (charge, cost growth, cap),
  and the instant effects of every power: heals, missiles (AWBW's aim, the 0.1 HP floor), Von
  Bolt's stun, Sensei's spawns, Kindle, Colin, Sasha, Hachi and the rest.
- **Captures and endings:** capture reset on death, a captured HQ becomes a City, several HQs
  (losing any one eliminates), elimination by rout when the last unit is lost.
- **Fog of war:** vision matches every recorded turn's fog, including traps, blocked unloads,
  discovered units and buildings, Sonja's power vision, and hidden HP shown as unknown.

### Tools and APIs

- Replay checker (`awbw-replay`): per-turn checks, step parity through `sim::step` (`--step`),
  AWBW's Z-engine games and games on later-edited maps scored apart, `--version`.
- Simulator, legal-action generator (`is_legal`, `unit_actions`, `build_menu`), canonical
  per-seat observations, a match runner, storyboards and a replay viewer.
- `libaw-server` (WebSocket socket API v1) and the engine in WebAssembly; the engine builds
  without `std`.

## [0.1.x] - retroactive

These tags were put on past commits after the fact (on 2026-12-20), about one per development
step, so the replay match-rate history can name them. They don't follow the MINOR rule above:
nearly every one changed rules. The crates said 0.1.0 at all of them.

- **[v0.1.10](https://github.com/collinjackson/libaw/commit/cf803d8)** (2026-12-14): Pipe Seam rubble and HP rules, Piperunners repaired on cities, ammo
  below 0, several HQs (losing any one eliminates), Black Boat and Join prices, Sensei's spawned
  units; games on edited maps scored apart. The first version with every turn of the six fixed
  replay sets matching.
- **[v0.1.9](https://github.com/collinjackson/libaw/commit/808f712)** (2026-12-06): the weather setting (Clear, Rain, Snow, Random), Lab units, no builds
  at the unit limit.
- **[v0.1.8](https://github.com/collinjackson/libaw/commit/4ee0516)** (2026-11-28): attack range from where the unit stands, cargo of cargo lost with its
  transport, Resign as on AWBW (team games: own turn only), HQ capture in 3-player games.
- **[v0.1.7](https://github.com/collinjackson/libaw/commit/f8dc351)** (2026-11-25): no Join to or from a loaded transport, silo launches at any tile, no
  Md. Tank machine gun against a Md. Tank.
- **[v0.1.6](https://github.com/collinjackson/libaw/commit/6345269)** (2026-11-15): no unit limit by default, hidden HP loads as unknown, Javier's Com
  Tower bonus; the engine builds without `std`; typed unit and CO data.
- **[v0.1.5](https://github.com/collinjackson/libaw/commit/a1976a9)** (2026-11-11): the rules review: AWBW's rounding to one decimal, property repairs
  all or nothing, missile aim and the 0.1 HP floor, Urban Blight, unit and capture limits,
  rout when the last unit is lost, Counter Break counters, hidden units out of sight without
  fog, per-game unit bans.
- **[v0.1.4](https://github.com/collinjackson/libaw/commit/3946078)** (2026-11-07): step parity through the simulator; drop cargo in place, dive and hide,
  silo launches, deletes; damage in exact integer arithmetic; CO prices for repairs, meter
  charge and Join refunds; supply credited to a standing APC.
- **[v0.1.3](https://github.com/collinjackson/libaw/commit/b114d08)** (2026-11-05): fog of war (vision, traps, discovered units, Sonja's power vision),
  Sonja's Counter Break, machine guns out of ammo, Drake's naval defense, Sturm's move cost,
  Sami's transport bonus, captured HQ becomes a City, Pipe Seam damage rounding.
- **[v0.1.2](https://github.com/collinjackson/libaw/commit/9a3c80f)** (2026-11-04): supply, ammo, capture reset on death, weather move costs, Pipe Seams
  and rubble, terrain defense kinds, CO day-to-day abilities, the power meter and every CO
  power's instant effects (missiles, Von Bolt's stun, Sensei), the simulator and legal actions.
- **[v0.1.1](https://github.com/collinjackson/libaw/commit/8aa05e0)** (2026-11-04): first commit. Engine skeleton, data tables and the replay checker.

[Unreleased]: https://github.com/collinjackson/libaw/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/collinjackson/libaw/releases/tag/v0.2.0
[0.1.x]: https://github.com/collinjackson/libaw/tags
