import { describe, it, expect, vi, afterEach } from "vitest";
import { getLiveTournaments } from "../live";

// ---- fixtures ----

const SHEET_CSV = [
  "Type,Name,Tag,URL,Date,Status,Notes",
  "Player,Zachary Kiihne,ASC zkiihne,,,,self",
  "Player,Derek,ASC Derek,,,,",
  "Player,Ghost,ASC Ghost,,,,", // dropped in standings → excluded
  // Blank sheet status → the fetch+assemble path runs; completion comes from
  // the upstream display_status. A "complete" sheet status is the kill switch
  // (serves a snapshot instead) and is covered separately below.
  "Tournament,Hartford RQ,,https://locator.riftbound.uvsgames.com/events/683264,2026-06-20,,",
].join("\n");

// Same sheet but with the kill switch tripped (row marked complete).
const SHEET_CSV_COMPLETE = SHEET_CSV.replace(
  ",2026-06-20,,",
  ",2026-06-20,complete,"
);

const ZK = 11,
  DEREK = 22,
  GHOST = 33,
  FACTOR = 44,
  OPP1 = 91,
  OPP2 = 92,
  OPP3 = 93;

const STANDINGS = {
  players: [
    s("ASC Derek", 5, 11, 2, 1, "Master Yi, Wuju Bladesman"),
    s("ASC zkiihne", 81, 10, 3, 0, "Viktor, Herald of the Arcane"),
    s("Factor", 1, 14, 1, 0, "Master Yi, Wuju Bladesman"), // not on team
    { ...s("ASC Ghost", 0, 0, 0, 0, null), registration_status: "DROPPED_BEFORE_ROUND_1" },
  ],
};

const EVENTS = [
  {
    id: 683264,
    name: "Riftbound Regional Qualifier - Hartford",
    display_status: "complete",
    start_datetime: "2026-06-20T14:00:00+00:00",
  },
];

const EVENT_PHASES = {
  tournament_phases: [
    {
      order_in_phases: 1,
      round_type: "SWISS",
      rounds: [
        { id: 970061, round_number: 1 },
        { id: 970062, round_number: 2 },
      ],
    },
  ],
};

const MATCHES: Record<number, unknown[]> = {
  970061: [
    // zkiihne gets a bye
    bye(ZK, "ASC zkiihne", "Viktor, Herald of the Arcane"),
    // Derek wins vs a rando
    won(DEREK, "ASC Derek", "Master Yi, Wuju Bladesman", OPP1, "Rando1", "Ahri, Nine-Tailed Fox", 100, 2, 1, 11, 2, 5, 6),
    // a match with no team member → ignored
    won(FACTOR, "Factor", "Master Yi", OPP2, "X", "Vex", 1, 2, 0, 14, 1, 3, 4),
  ],
  970062: [
    // zkiihne wins 2-0
    won(ZK, "ASC zkiihne", "Viktor, Herald of the Arcane", OPP2, "sUwUbaru", "Vex, Gloomist", 50, 2, 0, 10, 3, 7, 6),
    // Derek draws
    draw(DEREK, "ASC Derek", "Master Yi, Wuju Bladesman", OPP3, "Drawey", "Diana, Scorn of the Moon", 60),
  ],
};

// ---- fixture builders ----

function s(
  username: string,
  place: number,
  won: number,
  lost: number,
  drawn: number,
  legend: string | null
) {
  return {
    username,
    legend_name: legend,
    final_place_in_standings: place,
    matches_won: won,
    matches_lost: lost,
    matches_drawn: drawn,
    registration_status: "COMPLETE",
  };
}

function rel(id: number, handle: string, legend: string, won = 0, lost = 0) {
  return {
    player: { id },
    user_event_status: {
      best_identifier: handle,
      matches_won: won,
      matches_lost: lost,
      deck_defining_card: { name: legend },
    },
  };
}

function baseMatch() {
  return {
    status: "COMPLETE",
    table_number: null as number | null,
    match_is_bye: false,
    match_is_loss: false,
    match_is_intentional_draw: false,
    match_is_unintentional_draw: false,
    winning_player: null as number | null,
    games_won_by_winner: 0,
    games_won_by_loser: 0,
    games_drawn: 0,
    player_match_relationships: [] as unknown[],
  };
}

function bye(id: number, handle: string, legend: string) {
  return {
    ...baseMatch(),
    match_is_bye: true,
    player_match_relationships: [rel(id, handle, legend)],
  };
}

function won(
  meId: number,
  meHandle: string,
  meLegend: string,
  oppId: number,
  oppHandle: string,
  oppLegend: string,
  table: number,
  gw: number,
  gl: number,
  meW: number,
  meL: number,
  oppW: number,
  oppL: number
) {
  return {
    ...baseMatch(),
    table_number: table,
    winning_player: meId,
    games_won_by_winner: gw,
    games_won_by_loser: gl,
    player_match_relationships: [
      rel(meId, meHandle, meLegend, meW, meL),
      rel(oppId, oppHandle, oppLegend, oppW, oppL),
    ],
  };
}

function draw(
  meId: number,
  meHandle: string,
  meLegend: string,
  oppId: number,
  oppHandle: string,
  oppLegend: string,
  table: number
) {
  return {
    ...baseMatch(),
    table_number: table,
    match_is_intentional_draw: true,
    games_drawn: 1,
    player_match_relationships: [
      rel(meId, meHandle, meLegend),
      rel(oppId, oppHandle, oppLegend),
    ],
  };
}

// ---- fetch router ----

function resp(body: unknown) {
  return {
    ok: true,
    status: 200,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    json: async () => body,
  };
}

interface Cfg {
  sheetCsv?: string;
  standings?: unknown;
  events?: unknown;
  eventPhases?: unknown;
  matchesByRound?: Record<number, unknown[]>;
}

function installFetch(cfg: Cfg = {}) {
  const c = {
    sheetCsv: SHEET_CSV,
    standings: STANDINGS,
    events: EVENTS,
    eventPhases: EVENT_PHASES,
    matchesByRound: MATCHES,
    ...cfg,
  };
  const mock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes("docs.google.com")) return resp(c.sheetCsv);
    if (u.includes("riftpulse") && u.includes("standings")) return resp(c.standings);
    if (u.includes("riftpulse") && u.includes("/events")) return resp(c.events);
    if (u.includes("uvsgames") && u.includes("tournament-rounds")) {
      const rid = Number(u.match(/tournament-rounds\/(\d+)/)![1]);
      return resp({ results: c.matchesByRound[rid] ?? [], next: null });
    }
    if (u.includes("uvsgames") && u.includes("/events/")) return resp(c.eventPhases);
    return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

afterEach(() => vi.unstubAllGlobals());

// ---- tests ----

describe("getLiveTournaments — completed event", () => {
  it("filters to the team, drops withdrawn players, and sorts by rank", async () => {
    installFetch();
    const { tournaments, teamSize } = await getLiveTournaments();
    expect(teamSize).toBe(3); // 3 player rows in the sheet
    const t = tournaments[0];
    expect(t.error).toBeUndefined();
    expect(t.name).toBe("Hartford RQ");
    expect(t.totalPlayers).toBe(3); // active only (Ghost dropped)
    // Factor (not on team) and Ghost (dropped) excluded; sorted by rank.
    expect(t.players.map((p) => p.name)).toEqual(["Derek", "Zachary Kiihne"]);
  });

  it("includes draws in the record and counts byes as wins", async () => {
    installFetch();
    const t = (await getLiveTournaments()).tournaments[0];
    const derek = t.players.find((p) => p.name === "Derek")!;
    expect([derek.wins, derek.losses, derek.draws]).toEqual([11, 2, 1]);
    const zk = t.players.find((p) => p.name === "Zachary Kiihne")!;
    // zkiihne's bye is already inside his 10 wins (from standings) and shows as
    // a BYE round.
    expect(zk.wins).toBe(10);
    expect(zk.rounds.find((r) => r.round === 1)!.result).toBe("BYE");
  });

  it("marks self and builds round-by-round detail", async () => {
    installFetch();
    const t = (await getLiveTournaments()).tournaments[0];
    const zk = t.players.find((p) => p.name === "Zachary Kiihne")!;
    expect(zk.isSelf).toBe(true);
    expect(t.players.find((p) => p.name === "Derek")!.isSelf).toBe(false);

    expect(t.currentRound).toBe(2);
    // R1 bye → no opponent; R2 win 2-0 vs sUwUbaru on Vex.
    const r1 = zk.rounds.find((r) => r.round === 1)!;
    expect(r1.opponent).toBeNull();
    const r2 = zk.rounds.find((r) => r.round === 2)!;
    expect(r2).toMatchObject({
      result: "W",
      games: "2-0",
      table: 50,
      opponent: "sUwUbaru",
      opponentLegend: "Vex, Gloomist",
    });

    // Derek's round 2 is a draw.
    const derek = t.players.find((p) => p.name === "Derek")!;
    expect(derek.rounds.find((r) => r.round === 2)!.result).toBe("D");
  });

  it("reports Final status for a completed event", async () => {
    installFetch();
    const t = (await getLiveTournaments()).tournaments[0];
    expect(t.players.every((p) => p.liveStatus === "Final")).toBe(true);
    expect(t.players.every((p) => p.isPlaying === false)).toBe(true);
  });
});

describe("getLiveTournaments — kill switch (sheet marked complete)", () => {
  it("serves the static card without scraping when no snapshot is committed", async () => {
    // No data/live-snapshots/683264.json exists in the test cwd, so the kill
    // switch falls back to the empty card — and must NOT hit the live APIs.
    const mock = installFetch({ sheetCsv: SHEET_CSV_COMPLETE });
    const t = (await getLiveTournaments()).tournaments[0];
    expect(t.name).toBe("Hartford RQ");
    expect(t.status).toBe("complete");
    expect(t.players).toEqual([]);
    // Only the sheet CSV was fetched — no riftpulse standings, no UVS.
    const hosts = mock.mock.calls.map(([u]) => String(u));
    expect(hosts.some((u) => u.includes("docs.google.com"))).toBe(true);
    expect(hosts.some((u) => u.includes("uvsgames"))).toBe(false);
    expect(hosts.some((u) => u.includes("standings"))).toBe(false);
  });
});

describe("getLiveTournaments — live event", () => {
  it("shows Playing for an unreported current-round match, reported otherwise", async () => {
    // Event still running; zkiihne's R2 match is in progress, Derek reported.
    const liveStandings = {
      players: [
        s("ASC zkiihne", 20, 7, 5, 0, "Viktor, Herald of the Arcane"),
        s("ASC Derek", 8, 9, 3, 0, "Master Yi, Wuju Bladesman"),
      ],
    };
    const liveMatches: Record<number, unknown[]> = {
      970061: [
        won(ZK, "ASC zkiihne", "Viktor", OPP1, "a", "Ahri", 10, 2, 0, 7, 5, 1, 1),
        won(DEREK, "ASC Derek", "Master Yi", OPP2, "b", "Vex", 11, 2, 1, 9, 3, 1, 1),
      ],
      970062: [
        {
          ...baseMatch(),
          status: "IN_PROGRESS",
          table_number: 3,
          winning_player: null,
          player_match_relationships: [
            rel(ZK, "ASC zkiihne", "Viktor"),
            rel(OPP3, "liveopp", "Diana"),
          ],
        },
        won(DEREK, "ASC Derek", "Master Yi", OPP1, "c", "Ahri", 4, 2, 0, 9, 3, 2, 2),
      ],
    };
    installFetch({
      sheetCsv: SHEET_CSV.replace(",2026-06-20,complete,", ",,,"), // blank status
      events: [{ ...EVENTS[0], display_status: "inProgress" }],
      standings: liveStandings,
      matchesByRound: liveMatches,
    });

    const t = (await getLiveTournaments()).tournaments[0];
    expect(t.status).toBe("inProgress");
    const zk = t.players.find((p) => p.name === "Zachary Kiihne")!;
    expect(zk.isPlaying).toBe(true);
    expect(zk.liveStatus).toBe("Playing R2 · table 3");
    const derek = t.players.find((p) => p.name === "Derek")!;
    expect(derek.isPlaying).toBe(false);
    expect(derek.liveStatus).toBe("R2 reported");
  });
});

describe("getLiveTournaments — error handling", () => {
  it("returns a helpful error when the sheet isn't public", async () => {
    installFetch({ sheetCsv: "<!DOCTYPE html><html>login</html>" });
    const r = await getLiveTournaments();
    expect(r.tournaments).toHaveLength(0);
    expect(r.error).toMatch(/not publicly readable/);
  });

  it("attributes a team-mirror match to BOTH players (record from rounds)", async () => {
    // Two team members face each other in R1: Derek beats zkiihne. Both players
    // must get that round — and the loser's L must count — even with no
    // standings (record derived from rounds).
    const phases = {
      tournament_phases: [
        { order_in_phases: 1, round_type: "SWISS", rounds: [{ id: 970061, round_number: 1 }] },
      ],
    };
    const mirror: Record<number, unknown[]> = {
      970061: [
        // Derek (winner) listed first, zkiihne (loser) second.
        won(DEREK, "ASC Derek", "Master Yi, Wuju Bladesman", ZK, "ASC zkiihne", "Viktor, Herald of the Arcane", 1, 2, 0, 1, 0, 0, 1),
      ],
    };
    const mock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("docs.google.com")) return resp(SHEET_CSV);
      if (u.includes("riftpulse") && u.includes("standings"))
        return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
      if (u.includes("riftpulse") && u.includes("/events")) return resp(EVENTS);
      if (u.includes("uvsgames") && u.includes("tournament-rounds")) {
        const rid = Number(u.match(/tournament-rounds\/(\d+)/)![1]);
        return resp({ results: mirror[rid] ?? [], next: null });
      }
      if (u.includes("uvsgames") && u.includes("/events/")) return resp(phases);
      return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
    });
    vi.stubGlobal("fetch", mock);

    const t = (await getLiveTournaments()).tournaments[0];
    const derek = t.players.find((p) => p.name === "Derek")!;
    const zk = t.players.find((p) => p.name === "Zachary Kiihne")!;
    expect([derek.wins, derek.losses]).toEqual([1, 0]);
    expect([zk.wins, zk.losses]).toEqual([0, 1]); // his loss must not be dropped
    // Each sees the other as opponent.
    expect(derek.rounds[0]).toMatchObject({ result: "W", opponent: "ASC zkiihne" });
    expect(zk.rounds[0]).toMatchObject({ result: "L", opponent: "ASC Derek" });
  });

  it("renders team players from UVS round detail when standings are unavailable (non-RQ event)", async () => {
    // riftpulse standings 404s (non-RQ event, e.g. an SCG side event). The card
    // must NOT error — and team members present in the UVS round data must still
    // render, with their record + legend derived from the rounds themselves.
    const mock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("docs.google.com")) return resp(SHEET_CSV);
      if (u.includes("riftpulse") && u.includes("standings"))
        return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
      if (u.includes("riftpulse") && u.includes("/events")) return resp(EVENTS);
      if (u.includes("uvsgames") && u.includes("tournament-rounds")) {
        const rid = Number(u.match(/tournament-rounds\/(\d+)/)![1]);
        return resp({ results: MATCHES[rid] ?? [], next: null });
      }
      if (u.includes("uvsgames") && u.includes("/events/")) return resp(EVENT_PHASES);
      return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
    });
    vi.stubGlobal("fetch", mock);

    const t = (await getLiveTournaments()).tournaments[0];
    expect(t.error).toBeUndefined(); // no spurious error banner
    expect(t.currentRound).toBe(2);

    // Both team members in the UVS matches render, sourced from round detail.
    const names = t.players.map((p) => p.name).sort();
    expect(names).toEqual(["Derek", "Zachary Kiihne"]);

    // Record derived from rounds: zkiihne R1 bye(W) + R2 W = 2-0-0; he is "self".
    const zk = t.players.find((p) => p.name === "Zachary Kiihne")!;
    expect([zk.wins, zk.losses, zk.draws]).toEqual([2, 0, 0]);
    expect(zk.isSelf).toBe(true);
    expect(zk.rank).toBe(0); // no standings → unranked
    expect(zk.legend).toBe("Viktor, Herald of the Arcane"); // own legend from rounds

    // Derek: R1 W + R2 draw = 1-0-1.
    const derek = t.players.find((p) => p.name === "Derek")!;
    expect([derek.wins, derek.losses, derek.draws]).toEqual([1, 0, 1]);
    expect(derek.legend).toBe("Master Yi, Wuju Bladesman");
  });

  it("tolerates rounds that 404 (UPCOMING rounds of a live event)", async () => {
    // A live event lists future rounds whose match endpoints 404 until they
    // start. One round failing must NOT kill the whole walk — players still
    // render from the rounds that have data.
    const phasesWithUpcoming = {
      tournament_phases: [
        {
          order_in_phases: 1,
          round_type: "SWISS",
          rounds: [
            { id: 970061, round_number: 1 },
            { id: 970062, round_number: 2 },
            { id: 970063, round_number: 3 }, // UPCOMING → 404
          ],
        },
      ],
    };
    const mock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("docs.google.com")) return resp(SHEET_CSV);
      if (u.includes("riftpulse") && u.includes("standings")) return resp(STANDINGS);
      if (u.includes("riftpulse") && u.includes("/events")) return resp(EVENTS);
      if (u.includes("uvsgames") && u.includes("tournament-rounds")) {
        const rid = Number(u.match(/tournament-rounds\/(\d+)/)![1]);
        if (rid === 970063)
          return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
        return resp({ results: MATCHES[rid] ?? [], next: null });
      }
      if (u.includes("uvsgames") && u.includes("/events/")) return resp(phasesWithUpcoming);
      return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
    });
    vi.stubGlobal("fetch", mock);

    const t = (await getLiveTournaments()).tournaments[0];
    expect(t.error).toBeUndefined();
    expect(t.currentRound).toBe(2); // only rounds with data count
    expect(t.players.map((p) => p.name)).toEqual(["Derek", "Zachary Kiihne"]);
    expect(t.players.find((p) => p.name === "Zachary Kiihne")!.rounds.length).toBe(2);
  });

  it("still renders players from standings if the round walk fails", async () => {
    // UVS event endpoint 404s → detail walk throws → caught → empty rounds.
    const mock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("docs.google.com")) return resp(SHEET_CSV);
      if (u.includes("riftpulse") && u.includes("standings")) return resp(STANDINGS);
      if (u.includes("riftpulse") && u.includes("/events")) return resp(EVENTS);
      // UVS endpoints all fail
      return { ok: false, status: 502, text: async () => "", json: async () => ({}) };
    });
    vi.stubGlobal("fetch", mock);

    const t = (await getLiveTournaments()).tournaments[0];
    expect(t.players.map((p) => p.name)).toEqual(["Derek", "Zachary Kiihne"]);
    expect(t.players.every((p) => p.rounds.length === 0)).toBe(true);
    // Standings-derived record still correct (draws included).
    expect(t.players.find((p) => p.name === "Derek")!.draws).toBe(1);
  });
});
