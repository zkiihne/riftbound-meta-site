"use client";

import { useEffect, useState } from "react";
import type { LiveTournament } from "@/lib/live";
import TournamentBlock from "@/app/components/TournamentBlock";

export interface LiveData {
  tournaments: LiveTournament[];
  teamSize: number;
  sheetUrl: string;
  error?: string;
}

const POLL_MS = 60_000;

// Most recent first; dateless (live/ongoing) events sort to the top.
function order(tournaments: LiveTournament[]) {
  return [...tournaments].sort((a, b) =>
    (b.date || "9999-99-99").localeCompare(a.date || "9999-99-99")
  );
}

export default function LiveTournamentsClient({ initial }: { initial: LiveData }) {
  const [data, setData] = useState(initial);
  const [updatedAt, setUpdatedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  // Poll the cached API every minute and re-render in place. Refresh immediately
  // when the tab regains focus; skip while hidden to avoid pointless fetches.
  useEffect(() => {
    let active = true;
    const tick = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const res = await fetch("/api/live-tournaments", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as LiveData;
        if (active) {
          setData(json);
          setUpdatedAt(Date.now());
        }
      } catch {
        /* keep last-good data on a transient failure */
      }
    };
    const poll = setInterval(tick, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // Tick every second so the "updated Ns ago" widget visibly counts up — makes
  // it easy to confirm at a glance that the page is alive and polling.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);

  if (data.error) {
    return (
      <p className="text-sm text-zinc-500">
        Live data unavailable: {data.error}.{" "}
        <a
          href={data.sheetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-emerald-400 hover:underline"
        >
          Open the sheet
        </a>
      </p>
    );
  }

  if (data.tournaments.length === 0) {
    return (
      <p className="text-sm text-zinc-500">
        No tournaments listed yet. Add event links in the{" "}
        <a
          href={data.sheetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-emerald-400 hover:underline"
        >
          team sheet
        </a>
        .
      </p>
    );
  }

  const ordered = order(data.tournaments);
  const secs = Math.max(0, Math.round((now - updatedAt) / 1000));
  const ago =
    secs === 0 ? "just now" : secs < 60 ? `${secs}s ago` : `${Math.floor(secs / 60)}m ago`;
  const updatedClock = new Date(updatedAt).toLocaleTimeString();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-zinc-600">
        <span>
          Tracking {data.teamSize} team{" "}
          {data.teamSize === 1 ? "player" : "players"}
        </span>
        <span aria-hidden="true" className="text-zinc-700">
          ·
        </span>
        <span
          title={`Last updated at ${updatedClock}`}
          aria-label={`Auto-updating. Last updated ${ago}, at ${updatedClock}.`}
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-300/90 tabular-nums"
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 rounded-full bg-emerald-400 motion-safe:animate-pulse"
          />
          Updated {ago}
        </span>
        <span aria-hidden="true" className="text-zinc-700">
          ·
        </span>
        <a
          href={data.sheetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block py-1 -my-1 text-zinc-500 hover:text-emerald-400 hover:underline"
        >
          edit team sheet
        </a>
      </div>
      {ordered.map((t, i) => (
        <TournamentBlock key={t.url} t={t} defaultOpen={i === 0} />
      ))}
    </div>
  );
}
