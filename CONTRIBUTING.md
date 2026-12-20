# Contributing to libaw

libaw is a rules engine compatible with Advance Wars By Web (AWBW). Its one job is to do exactly
what AWBW does, so **the most valuable contribution is a rules bug**: a place where the engine and
AWBW disagree, reported or fixed. You don't need to know Rust to find one, only AWBW.

Thank you for helping. This guide covers how.

## Code of conduct

libaw follows the [Rust Code of Conduct][rust-coc]. It is the minimum we expect from everyone
in issues, pull requests and discussions. To report a problem, contact a maintainer privately.

## The one rule: behaviour, never AWBW's code

libaw is written clean-room. Every rule comes from what AWBW visibly *does*: recorded games,
AWBW's own pages, the damage calculator, the wiki, a test game you played. Please never paste,
quote or paraphrase AWBW's source code in an issue, a case or a pull request, and never use it to
write a fix. A contribution built on it can't be accepted. Describe what happens, with numbers.

## Ways to contribute

1. **Report a rules bug.** Open a "Rules mismatch" issue: the AWBW game and turn (or how you saw
   it), what AWBW did, and what the engine does if you know. Numbers help most: HP, funds, tiles.
2. **Write a rules case.** A rules case is a small JSON file in `crates/engine/tests/cases/`: a
   position, one action, and what AWBW does with it. It fails `cargo test` until the engine is
   fixed, so it is both the report and the test. Format and a template:
   [docs/rules-cases.md](docs/rules-cases.md). The quickest way to make one is from a replay turn
   (`awbw_turn_file`).
3. **Fix a rules bug.** Make a failing case pass without breaking any other (see below).
4. **Add evidence to an open issue.** Another game where the same thing happens, or one where it
   doesn't, often settles a rule.

Larger changes (a new client, a change to the socket API, a refactor) are welcome too; please open
an issue first so we can agree on the shape before you spend the time.

## Fixing a rules bug

1. Start from a failing rules case, yours or one from an issue.
2. Make the change. The rules live in `crates/engine/src`: `actions.rs` (legal actions), `sim.rs`
   (applying them), `combat.rs` and `rules.rs` (damage, movement, terrain), `co.rs` (CO effects),
   `fog.rs` (vision).
3. Check it:

       cargo test --release                  # every rules case and unit test

   Match the style of the code around your change.

   If you have recorded games, run the replay checker before and after your change: a rules fix
   should fix games without breaking others.

       ./target/release/awbw-replay DATA/replays/game-* --examples 3

   Recordings come from AWBW's replay API (`tools/fetch_replays.sh` fetches them, politely, at a
   few seconds a request) and are not kept in this repository. Without them, say so in the pull
   request and a maintainer will run the check.
4. Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md): the rule in plain words,
   the evidence (a public AWBW game ID or aggregate numbers) and the change in replay match rate
   if you measured it.
5. Open a pull request that says which rule it changes and the evidence: the AWBW game and turn,
   the damage calculator, or a test game.

Keep a pull request to one rule where you can; small ones are reviewed fastest. Documentation
fixes are welcome in their own pull request.

## The random-sample match rate

Maintainers recompute the [random-sample match rate](https://collinjackson.github.io/libaw/wild.html)
(`tools/wild.py run`, then `tools/wild.py chart`) at each release and once a month, and commit the
new line in `metrics/wild.jsonl`. When the replay archive has grown a lot, draw a fresh sample
(sample v2) and score it alongside the old one; keep v1 so the history stays comparable.

## Review

Expect questions: most are about evidence, since a rule that matches one game can break another.
That is a normal part of the process, not a judgement of the work. Please keep reviews kind in
both directions.

If a pull request stalls, ask its author before taking it over, and credit them when you do
(`Co-authored-by:` in the commit message).

## Versions and releases

All the crates share one version (`[workspace.package]` in `Cargo.toml`), and
[CHANGELOG.md](CHANGELOG.md) records every release. Below 1.0:

- **MINOR** for any change that can change the result of a game or a replay check (rule fixes,
  damage and luck, movement, new mechanics), and for breaking API changes.
- **PATCH** for changes that can't: tooling, docs, faster code with identical results, new APIs.

This matters because a rated game and a rerun of it must use the same rules: a rule fix can
change an outcome, so a rated game names the engine version it was played under.

The `v0.1.1` to `v0.1.10` tags were put on past commits after the fact, so they don't follow
the MINOR rule; the scheme applies from `v0.2.0` on.

To cut a release, a maintainer runs `tools/release.sh X.Y.Z` on an up-to-date `main`. It sets
the workspace version, turns `## [Unreleased]` into a dated `## [X.Y.Z]` section, commits and
tags `vX.Y.Z`. Then check the notes, `git push origin main vX.Y.Z`, and make a GitHub release
from the tag with that section's notes: the script writes them to `target/release-notes-vX.Y.Z.md`
and prints the `gh release create` command, so the release page and the CHANGELOG always match.

## Bots

Any bot can play on libaw: through the HTTP bot contract
([docs/eval-harness/CONTRACT.md](docs/eval-harness/CONTRACT.md)) or the WebSocket API
([docs/socket-api.md](docs/socket-api.md)). A public leaderboard that rates bots on AWBW's scale is
planned; open-source bots, bots whose code you'd share privately and bots behind an API will all
be welcome on it.

## License

By contributing, you agree that your contributions are dual-licensed under the MIT license and
the Apache License, Version 2.0, as described in the [README](README.md#license), without any
additional terms or conditions.

[rust-coc]: https://www.rust-lang.org/policies/code-of-conduct
