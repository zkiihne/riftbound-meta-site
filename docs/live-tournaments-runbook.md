# Runbook — Adding a tournament to the Live section

**Trigger:** Zachary pastes a UVS locator link (e.g. `https://locator.riftbound.uvsgames.com/events/683264`) and says "let's do this" / "add this one" / similar.

This is MY playbook. Execute it, guide him through the one manual step (pasting a sheet row — I can't edit the sheet cells myself), then verify.

## How the pipeline works (context)
- Source of truth = Google Sheet "Riftbound Live — Team & Tournaments", id `1HkHooqo_knEEWpN7dGrY3-1fAe1EpKjFDkRR5xA2cEc`, read as CSV via gviz in `lib/live.ts`.
- Each **Tournament** row → site pulls live standings (riftpulse `/api/rq/standings`) + full round detail (UVS API), filtered to the **Player** rows (the ASC roster).
- Page is ISR `revalidate: 60`. Live events update every ~60s; completed events are final.
- **Status/Date blank in the sheet = auto-pulled from the API**, and the event auto-flips to `Final` when riftpulse marks it complete. Only hardcode `complete` for archived events.

## Steps

1. **Extract the event id** — trailing digits of the URL.

2. **Confirm it's real + get meta:**
   ```bash
   curl -s "https://riftpulse.net/api/rq/events" -A "Mozilla/5.0" \
     | python3 -c "import sys,json;[print(e['id'],e.get('display_status'),e.get('start_datetime'),e.get('name')) for e in json.load(sys.stdin) if e['id']==<ID>]"
   ```
   If it's not in riftpulse (non-RQ event), check UVS directly: `curl -s "https://api.cloudflare.riftbound.uvsgames.com/hydraproxy/api/v2/events/<ID>/"` — if that has `tournament_phases`, round detail will work even if riftpulse standings don't.

3. **See which ASC teammates are in it** (and catch new handles to add):
   ```bash
   curl -s "https://riftpulse.net/api/rq/standings?event_id=<ID>" -A "Mozilla/5.0" \
     | python3 -c "import sys,json;d=json.load(sys.stdin);[print(p['username']) for p in d['players'] if p['username'].startswith('ASC ') and p.get('registration_status')!='DROPPED_BEFORE_ROUND_1']"
   ```
   If any ASC handle here is **not** already a Player row in the sheet, tell Zachary to add it too (`Player, <name>, ASC <handle>, , , ,`).

4. **Give him the exact Tournament row to paste** into the sheet (I can't edit cells — Drive MCP only creates files). For a **live/upcoming** event leave Date + Status blank so they auto-fill:
   ```
   Tournament, <Event Name>, , <URL>, , ,
   ```
   For an **archived** event, fill them: `Tournament, <Name>, , <URL>, <YYYY-MM-DD>, complete,`

5. **Verify** after he pastes (wait ~60s for revalidation):
   ```bash
   curl -s "https://riftbound-meta-site.vercel.app" -A "Mozilla/5.0" \
     | python3 -c "import sys;h=sys.stdin.read();print('shows:', '<Event Name>' in h)"
   ```
   Or run the pipeline directly to confirm players/rounds resolve:
   ```bash
   cd ~/projects/riftbound-meta-site && npx tsx -e "import {getLiveTournaments} from './lib/live';(async()=>{const r=await getLiveTournaments();for(const t of r.tournaments)console.log(t.name,t.status,t.players.length,'players')})()"
   ```

6. **If it's live**, remind him it refreshes ~every minute on its own — no redeploy needed. Push a notification only if he asked to be pinged.

## Tests
- `npm test` (Vitest, `vitest run`) — run before/after any change to `lib/live*.ts` or `TeamPlayerCard`. `npm run test:watch` while iterating.
- Pure logic lives in `lib/live-core.ts` (no network) and is unit-tested in `lib/__tests__/live-core.test.ts` (CSV parse, event-id, bye=win, draws, game score, live status).
- The whole `getLiveTournaments` pipeline is integration-tested with mocked `fetch` in `lib/__tests__/live-pipeline.test.ts` (team filter, dropped-player exclusion, byes-as-wins, draws in record, round detail, Final vs live status, sheet-not-public error, round-walk-failure fallback).
- If you change a record/result rule, add/adjust a test there first so regressions get caught.

## Gotchas
- **I cannot edit the sheet** — hand Zachary the row text to paste. Only recreate the sheet as a last resort (changes the id → must re-share + update `SHEET_ID` in `lib/live.ts` + redeploy).
- Sheet must stay **link-viewable** ("Anyone with the link → Viewer") or the section shows "not publicly readable".
- Standings come from the **riftpulse RQ API** — non-RQ events may have no standings (round detail from UVS still renders).
- **Don't raise `PAGE_SIZE` above ~150** — match objects are ~9KB each; bigger pages blow past Next's 2MB fetch-cache ceiling and round data stops caching.
- Completed events are final and won't visibly change — that's expected.
- After any **code** change: `npx vercel --prod --yes`. Pure sheet edits need no deploy.
