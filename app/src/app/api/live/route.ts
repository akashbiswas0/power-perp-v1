import { connection } from "next/server";
import { pythLatest } from "@/lib/server/pyth-history";

/**
 * GET /api/live → { t, sol, index }: Pyth's latest SOL/USD (the feed the oracle posts) and the
 * SOL² index it implies. The chart polls this every 2 s; a 2 s CDN cache plus a 1 s memo per server
 * instance keep many viewers to about one Hermes request per second, leaving room for trades.
 */
export async function GET() {
  await connection();
  try {
    const latest = await pythLatest();
    if (!latest) return Response.json({ error: "Pyth price unavailable" }, { status: 503 });
    return Response.json(
      { t: latest.t, sol: latest.sol, index: latest.sol * latest.sol },
      { headers: { "Cache-Control": "public, s-maxage=2, stale-while-revalidate=4" } },
    );
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}
