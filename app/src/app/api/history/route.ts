import { connection } from "next/server";
import { getHistorySampler } from "@/lib/server/history";
import type { HistoryPoint } from "@/lib/types";

/**
 * GET /api/history → { points: [{ t, index, mark }] } for the last 24 h, sampled every 10 s.
 * GET /api/history?points=N → the same window downsampled to at most N evenly spaced points
 * (always ending with the latest sample); the landing page uses this for its sparkline.
 */
export async function GET(request: Request) {
  await connection();
  try {
    const sampler = await getHistorySampler();
    await sampler.refreshIfStale();
    const all = sampler.series();
    const wanted = Number(new URL(request.url).searchParams.get("points"));
    const points = Number.isInteger(wanted) && wanted >= 2 && wanted < all.length ? downsample(all, wanted) : all;
    return Response.json({ points, sampleMs: 10_000 });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 503 },
    );
  }
}

function downsample(points: HistoryPoint[], n: number): HistoryPoint[] {
  const step = (points.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => points[Math.round(i * step)]);
}
