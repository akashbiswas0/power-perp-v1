import { connection } from "next/server";
import { getHistorySampler } from "@/lib/server/history";

/** GET /api/history → { points: [{ t, index, mark }] } for the last 24 h, sampled every 10 s. */
export async function GET() {
  await connection();
  try {
    const sampler = await getHistorySampler();
    return Response.json({ points: sampler.series(), sampleMs: 10_000 });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 503 },
    );
  }
}
