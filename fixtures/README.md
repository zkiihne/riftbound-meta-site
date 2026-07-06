# Live-tournament fixtures

Frozen snapshots of the live APIs that `lib/live.ts` consumes, so the
"Live tournaments" pipeline can be iterated against fixed data instead of
hitting (or waiting on) the real UVS / riftpulse endpoints.

## Capture / refresh

```bash
python3 scripts/capture-fixture.py <event_id>
```

Writes `fixtures/<event_id>/` with raw response blobs whose shapes match
`lib/live.ts` exactly:

| file | source endpoint |
|------|-----------------|
| `event.json` | `UVS /events/{id}/` |
| `standings.json` | `riftpulse /standings?event_id=` (error blob for non-RQ events) |
| `events-list.json` | `riftpulse /events` |
| `round-<n>-<round_id>.json` | `UVS /tournament-rounds/{round_id}/matches/paginated/` (all pages merged) |
| `meta.json` | capture timestamp + round index |

## Current snapshot

`526345/` — **SCG CON Las Vegas — Riftbound $5K Constructed**, captured
2026-06-28 mid-round-5 (`inProgress`). This is the sheet's "Test event".

Why it's a good test case:
1. Non-RQ event → riftpulse returns `event not found`, so players are
   synthesized from UVS round detail (the fallback path in `getLiveTournaments`).
2. 4 ASC team handles are present (`ASC Derek`, `ASC Hfang`, `ASC Ryan`,
   `ASC nalkpas`) → cards actually render through the team filter.
3. Live status: round 6 exists but has 0 matches (not started) while round 5 is
   active → exercises `currentRound` / `deriveLiveStatus`.

Re-run the capture command above to refresh as the event progresses (or after it
finalizes, to snapshot a completed-event state).
