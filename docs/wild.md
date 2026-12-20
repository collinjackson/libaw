# Random-sample match rate

How often libaw reproduces an ordinary AWBW game end to end: the share of a fixed random sample of
AWBW replays that the replay checker passes with no mismatched turn.

![Share of sampled AWBW games the checker passes, by release](wild.svg)

- **The sample.** Sample v1 is 827 games drawn at random from the replay archive, spread evenly
  over the months from August 2022 to December 2026 (at most 20 a month, up to 6 players, any
  format). It is fixed, so every release is scored on the same games. The game list and the replays
  are kept outside this repository.
- **What counts.** A game is clean when every compared turn matches AWBW (units, buildings, funds;
  see [Replay checker](replay-checker.md)). A mismatch anywhere, or a game the checker can't read,
  counts against it. Games played on a map that has been edited since are left out, the same ones
  for every build.
- **Why it is lower than the headline 99.999%.** That figure counts rule checks; one wrong check in
  a 30-day game makes the whole game unclean here. Older replays also carry recording defects
  (missing Pipe Seam damage, ammo bugs) that no engine can match.
- **Data.** One line per scored build in
  [`metrics/wild.jsonl`](https://github.com/collinjackson/libaw/blob/main/metrics/wild.jsonl):
  counts and the three most common first mismatches. Made with `tools/wild.py`. It is recomputed at
  each release and monthly; when the archive has grown a lot a new sample (v2) is drawn and v1 kept
  for the history.
