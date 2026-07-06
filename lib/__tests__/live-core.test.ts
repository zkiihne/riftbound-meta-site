import { describe, it, expect } from "vitest";
import {
  norm,
  parseCsv,
  parseEventId,
  parseSheet,
  formatRecord,
  isWinResult,
  roundResultLabel,
  classifyMatch,
  matchToRoundDetail,
  deriveLiveStatus,
  compareStandings,
  recordFromRounds,
  topCutStage,
  topCutFinish,
} from "../live-core";
import type { RawMatch, RoundDetail } from "../live-core";

// Minimal RoundDetail builder for the bracket/record tests.
function rd(over: Partial<RoundDetail> & Pick<RoundDetail, "round" | "phase" | "result">): RoundDetail {
  return {
    table: null,
    games: "",
    inProgress: false,
    opponent: null,
    opponentLegend: null,
    opponentRecord: null,
    ...over,
  };
}

// Build a match with sensible defaults; override only what a test cares about.
function match(over: Partial<RawMatch> = {}): RawMatch {
  return {
    status: "COMPLETE",
    table_number: 12,
    match_is_bye: false,
    match_is_loss: false,
    match_is_intentional_draw: false,
    match_is_unintentional_draw: false,
    winning_player: null,
    games_won_by_winner: 2,
    games_won_by_loser: 1,
    games_drawn: 0,
    player_match_relationships: [],
    ...over,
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

describe("norm", () => {
  it("treats space and underscore the same, case-insensitively", () => {
    expect(norm("ASC zkiihne")).toBe("asc zkiihne");
    expect(norm("ASC_zkiihne")).toBe("asc zkiihne");
    expect(norm("  asc   zkiihne  ")).toBe("asc zkiihne");
  });
});

describe("parseEventId", () => {
  it("extracts the numeric id from a locator URL", () => {
    expect(
      parseEventId("https://locator.riftbound.uvsgames.com/events/683264")
    ).toBe(683264);
  });
  it("returns null when there is no id", () => {
    expect(parseEventId("https://example.com/events/")).toBeNull();
    expect(parseEventId("EVENT_ID")).toBeNull();
  });
});

describe("parseCsv", () => {
  it("parses quoted fields, embedded commas, and skips blank rows", () => {
    const rows = parseCsv('a,"b,c",d\n\n"x""y",1,2\n');
    expect(rows).toEqual([
      ["a", "b,c", "d"],
      ['x"y', "1", "2"],
    ]);
  });
});

describe("parseSheet", () => {
  const csv = [
    "Type,Name,Tag,URL,Date,Status,Notes",
    "Player,Zachary Kiihne,ASC zkiihne,,,,self",
    "Player,,,,,,", // blank tag → skipped
    "Player,Derek,ASC Derek,,,,",
    "Tournament,Hartford RQ,,https://locator.riftbound.uvsgames.com/events/683264,2026-06-20,complete,",
    "Tournament,,,not-a-url,,,", // no event id → skipped
  ].join("\n");

  it("splits players and tournaments, skipping incomplete rows", () => {
    const { players, tournaments } = parseSheet(csv);
    expect(players).toEqual([
      { name: "Zachary Kiihne", tag: "ASC zkiihne", notes: "self" },
      { name: "Derek", tag: "ASC Derek", notes: "" },
    ]);
    expect(tournaments).toEqual([
      {
        name: "Hartford RQ",
        url: "https://locator.riftbound.uvsgames.com/events/683264",
        date: "2026-06-20",
        status: "complete",
      },
    ]);
  });

  it("throws a helpful error when Google serves an HTML login page", () => {
    expect(() => parseSheet("<!DOCTYPE html><html>...")).toThrow(
      /not publicly readable/
    );
  });
});

describe("formatRecord", () => {
  it("hides draws when there are none", () => {
    expect(formatRecord({ wins: 10, losses: 3, draws: 0 })).toBe("10-3");
  });
  it("includes draws when present", () => {
    expect(formatRecord({ wins: 11, losses: 2, draws: 1 })).toBe("11-2-1");
  });
});

describe("a bye is a win", () => {
  it("treats BYE as a win for styling and labels", () => {
    expect(isWinResult("BYE")).toBe(true);
    expect(isWinResult("W")).toBe(true);
    expect(isWinResult("L")).toBe(false);
    expect(roundResultLabel("BYE")).toBe("W");
    expect(roundResultLabel("L")).toBe("L");
  });
});

describe("classifyMatch", () => {
  it("classifies a bye as BYE (rendered as a win)", () => {
    const r = classifyMatch(match({ match_is_bye: true }), 1);
    expect(r.result).toBe("BYE");
    expect(r.inProgress).toBe(false);
  });

  it("classifies a draw and includes it", () => {
    const r = classifyMatch(
      match({ match_is_intentional_draw: true, games_drawn: 1 }),
      1
    );
    expect(r.result).toBe("D");
    expect(r.games).toBe("1 drawn");
  });

  it("reports game score from the player's perspective on a win", () => {
    const r = classifyMatch(
      match({ winning_player: 1, games_won_by_winner: 2, games_won_by_loser: 0 }),
      1
    );
    expect(r.result).toBe("W");
    expect(r.games).toBe("2-0");
  });

  it("flips the game score for a loss", () => {
    const r = classifyMatch(
      match({ winning_player: 2, games_won_by_winner: 2, games_won_by_loser: 1 }),
      1
    );
    expect(r.result).toBe("L");
    expect(r.games).toBe("1-2");
  });

  it("marks an unreported match as in progress", () => {
    const r = classifyMatch(match({ status: "IN_PROGRESS", winning_player: null }), 1);
    expect(r.result).toBe("—");
    expect(r.inProgress).toBe(true);
  });
});

describe("matchToRoundDetail", () => {
  const team = new Set(["asc zkiihne"]);

  it("returns an empty array when no team member is in the match", () => {
    const m = match({
      player_match_relationships: [
        rel(1, "SomeRando", "Ahri, Nine-Tailed Fox"),
        rel(2, "AnotherRando", "Vex, Gloomist"),
      ],
    });
    expect(matchToRoundDetail(m, 1, "Swiss", team)).toEqual([]);
  });

  it("extracts opponent handle, legend, record and table for a win", () => {
    const m = match({
      table_number: 270,
      winning_player: 1,
      games_won_by_winner: 2,
      games_won_by_loser: 0,
      player_match_relationships: [
        rel(1, "ASC zkiihne", "Viktor, Herald of the Arcane", 10, 3),
        rel(2, "Stitch", "Diana, Scorn of the Moon", 8, 5),
      ],
    });
    const out = matchToRoundDetail(m, 1, "Swiss", team);
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("asc zkiihne");
    expect(out[0].detail).toMatchObject({
      round: 1,
      phase: "Swiss",
      table: 270,
      result: "W",
      games: "2-0",
      opponent: "Stitch",
      opponentLegend: "Diana, Scorn of the Moon",
      opponentRecord: "8-5",
    });
  });

  it("has no opponent on a bye", () => {
    const m = match({
      match_is_bye: true,
      player_match_relationships: [
        rel(1, "ASC zkiihne", "Viktor, Herald of the Arcane"),
      ],
    });
    const out = matchToRoundDetail(m, 5, "Swiss", team);
    expect(out).toHaveLength(1);
    expect(out[0].detail.result).toBe("BYE");
    expect(out[0].detail.opponent).toBeNull();
    expect(out[0].detail.opponentLegend).toBeNull();
  });

  it("yields one entry per team member in a mirror match", () => {
    const both = new Set(["asc zkiihne", "asc derek"]);
    const m = match({
      winning_player: 1,
      games_won_by_winner: 2,
      games_won_by_loser: 1,
      player_match_relationships: [
        rel(1, "ASC zkiihne", "Viktor, Herald of the Arcane", 5, 2),
        rel(2, "ASC Derek", "Master Yi, Wuju Bladesman", 4, 3),
      ],
    });
    const out = matchToRoundDetail(m, 3, "Swiss", both);
    expect(out).toHaveLength(2);
    const zk = out.find((o) => o.handle === "asc zkiihne")!;
    const derek = out.find((o) => o.handle === "asc derek")!;
    expect(zk.detail).toMatchObject({ result: "W", opponent: "ASC Derek" });
    expect(derek.detail).toMatchObject({ result: "L", opponent: "ASC zkiihne" });
  });
});

describe("compareStandings", () => {
  const p = (wins: number, losses: number, draws = 0, rank = 0) => ({
    wins,
    losses,
    draws,
    rank,
  });

  it("orders by most wins, then fewest losses, then most draws", () => {
    const sorted = [p(8, 2), p(10, 3), p(10, 2), p(10, 2, 1)].sort(compareStandings);
    expect(sorted).toEqual([p(10, 2, 1), p(10, 2), p(10, 3), p(8, 2)]);
  });

  it("breaks record ties with official rank (unranked last)", () => {
    const sorted = [p(9, 3, 0, 0), p(9, 3, 0, 12), p(9, 3, 0, 4)].sort(compareStandings);
    expect(sorted.map((x) => x.rank)).toEqual([4, 12, 0]);
  });
});

describe("recordFromRounds", () => {
  it("counts only Swiss rounds — bracket games are excluded", () => {
    const rounds = [
      rd({ round: 1, phase: "Swiss", result: "W" }),
      rd({ round: 2, phase: "Swiss", result: "D" }),
      rd({ round: 3, phase: "Swiss", result: "BYE" }), // bye = win
      rd({ round: 7, phase: "Top Cut", result: "W" }), // not counted
      rd({ round: 8, phase: "Top Cut", result: "L" }), // not counted
    ];
    expect(recordFromRounds(rounds)).toEqual({ wins: 2, losses: 0, draws: 1 });
  });
});

describe("topCutStage", () => {
  it("labels a bracket round by its size", () => {
    expect(topCutStage(1)).toBe("Final");
    expect(topCutStage(2)).toBe("Top 4");
    expect(topCutStage(4)).toBe("Top 8");
    expect(topCutStage(8)).toBe("Top 16");
  });
});

describe("topCutFinish", () => {
  const counts = new Map([
    [7, 4], // Top 8
    [8, 2], // Top 4
    [9, 1], // Final
  ]);

  it("is undefined when the player never made the cut", () => {
    const rounds = [rd({ round: 1, phase: "Swiss", result: "W" })];
    expect(topCutFinish(rounds, counts)).toBeUndefined();
  });

  it("reports the stage where the player was eliminated", () => {
    const lostTop8 = [rd({ round: 7, phase: "Top Cut", result: "L" })];
    expect(topCutFinish(lostTop8, counts)).toBe("Top 8");
    const lostTop4 = [
      rd({ round: 7, phase: "Top Cut", result: "W" }),
      rd({ round: 8, phase: "Top Cut", result: "L" }),
    ];
    expect(topCutFinish(lostTop4, counts)).toBe("Top 4");
  });

  it("calls a lost Final 'Finalist' and a won Final 'Champion'", () => {
    const finalist = [
      rd({ round: 7, phase: "Top Cut", result: "W" }),
      rd({ round: 8, phase: "Top Cut", result: "W" }),
      rd({ round: 9, phase: "Top Cut", result: "L" }),
    ];
    expect(topCutFinish(finalist, counts)).toBe("Finalist");
    const champ = [
      rd({ round: 7, phase: "Top Cut", result: "W" }),
      rd({ round: 8, phase: "Top Cut", result: "W" }),
      rd({ round: 9, phase: "Top Cut", result: "W" }),
    ];
    expect(topCutFinish(champ, counts)).toBe("Champion");
  });
});

describe("deriveLiveStatus", () => {
  const round = (over = {}) => ({
    round: 12,
    phase: "Swiss",
    table: 8,
    result: "—" as const,
    games: "",
    inProgress: true,
    opponent: "Foo",
    opponentLegend: "Bar",
    opponentRecord: "1-0",
    ...over,
  });

  it("is Final for a completed event", () => {
    const r = deriveLiveStatus({ eventComplete: true, currentRound: 13, cur: round() });
    expect(r.liveStatus).toBe("Final");
    expect(r.isPlaying).toBe(false);
  });

  it("shows Playing with the table while the current round is live", () => {
    const r = deriveLiveStatus({ eventComplete: false, currentRound: 12, cur: round() });
    expect(r.liveStatus).toBe("Playing R12 · table 8");
    expect(r.isPlaying).toBe(true);
  });

  it("shows reported once the current round is done but event is live", () => {
    const r = deriveLiveStatus({
      eventComplete: false,
      currentRound: 12,
      cur: round({ inProgress: false, result: "W" }),
    });
    expect(r.liveStatus).toBe("R12 reported");
    expect(r.isPlaying).toBe(false);
  });

  it("shows awaiting when the player has no match in the current round", () => {
    const r = deriveLiveStatus({ eventComplete: false, currentRound: 12, cur: undefined });
    expect(r.liveStatus).toBe("Awaiting R12");
  });
});
