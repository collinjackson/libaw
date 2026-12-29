# Replay viewer

`web/replay.html` plays one turn of a game on the board: every move, attack, capture and build
in order, with the damage the game recorded. It runs in the browser with no build step, and
`web/capture.mjs` records it as a GIF or MP4 for sharing.

The viewer plays a [storyboard](storyboard.md), which is one turn as JSON.

## 1. Make a storyboard

From a recorded AWBW turn (a turn file as the replay checker reads them: the board at the turn's
start plus the actions taken in it):

    cargo run --release -p awbw-replay -- --storyboard TURN.json > web/turn.json

Any program can write a storyboard instead: the [format](storyboard.md#format-version-1) is
small, and a bot server can save its own games this way.

## 2. Open it

Serve the repo root, so the page can read `data/*.json` beside it, then open the page with the
storyboard's address:

    python3 -m http.server 8000 --bind 127.0.0.1      # from the repo root
    open 'http://127.0.0.1:8000/web/replay.html?sb=turn.json'

The `sb` address is relative to the page (`web/`), or a full URL.

Controls: **Play** runs the turn, the slider scrubs through it, and **Follow the action** zooms
the camera onto each move. The art menu switches between libaw's own sprites and AWBW's. **Armies**
redraws a player as another army, for contrast (`armies=` below).

On the board: hover or tap a tile for its tip (a tap is one finger, still, under 300 ms); press and
hold a unit for its ranges. Pinch (or a trackpad's pinch) zooms the board, one finger then pans
it, and a double tap or **Fit** shows the whole board again (the camera waits while zoomed). At the
whole board, one finger scrolls the page as usual.

URL options:

| Option | Meaning |
|---|---|
| `sb=URL` | The storyboard to play (required, or `game=` below). |
| `art=libaw` or `art=awbw` | Which sprites to draw (default `libaw`). |
| `camera=1` | Start with "Follow the action" on. |
| `capture=1` | Hide the controls, for recording. |
| `embed=1` | Only the board, filling the frame (for an iframe in a host page): no header, controls, timeline, Fit or status line, decided before the page renders, so none of them flashes. The host needs no CSS of its own. |
| `bg=COLOR` | With `embed=1`: the frame's background, any CSS color (`%230b0d11`, `rgb(...)`, a name; anything else is ignored). A host changes it in place with `postMessage({type: 'libaw-bg', bg})`. |
| `power=0` | No CO power banner over the board. |
| `fade=1` | With `capture=1` on a page that isn't being recorded (an embed without controls): units still fade in as their AWBW sprites arrive on the first load (otherwise a capture shows them without a fade). Never with reduced motion. |
| `theme=light`, `dark`, `auto` | The viewer's chrome (tile tips, the ghost's menus and damage boxes, the weather badge, the header, controls and a reel's captions): `auto`, the default, follows the system's `prefers-color-scheme`; with `capture=1` the default is `dark`, so recordings keep their look. The map, sprites and army colours never change. A host page switches it without a reload: `frame.contentWindow.postMessage({type: 'libaw-theme', theme: 'light'}, '*')`. Its colours are CSS variables (`--ov-*`, `--screen`) in `web/style.css`. |
| `tip=0` | No tile tip: hovering or tapping a tile doesn't show its unit and terrain. |
| `ghost=1` | Act out each step first, as the player's cursor and menus would (below). |
| `damage=1` | With the ghost, show the damage box (damage and counter ranges) while the cursor is on an attack's target. Off by default: it's only up for a moment. |
| `armies=bm,os` | Draw each seat (in turn order) as that AWBW army instead of its own, like AWBW's army override for players who can't tell two armies apart. Leave one blank to keep it (`,os`). `ID:code` names a player by id, or by seat number from 1 (`2:bm`). Codes are AWBW's (`os`, `bm`, `ge`, `yc`, `bh`, `rf`, `gs`, `bd`, `ab`, `js`, `ci`, `pc`, `tg`, `pl`, `ar`, `wn`, `aa`, `ne`, `sc`, `uw`). Works with both art sets: libaw's draws the player in that army's color. The **Armies** menus in the controls set it in place and keep it in the address; **High contrast** (1v1) picks Orange Star against Blue Moon. A host switches it without a reload: `postMessage({type: 'libaw-armies', armies: 'os,bm'})`. |
| `ghostpace=K` | The ghost's segments K times as long (`0.5` twice as fast, `0` no ghost). |
| `overlap=S` | Moves run at once, each S seconds after the one before (as fast-paced videos of a turn show them); a move whose tiles meet a running shot's waits for it, and attacks, captures and the rest stay one at a time. Shots hold only briefly. Ignored with `ghost=1`. |
| `render=canvas` | Paint the terrain and the fog each on one `<canvas>` (in the board's SVG, covering what's on screen at the screen's resolution) instead of an SVG element or more per tile: a 50x50 map drops from thousands of elements to a handful. Units, HP bars, marks, the cursor and effects stay SVG. In canvas mode AWBW's animated terrain GIFs show their first frame. Benchmarks and pixel comparisons with the SVG board: `web/bench/`. |
| `cloud=1` | A fog game shown whole (e.g. a bot game): a soft grey cloud over what the player to move can't see, units there (and hidden ones) dimmed. Needs `pkg/`. In a whole game, only in its All view: each turn its mover's sight. |

### The ghost (`ghost=1`)

After [AWBW Ghost Input](sources.md) (onetrickwolf, MIT), whose behaviour and timings it follows
in libaw's own drawing: one cursor for the whole turn glides to each unit (Ghost Input's mouse
timing, 0.12 to 0.7 s by distance), shows its move range and traces the path arrow, and after the
move opens the menu the player saw at the destination (Fire, Unload, Repair, Supply, Hide or
Unhide, Capt, Launch, Explode, Delete, Wait, in AWBW's order; a Load or Join alone), hovers the
choice and presses it. Then, by what the unit did:

- **Fire**: the targets in red, the cursor glides to the one hit, and a damage box shows the
  damage the shot could do (lowest to highest luck) and the counterattack's.
- **Unload**: AWBW drops cargo only from where a transport stands, so a transport that moved
  waits first and is clicked again (a menu of Unload alone), then the cargo list, then the
  landing tiles with the cursor going to the drop. The cargo rolls out of the transport.
- **Build**: the cursor on the base, then its build menu (every unit it makes at the player's
  prices, cheapest first, the ones they couldn't afford greyed) with the bought unit pressed.
- **Black Bomb**: the blast area (3 tiles), its own tile pressed; the blast hits every unit in it.
- **Missile silo**: the cursor goes to the target with the 2-tile blast area following it,
  presses it, and a one-option menu (Fire Silo) confirms.
- **Black Boat**: green squares on the units beside it, the repaired one pressed.
- **Supply, Hide, Unhide, Delete, Capt, Join, Load**: just the menu's choice.

Ranges, menus, damage boxes, build menus and landing tiles come from libaw's engine in the page
(`web/pkg`, built with `wasm-pack build crates/wasm --release --target web --out-dir ../../web/pkg`).
Without it the ghost plays the same way, showing less: no ranges or damage boxes, menus with the
choice, Wait and what the unit alone tells. The cursor hides 4 seconds after the turn's last step
is drawn, and comes back with the next frame before the end.

The ghost makes a turn about twice as long as without it. A page that falls behind (a newer turn
waiting) can speed it up while it plays, the way Ghost Input does when its queue backs up (full
speed under 1 s behind, 0.6 under 2 s, 0.35 under 3.5 s, then none):

    const r = frame.contentWindow.__replay;
    pos = r.ghostPace(0.35, pos);   // returns where pos is in the new timeline, drawn there
    // ...and r.ghostPace(1, pos) once caught up

`ghostPace(pace, t)` lays the timeline out again with the ghost's segments `pace` times as long
(`0`: none) and returns the time in it that shows what `t` showed (the same moment of the same
segment, or the start of the next one when the ghost's segment is gone). The pace stays for later
storyboards given to `update`. In code that builds a `Replay` itself, pass `ghostPace` to the
constructor or call `replay.setGhostPace(pace, t)`, which returns the new time the same way;
`story.remapTime(oldTimeline, newTimeline, t)` does the mapping.

## A whole game

The viewer can also hold a whole game: every turn, loaded once. Make a game storyboard from a
folder of AWBW turn records (`turn-NNN-*.json`, as `tools/` fetches them) and open it with `game=`:

    cargo run --release -p awbw-replay -- --game-storyboard GAME_DIR > web/states/local/game.json
    open 'http://127.0.0.1:8000/web/replay.html?game=states/local/game.json'

(`web/states/local/` is gitignored: keep other players' games out of the repo.) `sbs=URL,URL,...`
takes turn storyboards in order instead, and `sb=` a game storyboard too.

- **Moving:** ← and → step one action (→ plays it), Shift+← and Shift+→ a whole turn (← goes to
  the turn's start first), Home and End the game's start and end, Space plays and pauses; the
  buttons do the same. Play runs through the turns at the chosen speed (0.5× to 8×).
  Shift+→ plays the rest of the turn quickly (2.5× to 6×, faster for a long turn) to its end, as
  AWBW's turn forward does; at a turn's end it goes on to the next turn's start. A → pressed
  while an action plays queues: every action is still played, a queued one at 1.5×, 0.75× faster
  for each waiting behind it, up to 3× (2× with reduced motion), and a moving unit leaves a faint
  trail while the queue runs fast (none with reduced motion). The ghost's cursor is part of each
  action, so it keeps pace. The timeline, ←, Home, End and a Shift+→ more than a turn ahead cut
  to the place and drop the queue. `__game.info()` has `rate` (the pace now) and `queued`.
  Going back draws the board from the turn's own start (each turn in a game storyboard carries
  its board), so any place is reached the same way from either side.
- **Facing:** a moving unit faces the way it goes, as AWBW turns its sprite: left or right by
  each step of its path, a step up or down keeping the last sideways one; once it stops it faces
  its army's way again (AWBW's own up and down movement sprites aren't used).
- **Timeline:** one segment per turn in its player's colour, as long as the turn has actions,
  with the days marked; drag it to any action of any turn.
- **Header:** the day, the player to move (and their team), the turn and action, and each
  player's funds (the record's at the turn's start, less what the player to move has built so
  far) and income.
- **View as:** All (everything; hidden units carry their "H" badge), each team in a team game,
  or each player. A player's or team's view is worked out by libaw's engine (`fog::player_view`,
  through `web/pkg`): in a fog game, fog over what they can't see and the enemy units there gone,
  enemy funds unseen; in any game, an enemy's dived Sub or hidden Stealth gone unless they're
  beside it (one that attacks is drawn arriving on the last tile beside its target, firing, and gone
  again if that sank its only neighbor; other players see only the unit that was hit), and an enemy
  Sonja's HP shown as "?". Effects out of their sight aren't drawn. "Fog"
  applies fog rules to a game played without them. Views need the engine built into `web/pkg`.

| Option | Meaning |
|---|---|
| `game=URL` | A game storyboard to play (or `sbs=` turn storyboards). |
| `turn=N` | Open at turn N (1 is the first). |
| `step=K` | ... after K of its actions. |
| `view=all`, `view=team:A`, `view=PLAYER` | Whose view (a player's id or name). |
| `fog=1` | Fog rules in a game played without them. |
| `speed=2` | Play speed (0.5, 1, 2, 4, 8). |

| `wheel=zoom` | A plain mouse wheel zooms the board too (not just a pinch or Ctrl + wheel). |

The page keeps `turn`, `step`, `view` and `fog` in its address as you go, so a link points at
the moment shown. `window.__game` exposes the place (`at`) and `go({turn, k})`.
`__game.update(doc)` takes the game as it is now, for a page that follows a game still being
played: a game storyboard (or its turns) whose last turn has grown or with new turns after it.
The place shown stays (a turn that changed is reloaded, and play goes on), and the timeline grows.

**Turns missing from a record:** a turn storyboard in a game storyboard can say `"gap": N`: N
turns of the game came before it that the record doesn't have (a relay that was restarting, say).
The viewer goes straight from the turn before to it, as each turn carries its own board, and
says so there (the header, and a red edge on its timeline segment).

**A page around the viewer** (an iframe, same origin; Battle Lab's replay page) can hide the
viewer's own header and controls and draw its own: `__game.info()` is what the header shows (the
place, the player to move, each player's funds, `gap`), `__game.timeline()` the turns' colours and
sizes, `__game.viewers` and `setView(id)` whose view, `next()`, `prev()`, `play()`; a
`libaw-game` event on the viewer's window follows every change. `__replay.zoomBy(f)`, `fit()`
and `zoom` work the board's zoom, with a `libaw-zoom` event when it goes in or out.

## Following a game: new boards in place

A page that embeds the viewer (in an iframe) and shows game after game, or a game as it's played,
doesn't need to reload it for each turn. Give the viewer the next storyboard:

    const r = frame.contentWindow.__replay;          // once r.ready
    await r.update(nextStoryboard, 0, { fade: 250 }); // then play from r.renderAt(0) on

`update(storyboard, t, { fade })` swaps in any storyboard (a longer copy of the same turn as
moves come in, the next turn, or another game), redraws it at time `t` (default: where it was),
and keeps the page, its listeners and the loaded art. On the same map with the same armies it
keeps the board itself (`Replay.load`): the states already worked out, the drawn terrain, and each
unit's sprite, so only what changed is drawn and AWBW's animated sprites keep playing. (The board
draws incrementally in any case: terrain once per map, units kept by id and moved by their
transform.) With `fade` (ms), the old frame fades out
over the new one, so units that acted ease back to full colour at a turn change instead of
jumping. Other members of `__replay`: `duration`, `renderAt(t)`, `segments` (each shot's `t0`,
`t1`, `step`, `phase`), `steps`, `start`, `stateBefore(i)` (the board before step `i`),
`ghostPace(pace, t)` (above). A segment whose `phase` is the step's own type is the step itself;
the ghost's segments (`ghost: true`: phases `hop`, `aim`, `select`, `menu`, `target`, `drop`,
`repair`, `blast`, `silo`) come before it, and a move's `menu` right after it.

## About the AWBW art

`art=awbw` draws units and terrain with Advance Wars By Web's sprites, which the browser loads
from AWBW's site when the page runs. libaw ships none of AWBW's art, only where to find it
(`web/js/art.js`). Each army takes its country's sprites from the storyboard's `countries`, and
units face the way they do on AWBW's own board. Any sprite that fails to load falls back to
libaw's.

## 3. Record a GIF or MP4

`web/capture.mjs` steps the page frame by frame, so the file shows exactly what the page draws,
however slow the machine. It needs [puppeteer](https://pptr.dev/) (`npm i -g puppeteer`) and
ffmpeg. With the server from step 2 still running:

    node web/capture.mjs 'http://127.0.0.1:8000/web/replay.html?sb=turn.json&art=awbw&camera=1' out/turn --gif --mp4

This writes `out/turn.gif` and `out/turn.mp4`. Options: `--fps N` (default 15), `--width N` in
pixels (default 720), `--vf FILTERS` for extra ffmpeg filters, and `--pages N` to record on N
browser pages at once on a machine with spare cores.

The tool records any page that sets `window.__replay = {duration, renderAt(t), ready}`. A page
built on `web/js/replay.js`, with its own overlays or a chosen set of shots, records the same
way (see [Storyboards](storyboard.md#playing-part-of-a-turn)).

## A turn reel

`web/reel.html?sb=URL` plays a storyboard as a short highlight: the camera on each chosen shot and
a caption strip under it, with the speaking CO's portrait. It reads three optional fields an
editor (a person or a tool) puts on the storyboard:

- `pick`: the shots to play, by their first step (`story.shots`' `from`), in order. Without it,
  the turn's last three attacks, captures, builds or powers.
- `captions`: `{"<shot's last step>": text}`. Without one, a plain line from the record.
- `speakers`: `{"<shot's last step>": CO name}` for a line that CO says.

Options: `&art=awbw`, `&anim=0`, `&water=URL`, `&face=sides` as above, `&autoplay=1`, `&fill=1`
(fill the window's height, for a frame), `&portraits=0`. A page that hosts it in a frame can call
`window.__reel.play()`, `pause()` and `restart()`, and hears `{type: 'libaw:reel', state: 'end'}`
when it finishes. It records like any other page:

    node web/capture.mjs 'http://127.0.0.1:8000/web/reel.html?sb=reel.json&art=awbw' out/reel --mp4

## See also

- [Storyboards](storyboard.md): the format, and how a turn is cut into shots.
- [web/README.md](https://github.com/collinjackson/libaw/blob/main/web/README.md): the rest of the web client, including the move planner.
