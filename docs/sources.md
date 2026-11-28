# Sources

Where libaw's rules and data come from, under what terms, and what each is used for.

- **AWBW replay recordings.** Games fetched from AWBW's replay API (`load_replay.php`) and saved
  by `awbw_chart/awbw_replay_export.py`.
  - Terms: AWBW's data; private use only.
  - Used for: the ground truth for every rule.
- **[AWBW damage chart](https://awbw.amarriner.com/damage.php).**
  - Terms: AWBW's page, fetched once.
  - Used for: `data/damage.json`.
- **[AWBW-Replay-Player](https://github.com/DeamonHunter/AWBW-Replay-Player).** Its
  `AWBWApp.Resources/Json/` files for tiles, buildings, units and COs; the commit used is in
  `data/replay-player/COMMIT`.
  - Terms: MIT (`data/replay-player/LICENSE`).
  - Used for: terrain ids, movement costs, defence and unit stats.
- **[AWBW Ghost Input](https://greasyfork.org/en/scripts/604828-awbw-ghost-input)** by onetrickwolf
  (userscript, v0.8.8 read 2026-11-26).
  - Terms: MIT (stated on its Greasy Fork page and in the script).
  - Used for: how AWBW's game page receives live spectator updates, so Battle Lab's relay can
    follow a game as it's played. Its look (arrows, cursor) is credited in Battle Lab's settings.
- **AWBW wiki.**
  - Terms: CC BY-SA (fandom).
  - Used for: rule descriptions, not copied text.
- **Rule clarifications.** Plain-language descriptions of behaviour and test cases, with no AWBW
  source code.
  - Terms: shared privately for this project.
  - Used for: details recorded games can't settle, such as damage rounding, counterattack bonuses
    and rarely used CO powers (from 2026-11-11). The full list, fixed and open, is in the
    [rule findings](awbw-rule-findings.md).

- **[awbw-sim-greedy](https://github.com/hevol-awbw/awbw-sim-greedy)** and its engine
  **[awbw_sim](https://github.com/hevol-awbw/awbw-engine)** (hevol-awbw).
  - Terms: MIT (both).
  - Used for: an opponent bot in libaw-arena and in bot exhibitions, run only as a sandboxed
    module; no code copied.
- **[openskill.py](https://github.com/vivekjoshy/openskill.py)** (PyPI `openskill`, 6.2.0, checked
  2026-11-28).
  - Terms: MIT (the repo's LICENSE; PyPI's licence field says MIT; no runtime dependencies).
  - Used for: the bot exhibition's team-aware ratings (Plackett-Luce), as a library.

Not used, by rule: `carsonhu/awbw-ai` (clean room, see
[CLAUDE.md](https://github.com/collinjackson/libaw/blob/main/CLAUDE.md)) and `DefendPeace` (no
license).
