# Latency Test Plan — UVS vs. riftbound-meta-site

## Goal
Measure **per-round propagation lag**: the time from when a new round goes up on UVS
until that round appears on this site. Sampled across every round of the current
test tournament. Secondary: per-result freshness lag (same method, finer-grained).

## Metric
For each new round N:

```
lag_api    = T_mine_api  − T_uvs        # server-cache layer
lag_client = lag_api + (≤ 60s)          # real user lag, incl. client poll
```

- `T_uvs` — first time round N is visible in the UVS hydraproxy API.
- `T_mine_api` — first time round N is visible at `/api/live-tournaments`.
- One machine polls both sources, so a single clock — **no skew correction needed.**

The UVS *API* is the baseline (the official UVS site consumes the same API, so its
freshness ≈ API freshness, minus the UVS site's own poll interval). A true UI-vs-UI
probe was considered and dropped: the UVS web app is an SPA hitting this same API.

## Why this site lags (the chain under test)
```
match entered → UVS API → riftpulse/UVS pull → server cache (revalidate=60 + cron)
             → /api/live-tournaments → client poll (every 60s) → rendered
```
Worst case ≈ 60s (server cache) + 60s (client poll) ≈ 120s after data hits UVS.
The test quantifies the real distribution, not the worst case.

## Script — `scripts/latency-probe.py`
Python (matches house preference). Polls every **5s** (±5s resolution; polite to the
public no-auth UVS API).

### Components
1. `load_event()` — read the Google Sheet CSV
   (`SHEET_ID=1HkHooqo_knEEWpN7dGrY3-1fAe1EpKjFDkRR5xA2cEc`, gviz CSV export) and
   resolve the tournament currently listed. Tracks "whatever's in the sheet now" —
   nothing hardcoded.
2. `probe_uvs(event)` — GET UVS `tournament-rounds` for the event. Return current max
   round number + whether that round's matches are populated.
3. `probe_mine_api()` — GET `/api/live-tournaments` (prod). Return max round it reports.
4. `loop()` — every 5s, timestamp both probes; record first-seen time per round per
   surface; append a row to the log. When round N first appears on UVS, start a
   stopwatch; stop when round N appears on the API; log `lag_api`.
5. `summarize()` — at exit (or on demand), print the per-round table and
   median / min / max / p95 for `lag_api` and `lag_client`.

### Output
- `scripts/latency-log.csv` — append-only raw rows: `ts, source, max_round,
  matches_ready`. Append-only so an overnight Mac Mini crash loses at most the last
  sample, not the whole run.
- Printed summary table on exit.

## Run
- Background process on the Mac Mini for the tournament's duration
  (`nohup python3 scripts/latency-probe.py &` or a one-shot LaunchAgent).
- Mac Mini occasionally crashes overnight → the append-only log is the recovery path;
  re-running resumes from the existing log.

## Deliverable
1. `scripts/latency-probe.py` (probe + summary).
2. `scripts/latency-log.csv` (raw data from the test tournament run).
3. Summary: per-round lag table + median/p95 for API and client-experienced latency.

## Open / tunable
- Poll interval: 5s default; tighten to 2s for sharper resolution if needed.
- Add per-*result* tracking (not just per-round) by diffing match results, same method.
- Optional UVS-UI scrape if a true UI-vs-UI number is ever wanted.
