"use client";

import { useState } from "react";
import {
  formatRecord,
  isWinResult,
  roundResultLabel,
} from "@/lib/live-core";
import type { PlayerStanding, RoundDetail } from "@/lib/live-core";

function ordinal(n: number) {
  if (!n) return "—";
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

function resultStyle(r: RoundDetail["result"]) {
  if (isWinResult(r)) return "text-emerald-400"; // a bye is a win
  if (r === "L") return "text-red-400";
  if (r === "D") return "text-sky-400"; // draw — blue, distinct from amber "playing"
  return "text-zinc-500"; // "—" not reported yet
}

// Render a round's result as "W 2-1" / "L 1-2" / "D" / "W" (bye), colored.
// Game score only carries meaning for a decided W/L, so it's suppressed for
// draws and byes.
function ResultToken({ r }: { r: RoundDetail }) {
  return (
    <span className={`font-semibold ${resultStyle(r.result)}`}>
      {roundResultLabel(r.result)}
      {(r.result === "W" || r.result === "L") && r.games && (
        <span className="ml-1 font-normal text-zinc-500">{r.games}</span>
      )}
    </span>
  );
}

// Pill colors for a top-cut finish: champion gold, finalist emerald, Top N zinc.
function finishStyle(finish: string) {
  if (finish === "Champion") return "border-amber-400/40 bg-amber-400/15 text-amber-300";
  if (finish === "Finalist") return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  return "border-zinc-600/50 bg-zinc-700/40 text-zinc-200"; // Top 8 / Top 4 / …
}

function statusBadge(p: PlayerStanding) {
  // Currently at the table — no decided result yet; amber live pill.
  if (p.isPlaying)
    return (
      <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/15 text-amber-300 whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400 motion-safe:animate-pulse" />
        {p.liveStatus}
      </span>
    );

  // Made (and finished) the cut → show the placement, not the last match score.
  if (p.finish)
    return (
      <span
        className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border font-medium whitespace-nowrap ${finishStyle(
          p.finish
        )}`}
      >
        {p.finish === "Champion" && <span aria-hidden="true">✦</span>}
        {p.finish}
      </span>
    );

  if (!p.liveStatus) return null;
  const done = p.liveStatus === "Final";
  const last = p.rounds[p.rounds.length - 1];
  const decided = last && last.result !== "—" ? last : undefined;
  // In the bracket, label by stage ("Top 4") rather than a raw round number.
  const label = last
    ? last.phase === "Top Cut" && last.stage
      ? last.stage
      : done
        ? "Final"
        : `R${last.round}`
    : p.liveStatus;
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs px-2 py-0.5 rounded-full border whitespace-nowrap ${
        done ? "border-zinc-600/40 bg-zinc-700/40" : "border-zinc-700 bg-zinc-800/60"
      }`}
    >
      <span className="text-zinc-400">{label}</span>
      {decided && <ResultToken r={decided} />}
    </span>
  );
}

export default function TeamPlayerCard({ p }: { p: PlayerStanding }) {
  const [open, setOpen] = useState(false);
  const hasRounds = p.rounds.length > 0;

  return (
    <div
      className={`rounded-lg border ${
        p.isSelf
          ? "border-emerald-500/40 bg-emerald-950/20"
          : "border-zinc-800 bg-zinc-900/40"
      }`}
    >
      <button
        onClick={() => hasRounds && setOpen((o) => !o)}
        aria-expanded={open}
        disabled={!hasRounds}
        className={`flex w-full items-center gap-2 p-3 text-left ${
          hasRounds ? "cursor-pointer" : "cursor-default"
        }`}
      >
        {hasRounds && (
          <span
            aria-hidden="true"
            className="text-zinc-500 text-xs w-3 shrink-0 transition-transform"
          >
            {open ? "▼" : "▶"}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-zinc-100 truncate">{p.name}</span>
            <span className="shrink-0">{statusBadge(p)}</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-sm">
            <span className="text-zinc-400 truncate">{p.legend}</span>
            <span className="shrink-0 flex items-center gap-1.5 tabular-nums">
              {p.rank > 0 && (
                <span className="text-emerald-400 font-semibold">{ordinal(p.rank)}</span>
              )}
              <span className="text-zinc-300">{formatRecord(p)}</span>
            </span>
          </div>
        </div>
      </button>

      {open && hasRounds && (
        <div className="border-t border-zinc-800 px-3 py-2">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-zinc-500">
                <th className="text-left font-medium py-1 pr-2">Rd</th>
                <th className="text-left font-medium py-1 pr-2">Opponent</th>
                <th className="text-right font-medium py-1 pr-2 hidden sm:table-cell">
                  Table
                </th>
                <th className="text-right font-medium py-1">Result</th>
              </tr>
            </thead>
            <tbody>
              {p.rounds.map((r) => (
                <tr key={r.round} className="border-t border-zinc-800/50">
                  <td className="py-1 pr-2 whitespace-nowrap align-top">
                    {r.phase === "Top Cut" ? (
                      <span className="text-emerald-400 font-medium">
                        {r.stage ?? `R${r.round}`}
                      </span>
                    ) : (
                      <span className="text-zinc-400 tabular-nums">{r.round}</span>
                    )}
                  </td>
                  <td className="py-1 pr-2 align-top break-words">
                    {r.opponent ? (
                      <>
                        <span className="text-zinc-200">{r.opponent}</span>
                        {r.opponentRecord && (
                          <span className="text-zinc-600 ml-1">({r.opponentRecord})</span>
                        )}
                        {r.opponentLegend && (
                          <span className="block text-zinc-500">{r.opponentLegend}</span>
                        )}
                      </>
                    ) : (
                      <span className="text-zinc-500">Bye</span>
                    )}
                  </td>
                  <td className="py-1 pr-2 text-zinc-500 text-right tabular-nums hidden sm:table-cell align-top">
                    {r.table ?? "—"}
                  </td>
                  <td className="py-1 text-right tabular-nums whitespace-nowrap align-top">
                    <ResultToken r={r} />
                    {r.result === "BYE" && (
                      <span className="text-zinc-500 font-normal ml-1">bye</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
