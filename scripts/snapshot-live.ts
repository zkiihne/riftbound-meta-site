/**
 * snapshot-live.ts — freeze a finished tournament's card to disk so the site
 * keeps showing its final standings WITHOUT ever re-scraping the live APIs.
 *
 * Flow when an event wraps up:
 *   1. npx tsx scripts/snapshot-live.ts <eventId> [<eventId> ...]
 *      (no args → snapshots every Tournament row currently in the sheet)
 *   2. mark that tournament's row Status = "complete" in the control sheet
 *   3. commit data/live-snapshots/<eventId>.json and redeploy
 *
 * After that, lib/live.ts serves the committed snapshot for the completed row
 * (kill switch) and never hits riftpulse/UVS for it again.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { snapshotEvent, parseEventId, type SheetTournament } from "../lib/live";

const OUT_DIR = join(process.cwd(), "data", "live-snapshots");

async function sheetEventIds(): Promise<number[]> {
  // Re-derive the tournament ids straight from the published sheet CSV so a
  // bare run mirrors exactly what the site tracks.
  const SHEET_ID = "1HkHooqo_knEEWpN7dGrY3-1fAe1EpKjFDkRR5xA2cEc";
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&headers=1`;
  const { parseSheet } = await import("../lib/live-core");
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  const sheet = parseSheet(await res.text());
  return sheet.tournaments
    .map((t: SheetTournament) => parseEventId(t.url))
    .filter((id): id is number => id != null);
}

async function main() {
  const argIds = process.argv
    .slice(2)
    .map((a) => Number(a))
    .filter((n) => Number.isFinite(n));
  const ids = argIds.length ? argIds : await sheetEventIds();
  if (!ids.length) {
    console.error("no event ids to snapshot (pass ids or add Tournament rows)");
    process.exit(1);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  let failures = 0;
  for (const id of ids) {
    try {
      const card = await snapshotEvent(id);
      const file = join(OUT_DIR, `${id}.json`);
      writeFileSync(file, JSON.stringify(card, null, 2));
      console.log(
        `✓ ${id}  ${card.name} — ${card.players.length} player(s), status "${card.status}"`
      );
    } catch (e) {
      failures++;
      console.error(`✗ ${id}  ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failures) process.exit(1);
}

main();
