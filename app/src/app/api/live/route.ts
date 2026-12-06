import { connection } from "next/server";
import { pythLatest } from "@/lib/server/pyth-history";

/**
 * GET /api/live → { t, sol, index }: Pyth's latest SOL/USD (the feed the oracle posts) and the
 * SOL² index it implies. The chart polls this every 2 s; the 1 s CDN cache collapses many viewers
 * into about one Hermes request per second.
 */
export async function GET() {
  await connection();
  try {
    const latest = await pythLatest();
    if (!latest) return Response.json({ error: "Pyth price unavailable" }, { status: 503 });
    return Response.json(
      { t: latest.t, sol: latest.sol, index: latest.sol * latest.sol },
      { headers: { "Cache-Control": "public, s-maxage=1, stale-while-revalidate=2" } },
    );
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}
