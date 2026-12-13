# Board benchmarks and goldens

How much a big board costs the browser, with the viewer's flags that change it (`render=canvas`
against the SVG default, art set, animations, HP bars, fog), and whether the canvas board draws the
same pixels as the SVG one. CI runs both on every push to main that touches `web/`
(`.github/workflows/bench.yml`): numbers and charts in the job summary and the `bench-*` artifact.

    cargo build --release -p libaw-replay
    npm i --no-save playwright && npx playwright install chromium
    web/bench/bench.sh out/bench              # games, benchmark, goldens
    node web/bench/report.mjs --results out/bench/results.json --goldens out/bench/goldens/goldens.json --png

- `make_map.py`: a synthetic map (any size and player count; ours, CC0). `bench.sh` plays it with
  greedy bots (`awbw-replay --match`, fixed seeds) and makes game storyboards: 50x50 with 16
  players, 18x18 with 2, and 18x18 in snow.
- `bench.mjs`: DOM nodes, load to first board, per-step redraw (median, p95, and Chrome's main-thread
  time per step), zoom, JS heap; several runs per case, medians, canvas/SVG ratios.
  Each run also checks that the board's frame keeps its size through the first load (first paint,
  `libaw:board`, end; a change fails the run), and records the frames, dropped frames and long tasks
  from the first paint until the units are shown (`--combos fade`: AWBW art opened late in the game,
  units fading in against popping in).
- `elements.mjs` with `elements.html`: what one element per sprite costs, on its own: minimal
  renderers of the same bitmap board (libaw's game states, stand-in sprites) that differ only in the
  element, a `<span>` with a CSS background image (as AWBW's own pages draw a map) or an SVG
  `<image>` / `<use>`. Nodes, build, per-step update, zoom (CSS transform or resizing every span;
  the SVG viewBox), rebuild, heap; `--check` diffs their pixels and looks for seams at device scale
  1.25; `--chrome-gpu` runs the installed Google Chrome, headless, with GPU flags.
- `burst.mjs`: the same renderers when many sprites change at once (a jump across the game, a
  day's catch-up) and when hundreds to thousands slide at once (per-frame JS, CSS transitions,
  `element.animate`); `--cpu 4` slows the CPU as a phone's.
- `renderers.mjs`: should a big board's units move to WebGL? The same minimal board (same logic
  for what changes) as spans moved by left/top, by `transform` (and with `will-change`), with
  writes batched into one `requestAnimationFrame`, with a layout read after each write (layout
  thrashing), as SVG `<image>`s, on a canvas (full redraw, or dirty rectangles; sprites from one
  sheet), in WebGL2 (instanced quads, one draw call; no libraries) and with PixiJS 8 (MIT; `npm i
  --no-save --prefix web/bench pixi.js@8.23.0`, not committed), and canvas/WebGL/Pixi plus an
  invisible DOM layer (one element per unit with data attributes and ARIA labels, for userscripts
  and screen readers). Build, steps, bursts (a
  turn, 20 turns, a far jump, 1,000 and 4,000 sprites moved at once), rebuild, pan and zoom, and
  the most sprites each can slide from JS at 60 fps; main-thread time, long tasks, frames, and
  the compositor, raster and GPU threads' time from a trace. `--cpu 4`, `--phone` (phone.mjs's
  emulation), `--chrome-gpu`. Results are in issue #1.
- `anim.mjs`: animated GIF stand-ins (AWBW's frame counts and timings, `lib.mjs`
  `animatedStandIn`) against still ones, for the viewer (SVG, canvas) and the minimal renderers:
  per-step cost and what an idle board costs (main thread, frames, raster and decode work).
- `phone.mjs`: the viewer on an emulated phone (390x844 at 3x, touch, CPU 4x slower, Fast 3G
  for the first load, files gzipped): load marks, step cost, pinch and long-press responsiveness.
- `themes.mjs`: the board in light and dark, standalone and embedded (Battle Lab's `bg=`):
  screenshots, the map's pixels unchanged by the theme, and WCAG contrast of what's drawn over
  and around the board.
- `goldens.mjs`: screenshots of fixed moments in both modes, diffed pixel by pixel; the SVG ones
  also against `goldens/` (libaw's art only; `--update` writes them; make them in CI, where fonts
  match: the workflow's `update_goldens` input uploads them).
- AWBW's art is never fetched: requests to AWBW's site get stand-in sprites (`lib.mjs`), so the
  AWBW-art cases measure the same board structure without asking AWBW for anything, and no AWBW
  art is saved. No AWBW game data is used or kept.
