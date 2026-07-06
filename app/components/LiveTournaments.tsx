import { getLiveTournaments } from "@/lib/live";
import LiveTournamentsClient from "@/app/components/LiveTournamentsClient";

// Server-renders the first paint (no spinner, SEO-friendly); the client child
// then polls /api/live-tournaments every 60s and updates in place.
export default async function LiveTournaments() {
  const initial = await getLiveTournaments();
  return <LiveTournamentsClient initial={initial} />;
}
