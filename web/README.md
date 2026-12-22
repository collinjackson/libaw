# libaw web client

A static browser client for `libaw-server` (docs/socket-api.md): lobby, board, play, spectate.
Plain HTML/JS/CSS, no build step. Serve the repo root so the page can read `../data/*.json`.

    cargo run --release -p libaw-server -- 127.0.0.1:8765
    python3 -m http.server 8000 --bind 127.0.0.1      # from the repo root
    open http://127.0.0.1:8000/web/                    # Connect, Create, Play / Watch

Playing: click a unit to see where it can go (blue) and what it can hit (red). Click a blue tile for
its action menu, or a red one to fire. Click your base, airport or port to build. Esc cancels, E
ends the turn. The URL keeps `?server=&game=&seat=`, and the seat's token is kept in
localStorage, so a reload takes the seat back.

- `assets/`: libaw's original art, drawn by `assets/make_sprites.py` (CC0,
  `assets/LICENSE.md`). Team colours come from CSS variables.
- `states/skirmish.json`: an original two-player map at day 1 (`states/make_skirmish.py [CO1] [CO2]`).
- `parity.html` + `parity.json`: UI feature parity with AWBW's game page.
- `replay.html` + `js/replay.js`, `js/story.js`, `js/art.js`: play a turn's storyboard in libaw art or
  AWBW's (loaded from AWBW's site); `capture.mjs` records it as GIF/MP4. See docs/storyboard.md.
  With `?game=` it plays a whole game (`js/game.js`): step by action or turn, a timeline, funds,
  and fog as any player or team sees it (docs/replay-viewer.md#a-whole-game).
  CO power animations (`js/powanim.js`, `&powanim=off|simple|aw2`, the Powers menu): a burst on
  each unit the power works on (the engine's board before and after it, so `pkg/` makes them
  exact), flashes, an overlay for some COs, and the powered player's units' outlines pulse.
  Simple (the default on libaw's art) is libaw's own drawing; AWBW Power Animation (aw2, the
  default on AWBW's art) loads agm's sprites at view time (none stored here).
  Stepping cuts one; scrubbing or playing faster than 2.5x skips them.
- `test/headless.mjs`: plays a game against a running server using the page's own modules
  (`node web/test/headless.mjs ws://127.0.0.1:8765`).

## Practice (`practice.html`)

A shooting gallery for learning the game, on the planner's in-page engine: the engine's own small
map (`libaw::practice::sandbox`, ours, CC0) with your units, a base, airport and port and 50,000 G,
and a mix of enemy targets (ground, air, a Lander) standing in reach. Tap a unit for its move (blue)
and fire (red) range, a red tile for the damage forecast (the luck range) and Fire; tap a factory to
build anything. End turn: the targets pass (a bot that only ends its turn) and it's your turn again.
After every action the engine's `practice::keep_going` restocks the board: no one is ever out, the
targets come back when all are down (or each turn, a checkbox), and funds top up each turn (another).
Tap a target for its ranges. The Units card shows any unit's stats and, by the engine
(`practice::matchup`) with the chosen COs, the damage it deals to and takes from every unit.
Options: `?co=`, `?target_co=`, `?art=awbw|libaw`, `?theme=light|dark`, `?host=1` (no brand or
footer, for a host page's frame); a host switches the tileset in place with
`postMessage({type: 'libaw-art', art})` and the theme with `libaw-theme` (js/theme.js).

The campaign keeps its run in the browser (localStorage `libaw-campaign-run-MISSION`: the seed and
every action with its luck seed, the run record a host can also verify). A reload plays the list
again in the engine (`js/local.js` `restore`), so the position, the orders and Undo come back;
Reset clears it, and a save the engine no longer accepts is dropped.

`?playtest=1` (for a host's hidden mission list) opens any mission in `js/campaign.js` `MISSIONS`
by `?mission=ID`, whatever is unlocked. Such a run is saved apart
(`libaw-campaign-run-playtest-MISSION`), keeps no best day and unlocks nothing, the top bar says
"playtest", and the page's messages to its host carry `playtest: true`.

On a touch screen the page itself never zooms (`touch-action`): a pinch on the board zooms the map
(up to 3x; `Board.setZoom` moves the board's viewBox), one finger pans a zoomed map, and pinching
in or "Whole map" goes back. The top bar and the menus' bottom sheet stay where they are at their
own size; their text is in rem, so it follows the reader's text size (on iOS the system's, through
`-apple-system-body`).

    node web/test/practice.mjs                         # the sandbox in the page's engine
    node web/test/restore.mjs                          # a saved campaign run comes back the same

## Move planner (`planner.html`)

The same board with the engine running in the page as WebAssembly (`js/local.js` stands in for
the server): load a position (a bundled state or an AWBW turn file), then play the turn out by the
rules: moves, attacks (damage range shown first, then rolled), counters, captures, builds, powers.
Undo (U) and Reset go back; ending the turn hands the board to the next player, so one person
can try a turn and the reply. Luck: random, average, best or worst for the attacker. No AI hints.

With a game loader (`data-game-api` on the body, pointing at a service that reads AWBW's public
game pages), an AWBW game id
loads its current position, or with a turn like `18.0` (day 18, first player; `18.1` the second)
the start of that turn from AWBW's replay. Links: `?game=ID&turn=18.0`.

    wasm-pack build crates/wasm --release --target web --out-dir ../../web/pkg
    python3 -m http.server 8000 --bind 127.0.0.1      # from the repo root
    open http://127.0.0.1:8000/web/planner.html
    node web/test/planner.mjs                          # engine checks: luck modes vs preview, undo, reset
