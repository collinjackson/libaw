# Sources

Where libaw's rules and data come from, under what terms, and what each is used for.

- **AWBW replay recordings.** Games fetched from AWBW's replay API (`load_replay.php`) and saved
  by `awbw_chart/awbw_replay_export.py`.
  - Terms: AWBW's data; private use only.
  - Used for: the ground truth for every rule.
- **[AWBW damage chart](https://awbw.amarriner.com/damage.php).**
  - Terms: AWBW's page, fetched once.
  - Used for: `data/damage.json`.
- **[AWBW CO page](https://awbw.amarriner.com/co.php).**
  - Terms: AWBW's page, read 2026-12-12.
  - Used for: CO power descriptions, checked against the recordings (Sensei's spawns:
    9 HP unwaited Infantry or Mechs on every owned, empty city).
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
- **[AWBW Colorschemes & Themes](https://greasyfork.org/en/scripts/608154-awbw-colorschemes-themes)**
  by TheFineMelody (userscript, v1.1.2 read 2026-12-05).
  - Terms: MIT (stated on its Greasy Fork page and in the script's `@license` header; checked
    2026-12-05).
  - Used for: Battle Lab's theme palettes (the five army themes, Nord, Tokyo Night) and the Dim
    map idea. Credited in Battle Lab's settings, with the MIT notice in its `docs/sources.md`.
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
    module; no code copied into libaw.
    It treats teammates as allies in team games since
    [#1](https://github.com/hevol-awbw/awbw-sim-greedy/pull/1) (merged 2026-12-31).
- **[openskill.py](https://github.com/vivekjoshy/openskill.py)** (PyPI `openskill`, 6.2.0, checked
  2026-11-28).
  - Terms: MIT (the repo's LICENSE; PyPI's license field says MIT; no runtime dependencies).
  - Used for: the bot exhibition's team-aware ratings (Plackett-Luce), as a library.
- **[Improved AWBW Music Player](https://greasyfork.org/en/scripts/518170-improved-awbw-music-player)**
  by DeveloperJose and _twiggy (source https://github.com/DeveloperJose/Typescript-AWBW-User-Scripts;
  its README, file listing and `music_player/resources.ts` read 2026-11-28).
  - Terms: the code is MIT (Greasy Fork listing and `@license` header). The audio it loads from
    https://josegperez.com/music/ is the games' own, ripped (Nintendo / Intelligent Systems), and
    not covered by that license.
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
[CLAUDE.md](https://github.com/collinjackson/libaw/blob/main/CLAUDE.md)).
- **[DefendPeace](https://github.com/ThislsAUsername/DefendPeace)** (a Java Advance Wars clone, checked
  2026-12-24).
  - Terms: MIT since 2026-11-15 (its LICENSE file, the standard text with the year and name left as
    placeholders). It had no license when first checked. Its `res/` art and audio are Nintendo's and
    are never stored here.
  - Used for: reading its AI (`src/AI/`, e.g. the JakeMan AI) to judge whether it can become an open
    bot for the arena. Nothing copied yet; anything adapted keeps its MIT notice.
- **[awbw-functional-tests](https://github.com/advancewarsbyweb/awbw-functional-tests)** (AWBW's
  public Cypress suite, checked 2026-11-29).
  - Terms: no license. There's no LICENSE file, `package.json` has no `license` field, and GitHub
    reports none, so only GitHub's terms apply: it can be viewed and forked, and contributions go
    in by pull request. Nothing from it is copied into libaw.
  - Used for: contributing tests of rules libaw found in the replays (transports, missile aim).
    libaw computes their expected values on synthetic boards. Neither direction carries replay
    data.
- **[RISC Zero](https://github.com/risc0/risc0) 3.0.x** (zkVM for the proof-of-artifice prototype;
  dependency tree walked 2026-11-29 with `cargo metadata` on `risc0-zkvm` 3.0.6 with `prove` plus
  `risc0-groth16` with `prove`: 452 crates). Note that crates.io has yanked `risc0-zkvm` 3.0.6.
  - Terms: the risc0 crates, zirgen and the `zkos-v1compat` kernel are Apache-2.0. Most of the
    other 452 crates are MIT and/or Apache-2.0, and the rest are BSD, ISC, Zlib, Unicode-3.0 or
    CDLA-Permissive-2.0. The exceptions:
    - `malachite`, `malachite-base`, `malachite-nz`, `malachite-q`, `malachite-float` 0.4.22:
      **LGPL-3.0-only**. Pulled in by `risc0-circuit-rv32im`'s `execute` feature (4.0.5 and 4.1.0)
      for the executor's bigint precompile (`execute/bigint.rs`, `bibc.rs`). Every executor and
      prover, `r0vm` included, links it. The verify-only build (`risc0-zkvm` without default
      features) does not.
    - `downloader` 0.2.8: **LGPL-3.0-or-later**, a build dependency of `risc0-circuit-recursion`
      (it fetches the recursion `.zkr` files). Used at build time only, not linked.
    - `option-ext` 0.2.0: MPL-2.0 (via `dirs-sys`, a build dependency of `risc0-build-kernel`).
  - Groth16 wrap: RISC Zero's own `stark_verify.circom` is Apache-2.0 (no circomlib includes), as
    are the `risc0/gnark` prover fork, `circom-witnesscalc` (MIT OR Apache-2.0) and arkworks. But
    the circuit is compiled with circom (GPL-3.0), the prover image's witness generator is C++
    emitted by circom (license unclear), the phase-2 ceremony ran on snarkjs (GPL-3.0), and no
    terms are stated for the ceremony outputs (zkey and verifying key; phase 1 is Hermez
    `powersOfTau28_hez_final_23`). On macOS, `risc0-groth16` proves only through an x86 Docker
    image.
  - Verdict: **not permissive all the way down.** The STARK prover and executor link LGPL-3.0
    malachite. Groth16 depends on GPL-3.0 tools and on ceremony outputs with no stated terms. The
    verify-only build (succinct receipts) is clean.
  - Used for: local prototyping only (owner's call, 2026-11-29). The LGPL malachite is accepted
    for local proving. Nothing built with it is distributed, and Groth16 is skipped in favour of
    succinct receipts. A distributed prover would need malachite replaced (it is used only for
    the bigint precompile, about 790 lines) or another zkVM.
- **[RISC Zero](https://github.com/risc0/risc0) 3.2.0** (checked 2026-12-30 with `cargo tree`; its
  security advisory GHSA-2hwm-f3w3-mqh4 affects 3.1.0 and earlier, so proofs need 3.2.0 or later).
  - Terms: unchanged from 3.0.x above. The prover and executor still link LGPL-3.0-only
    `malachite` 0.4.22, through `risc0-circuit-rv32im` 4.2.0. The verify-only build
    (`risc0-zkvm` without default features) has only Apache-2.0, MIT, BSD, Zlib, Unlicense/MIT
    and Unicode-3.0 crates.
  - Used for: libaw-zkbench's proof of a real Arena turn (`realturn/`). The verifier and the
    guest are what others need. The prover is built from source by whoever runs it.
- **[Jolt](https://github.com/a16z/jolt)** at 74452229 and pull request #2657 at 513c3ebf (a16z's
  zkVM; read 2026-12-30). MIT or Apache-2.0. Its lattice backend uses
  **[Akita](https://github.com/LayerZero-Labs/akita)** at 53305507 (MIT or Apache-2.0).
  - Used for: libaw-zkbench's experiment with a hidden module (`realturn/whiteout`), which calls
    its prover the way Jolt's own test does. Dependency tree not walked.
- **[Binary Jolt](https://github.com/a16z/binary-jolt)** at c11c8ebb (read 2026-12-30). MIT or
  Apache-2.0; its THIRD_PARTY_NOTICES names the MIT/Apache projects it adapts.
  - Used for: libaw-zkbench's speed comparison (`realturn/binary-jolt`), with a small patch to
    its benchmark driver. Dependency tree not walked.
- **[SP1](https://github.com/succinctlabs/sp1) 6.10.0** (Succinct's zkVM, the fallback; checked
  2026-11-29). The `cargo metadata` walk covers `sp1-sdk`, `sp1-prover`, `sp1-verifier` and
  `sp1-recursion-gnark-ffi`, 508 crates; the rest comes from the repo and docs.
  - Terms: the repo, the `sp1-*`, `slop-*` and `p3-*` (Plonky3) crates, and the gnark circuits
    are MIT OR Apache-2.0. The other crates are MIT, Apache, BSD, ISC, Zlib, Unicode or CC0. Not
    permissive:
    - `dynasm`/`dynasmrt` 3.2.1: **MPL-2.0** (file-level weak copyleft). Linked through
      `sp1-jit`, the executor's JIT.
    - `option-ext` 0.2.0: MPL-2.0.
    - `webpki-roots`: CDLA-Permissive-2.0.
  - No LGPL or GPL crate is linked.
  - Wraps: gnark and gnark-crypto (Consensys) are Apache-2.0, and so is
    `gnark-ignition-verifier`. But `go.mod` replaces gnark with a third-party fork
    (`github.com/p4u/gnark`), and that fork's license, ICICLE (`icicle-gnark`, the GPU Groth16
    path) and the other Go modules are not yet checked.
  - Setup: Plonk uses the Aztec Ignition SRS. Groth16 uses a circuit-specific ceremony run with
    Semaphore's tooling. No terms are stated for the circuit artifact tarballs.
  - GPU: `sp1-gpu` is CUDA source in the repo, with no license of its own stated (an optional
    NVIDIA cuPQC SDK is NVIDIA-licensed). There is no Metal or Apple GPU prover.
  - Isolation: an experimental "untrusted programs" mode, with page protection (`mprotect`
    syscall, page-protection image, untrusted memory region, trap handler). The SP1 docs call it
    experimental and assume a non-malicious program. Whether it stops ecalls from untrusted code
    is not confirmed.
  - Verdict: closer to permissive than RISC Zero (MPL-2.0 is the only copyleft, and it is weak),
    but the Go fork and the ceremony artifacts are open questions.
  - Used for: nothing yet. libaw-zkbench measured its executor.
- **[awbw.mooo.com](https://awbw.mooo.com/)**, a third-party search index of AWBW games
  (ratings, map, days, date), recommended by onetrickwolf. Each game's replay is at
  `https://awbw.mooo.com/replay/<games_id>.zip`: the same two-file zip as AWBW's own download above
  (checked 2026-11-29 on several games). The site names no operator, terms or rate limits.
  - Terms: none stated; AWBW's data, private use only. Its copy of a game can stop before the end
    (fetched while the game was still going), so only zips whose last turn has a GameOver count.
  - Used for: `tools/awbw_zip.py` reads these zips as replay-API turn files (checked against the
    API's own files for seven games: every action and storyboard the same, except that fog games'
    zips also show the cargo the API hides). `tools/fetch_mirror.py` fetches a list of ids, one
    every 5 s or slower, into the private corpus. Battle Lab's replay page fetches a game from it
    once when someone loads it (and keeps the zip privately for the corpus). Both get replays
    only from the mirror, never from AWBW (2026-11-29: to keep the load on AWBW light; an AWBW
    developer passed on that the mirror's developer doesn't mind reasonable scraping). The
    players' names come from the record's own messages (`names_in`); the one thing asked of AWBW
    is a map's terrain (`api/map/map_info.php`), which the zip lacks, once a map.
- **[AWDIY](https://aw.brqs.link/)** ("Advance Wars by Web — DIY Edition"), a browser Advance
  Wars game with an Expedition roguelike mode, campaigns and a campaign editor, run by GitHub user
  brqs (public pages read 2026-12-13).
  - Terms: closed source; no license is published, so all rights reserved.
  - Used for: survey only, nothing copied.
- **[PixiJS](https://github.com/pixijs/pixijs) 8.23.0** (npm `pixi.js`; checked 2026-12-12), a
  2D WebGL/WebGPU renderer, and the dependencies its npm package installs (MIT, except earcut:
  ISC; tiny-lru, @webgpu/types: BSD-3-Clause).
  - Terms: MIT (its `LICENSE`).
  - Used for: one renderer in `web/bench/renderers.mjs`, the "WebGL through a library" case.
    Installed into `web/bench/node_modules` for the bench only (not committed, not loaded by
    libaw's pages, no CDN).
- **Advance Wars mission guides**: [Wars World News](https://warsworldnews.com/) campaign walkthroughs
  (AW2 and Dual Strike missions), the [Let's Play Archive](https://lparchive.org/Advance-Wars-2/)
  Advance Wars 2 thread, and [StrategyWiki](https://strategywiki.org/) (search snippets only),
  read 2026-12-13.
  - Terms: Wars World News and the Let's Play Archive publish no license, so all rights reserved;
    StrategyWiki is CC BY-SA 3.0.
  - Used for: background on how the original games' Black Hole structures and pipe seams play,
    ideas only (no text or art copied).
- **[awbw-map-generator](https://github.com/npiriou/awbw-map-generator)** by npiriou (checked
  2026-12-16), a small diffusion model that generates AWBW maps, with a CLI.
  - Terms: MIT, covering both the code and the model weights.
  - Used for: generating 20x20 two-player maps for the Arena's rotation (run outside this repo;
    only its terrain IDs are used, none of its sprites). Credited per map as "Generated map
    (awbw-map-generator, seed N)".
- **[Commander Wars](https://github.com/Robosturm/Commander_Wars)** by Robosturm (checked
  2026-12-20), a moddable Advance Wars clone in C++/Qt with JavaScript game data, its own AIs
  and an AWBW replay reader.
  - Terms: LGPL-3.0 for the code (copyleft); the game's art and sound are its own and are not used.
  - Used for: its built-in AI, built and run on a separate machine (not from this repo) as an
    outside bot in map playtests, through our own adapter. Its source was read to write that
    adapter. Nothing of its code or data is copied here.
  - Also: its Normal AI and standard production are ported to Rust as a separate LGPL-3.0 arena bot,
    [commanderwars-rs](https://github.com/collinjackson/commanderwars-rs) (from 3205ace). Nothing of it
    is in libaw.
- **[TheMasterCreed/Commander_Wars](https://github.com/TheMasterCreed/Commander_Wars)** by
  TheMasterCreed (checked 2026-12-24), a fork with the Counterpoint production planner and the
  experimental "Creedfish" coordinated AI branches.
  - Terms: LGPL-3.0, as upstream.
  - Used for: four small Normal-AI fixes ported into commanderwars-rs (credited there); Creedfish
    read and measured as an outside bot on a separate machine. Nothing of it is in libaw.
- **[AWBW Power Animation](https://github.com/agmccar/AWBW-Power-Animation)** by agm (Jargon on
  AWBW) (checked 2026-12-22), a userscript that plays Advance Wars 2-style CO power animations on AWBW.
  - Terms: MIT (Copyright (c) 2026 Jargon). Its art and sounds (a separate repository,
    agmccar/AWBW-Power-Animation-Sprites) are Nintendo's and are not stored here.
  - Used for: `web/js/powanim.js` adapts its burst families, frame timings, flash curves, overlay
    drift and outline pulse (its MIT notice is kept there). Which units a power works on is the
    engine's, not the script's table. The viewer's "AW2 art" mode loads the sprites and sounds from
    the sprite repository at view time, credited where the setting is.
