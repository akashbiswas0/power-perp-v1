import { connection } from "next/server";
import { getHistorySampler } from "@/lib/server/history";
import { pythIndexHistory } from "@/lib/server/pyth-history";
import type { HistoryPoint } from "@/lib/types";

/**
 * GET /api/history → { points: [{ t, index, mark }] } for the last 24 h.
 *   - The server's own samples of the on-chain index and mark, every 10 s, while it runs.
 *   - Wherever it has no sample (before it started, or while it was down): the SOL² index from
 *     Pyth's price history every 15 minutes (mark = null, the AMM wasn't observed then).
 * GET /api/history?points=N → the same window downsampled to at most N evenly spaced points
 * (always ending with the latest sample); the landing page uses this for its sparkline.
 */
export async function GET(request: Request) {
  await connection();
  try {
    const sampler = await getHistorySampler();
    const [backfill] = await Promise.all([pythIndexHistory().catch(() => []), sampler.refreshIfStale()]);
    const sampled = sampler.series();
    const firstSample = sampled[0]?.t ?? Infinity;
    const cutoff = Date.now() - 24 * 3_600_000;
    const all = fillGaps(backfill.filter((p) => p.t >= cutoff), sampled);
    const wanted = Number(new URL(request.url).searchParams.get("points"));
    const points = Number.isInteger(wanted) && wanted >= 2 && wanted < all.length ? downsample(all, wanted) : all;
    // A 10 s CDN cache: every viewer polls this, and each call may ask Pyth for a few history points.
    return Response.json(
      { points, sampleMs: 10_000, sampledFrom: Number.isFinite(firstSample) ? firstSample : null },
      { headers: { "Cache-Control": "public, s-maxage=10, stale-while-revalidate=20" } },
    );
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 503 },
    );
  }
}

/** Pyth points where the server has no sample of its own within 30 s (it samples every 10 s), merged in time order. */
function fillGaps(backfill: HistoryPoint[], sampled: HistoryPoint[]): HistoryPoint[] {
  const half = 30_000;
  const out: HistoryPoint[] = [];
  let j = 0;
  for (const p of backfill) {
    while (j < sampled.length && sampled[j].t < p.t - half) j++;
    if (!(j < sampled.length && Math.abs(sampled[j].t - p.t) <= half)) out.push(p);
  }
  return [...out, ...sampled].sort((a, b) => a.t - b.t);
}

function downsample(points: HistoryPoint[], n: number): HistoryPoint[] {
  const step = (points.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => points[Math.round(i * step)]);
}
