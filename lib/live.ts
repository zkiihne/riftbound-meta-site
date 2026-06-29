/**
 * live.ts — server-only fetch + orchestration for the "Live tournaments" section.
 *
 * Source of truth is a Google Sheet (team player tags + tournament links),
 * published as CSV. For each tournament we pull:
 *   1. current standings (riftpulse flattened RQ API) — top-level rank/record/legend
 *   2. full per-round detail (public UVS Games API) — opponent, opponent legend,
 *      table number, result, game score, and whether the current round is still
 *      being played.
 * Both are filtered to the team's tags, so each card is one team member.
 *
 * Pure logic (parsing, classification, status) lives in ./live-core and is
 * unit-tested. This module is the I/O layer.
 *
 * The sheet must be link-viewable ("Anyone with the link → Viewer") or
 * Google returns an HTML login page instead of CSV. Override the CSV source
 * with RIFTBOUND_SHEET_CSV_URL if you publish to web instead.
 */
import {
  deriveLiveStatus,
  compareStandings,
  matchToRoundDetail,
  norm,
  parseEventId,
  parseSheet,
  recordFromRounds,
  topCutStage,
  topCutFinish,
} from "./live-core";
import type {
  LiveTournament,
  PlayerStanding,
  RawEvent,
  RawMatch,
  RawPhase,
  RawStandingPlayer,
  RoundDetail,
  SheetData,
} from "./live-core";

// Re-export types/helpers so existing imports of "@/lib/live" keep working.
export * from "./live-core";

const SHEET_ID = "1HkHooqo_knEEWpN7dGrY3-1fAe1EpKjFDkRR5xA2cEc";
const SHEET_CSV_URL =
  process.env.RIFTBOUND_SHEET_CSV_URL ||
  // headers=1 forces gviz to treat exactly one header row; without it gviz's
  // auto-detection merges blank template rows into a mangled header.
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&headers=1`;

const RIFTPULSE = "https://riftpulse.net/api/rq";
const UVS = "https://api.cloudflare.riftbound.uvsgames.com/hydraproxy/api/v2";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";

// --- Fixture mode (offline visual iteration) ---------------------------------
// When RIFTBOUND_FIXTURE_EVENT=<id> is set, every upstream request resolves from
// fixtures/<id>/ + fixtures/sheet.csv (captured by scripts/capture-fixture.py)
// instead of the network — no API calls. Unset in prod; this branch is inert.
const FIXTURE_EVENT = process.env.RIFTBOUND_FIXTURE_EVENT;

function fixtureText(url: string): string | null {
  if (!FIXTURE_EVENT) return null;
  // Lazily required so the node:fs dependency never reaches a non-fixture build.
  const { readFileSync, readdirSync } = require("node:fs") as typeof import("node:fs");
  const { join } = require("node:path") as typeof import("node:path");
  const root = join(process.cwd(), "fixtures");
  const dir = join(root, FIXTURE_EVENT);
  if (url.includes("docs.google.com"))
    return readFileSync(join(root, "sheet.csv"), "utf8");
  if (url.endsWith("/events"))
    return readFileSync(join(dir, "events-list.json"), "utf8");
  if (url.includes("/standings?event_id="))
    return readFileSync(join(dir, "standings.json"), "utf8");
  if (/\/events\/\d+\/$/.test(url))
    return readFileSync(join(dir, "event.json"), "utf8");
  const rnd = url.match(/\/tournament-rounds\/(\d+)\/matches/);
  if (rnd) {
    const file = readdirSync(dir).find((f) => f.endsWith(`-${rnd[1]}.json`));
    return file
      ? readFileSync(join(dir, file), "utf8")
      : JSON.stringify({ results: [], next: null });
  }
  return null;
}
const REVALIDATE = 60; // seconds — keep data near-live without hammering APIs
// Match objects are fat (~6-7KB each, mostly signed profile-pic URLs). Keep
// pages under Next's 2MB fetch-cache ceiling so round data actually caches.
const PAGE_SIZE = 150;

async function fetchText(url: string): Promise<string> {
  const fx = fixtureText(url);
  if (fx != null) return fx;
  const res = await fetch(url, {
    headers: { "User-Agent": UA },
    next: { revalidate: REVALIDATE },
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.text();
}

// Retry wrapper — the UVS proxy returns sporadic 502s under load.
async function fetchJson<T>(url: string, tries = 3): Promise<T> {
  const fx = fixtureText(url);
  if (fx != null) {
    const data = JSON.parse(fx);
    // riftpulse returns {error:...} (HTTP 404) for non-RQ events; rethrow so the
    // caller's .catch degrades to empty standings, exactly as it would live.
    if (data && typeof data === "object" && "error" in data)
      throw new Error(String((data as { error: unknown }).error));
    return data as T;
  }
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        next: { revalidate: REVALIDATE },
      });
      if (!res.ok) throw new Error(`${url} → ${res.status}`);
      return (await res.json()) as T;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw lastErr;
}

async function fetchSheet(): Promise<SheetData> {
  return parseSheet(await fetchText(SHEET_CSV_URL));
}

// Walk every round of an event once, collecting per-round detail for each team
// handle. Returns a map keyed by normalized handle, plus the current round.
async function fetchRoundDetail(
  eventId: number,
  teamHandles: Set<string>
): Promise<{
  detail: Map<string, RoundDetail[]>;
  legends: Map<string, string>;
  currentRound: number;
  totalRounds: number;
  displayStatus: string;
  startingPlayerCount: number;
  matchCounts: Map<number, number>; // round_number → total matches (bracket size)
}> {
  const event = await fetchJson<{
    tournament_phases: RawPhase[];
    display_status?: string;
    starting_player_count?: number;
  }>(`${UVS}/events/${eventId}/`);
  const rounds: { id: number; number: number; phase: string }[] = [];
  for (const ph of event.tournament_phases ?? []) {
    const phase = ph.round_type?.includes("ELIMINATION") ? "Top Cut" : "Swiss";
    for (const r of ph.rounds ?? [])
      rounds.push({ id: r.id, number: r.round_number, phase });
  }

  const detail = new Map<string, RoundDetail[]>();
  const legends = new Map<string, string>(); // own legend per handle (deck is fixed)
  const roundsSeen = new Set<number>();
  const matchCounts = new Map<number, number>(); // total matches per round = bracket size
  const push = (h: string, d: RoundDetail) => {
    const list = detail.get(h) ?? [];
    list.push(d);
    detail.set(h, list);
  };

  await Promise.all(
    rounds.map(async ({ id, number, phase }) => {
      // UPCOMING rounds of a live event 404 until they start. A single round
      // failing must not sink the whole walk — skip it and keep the rest.
      try {
        let page = 1;
        let any = false;
        for (;;) {
          const data = await fetchJson<{ results: RawMatch[]; next: string | null }>(
            `${UVS}/tournament-rounds/${id}/matches/paginated/?page=${page}&page_size=${PAGE_SIZE}`
          );
          matchCounts.set(number, (matchCounts.get(number) ?? 0) + data.results.length);
          for (const m of data.results) {
            any = true;
            for (const rd of matchToRoundDetail(m, number, phase, teamHandles)) {
              push(rd.handle, rd.detail);
              if (rd.legend && !legends.has(rd.handle)) legends.set(rd.handle, rd.legend);
            }
          }
          if (!data.next) break;
          page++;
        }
        if (any) roundsSeen.add(number);
      } catch {
        // round not playable yet (or transient) — contributes nothing
      }
    })
  );

  for (const list of detail.values()) list.sort((a, b) => a.round - b.round);
  const currentRound = roundsSeen.size ? Math.max(...roundsSeen) : 0;
  return {
    detail,
    legends,
    currentRound,
    totalRounds: rounds.length, // every round the event lists, across phases
    displayStatus: event.display_status ?? "",
    startingPlayerCount: event.starting_player_count ?? 0,
    matchCounts,
  };
}

// UVS exposes status as a camelCase token ("inProgress"); turn it into a
// human badge ("In Progress"). Strings already containing spaces pass through.
function humanizeStatus(s: string): string {
  const t = s.trim();
  if (!t || /\s/.test(t)) return t;
  if (/[a-z][A-Z]/.test(t))
    return t.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export async function getLiveTournaments(): Promise<{
  tournaments: LiveTournament[];
  teamSize: number;
  sheetUrl: string;
  error?: string;
}> {
  const sheetUrl = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`;
  let sheet: SheetData;
  try {
    sheet = await fetchSheet();
  } catch (e) {
    return {
      tournaments: [],
      teamSize: 0,
      sheetUrl,
      error: e instanceof Error ? e.message : String(e),
    };
  }

  const team = sheet.players;
  const selfTags = new Set(
    team.filter((p) => norm(p.notes) === "self").map((p) => norm(p.tag))
  );
  const byTag = new Map(team.map((p) => [norm(p.tag), p]));
  const teamHandles = new Set(team.map((p) => norm(p.tag)));

  let eventMeta = new Map<number, RawEvent>();
  try {
    const events = await fetchJson<RawEvent[]>(`${RIFTPULSE}/events`);
    eventMeta = new Map(events.map((e) => [e.id, e]));
  } catch {
    // non-fatal — fall back to sheet-provided name/date/status
  }

  const tournaments = await Promise.all(
    sheet.tournaments.map(async (t): Promise<LiveTournament> => {
      const eventId = parseEventId(t.url);
      const meta = eventId != null ? eventMeta.get(eventId) : undefined;
      const base: LiveTournament = {
        name: t.name || meta?.name || (eventId ? `Event ${eventId}` : t.url),
        url: t.url,
        date: t.date || meta?.start_datetime?.slice(0, 10) || "",
        // Resolved after the round walk, which carries the UVS event status for
        // non-RQ events that riftpulse doesn't know about.
        status: (t.status || meta?.display_status || "").toString(),
        eventId,
        totalPlayers: 0,
        currentRound: 0,
        totalRounds: 0,
        players: [],
      };
      // Sheet status is the kill switch: once a row is marked finished, skip the
      // standings + round-detail fetch entirely. The minute-ly Vercel cron still
      // fires but each hit is a cheap no-op (read CSV, return the static card).
      if (/done|final|complete|finished/.test(norm(t.status)))
        return base;
      if (eventId == null) return { ...base, error: "no event id in URL" };

      try {
        // Standings (cheap) + round detail (heavy) in parallel. If the heavy
        // walk fails, players still render from standings.
        // Non-RQ events (e.g. SCG side events) have no riftpulse standings and
        // 404. Degrade to empty standings like the round walk does below, so the
        // card renders (round detail still works) instead of showing an error.
        const standingsP = fetchJson<{ players: RawStandingPlayer[] }>(
          `${RIFTPULSE}/standings?event_id=${eventId}`
        ).catch(() => ({ players: [] as RawStandingPlayer[] }));
        const detailP = fetchRoundDetail(eventId, teamHandles).catch(() => ({
          detail: new Map<string, RoundDetail[]>(),
          legends: new Map<string, string>(),
          currentRound: 0,
          totalRounds: 0,
          displayStatus: "",
          startingPlayerCount: 0,
          matchCounts: new Map<number, number>(),
        }));
        const [
          standings,
          {
            detail,
            legends,
            currentRound,
            totalRounds,
            displayStatus,
            startingPlayerCount,
            matchCounts,
          },
        ] = await Promise.all([standingsP, detailP]);

        // Sheet status wins; then riftpulse meta; then the UVS event status
        // (the only source for non-RQ events), humanized for display.
        const statusText = (
          t.status ||
          meta?.display_status ||
          humanizeStatus(displayStatus)
        ).toString();
        const eventComplete = statusText.toLowerCase().includes("complete");

        const active = standings.players.filter(
          (p) => p.registration_status !== "DROPPED_BEFORE_ROUND_1"
        );
        const players: PlayerStanding[] = [];
        const added = new Set<string>();
        for (const p of active) {
          const member = byTag.get(norm(p.username));
          if (!member) continue;
          const handle = norm(p.username);
          const rounds = detail.get(handle) ?? [];
          const cur = rounds.find((r) => r.round === currentRound);
          const { liveStatus, isPlaying } = deriveLiveStatus({
            eventComplete,
            currentRound,
            cur,
          });

          players.push({
            name: member.name,
            tag: p.username,
            rank: p.final_place_in_standings ?? 0,
            wins: p.matches_won ?? 0,
            losses: p.matches_lost ?? 0,
            draws: p.matches_drawn ?? 0,
            legend: p.legend_name ?? "—",
            isSelf: selfTags.has(handle),
            rounds,
            liveStatus,
            isPlaying,
          });
          added.add(handle);
        }

        // Non-RQ events have no riftpulse standings, so team members only appear
        // in the UVS round detail. Synthesize them from rounds (record + own
        // legend derived from the matches; unranked since there's no standings).
        for (const [handle, rounds] of detail) {
          if (added.has(handle)) continue;
          const member = byTag.get(handle);
          if (!member) continue;
          const cur = rounds.find((r) => r.round === currentRound);
          const { liveStatus, isPlaying } = deriveLiveStatus({
            eventComplete,
            currentRound,
            cur,
          });
          const { wins, losses, draws } = recordFromRounds(rounds);
          players.push({
            name: member.name,
            tag: member.tag,
            rank: 0,
            wins,
            losses,
            draws,
            legend: legends.get(handle) ?? "—",
            isSelf: selfTags.has(handle),
            rounds,
            liveStatus,
            isPlaying,
          });
          added.add(handle);
        }
        // Bracket annotations: label each Top Cut round by its stage, and give
        // the player a finish (Champion / Finalist / Top N) from how far they went.
        for (const pl of players) {
          for (const r of pl.rounds) {
            if (r.phase === "Top Cut")
              r.stage = topCutStage(matchCounts.get(r.round) ?? 0);
          }
          const finish = topCutFinish(pl.rounds, matchCounts);
          if (finish) pl.finish = finish;
        }

        players.sort(compareStandings);
        return {
          ...base,
          status: statusText,
          // Real field size: standings count for RQ events, UVS starting count
          // for non-RQ events. Never the team-member count (was misleading).
          totalPlayers: active.length || startingPlayerCount,
          currentRound,
          totalRounds,
          players,
        };
      } catch (e) {
        return { ...base, error: e instanceof Error ? e.message : String(e) };
      }
    })
  );

  return { tournaments, teamSize: team.length, sheetUrl };
}
