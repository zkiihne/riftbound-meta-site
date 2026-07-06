"use client";

import { useState } from "react";
import type { LiveTournament } from "@/lib/live";
import TeamPlayerCard from "@/app/components/TeamPlayerCard";

function statusStyle(status: string) {
  const s = status.toLowerCase();
  if (s.includes("progress") || s.includes("live"))
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  if (s.includes("complete") || s.includes("done"))
    return "bg-zinc-700/40 text-zinc-300 border-zinc-600/40";
  return "bg-amber-500/15 text-amber-300 border-amber-500/30"; // upcoming / unknown
}

export default function TournamentBlock({
  t,
  defaultOpen = false,
}: {
  t: LiveTournament;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const isComplete = t.status.toLowerCase().includes("complete");

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((o) => !o);
          }
        }}
        aria-expanded={open}
        aria-label={open ? "Collapse tournament" : "Expand tournament"}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 cursor-pointer"
      >
        <span
          aria-hidden="true"
          className="text-zinc-500 text-sm w-3 shrink-0 transition-transform"
        >
          {open ? "▼" : "▶"}
        </span>
        <a
          href={t.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="font-semibold text-zinc-100 hover:text-emerald-300 transition-colors"
        >
          {t.name}
          <span aria-hidden="true" className="text-zinc-600 text-xs ml-1">
            ↗
          </span>
        </a>
        {t.status && (
          <span
            className={`text-xs px-2 py-0.5 rounded-full border ${statusStyle(t.status)}`}
          >
            {t.status}
          </span>
        )}
        {t.date && <span className="text-zinc-500 text-sm">{t.date}</span>}
        {t.totalPlayers > 0 && (
          <span className="text-zinc-600 text-sm">{t.totalPlayers} players</span>
        )}
        {!isComplete && t.currentRound > 0 && t.totalRounds > 0 && (
          <span className="text-zinc-500 text-sm tabular-nums">
            Round {t.currentRound} of {t.totalRounds}
          </span>
        )}
      </div>

      {open &&
        (t.error ? (
          <p className="mt-3 text-sm text-red-400/80">
            Couldn’t load standings: {t.error}
          </p>
        ) : t.players.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">
            No team players in the standings yet.
          </p>
        ) : (
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {t.players.map((p) => (
              <TeamPlayerCard key={p.tag} p={p} />
            ))}
          </div>
        ))}
    </div>
  );
}
