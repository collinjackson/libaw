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
- **[Improved AWBW Music Player](https://greasyfork.org/en/scripts/518170-improved-awbw-music-player)**
  by DeveloperJose and _twiggy (source https://github.com/DeveloperJose/Typescript-AWBW-User-Scripts;
  its README, file listing and `music_player/resources.ts` read 2026-11-28).
  - Terms: the code is MIT (Greasy Fork listing and `@license` header). The audio it loads from
    https://josegperez.com/music/ is the games' own, ripped (Nintendo / Intelligent Systems), and
    not covered by that licence.
  - Used for: FlakIntelligence's recap and reel soundtracks (`service/sound.py`, private). These
    use its effect names and its rules for which unit makes which sound and which CO gets which
    theme. Each file is fetched once into the service's private cache and archive, and never
    committed. The music is opt-in (`music: "awbw_music_player"`). By default recaps use CC0
    music, because Content ID flags game music. Using the effects, and the music when opted in,
    as incidental background to the video is Collin's fair-use call (2026-11-28).
- **[AWBW Replay Player](https://github.com/DeamonHunter/AWBW-Replay-Player)**, source (MIT), read
  2026-11-28 for how it downloads a replay:
  - `AWBWApp.Game/UI/Interrupts/GetNewReplayInterrupt.cs`: `GET
    https://awbw.amarriner.com/replay_download.php?games_id=N` with a logged-in `PHPSESSID`
    cookie, from `logincheck.php`.
  - It works for finished games only. AWBW deletes replays after some weeks.
  - The response is a zip of two gzipped, PHP-serialized files: the game state (`O:8:"awbwGame":`)
    and the actions (`p:`), per `AWBWApp.Game/API/Replay/AWBWJsonReplayParser.cs`.
  - Not used. It needs an account login, which the service doesn't have, and a PHP-serialization
    parser. A finished game's refetch stays per turn through `load_replay.php`. That is one
    request per turn, once per game (`reel_api.unfog`).
  - Read again 2026-11-29 (shallow clone at `3ccbc60`, not built or run) for feature ideas only:
    `README.md`, `API/Replay/AWBWJsonReplayParser.cs`, `ReplayPostProcessor.cs`,
    `API/Replay/Actions/AttackUnitAction.cs`, `Game/Logic/ReplayController.cs` (fog view, Sonja
    HP), `UI/Replay/StatsHandler.cs` and `StatsPopup.cs`, `Input/AWBWAction.cs`,
    `AWBWConfigManager.cs`. It is a playback viewer, not a rules engine. No code or assets taken.

Not used, by rule: `carsonhu/awbw-ai` (clean room, see
[CLAUDE.md](https://github.com/collinjackson/libaw/blob/main/CLAUDE.md)) and `DefendPeace` (no
license).
- **[awbw-functional-tests](https://github.com/advancewarsbyweb/awbw-functional-tests)** (AWBW's
  public Cypress suite, checked 2026-11-29).
  - Terms: no licence. There's no LICENSE file, `package.json` has no `license` field, and GitHub
    reports none, so only GitHub's terms apply: it can be viewed and forked, and contributions go
    in by pull request. Nothing from it is copied into libaw.
  - Used for: contributing tests of rules libaw found in the replays (transports, missile aim).
    libaw computes their expected values on synthetic boards. Neither direction carries replay
    data.
