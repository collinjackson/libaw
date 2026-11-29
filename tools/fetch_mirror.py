#!/usr/bin/env python3
"""Slowly fetch AWBW replay zips from the awbw.mooo.com mirror for a list of game ids, into the
private replay corpus (libaw-data), and turn each finished one into replay-API turn files.

    tools/fetch_mirror.py IDS...            # or: tools/fetch_mirror.py --list FILE (ids, one a line,
                                            # or a JSON list of ids / {"id": ...})
Writes, under DATA (default ~/repos/libaw-data):
    awbw-raw/<id>.zip                       the zip, as fetched (never fetched again)
    maps/<maps_id>.json                     the map's terrain, from AWBW's map_info (once a map)
    replays/game-<id>/turn-*.json + .done   a finished game, for the replay checker

Replays come only from the mirror, never from AWBW; AWBW is asked only for a map's terrain
(which the zip lacks), once a map. One request at a time, PAUSE seconds apart (default 5,
never less). The mirror shows no operator
or terms (docs/sources.md): be gentle, and fetch only what you'll use. Standard library only.
"""
import argparse, json, os, sys, time, urllib.error, urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import awbw_zip  # noqa: E402

UA = "libaw-corpus/0.1 (replay checker; https://github.com/collinjackson/libaw)"
MIRROR = "https://awbw.mooo.com/replay/{gid}.zip"
AWBW_MAP = "https://awbw.amarriner.com/api/map/map_info.php?maps_id={mid}"
_last = [0.0]


def get(url, pause):
    wait = pause - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=60) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, b""
    finally:
        _last[0] = time.time()


def convert(data_dir, gid, raw, pause):
    """Turn files for a finished game (fetching its map once); False if the zip isn't finished."""
    _, states, turns = awbw_zip.read_zip(raw)
    if not awbw_zip.finished(turns):
        return False
    mid = states[0].get("maps_id")
    mp = data_dir / "maps" / f"{mid}.json"
    if not mp.exists():
        st, body = get(AWBW_MAP.format(mid=mid), pause)
        if st != 200 or not json.loads(body).get("Terrain Map"):
            raise RuntimeError(f"map {mid}: {st}")
        mp.parent.mkdir(parents=True, exist_ok=True)
        mp.write_bytes(body)
    out = data_dir / "replays" / f"game-{gid}"
    out.mkdir(parents=True, exist_ok=True)
    names = awbw_zip.names_in(states, turns)
    for name, rec in awbw_zip.records(raw, awbw_zip.terrain_grid(json.loads(mp.read_text())), names):
        (out / name).write_text(json.dumps(rec))
    (out / ".done").touch()
    return True


def ids_of(args):
    ids = list(args.ids)
    if args.list:
        t = Path(args.list).read_text()
        try:
            ids += [x["id"] if isinstance(x, dict) else x for x in json.loads(t)]
        except json.JSONDecodeError:
            ids += t.split()
    return [str(int(i)) for i in ids]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ids", nargs="*")
    ap.add_argument("--list")
    ap.add_argument("--data", default=os.environ.get("LIBAW_DATA", str(Path.home() / "repos/libaw-data")))
    ap.add_argument("--pause", type=float, default=5.0)
    args = ap.parse_args(argv)
    pause = max(5.0, args.pause)
    data = Path(args.data).expanduser()
    for gid in ids_of(args):
        raw_p = data / "awbw-raw" / f"{gid}.zip"
        if (data / "replays" / f"game-{gid}" / ".done").exists():
            print(gid, "have it")
            continue
        if raw_p.exists():
            raw = raw_p.read_bytes()
        else:
            st, raw = get(MIRROR.format(gid=gid), pause)
            if st != 200 or raw[:2] != b"PK":
                print(gid, f"not on the mirror ({st})")
                continue
            raw_p.parent.mkdir(parents=True, exist_ok=True)
            raw_p.write_bytes(raw)
        try:
            print(gid, "ok" if convert(data, gid, raw, pause) else "not finished in the mirror's copy (kept the zip)")
        except Exception as e:
            print(gid, "unreadable:", e)
    return 0


if __name__ == "__main__":
    sys.exit(main())
