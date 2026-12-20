#!/usr/bin/env python3
"""The "wild" match rate: how many games in a fixed random sample of AWBW replays the checker
passes with no mismatch at all. Unlike the corpora in metrics/history.jsonl (games picked for
study), the sample is drawn at random across the whole archive, so the rate says how often the
engine reproduces an ordinary AWBW game end to end.

  # once per sample: turn replay zips into checker game folders (no data goes in this repo)
  python3 -I tools/wild.py prep --ids SAMPLE.txt --zips ZIPDIR --maps MAPDIR --out GAMEDIR
  # score a build on the sample and add one line to metrics/wild.jsonl
  python3 -I tools/wild.py run --bin target/release/awbw-replay --games GAMEDIR --sample v1 [--rev REV]
  # metrics/dash/wild.csv and docs/wild.svg from metrics/wild.jsonl
  python3 -I tools/wild.py chart

A game counts as clean when every compared turn matches AWBW; a mismatch or a checker error counts
against it. Games whose map has been edited since they were played are left out (their day-1
buildings don't sit on the map's building tiles), the same set for every build. wild.jsonl holds
aggregates only: counts and the three most common first-mismatch checks.
"""
import argparse, csv, datetime, json, re, shutil, subprocess, sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import awbw_zip  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
JSONL = ROOT / "metrics/wild.jsonl"
KIND_RE = re.compile(r"^(?:Z )?(\S+)\s+(\d+) ok\s+(\d+) bad", re.M)
EX_RE = re.compile(r"^(?:Z )?\s+\[(\S+)\] \S+ turn-(\d+)-D(\d+)-pid\d+\.json", re.M)
TURNS_RE = re.compile(r"^(?:Z )?turns compared: (\d+)\s+clean: (\d+)", re.M)
BUILDING_WORDS = ("City", "Base", "Airport", "Port", "HQ", "Tower", "Lab", "Silo")


def git(*a):
    return subprocess.run(["git", *a], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()


def map_edited(state, mp):
    """Whether the map file's building tiles differ from the buildings as played on day 1."""
    t = awbw_zip._table("terrain")
    bids = {int(k) for k, v in t.items() if any(w in (v.get("name") or "") for w in BUILDING_WORDS)}
    grid = mp.get("Terrain Map") or []
    onmap = {(x, y) for x, col in enumerate(grid) for y, v in enumerate(col) if int(v) in bids}
    played = {(int(b["x"]), int(b["y"])) for b in awbw_zip.lst(state.get("buildings")) if int(b["terrain_id"]) in bids}
    return onmap != played


def prep(a):
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    unreadable, done = 0, 0
    for gid in Path(a.ids).read_text().split():
        d = out / f"game-{gid}"
        if d.exists():
            done += 1
            continue
        tmp = out / f".tmp-{gid}"
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir()
        try:
            data = (Path(a.zips) / f"{gid}.zip").read_bytes()
            parsed = awbw_zip.read_zip(data)
            s0 = parsed[1][0]
            mp = json.loads((Path(a.maps) / f"{s0.get('maps_id')}.json").read_text())
            for name, rec in awbw_zip.iter_records(data, awbw_zip.terrain_grid(mp), parsed=parsed):
                (tmp / name).write_text(json.dumps(rec))
            meta = {"map_edited": map_edited(s0, mp)}
        except Exception as e:  # a damaged or partial recording: no build can check it
            for f in tmp.glob("turn-*"):
                f.unlink()
            meta = {"unreadable": f"{type(e).__name__}: {str(e)[:120]}"}
            unreadable += 1
        (tmp / "wild.json").write_text(json.dumps(meta))
        tmp.rename(d)
        done += 1
    print(f"{done} games in {out} ({unreadable} unreadable this run)")


def check(binp, d):
    meta = json.loads((d / "wild.json").read_text())
    if meta.get("unreadable"):
        return {"status": "unreadable"}
    if meta["map_edited"]:
        return {"status": "map_edited"}
    try:
        p = subprocess.run([binp, "--examples", "1", str(d)], capture_output=True, text=True, timeout=900)
    except subprocess.TimeoutExpired:
        return {"status": "error", "kind": "timeout"}
    if p.returncode:
        return {"status": "error", "kind": "checker error"}
    turns = sum(int(m.group(1)) for m in TURNS_RE.finditer(p.stdout))
    bad = {m.group(1) for m in KIND_RE.finditer(p.stdout) if int(m.group(3))}
    if bad:
        ex = sorted((int(m.group(2)), m.group(1)) for m in EX_RE.finditer(p.stdout) if m.group(1) in bad)
        return {"status": "mismatch", "kind": ex[0][1] if ex else sorted(bad)[0]}
    return {"status": "clean"} if turns else {"status": "error", "kind": "no turns compared"}


def run(a):
    games = sorted(p for p in Path(a.games).glob("game-*") if p.is_dir())
    if a.limit:
        games = games[:a.limit]
    with ThreadPoolExecutor(a.workers) as ex:
        res = list(ex.map(lambda d: check(a.bin, d), games))
    st = Counter(r["status"] for r in res)
    reasons = Counter(r["kind"] for r in res if r["status"] in ("mismatch", "error"))
    rev = git("rev-parse", (a.rev or "HEAD") + "^{commit}")
    tag = subprocess.run(["git", "describe", "--tags", "--exact-match", rev], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    toml = git("show", f"{rev}:Cargo.toml")
    m = re.search(r'^\[workspace\.package\][^\[]*?^version\s*=\s*"([^"]+)"', toml, re.M | re.S) or \
        re.search(r'^version\s*=\s*"([^"]+)"', git("show", f"{rev}:crates/replay/Cargo.toml"), re.M)
    checked = len(res) - st["map_edited"] - st["unreadable"]
    ver = subprocess.run([a.bin, "--version"], capture_output=True, text=True).stdout.strip()
    # A build that compares no game at all (too old to read today's turn files) couldn't check the
    # sample: record that rather than 0%.
    couldnt = st["clean"] + st["mismatch"] == 0
    row = {"commit": git("rev-parse", "--short=7", rev), "tag": tag or None, "version": m.group(1) if m else None, "checker_version": ver or None,
           "commit_date": git("show", "-s", "--format=%cI", rev), "run_date": datetime.date.today().isoformat(),
           "sample": a.sample, "games": len(res), "checked": checked, "clean": st["clean"],
           "mismatch": st["mismatch"], "error": st["error"], "map_edited_excluded": st["map_edited"],
           "unreadable_excluded": st["unreadable"], "couldnt_check": couldnt,
           "clean_rate": None if couldnt or not checked else round(st["clean"] / checked, 4),
           "top_reasons": [{"check": k, "games": n} for k, n in reasons.most_common(3)]}
    # Per-game statuses go beside the games directory (never into this repo: the IDs come from the
    # user's own sample), for charts by game month.
    per = Path(a.games).resolve().parent / f"wild-results-{row['commit']}.json"
    per.write_text(json.dumps({"tag": row["tag"], "commit": row["commit"], "sample": a.sample,
                               "games": {d.name.removeprefix("game-"): r["status"] for d, r in zip(games, res)}}))
    rows = [json.loads(l) for l in JSONL.read_text().splitlines()] if JSONL.exists() else []
    rows = [r for r in rows if (r["commit"], r["sample"], r["games"]) != (row["commit"], row["sample"], row["games"])]
    rows.append(row)
    rows.sort(key=lambda r: (r["sample"], r["commit_date"]))
    JSONL.write_text("".join(json.dumps(r) + "\n" for r in rows))
    print(json.dumps(row))


def chart(a):
    rows = [json.loads(l) for l in JSONL.read_text().splitlines()]
    with open(ROOT / "metrics/dash/wild.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["commit", "tag", "version", "commit_date", "sample", "checked", "clean", "clean_rate", "top_reason"])
        for r in rows:
            top = r["top_reasons"][0]["check"] if r["top_reasons"] else ""
            w.writerow([r["commit"], r["tag"] or "", r["version"] or "", r["commit_date"], r["sample"], r["checked"],
                        r["clean"], "" if r["clean_rate"] is None else r["clean_rate"], top])
    (ROOT / "docs/wild.svg").write_text(svg(rows))
    print(f"{len(rows)} rows: metrics/dash/wild.csv, docs/wild.svg")


def svg(rows):
    """A static line chart of % clean by commit date, one line per sample, version-labeled points."""
    W, H, ml, mr, mt, mb = 800, 360, 52, 24, 56, 44
    esc = lambda s: str(s).replace("&", "&amp;").replace("<", "&lt;")
    pts = [(datetime.datetime.fromisoformat(r["commit_date"]).timestamp(), r["clean_rate"] or 0, r) for r in rows]
    scored = [r for r in rows if r["clean_rate"] is not None]
    t0, t1 = min(p[0] for p in pts), max(p[0] for p in pts)
    if t1 == t0:
        t0, t1 = t0 - 86400 * 7, t1 + 86400 * 7
    hi = 1.0
    X = lambda t: ml + (t - t0) / (t1 - t0) * (W - ml - mr)
    Y = lambda v: mt + (1 - v / hi) * (H - mt - mb)
    last = scored[-1]
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" font-family="system-ui, sans-serif" font-size="12">',
         '<style>text{fill:#555}.t{fill:#111;font-size:15px;font-weight:600}.g{stroke:#e5e5e5}.l{stroke:#257de0;fill:none;stroke-width:2}'
         '.p{fill:#257de0}@media (prefers-color-scheme: dark){text{fill:#aaa}.t{fill:#eee}.g{stroke:#333}.l{stroke:#338ced}.p{fill:#338ced}}</style>',
         f'<text class="t" x="{ml}" y="20">libaw matches {last["clean_rate"]:.0%} of a random sample of AWBW games end to end</text>',
         f'<text x="{ml}" y="38">Games with no mismatched turn, sample {esc(last["sample"])} (n={last["checked"]} checked, map-edited games left out), by commit date</text>']
    steps = 5
    for i in range(steps + 1):
        v = hi * i / steps
        o.append(f'<line class="g" x1="{ml}" x2="{W - mr}" y1="{Y(v):.1f}" y2="{Y(v):.1f}"/>'
                 f'<text x="{ml - 6}" y="{Y(v) + 4:.1f}" text-anchor="end">{v:.0%}</text>')
    for s in sorted({r["sample"] for r in rows}):
        sp = [p for p in pts if p[2]["sample"] == s and p[2]["clean_rate"] is not None]
        o.append('<polyline class="l" points="' + " ".join(f"{X(t):.1f},{Y(v):.1f}" for t, v, _ in sp) + '"/>')
        for t, _, r in (p for p in pts if p[2]["sample"] == s and p[2]["clean_rate"] is None):
            o.append(f'<text x="{X(t):.1f}" y="{Y(0) - 6:.1f}" text-anchor="middle" font-size="18" fill="#999">\u00d7</text>'
                     f'<text x="{X(t):.1f}" y="{Y(0) - 26:.1f}" text-anchor="middle" font-size="11">{esc(r["tag"] or r["commit"])}</text>')
        if any(p[2]["clean_rate"] is None for p in pts):
            o.append(f'<text x="{W - mr}" y="{H - 14}" text-anchor="end" dy="-14">\u00d7 couldn\u2019t check: the build reads no game in the sample</text>')
        placed = []  # label boxes (x0, x1, y), so close points get labels that don't overlap
        for i, (t, v, r) in enumerate(sp):
            label = r["tag"] or r["commit"]
            x, y, w = X(t), Y(v), 7 * len(label)
            x0 = min(max(x - w / 2, ml + 4), W - mr - w)
            rising = i + 1 < len(sp) and sp[i + 1][1] > v + 0.03  # the line leaves upward: label below
            for dy in ((18, -10, 34, -26, 50, -42) if rising else (-10, 18, -26, 34, -42, 50)):
                if all(x0 + w < a or x0 > b or abs(y + dy - c) >= 14 for a, b, c in placed):
                    break
            placed.append((x0, x0 + w, y + dy))
            o.append(f'<circle class="p" cx="{x:.1f}" cy="{y:.1f}" r="3.5"><title>{esc(label)} ({r["commit"]}): '
                     f'{r["clean"]}/{r["checked"]} clean</title></circle>'
                     f'<text x="{x0:.1f}" y="{y + dy:.1f}">{esc(label)}</text>')
    d0 = datetime.datetime.fromtimestamp(t0)
    d1 = datetime.datetime.fromtimestamp(t1)
    o.append(f'<text x="{ml}" y="{H - 14}">{d0:%b %-d, %Y}</text><text x="{W - mr}" y="{H - 14}" text-anchor="end">{d1:%b %-d, %Y}</text>')
    o.append("</svg>\n")
    return "\n".join(o)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("prep")
    p.add_argument("--ids", required=True)
    p.add_argument("--zips", required=True)
    p.add_argument("--maps", required=True)
    p.add_argument("--out", required=True)
    r = sub.add_parser("run")
    r.add_argument("--bin", required=True)
    r.add_argument("--games", required=True)
    r.add_argument("--sample", required=True)
    r.add_argument("--rev", help="the commit or tag the binary was built from (default HEAD)")
    r.add_argument("--workers", type=int, default=2)
    r.add_argument("--limit", type=int, help="score only the first N games (a fixed subset, by game ID)")
    sub.add_parser("chart")
    a = ap.parse_args()
    {"prep": prep, "run": run, "chart": chart}[a.cmd](a)


if __name__ == "__main__":
    main()
