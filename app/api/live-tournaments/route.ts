import { NextResponse } from "next/server";
import { getLiveTournaments } from "@/lib/live";

// Cache the aggregated standings and refresh every 60s, so many client polls
// collapse to a single upstream pull per minute. A Vercel Cron (see vercel.json)
// also pings this path each minute to keep the cache warm with zero visitors.
export const dynamic = "force-static";
export const revalidate = 60;

export async function GET() {
  const data = await getLiveTournaments();
  return NextResponse.json(data);
}
