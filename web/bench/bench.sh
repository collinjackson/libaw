#!/usr/bin/env bash
# Makes the benchmark games (synthetic, fixed seeds) and runs the board benchmark and goldens.
#   web/bench/bench.sh [OUT_DIR]        (default out/bench)
# Env: SKIP_BENCH=1 / SKIP_GOLDENS=1, BENCH_ARGS / GOLDEN_ARGS passed on, AWBW_REPLAY (the binary).
# Needs node and Playwright (npm i playwright; npx playwright install chromium), python3, and
# libaw's replay tool (cargo build --release -p libaw-replay).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$HERE/out/bench}"; mkdir -p "$OUT/games"
BIN="${AWBW_REPLAY:-$HERE/target/release/awbw-replay}"
game() {   # name width players seed days [env...]
  local name=$1 w=$2 n=$3 seed=$4 days=$5; shift 5
  [[ -f "$OUT/games/$name.json" ]] && return
  local tmp; tmp=$(mktemp -d)
  python3 -I "$HERE/web/bench/make_map.py" "$w" "$n" "$seed" > "$tmp/start.json"
  local seats; seats=$(python3 -c "print(','.join(['greedy']*$n))")
  # MATCH_SECRET fixes the run's luck key, so the same seed makes the same game on every machine.
  env "$@" MATCH_SECRET=1 MATCH_TURNS="$tmp/turns" "$BIN" --match "$tmp/start.json" --seats "$seats" 1 "$days" "$seed" > /dev/null 2>&1
  "$BIN" --game-storyboard "$(ls -d "$tmp"/turns/*/ | head -1)" > "$OUT/games/$name.json" 2>/dev/null
  rm -rf "$tmp"
  echo "made $name ($(du -h "$OUT/games/$name.json" | cut -f1))"
}
game g16-50x50 50 16 7 30
game g2-18x18 18 2 7 30
game g2-snow-18x18 18 2 8 12 MATCH_WEATHER=snow
[[ -n "${SKIP_BENCH:-}" ]] || node "$HERE/web/bench/bench.mjs" --games "$OUT/games" --out "$OUT/results.json" ${BENCH_ARGS:-}
[[ -n "${SKIP_GOLDENS:-}" ]] || node "$HERE/web/bench/goldens.mjs" --games "$OUT/games" --out "$OUT/goldens" ${GOLDEN_ARGS:-}
