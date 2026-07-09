import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Ensure committed live-tournament snapshots are bundled into the server
  // traces so lib/live.ts can readFileSync them at runtime (ISR revalidation),
  // not just at build time. Home page + the poll API both read them.
  outputFileTracingIncludes: {
    "/": ["./data/live-snapshots/**/*.json"],
    "/api/live-tournaments": ["./data/live-snapshots/**/*.json"],
  },
};

export default nextConfig;
