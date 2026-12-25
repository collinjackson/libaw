#!/usr/bin/env python3
"""AWBW replay zips (the game page's "Download Replay", also served by mirrors) as replay-API
turn records, the `turn-NNN-*.json` files awbw_replay_export.py saves and libaw reads.

A replay zip holds two gzipped text files:
- `<games_id>`: one line per turn, the game as it stood at that turn's start: a PHP-serialized
  `awbwGame` (players, buildings, units; no terrain, which comes from the map).
- `a<games_id>`: one line per turn, `p:<pid>;d:<day>;a:<PHP array of JSON action strings>`.
  Each action shows every view: `{"global": ...}`, or `{"<pid>": ...}` per player in fog.

The turn records are what the replay API (api/game/load_replay.php) answers, as far as libaw
reads them: each action as the acting player saw it (their view, else "global"), a composite
action (a move and what the unit did) split into the Move and the act, the API's field names, and
a gameState with terrain from the map (AWBW's map_info: "Terrain Map"[x][y]). Checked against the
API's own files for seven games (docs/sources.md); a fog game's zip holds the whole truth, so its
records also show the cargo the API hides.

    tools/awbw_zip.py GAME.zip MAP.json OUT_DIR   # writes OUT_DIR/turn-*.json
    tools/awbw_zip.py --info GAME.zip            # game id, map, players, finished or not

Standard library only (the relay imports it too). No network.
"""
import gzip, io, json, re, sys, zipfile
from pathlib import Path


# -- PHP unserialize --------------------------------------------------------------------------
class _P:
    def __init__(self, b):
        self.b, self.i = b, 0

    def _until(self, ch):
        j = self.b.index(ch, self.i)
        s = self.b[self.i:j]
        self.i = j + 1
        return s

    def val(self):
        t = self.b[self.i:self.i + 1]
        if t == b"N":
            self.i += 2
            return None
        self.i += 2   # "x:"
        if t == b"i":
            return int(self._until(b";"))
        if t == b"d":
            v = float(self._until(b";"))
            return int(v) if v.is_integer() else v
        if t == b"b":
            return self._until(b";") == b"1"
        if t == b"s":
            n = int(self._until(b":"))
            s = self.b[self.i + 1:self.i + 1 + n]
            self.i += n + 3   # quotes and ";"
            return s.decode("utf-8", "replace")
        if t == b"a":
            n = int(self._until(b":"))
            self.i += 1   # "{"
            out = {}
            for _ in range(n):
                k = self.val()
                out[k] = self.val()
            self.i += 1   # "}"
            return out
        if t == b"O":
            self._until(b":")            # class name length
            self._until(b":")            # "name"
            n = int(self._until(b":"))
            self.i += 1
            out = {}
            for _ in range(n):
                k = self.val()
                out[re.sub(r"^\x00[^\x00]*\x00", "", str(k))] = self.val()
            self.i += 1
            return out
        raise ValueError(f"PHP value {t!r} at {self.i}")


def php(s):
    """A PHP-serialized value as Python (arrays and objects as dicts)."""
    b = s.encode() if isinstance(s, str) else s
    return _P(b).val()


def lst(v):
    """A PHP array's values in key order (they come through as dicts)."""
    if isinstance(v, dict):
        return [v[k] for k in v]
    return list(v or [])


# -- Reading the zip --------------------------------------------------------------------------
def _gunzip(b):
    return gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b


class Snapshots:
    """The game's snapshots, one a turn, parsed when asked for: a long 50x50 game's are ~1 GB
    parsed all at once, ~30 MB as text. Indexable and iterable like a list (each read parses)."""
    def __init__(self, text):
        # The text once, and where each non-blank line is in it (no copy of the lines).
        self.text, self.spans, at = text, [], 0
        while at < len(text):
            end = text.find(b"\n", at)
            end = len(text) if end < 0 else end
            if text[at:end].strip():
                self.spans.append((at, end))
            at = end + 1

    def __len__(self):
        return len(self.spans)

    def line(self, i):
        a, b = self.spans[i]
        return self.text[a:b]

    def __getitem__(self, i):
        if isinstance(i, slice):
            return [php(self.line(k)) for k in range(*i.indices(len(self)))]
        return php(self.line(i))

    def __iter__(self):
        return (php(self.line(k)) for k in range(len(self)))


LOST = "Lost"


def _action(s):
    """One action's JSON string. Some replays (seen in games from 2022 to January 2024) have the
    word `Array` where an action should be: AWBW lost that action when it saved the replay. It
    becomes {"action": "Lost"}, which the checker reads as "this turn can't be compared"."""
    try:
        return json.loads(s)
    except ValueError:
        return {"action": LOST, "recorded": str(s)[:40]}


def _actions(text):
    """A turn's actions from its line of the actions file: [pid, day, [json, ...]]."""
    return [_action(s) for s in lst(lst(php(text))[2])]


class Turns:
    """The game's turns of actions, [(pid, day, [action dict])], each parsed when read (a long
    game's actions are hundreds of MB parsed). An entry's actions are a (start, end) span of
    `text` (the actions file), or a list."""
    def __init__(self, entries, text=b""):
        self.entries, self.text = entries, text

    def __len__(self):
        return len(self.entries)

    def _get(self, e):
        pid, day, acts = e
        if isinstance(acts, tuple):
            acts = _actions(self.text[acts[0]:acts[1]])
        return pid, day, acts

    def __getitem__(self, i):
        if isinstance(i, slice):
            return [self._get(e) for e in self.entries[i]]
        return self._get(self.entries[i])

    def __iter__(self):
        return (self._get(e) for e in self.entries)

    def key(self, i):
        """(pid, day) of turn i, without parsing its actions."""
        return self.entries[i][:2]


def read_zip(data):
    """(game id, [snapshot dict per turn], [(pid, day, [action dict]) per turn])."""
    z = zipfile.ZipFile(io.BytesIO(data))
    names = z.namelist()
    gname = next(n for n in names if re.fullmatch(r"\d+", n))
    aname = "a" + gname
    states = Snapshots(_gunzip(z.read(gname)))
    turns, text = [], b""
    if aname in names:
        text = _gunzip(z.read(aname))
        # Each line "p:PID;d:DAY;a:<serialized actions>": kept as where its actions are in the text.
        for m in re.finditer(rb"^p:(\d+);d:(\d+);a:([^\n]*)", text, re.M):
            turns.append((int(m.group(1)), int(m.group(2)), m.span(3)))
    return int(gname), states, Turns(turns, text)


# -- Views ------------------------------------------------------------------------------------
class Viewer:
    """Whose view of an action the replay API shows: the acting player's. `keys` are the view
    keys that name them (their player id; in a team game also their team letter)."""
    def __init__(self, pid, team=None, fog=False):
        self.keys = [str(pid)] + ([str(team)] if team and str(team) != str(pid) else [])
        self.fog = fog


def _viewkeys(v):
    return v and all(k == "global" or re.fullmatch(r"\d{4,}|[A-Z]", str(k)) for k in v)


def view(v, w=None):
    """An action as the replay API shows it. A view dict ({"global": x, "<pid>": y, "A": z},
    in any mix) is the viewer's own entry when it has one and the game hides things (fog), or the
    key is a team letter, else its "global". A dict keyed by player id alone, outside fog, is
    data (a Capt's incomes), and stays as it is."""
    if isinstance(v, dict):
        if w is not None and _viewkeys(v):
            for k in w.keys:
                if k in v:
                    return view(v[k], w)
        if "global" in v and _viewkeys(v):
            return view(v["global"], w)
        return {k: view(x, w) for k, x in v.items()}
    if isinstance(v, list):
        return [view(x, w) for x in v]
    return v


def _move(m, w):
    m = view(m, w)
    out = {"action": "Move"}
    for k, x in m.items():
        if k != "action":
            out["path" if k == "paths" else k] = x
    if out.get("discovered") == []:
        out["discovered"] = None
    return out


# The replay API's names for an action's fields, where they differ from the zip's; None drops one.
RENAME = {
    "Load": {"loaded": "loadedId", "transport": "transportId"},
    "Unload": {"unit": "unloadedUnit", "transportID": "transportId"},
    "Capt": {"vision": None, "onElimination": None},
    "Repair": {"unit": "unitId", "repaired": "repairedUnit"},
    "Join": {"joinID": "joinId", "unit": "joinedUnit"},
    "Power": {"playerID": "playerId", "playersCOP": "copValue", "weather": "weatherReplace"},
    "Fire": {"combatInfoVision": None},
    "Supply": {"supplied": "suppliedIds", "unit": None, "rows": None},
    "Hide": {"unit": "unitId"},
    "Delete": {"unitId": "deletedId"},
    "AttackSeam": {"unit": None, "buildings_hit_points": "seamHp", "buildings_terrain_id": "seamTerrainId"},
}


def _combat(civ, w):
    """The combatInfo the viewer saw ("?" for what they couldn't: a hidden Stealth's HP)."""
    civ = civ or {}
    for k in w.keys + ["global"]:
        if k in civ:
            return view((civ[k] or {}).get("combatInfo") or {}, w)
    return view((next(iter(civ.values()), None) or {}).get("combatInfo") or {}, w)


def api_actions(a, w):
    """The replay-API actions of one zip action: a composite (a move, then what the unit did)
    becomes the Move and then the act, each with its fields at the top."""
    kind = a.get("action")
    out = []
    if kind == "Move":
        return [_move(a, w)]
    if isinstance(a.get("Move"), dict) and a["Move"]:
        out.append(_move(a["Move"], w))
    # What the record lost: an End whose turn-change info is an error message (seen: "Already
    # ending the player's turn", game 1318367), a Build whose new unit is null (1511855).
    if kind == "End" and not isinstance(view(a.get("updatedInfo") or {}, w), dict) \
            or kind == "Build" and not isinstance(view(a.get("newUnit"), w), dict):
        return out + [{"action": LOST, "recorded": kind}]
    if kind == "End":
        raw = a.get("updatedInfo") or {}
        u = view(raw, w)
        n = {"action": "NextTurn"}
        for k, x in u.items():
            if k in ("event", "nextTurnStart"):
                continue
            # The API leaves out a fog turn's empty repairs and supplies.
            if k in ("repaired", "supplied") and not x and isinstance(raw.get(k), dict) and "global" not in raw[k]:
                continue
            n[k] = x
        return out + [n]
    if isinstance(a.get(kind), dict):
        body, rest = a[kind], {k: x for k, x in a.items() if k not in ("action", "Move", kind)}
    else:
        body, rest = {k: x for k, x in a.items() if k != "Move"}, {}
    ren = RENAME.get(kind, {})
    n = {"action": kind}
    if kind == "Fire":
        n.update(_combat(body.get("combatInfoVision"), w))
    if kind == "Capt" and body.get("income") is not None:
        # A Capt's incomes are keyed by player (by team in a team game): data, not views; in fog
        # by the players who see them, and the API shows the viewer's.
        inc = body["income"]
        n["newIncome"] = view(inc, w) if w.fog else inc
    if kind == "AttackSeam":
        ci = body.get("unit") or {}
        n["attacker"] = view((ci.get(w.keys[0]) or ci.get("global") or next(iter(ci.values()), {}) or {}).get("combatInfo"), w)
    for k, x in view({k: x for k, x in body.items() if not (kind == "Capt" and k == "income")}, w).items():
        if k == "action":
            continue
        k2 = ren.get(k, k)
        if k2 is not None:
            n[k2] = x
    if kind == "Fire":
        n.setdefault("gainedFunds", None)
    for k, x in view(rest, w).items():
        if k == "GameOver" and isinstance(x, dict):
            x = {"action": "GameOver", **x}
        n[k] = x
    return out + [n]


# -- The turn record --------------------------------------------------------------------------
COUNTRIES = {1: ("os", "Orange Star"), 2: ("bm", "Blue Moon"), 3: ("ge", "Green Earth"), 4: ("yc", "Yellow Comet"),
             5: ("bh", "Black Hole"), 6: ("rf", "Red Fire"), 7: ("gs", "Grey Sky"), 8: ("bd", "Brown Desert"),
             9: ("ab", "Amber Blossom"), 10: ("js", "Jade Sun"), 16: ("ci", "Cobalt Ice"), 17: ("pc", "Pink Cosmos"),
             19: ("tg", "Teal Galaxy"), 20: ("pl", "Purple Lightning"), 21: ("ar", "Acid Rain"), 22: ("wn", "White Nova"),
             23: ("aa", "Azure Asteroid"), 24: ("ne", "Noir Eclipse"), 25: ("sc", "Silver Claw"), 26: ("uw", "Umber Wilds")}

_TABLES = {}
PRIVATE = {"password", "email", "uniq_id", "signature", "emailpress", "last_read", "last_read_broadcasts"}
INCOME = {"City", "Base", "Airport", "Port", "HQ"}


def _table(name):
    """libaw's data/<name>.json (next to tools/, or vendored beside it)."""
    if name not in _TABLES:
        here = Path(__file__).resolve().parent
        _TABLES[name] = {}
        for p in (here.parent / "data" / f"{name}.json", here / f"{name}.json"):
            if p.exists():
                _TABLES[name] = json.loads(p.read_text())
                break
    return _TABLES[name]


def co_names():
    """{AWBW co_id: name}, from libaw's data/cos.json."""
    return {int(c["id"]): n for n, c in _table("cos").items() if isinstance(c, dict) and c.get("id") is not None}


def building_owner(terrain_id, players):
    """The player owning a building, by its terrain (an "Orange Star City" is Orange Star's):
    the zip's buildings carry no owner of their own."""
    t = _table("terrain").get(str(terrain_id)) or {}
    name = t.get("name") or ""
    for p in players:
        country = COUNTRIES.get(p.get("countries_id"), ("", ""))[1]
        if country and name.startswith(country + " "):
            return p["id"]
    return None


def _same_site(map_id, rec_id):
    """Whether the map's tile can be the site of a building the record lists: a building (or a
    silo, whole or launched) for a building, a seam for a whole seam, a seam or its rubble for
    rubble."""
    if rec_id in (113, 114):
        return map_id in (113, 114)
    if rec_id in (115, 116):
        return 113 <= map_id <= 116
    if 101 <= rec_id <= 110:
        return 101 <= map_id <= 110
    return map_id == 112 or (not 101 <= map_id <= 116 and bool((_table("terrain").get(str(map_id)) or {}).get("building"))) or map_id == 111


def terrain_grid(mp):
    """The map's terrain as [x][y] ids, from AWBW's map_info JSON ("Terrain Map")."""
    return mp["Terrain Map"]


def haunted_tiles(mp):
    """A map's haunted production tiles, sorted [x, y] pairs: the Bases, Airports and Ports that a
    ghost unit stands on (a predeployed unit of a country owning no property on the map, so nobody
    plays it; AWBW removes it when the game starts). Nothing is built there all game. libaw reads
    them from a record's gameState "haunted" (its own key; `awbw::haunted_from_map` is the same rule)."""
    grid, terr = terrain_grid(mp), _table("terrain")
    info = lambda x, y: terr.get(str(grid[x][y])) or {} if 0 <= x < len(grid) and 0 <= y < len(grid[x]) else {}
    playing = {code for col in grid for t in col for code, name in COUNTRIES.values()
               if (terr.get(str(t)) or {}).get("building") and (terr.get(str(t)) or {}).get("name", "").startswith(name)}
    return sorted({(int(u["Unit X"]), int(u["Unit Y"])) for u in mp.get("Predeployed Units") or []
                   if u.get("Country Code") not in playing
                   and info(int(u["Unit X"]), int(u["Unit Y"])).get("building") in ("Base", "Airport", "Port")})


def _unit(u, cc):
    o = {f"units_{k}": v for k, v in u.items() if k not in ("players_id",)}
    o["units_id"] = u.get("id")
    o["units_players_id"] = u.get("players_id")
    o["countries_code"] = cc
    return o


def viewer_of(state, pid):
    team = None
    for p in lst(state.get("players")):
        if p.get("id") == pid and state.get("team") == "Y":
            team = p.get("team")
    return Viewer(pid, team, state.get("fog") == "Y")


def turn_record(state, actions, day, grid, names=None, current_pid=None):
    """One replay-API turn record from a turn's start snapshot and its actions."""
    current_pid = current_pid or state.get("turn")
    names = names or {}
    cos = co_names()
    players = lst(state.get("players"))
    cc = {p["id"]: COUNTRIES.get(p.get("countries_id"), ("", ""))[0] for p in players}
    gplayers = {}
    blds = lst(state.get("buildings"))
    for p in players:
        pid = p["id"]
        country = COUNTRIES.get(p.get("countries_id"), ("", ""))
        props = [b for b in blds if building_owner(b.get("terrain_id"), players) == pid]
        paying = sum(1 for b in props if (_table("terrain").get(str(b.get("terrain_id"))) or {}).get("building") in INCOME)
        co = next((c for c in _table("cos").values() if isinstance(c, dict) and c.get("id") == p.get("co_id")), {})
        bonus = (co.get("d2d") or {}).get("PropertyFundIncrease") or 0
        gplayers[str(pid)] = {
            "users_username": names.get(pid) or names.get(str(pid)) or names.get(p.get("users_id")) or names.get(str(p.get("users_id"))),
            "users_id": p.get("users_id"), "players_id": pid, "players_team": str(p.get("team") or pid),
            "players_countries_id": p.get("countries_id"), "players_eliminated": p.get("eliminated"),
            "players_co_id": p.get("co_id"), "co_name": cos.get(p.get("co_id")),
            "players_co_power": p.get("co_power"), "players_co_power_on": p.get("co_power_on"),
            "players_co_max_power": p.get("co_max_power"), "players_co_max_spower": p.get("co_max_spower"),
            "co_max_power": p.get("co_max_power"), "co_max_spower": p.get("co_max_spower"),
            "players_funds": p.get("funds"), "countries_code": country[0], "countries_name": country[1],
            "players_order": p.get("order"), "players_income": paying * ((state.get("funds") or 1000) + bonus), "players_turn_clock": p.get("turn_clock"),
            "players_turn_start": p.get("turn_start"), "numProperties": len(props),
            "tags_co_id": p.get("tags_co_id"), "tags_co_power": p.get("tags_co_power"),
            "tags_co_max_power": p.get("tags_co_max_power"), "tags_co_max_spower": p.get("tags_co_max_spower"),
        }
        if p.get("tags_co_id"):
            gplayers[str(pid)]["tags_co_name"] = cos.get(p.get("tags_co_id"))
    terrain = {}
    # Buildings' tiles are left out of the terrain, as the replay API leaves them: they are in
    # `buildings`, with their terrain as it is now (a captured city is its new owner's).
    # One exception: where the map's tile is not a building at all (or not a seam under a pipe
    # seam), the map was edited after the game started, and the map's tile is kept so the checker can
    # see it (its "map edited since the game" flag). The engine reads the building either way.
    at = {(b.get("x"), b.get("y")): int(b.get("terrain_id") or 0) for b in blds}
    for x, col in enumerate(grid):
        terrain[str(x)] = {str(y): {"tiles_x": x, "tiles_y": y, "terrain_id": t} for y, t in enumerate(col)
                           if (x, y) not in at or not _same_site(int(t), at[(x, y)])}
    buildings = {}
    for b in blds:
        x, y = b.get("x"), b.get("y")
        owner = building_owner(b.get("terrain_id"), players)
        buildings.setdefault(str(x), {})[str(y)] = {
            "buildings_id": b.get("id"), "buildings_games_id": b.get("games_id"),
            "buildings_players_id": owner if owner is not None else "",
            "buildings_capture": b.get("capture"), "buildings_last_capture": b.get("last_capture"),
            "buildings_x": x, "buildings_y": y, "terrain_id": b.get("terrain_id"),
            "countries_code": cc.get(owner),
        }
    units = {}
    for u in lst(state.get("units")):
        units[str(u.get("id"))] = _unit(u, cc.get(u.get("players_id"), ""))
    fog = state.get("fog") == "Y"
    current = state.get("turn")
    top = [{k: v for k, v in p.items() if k not in PRIVATE} for p in players]
    return {
        "actions": [x for a in actions for x in api_actions(a, viewer_of(state, current_pid))],
        "day": day,
        "gameState": {
            # A fog game: the zip keeps no player's fog grid, so the record has none to check
            # vision against ({"recorded": false}; libaw's checker skips it).
            "fog_array": {"recorded": False} if fog else "",
            "players": gplayers, "buildings": buildings, "terrain": terrain, "units": units,
            "currentTurnPId": current,
            "gameWeather": {"code": state.get("weather_code") or "C"},
        },
        "players": top,
        "source": "awbw-zip",
    }


def game_info(state, last_actions=None):
    """What a page needs to name the game: from the first snapshot (and the last turn's actions,
    for the result)."""
    over = game_over([(0, 0, last_actions)]) if last_actions else None
    cos = co_names()
    return {
        "id": state.get("id"), "name": state.get("name"), "maps_id": state.get("maps_id"),
        "fog": state.get("fog") == "Y", "team": state.get("team") == "Y",
        "start_date": state.get("start_date"), "end_date": state.get("end_date"),
        "players": [{"id": p["id"], "users_id": p.get("users_id"), "co": cos.get(p.get("co_id")),
                     "tag_co": cos.get(p.get("tags_co_id")) if p.get("tags_co_id") else None,
                     "country": COUNTRIES.get(p.get("countries_id"), ("", ""))[0], "team": p.get("team"),
                     "order": p.get("order")} for p in lst(state.get("players"))],
        "game_over": over,
    }


def game_over(turns):
    """The GameOver of the record's last turn ({winners, losers, day, message, ...}), or None
    while the game is still going."""
    def find(v):
        if isinstance(v, dict):
            if isinstance(v.get("GameOver"), dict):
                return view(v["GameOver"])
            for x in v.values():
                r = find(x)
                if r:
                    return r
        elif isinstance(v, list):
            for x in v:
                r = find(x)
                if r:
                    return r
        return None
    return find(turns[-1][2]) if turns else None


def names_in(states, turns):
    """{player id: username} from the record's own messages: "X has resigned!", "X was eliminated
    by ...!" and the GameOver's "X is the winner!". The zip has no other names; in a finished game
    these usually cover everyone (a draw or a day-limit game can leave some unnamed)."""
    names = {}
    def walk(v):
        if isinstance(v, dict):
            pid, msg = v.get("playerId"), v.get("message")
            if pid and isinstance(msg, str):
                m = re.match(r"(.+?) (?:has resigned|was eliminated)", msg)
                if m:
                    names.setdefault(int(pid), m.group(1))
            if isinstance(v.get("winners"), list) and isinstance(v.get("message"), str):
                m = re.search(r"! (.+?) (?:is|are) the winners?!", v["message"])
                if m:
                    who = re.split(r", | and ", m.group(1))
                    if len(who) == len(v["winners"]):
                        for w, n in zip(v["winners"], who):
                            names.setdefault(int(w), n)
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
    for _, _, acts in turns:
        walk(acts)
    return names


def finished(turns):
    """Whether the record ends the game (its last turn carries a GameOver)."""
    return game_over(turns) is not None


def align(states, turns):
    """The turns of actions, one per snapshot: a turn in which nothing was recorded (seen in long
    team games, a player's turn ended for them) has a snapshot but no line of actions. Each line
    is matched to its snapshot by (day, player); a snapshot with no line gets an empty turn.
    The counts alone don't show it: a game normally has one snapshot more than turns while it goes
    on, and so does a finished one that lost a booted player's turn."""
    keys = [(int(st.get("day") or 0), int(st.get("turn") or 0)) for st in states]
    entries = turns.entries if isinstance(turns, Turns) else list(turns)
    if not all(k[1] for k in keys):
        return turns
    if len(states) in (len(turns), len(turns) + 1) and all(k == (e[1], e[0]) for k, e in zip(keys, entries)):
        return turns
    out, j = [], 0
    for i, (day, pid) in enumerate(keys):
        if j < len(entries) and (entries[j][1], entries[j][0]) == (day, pid):
            out.append(entries[j]); j += 1
        elif i < len(keys) - 1 or j < len(turns):
            out.append((pid, day, []))
    if j != len(turns):
        return turns          # didn't line up: leave it to the caller's check
    return Turns(out, getattr(turns, "text", b""))


def _ends_turn(a):
    """Whether a zip action ends the turn: End, or a Tag (the CO swap of a tag game, which ends
    the turn with the same NextTurn info)."""
    a = view(a)
    return isinstance(a, dict) and (a.get("action") == "End" or
                                    (a.get("action") == "Tag" and isinstance(a.get("updatedInfo"), dict)))


def rejoin(states, turns):
    """The turns of actions with a turn split over two lines joined again. Some replays (tag games
    and others, 2024 to 2025, e.g. 1271380, 1386777) end a player's line without an End and put
    the rest of their turn (often a single action, such as the Tag that ended it) on a line of its
    own with the next day's number. A line by the same player as the line before, which didn't
    end the turn, is joined to it. Used only when the result lines up with the snapshots, player
    and day, turn by turn; otherwise the turns are returned as they were."""
    entries = list(turns)
    out = []
    for pid, day, acts in entries:
        if out and out[-1][0] == pid and not (out[-1][2] and _ends_turn(out[-1][2][-1])):
            out[-1] = (out[-1][0], out[-1][1], out[-1][2] + acts)
        else:
            out.append((pid, day, list(acts)))
    keys = [(int(st.get("turn") or 0), int(st.get("day") or 0)) for st in states]
    if len(states) not in (len(out), len(out) + 1) or any(keys[i] != (out[i][0], out[i][1]) for i in range(len(out)) if i < len(keys)):
        return turns
    return Turns(out)


def records(data, grid, names=None):
    """The zip's turn records, in order: [(file name, record)]."""
    return list(iter_records(data, grid, names))


def iter_records(data, grid, names=None, parsed=None):
    """records(), one at a time: a long game's records don't all fit in a small server's memory.
    `parsed`: read_zip(data), if the caller has it already."""
    recs = Records(parsed or read_zip(data), grid, names)
    for i in range(len(recs)):
        yield recs.name(i), recs[i]


class Records:
    """The zip's turn records as a sequence, each made when read: len(), [i] (each turn's record
    needs only its own snapshot and actions, so [0] and [-1] are cheap) and iteration."""
    def __init__(self, parsed, grid, names=None):
        _, states, turns = parsed
        turns = align(states, turns)
        if len(states) not in (len(turns), len(turns) + 1):
            turns = rejoin(states, turns)
        # A game in progress has one more snapshot (the turn being played) than turns of actions.
        if len(states) not in (len(turns), len(turns) + 1):
            raise ValueError(f"{len(states)} snapshots but {len(turns)} turns of actions")
        self.states, self.turns, self.grid, self.names = states, turns, grid, names

    def __len__(self):
        return min(len(self.states), len(self.turns))

    def name(self, i):
        pid, day = self.turns.key(i) if isinstance(self.turns, Turns) else self.turns[i][:2]
        return f"turn-{i:03d}-D{day}-pid{pid}.json"

    def __getitem__(self, i):
        n = len(self)
        if not -n <= i < n:
            raise IndexError(i)
        i %= n
        pid, day, acts = self.turns[i]
        return turn_record(self.states[i], acts, day, self.grid, self.names, pid)

    def __iter__(self):
        return (self[i] for i in range(len(self)))


def main(argv):
    if argv[:1] == ["--info"]:
        gid, states, turns = read_zip(Path(argv[1]).read_bytes())
        info = game_info(states[0], turns[-1][2] if turns else None)
        info["turns"] = len(turns)
        info["finished"] = finished(turns)
        print(json.dumps(info, indent=1))
        return 0
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    data = Path(argv[0]).read_bytes()
    mp = json.loads(Path(argv[1]).read_text())
    grid = terrain_grid(mp)
    haunted = haunted_tiles(mp)
    out = Path(argv[2])
    out.mkdir(parents=True, exist_ok=True)
    for name, rec in iter_records(data, grid):
        if haunted:  # only on a map with ghost units: every other game's records are unchanged
            rec["gameState"]["haunted"] = [list(p) for p in haunted]
        (out / name).write_text(json.dumps(rec))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
