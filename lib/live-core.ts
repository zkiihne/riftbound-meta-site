/**
 * live-core.ts — pure, network-free logic for the Live tournaments feature.
 *
 * Everything here is deterministic and unit-tested (see lib/__tests__). The
 * fetch/orchestration layer lives in lib/live.ts and imports from here. Keeping
 * the pure pieces separate also keeps the server fetch code out of the client
 * bundle when components import helpers like formatRecord.
 */

export interface TeamPlayer {
  name: string; // display name (falls back to tag)
  tag: string; // in-event handle, matched against standings
  notes: string;
}

export interface SheetTournament {
  name: string;
  url: string;
  date: string;
  status: string;
}

export interface SheetData {
  players: TeamPlayer[];
  tournaments: SheetTournament[];
}

export interface RoundDetail {
  round: number;
  phase: string; // "Swiss" | "Top Cut"
  table: number | null;
  result: "W" | "L" | "D" | "BYE" | "—"; // "—" = in progress / unreported
  games: string; // "2-1" from player's perspective, or ""
  inProgress: boolean;
  opponent: string | null;
  opponentLegend: string | null;
  opponentRecord: string | null;
  stage?: string; // bracket label for Top Cut rounds ("Top 8", "Final")
}

export interface PlayerStanding {
  name: string;
  tag: string;
  rank: number; // current place; 0 = not yet ranked
  wins: number; // riftpulse counts byes as wins
  losses: number;
  draws: number;
  legend: string;
  isSelf: boolean;
  rounds: RoundDetail[];
  liveStatus: string; // "Final" | "Playing R12" | "R12 reported" | ""
  isPlaying: boolean;
  finish?: string; // top-cut result ("Champion" | "Finalist" | "Top 8" | …)
}

export interface LiveTournament {
  name: string;
  url: string;
  date: string;
  status: string;
  eventId: number | null;
  totalPlayers: number;
  currentRound: number;
  totalRounds: number;
  players: PlayerStanding[];
  error?: string;
}

// ---- Raw API shapes (exported so tests can build typed fixtures) ----

export interface RawStandingPlayer {
  username: string;
  legend_name: string | null;
  final_place_in_standings: number;
  matches_won: number;
  matches_lost: number;
  matches_drawn: number;
  registration_status: string;
}

export interface RawEvent {
  id: number;
  name: string;
  display_status: string;
  start_datetime: string;
}

export interface RawPhase {
  order_in_phases: number;
  round_type: string;
  rounds: { id: number; round_number: number }[];
}

export interface RawRel {
  player: { id: number } | null;
  user_event_status: {
    best_identifier: string | null;
    matches_won: number;
    matches_lost: number;
    deck_defining_card: { name: string } | null;
  } | null;
}

export interface RawMatch {
  status: string;
  table_number: number | null;
  match_is_bye: boolean;
  match_is_loss: boolean;
  match_is_intentional_draw: boolean;
  match_is_unintentional_draw: boolean;
  winning_player: number | null;
  games_won_by_winner: number;
  games_won_by_loser: number;
  games_drawn: number;
  player_match_relationships: RawRel[];
}

// ---- Pure helpers ----

// Normalize a handle so "ASC zkiihne", "ASC_zkiihne", "asc  zkiihne" all match.
export function norm(s: string): string {
  return s.toLowerCase().replace(/[_\s]+/g, " ").trim();
}

// Minimal RFC-4180-ish CSV parser (handles quotes, embedded commas/newlines).
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.some((v) => v.trim() !== "")) rows.push(row);
  }
  return rows;
}

// Event ids are numeric; grab the longest digit run in the locator URL.
export function parseEventId(url: string): number | null {
  const m = url.match(/(\d{3,})/);
  return m ? Number(m[0]) : null;
}

// Parse the team/tournament sheet CSV. Throws if Google served an HTML login
// page instead of CSV (sheet not publicly readable).
export function parseSheet(text: string): SheetData {
  if (text.trimStart().startsWith("<")) {
    throw new Error(
      "sheet is not publicly readable — set link sharing to “Anyone with the link → Viewer”"
    );
  }
  const rows = parseCsv(text);
  if (rows.length === 0) return { players: [], tournaments: [] };

  const header = rows[0].map((h) => norm(h));
  const col = (name: string) => header.indexOf(name);
  const ci = {
    type: col("type"),
    name: col("name"),
    tag: col("tag"),
    url: col("url"),
    date: col("date"),
    status: col("status"),
    notes: col("notes"),
  };
  const get = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");

  const players: TeamPlayer[] = [];
  const tournaments: SheetTournament[] = [];
  for (const r of rows.slice(1)) {
    const type = norm(get(r, ci.type));
    if (type === "player") {
      const tag = get(r, ci.tag);
      if (!tag) continue;
      players.push({ name: get(r, ci.name) || tag, tag, notes: get(r, ci.notes) });
    } else if (type === "tournament") {
      const url = get(r, ci.url);
      if (!url || !parseEventId(url)) continue;
      tournaments.push({
        name: get(r, ci.name),
        url,
        date: get(r, ci.date),
        status: get(r, ci.status),
      });
    }
  }
  return { players, tournaments };
}

// W-L-D record. Byes are already counted in wins by the source. Show draws
// only when there are any, so clean records stay "10-3".
export function formatRecord(p: { wins: number; losses: number; draws: number }): string {
  return p.draws > 0 ? `${p.wins}-${p.losses}-${p.draws}` : `${p.wins}-${p.losses}`;
}

// A bye is a win — both for styling and for the per-round label.
export function isWinResult(result: RoundDetail["result"]): boolean {
  return result === "W" || result === "BYE";
}

export function roundResultLabel(result: RoundDetail["result"]): string {
  return result === "BYE" ? "W" : result;
}

// Classify a match from a player's perspective into result + game score.
export function classifyMatch(
  m: RawMatch,
  meId: number | null
): { result: RoundDetail["result"]; games: string; inProgress: boolean } {
  const inProgress = m.status !== "COMPLETE" && !m.match_is_bye;
  const isDraw = m.match_is_intentional_draw || m.match_is_unintentional_draw;
  let result: RoundDetail["result"];
  if (m.match_is_bye) result = "BYE";
  else if (inProgress) result = "—";
  else if (isDraw) result = "D";
  else if (m.winning_player != null && m.winning_player === meId) result = "W";
  else result = "L";

  let games = "";
  if (result === "W") games = `${m.games_won_by_winner}-${m.games_won_by_loser}`;
  else if (result === "L") games = `${m.games_won_by_loser}-${m.games_won_by_winner}`;
  else if (result === "D" && m.games_drawn) games = `${m.games_drawn} drawn`;
  return { result, games, inProgress };
}

// Derive a W-L-D record from a player's parsed rounds. Byes count as wins;
// in-progress rounds ("—") aren't counted yet. Used when riftpulse standings
// are unavailable (non-RQ events) and the record must come from round detail.
// Only Swiss rounds count — single-elimination bracket results are reported as
// a placement (see topCutFinish), not folded into the W-L-D record.
export function recordFromRounds(rounds: RoundDetail[]): {
  wins: number;
  losses: number;
  draws: number;
} {
  let wins = 0,
    losses = 0,
    draws = 0;
  for (const r of rounds) {
    if (r.phase !== "Swiss") continue;
    if (isWinResult(r.result)) wins++;
    else if (r.result === "L") losses++;
    else if (r.result === "D") draws++;
  }
  return { wins, losses, draws };
}

// Bracket-stage label for a single-elimination round, from how many matches it
// holds: 1 = the Final, 2 = Top 4, 4 = Top 8, 8 = Top 16, …
export function topCutStage(matchesInRound: number): string {
  return matchesInRound <= 1 ? "Final" : `Top ${matchesInRound * 2}`;
}

// A player's top-cut finish, from their rounds plus the bracket size of each
// round. Champion if they won the Final; otherwise the stage where they were
// eliminated ("Finalist" = lost the Final, "Top 8" = lost the Top 8 round).
// Undefined when they never made the cut, or are still alive in a live bracket.
export function topCutFinish(
  rounds: RoundDetail[],
  matchCounts: Map<number, number>
): string | undefined {
  const tc = rounds.filter((r) => r.phase === "Top Cut");
  if (tc.length === 0) return undefined;
  const lost = tc.find((r) => r.result === "L");
  if (lost) {
    const m = matchCounts.get(lost.round) ?? 0;
    return m <= 1 ? "Finalist" : `Top ${m * 2}`;
  }
  const wonFinal = tc.some(
    (r) => (matchCounts.get(r.round) ?? 0) <= 1 && isWinResult(r.result)
  );
  return wonFinal ? "Champion" : undefined;
}

// Order the standings list: best record first — most wins, then fewest losses,
// then most draws — falling back to official rank for ties (rank encodes
// tiebreakers we don't compute; 0 = unranked and sorts last).
export function compareStandings(
  a: Pick<PlayerStanding, "wins" | "losses" | "draws" | "rank">,
  b: Pick<PlayerStanding, "wins" | "losses" | "draws" | "rank">
): number {
  if (b.wins !== a.wins) return b.wins - a.wins;
  if (a.losses !== b.losses) return a.losses - b.losses;
  if (b.draws !== a.draws) return b.draws - a.draws;
  return (a.rank || Infinity) - (b.rank || Infinity);
}

// Build a round-detail row for EVERY team member in a match. Returns one entry
// per team member (so a team-mirror match yields two, each seeing the other as
// opponent), or an empty array if no team member is in it. Each entry carries
// the member's own legend so players can be synthesized from round detail when
// standings are missing.
export function matchToRoundDetail(
  m: RawMatch,
  roundNumber: number,
  phase: string,
  teamHandles: Set<string>
): { handle: string; legend: string | null; detail: RoundDetail }[] {
  const sides = m.player_match_relationships.map((rel) => ({
    id: rel.player?.id ?? null,
    handle: rel.user_event_status?.best_identifier ?? null,
    legend: rel.user_event_status?.deck_defining_card?.name ?? null,
    record: rel.user_event_status
      ? `${rel.user_event_status.matches_won}-${rel.user_event_status.matches_lost}`
      : null,
  }));

  const out: { handle: string; legend: string | null; detail: RoundDetail }[] = [];
  sides.forEach((me, meIdx) => {
    if (!me.handle || !teamHandles.has(norm(me.handle))) return;
    const opp = sides.find((_, i) => i !== meIdx) ?? null;
    const { result, games, inProgress } = classifyMatch(m, me.id);
    out.push({
      handle: norm(me.handle),
      legend: me.legend,
      detail: {
        round: roundNumber,
        phase,
        table: m.table_number,
        result,
        games,
        inProgress,
        opponent: m.match_is_bye ? null : opp?.handle ?? null,
        opponentLegend: m.match_is_bye ? null : opp?.legend ?? null,
        opponentRecord: m.match_is_bye ? null : opp?.record ?? null,
      },
    });
  });
  return out;
}

// Top-level live status badge for a player given the event/round state.
export function deriveLiveStatus(opts: {
  eventComplete: boolean;
  currentRound: number;
  cur: RoundDetail | undefined;
}): { liveStatus: string; isPlaying: boolean } {
  const { eventComplete, currentRound, cur } = opts;
  const isPlaying = !eventComplete && !!cur?.inProgress;
  let liveStatus = "";
  if (eventComplete) liveStatus = "Final";
  else if (isPlaying)
    liveStatus = `Playing R${currentRound}${cur?.table ? ` · table ${cur.table}` : ""}`;
  else if (cur) liveStatus = `R${currentRound} reported`;
  else if (currentRound) liveStatus = `Awaiting R${currentRound}`;
  return { liveStatus, isPlaying };
}
