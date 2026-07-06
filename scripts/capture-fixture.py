#!/usr/bin/env python3
"""
capture-fixture.py — snapshot all live-API responses for one UVS event so the
"Live tournaments" pipeline can be iterated against frozen test data instead of
hammering (or waiting on) the real APIs.

Usage:
    python3 scripts/capture-fixture.py <event_id> [--name slug]

Writes everything to fixtures/<event_id>/ :
    event.json                       — UVS /events/{id}/
    standings.json                   — riftpulse /standings?event_id= (may be an error blob for non-RQ events)
    events-list.json                 — riftpulse /events (meta lookup table)
    round-<n>-<round_id>.json        — UVS matches/paginated/ per round (all pages merged into one {results:[...]})
    meta.json                        — capture timestamp + index of what was pulled

The raw shapes match exactly what lib/live.ts fetches, so a future test can read
these files and feed them straight into a mocked fetch.
"""
import json
import sys
import time
import urllib.request
from pathlib import Path

UVS = "https://api.cloudflare.riftbound.uvsgames.com/hydraproxy/api/v2"
RIFTPULSE = "https://riftpulse.net/api/rq"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
PAGE_SIZE = 150
ROOT = Path(__file__).resolve().parent.parent / "fixtures"


def get(url, tries=3):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": UA, "Accept": "application/json"}
            )
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode())
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(0.25 * (i + 1))
    # Surface the body for error responses (e.g. riftpulse "event not found")
    if hasattr(last, "read"):
        try:
            return json.loads(last.read().decode())
        except Exception:  # noqa: BLE001
            pass
    raise last


def fetch_round(round_id):
    """Merge all pages of one round into a single {results:[...]} blob."""
    results, page = [], 1
    while True:
        data = get(
            f"{UVS}/tournament-rounds/{round_id}/matches/paginated/"
            f"?page={page}&page_size={PAGE_SIZE}"
        )
        results.extend(data.get("results", []))
        if not data.get("next"):
            break
        page += 1
    return {"results": results, "next": None}


def main():
    if len(sys.argv) < 2:
        sys.exit("usage: capture-fixture.py <event_id> [--name slug]")
    event_id = int(sys.argv[1])
    out = ROOT / str(event_id)
    out.mkdir(parents=True, exist_ok=True)

    print(f"event {event_id} → {out}")

    event = get(f"{UVS}/events/{event_id}/")
    (out / "event.json").write_text(json.dumps(event, indent=2))
    print(f"  event.json        {event.get('name')!r} [{event.get('display_status')}]")

    standings = get(f"{RIFTPULSE}/standings?event_id={event_id}")
    (out / "standings.json").write_text(json.dumps(standings, indent=2))
    n = len(standings.get("players", [])) if isinstance(standings, dict) else 0
    print(f"  standings.json    {n} players" + (" (no RQ standings)" if not n else ""))

    events_list = get(f"{RIFTPULSE}/events")
    (out / "events-list.json").write_text(json.dumps(events_list, indent=2))
    print(f"  events-list.json  {len(events_list)} events")

    rounds = []
    for ph in event.get("tournament_phases", []):
        kind = "topcut" if "ELIMINATION" in (ph.get("round_type") or "") else "swiss"
        for r in ph.get("rounds", []):
            rounds.append((r["round_number"], r["id"], kind))

    captured = []
    for number, rid, kind in sorted(rounds):
        blob = fetch_round(rid)
        fname = f"round-{number}-{rid}.json"
        (out / fname).write_text(json.dumps(blob, indent=2))
        print(f"  {fname:24} {len(blob['results'])} matches [{kind}]")
        captured.append(
            {"round": number, "round_id": rid, "phase": kind,
             "matches": len(blob["results"]), "file": fname}
        )

    meta = {
        "event_id": event_id,
        "name": event.get("name"),
        "display_status": event.get("display_status"),
        "captured_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "endpoints": {
            "event": f"{UVS}/events/{event_id}/",
            "standings": f"{RIFTPULSE}/standings?event_id={event_id}",
            "events_list": f"{RIFTPULSE}/events",
            "round_matches": f"{UVS}/tournament-rounds/{{round_id}}/matches/paginated/",
        },
        "rounds": captured,
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2))
    print(f"  meta.json         captured {time.strftime('%Y-%m-%d %H:%M:%S')}")


if __name__ == "__main__":
    main()
