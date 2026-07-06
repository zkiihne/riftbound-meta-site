#!/usr/bin/env python3
"""latency-probe.py — per-round propagation lag: UVS API vs riftbound-meta-site.

Measures how long after a new round goes up on UVS it appears on this site.

Two surfaces, one machine (single clock, no skew):
  - UVS hydraproxy API  → freshness baseline (what the UVS site itself consumes)
  - /api/live-tournaments → this site's server-cache layer (revalidate=60 + cron)

A round is "up" when its matches endpoint returns results — the same rule live.ts
uses to derive currentRound. Each tick we record the current round on both surfaces;
first-seen timestamps give lag = T_mine - T_uvs per round.

Output: append-only CSV (ts, uvs_round, mine_round, uvs_matches_ready). Append-only so
an overnight Mac Mini crash loses at most one sample; re-running resumes from the log.

Usage:
  python3 scripts/latency-probe.py [--event ID] [--interval 5] [--log PATH]
  python3 scripts/latency-probe.py --summary [--log PATH]   # stats from existing log
"""
import argparse
import csv
import json
import os
import signal
import statistics
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

SITE = os.environ.get("SITE_BASE", "https://riftbound-meta-site.vercel.app")
UVS = "https://api.cloudflare.riftbound.uvsgames.com/hydraproxy/api/v2"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
DEFAULT_LOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "latency-log.csv")
CLIENT_POLL_S = 60  # LiveTournamentsClient polls every 60s; client lag = api lag + ≤ this


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def get_json(url, tries=3, timeout=20):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": UA, "Accept": "application/json"}
            )
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise  # caller treats 404 as "round not up yet"
            last = e
        except Exception as e:  # noqa: BLE001 — transient network, retry
            last = e
        time.sleep(0.25 * (i + 1))
    raise last


# --- event discovery ---------------------------------------------------------
def discover_event():
    """Pick the live (non-complete) tournament from this site's API — tracks
    whatever is in the sheet right now without re-parsing the CSV."""
    data = get_json(f"{SITE}/api/live-tournaments")
    tours = data.get("tournaments", [])
    live = [t for t in tours if "complete" not in (t.get("status") or "").lower()]
    pick = (live or tours)[-1] if (live or tours) else None
    if not pick or pick.get("eventId") is None:
        raise SystemExit("could not resolve an event id from the site API")
    return int(pick["eventId"]), pick.get("name", "")


# --- UVS probe ---------------------------------------------------------------
class UvsProbe:
    """Tracks the highest UVS round whose matches are populated, refreshing the
    phase/round list periodically so newly-added rounds are seen."""

    def __init__(self, event_id):
        self.event_id = event_id
        self.rounds = {}  # round_number -> round_id
        self.rounds_fetched_at = 0.0
        self.current = 0

    def _refresh_rounds(self):
        ev = get_json(f"{UVS}/events/{self.event_id}/")
        rounds = {}
        for ph in ev.get("tournament_phases") or []:
            for r in ph.get("rounds") or []:
                rounds[int(r["round_number"])] = r["id"]
        self.rounds = rounds
        self.rounds_fetched_at = time.time()

    def _matches_ready(self, round_number):
        rid = self.rounds.get(round_number)
        if rid is None:
            return False
        try:
            d = get_json(
                f"{UVS}/tournament-rounds/{rid}/matches/paginated/?page=1&page_size=1"
            )
            return bool(d.get("results"))
        except urllib.error.HTTPError:
            return False  # upcoming round 404s until it starts

    def poll(self):
        if time.time() - self.rounds_fetched_at > 60:
            self._refresh_rounds()
        # Advance from the highest known round upward while matches are populated.
        cur = self.current
        while self._matches_ready(cur + 1):
            cur += 1
        # First run (current==0): scan from round 1 to establish the baseline.
        if self.current == 0 and cur == 0 and self._matches_ready(1):
            cur = 1
            while self._matches_ready(cur + 1):
                cur += 1
        self.current = cur
        return cur


# --- this site's probe -------------------------------------------------------
def probe_mine(event_id):
    data = get_json(f"{SITE}/api/live-tournaments")
    for t in data.get("tournaments", []):
        if t.get("eventId") == event_id:
            return int(t.get("currentRound") or 0)
    return 0


# --- log + summary -----------------------------------------------------------
FIELDS = ["ts", "uvs_round", "mine_round", "uvs_matches_ready"]


def append_row(path, row):
    new = not os.path.exists(path) or os.path.getsize(path) == 0
    with open(path, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        if new:
            w.writeheader()
        w.writerow(row)
        f.flush()


def first_seen(path):
    """Reconstruct earliest timestamp each surface reported >= round N."""
    uvs_first, mine_first = {}, {}
    if not os.path.exists(path):
        return uvs_first, mine_first
    with open(path) as f:
        for r in csv.DictReader(f):
            ts = datetime.fromisoformat(r["ts"])
            u, m = int(r["uvs_round"]), int(r["mine_round"])
            for n in range(1, u + 1):
                if n not in uvs_first or ts < uvs_first[n]:
                    uvs_first[n] = ts
            for n in range(1, m + 1):
                if n not in mine_first or ts < mine_first[n]:
                    mine_first[n] = ts
    return uvs_first, mine_first


def summarize(path):
    uvs_first, mine_first = first_seen(path)
    rounds = sorted(n for n in uvs_first if n in mine_first)
    if not rounds:
        print("no rounds observed on both surfaces yet.")
        return
    print(f"\n  round   T_uvs (UTC)            lag_api   lag_client(est)")
    print("  " + "-" * 56)
    lags = []
    for n in rounds:
        lag = (mine_first[n] - uvs_first[n]).total_seconds()
        lags.append(lag)
        print(
            f"  {n:<5}   {uvs_first[n].strftime('%H:%M:%S')}              "
            f"{lag:6.0f}s   {lag + CLIENT_POLL_S:6.0f}s  (≤+{CLIENT_POLL_S}s)"
        )
    p95 = statistics.quantiles(lags, n=20)[-1] if len(lags) > 1 else lags[0]
    print("  " + "-" * 56)
    print(
        f"  lag_api    median {statistics.median(lags):.0f}s   "
        f"min {min(lags):.0f}s   max {max(lags):.0f}s   p95 {p95:.0f}s"
    )
    print(
        f"  lag_client median {statistics.median(lags)+CLIENT_POLL_S:.0f}s   "
        f"(api lag + up to one {CLIENT_POLL_S}s client poll)\n"
    )


# --- main loop ---------------------------------------------------------------
def run(event_id, name, interval, path):
    uvs = UvsProbe(event_id)
    # Resume: seed the UVS probe's high-water mark from the existing log.
    uvs_first, _ = first_seen(path)
    if uvs_first:
        uvs.current = max(uvs_first)
    stop = {"v": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.update(v=True))
    signal.signal(signal.SIGINT, lambda *_: stop.update(v=True))
    print(f"probing event {event_id} ({name}) every {interval}s → {path}")
    print("Ctrl-C to stop and print summary.\n")
    last_u = last_m = -1
    while not stop["v"]:
        ts = now_iso()
        try:
            u = uvs.poll()
        except Exception as e:  # noqa: BLE001
            print(f"{ts}  uvs probe error: {e}", file=sys.stderr)
            u = uvs.current
        try:
            m = probe_mine(event_id)
        except Exception as e:  # noqa: BLE001
            print(f"{ts}  mine probe error: {e}", file=sys.stderr)
            m = last_m if last_m >= 0 else 0
        append_row(
            path,
            {"ts": ts, "uvs_round": u, "mine_round": m, "uvs_matches_ready": int(u > 0)},
        )
        if u != last_u or m != last_m:
            flag = "  <-- round change" if (u != last_u or m != last_m) else ""
            print(f"{ts}  uvs=R{u}  mine=R{m}{flag}")
            last_u, last_m = u, m
        # interruptible sleep
        for _ in range(int(interval * 10)):
            if stop["v"]:
                break
            time.sleep(0.1)
    summarize(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--event", type=int, help="UVS event id (default: auto from site)")
    ap.add_argument("--interval", type=float, default=5.0)
    ap.add_argument("--log", default=DEFAULT_LOG)
    ap.add_argument("--summary", action="store_true", help="print stats from log and exit")
    a = ap.parse_args()
    if a.summary:
        summarize(a.log)
        return
    if a.event:
        event_id, name = a.event, ""
    else:
        event_id, name = discover_event()
    run(event_id, name, a.interval, a.log)


if __name__ == "__main__":
    main()
