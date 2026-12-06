import "server-only";

import type { HistoryPoint } from "@/lib/types";
import { SOL_USD_FEED_ID } from "./pyth-atomic";

const HERMES = process.env.HERMES_URL ?? "https://hermes.pyth.network";
const FEED = SOL_USD_FEED_ID.replace(/^0x/, "");

/** Grid of the backfill: a SOL² index point every 15 minutes over the last 24 hours, plus every
 * minute over the last hour so the 1-hour view is complete. */
export const BACKFILL_STEP_MS = 15 * 60_000;
const BACKFILL_MS = 24 * 3_600_000;
const RECENT_STEP_MS = 60_000;
const RECENT_MS = 3_600_000;
/**
 * Hermes rate-limits historical requests (a burst of ~25 passes, then 429s for a while) and the same
 * budget serves the live price and the trade price posts. So each call makes at most this many
 * requests to Hermes, newest grid points first, and stops at the first 429; later calls fill the rest.
 */
const MAX_FETCHES_PER_CALL = 8;
/** Grid time (ms) → SOL price, per server instance. Past prices never change. */
const known = new Map<number, number>();

type HermesPrice = { price: string; expo: number; publish_time: number };
type HermesBody = { parsed?: { price?: HermesPrice }[] };

const sol = (p: HermesPrice) => Number(p.price) * 10 ** p.expo;

/**
 * Pyth's SOL/USD at a past grid time. A past price never changes, so each grid point is kept in
 * the persistent fetch cache (shared by every server instance and kept across deploys) and asked
 * from Hermes once.
 */
async function solAt(sec: number, key: string): Promise<{ t: number; sol: number } | null | "rate-limited"> {
  const res = await fetch(`${HERMES}/v2/updates/price/${sec}?ids[]=${FEED}&parsed=true&encoding=hex`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: "force-cache",
    next: { revalidate: false, tags: ["pyth-history"] },
  });
  if (res.status === 429) return "rate-limited"; // not cached: Next stores only 200 responses
  if (!res.ok) return null;
  const price = ((await res.json()) as HermesBody).parsed?.[0]?.price;
  return price ? { t: sec * 1000, sol: sol(price) } : null;
}

/**
 * The SOL² index over the last 24 hours from Pyth's own price history (the feed the oracle posts),
 * every 15 minutes (every minute over the last hour). The mark isn't known for this span: it is only measured from
 * the moment the app samples the on-chain market, so these points carry mark = null. Points that
 * aren't fetched yet are simply missing (the chart breaks the line there).
 */
export async function pythIndexHistory(nowMs = Date.now()): Promise<HistoryPoint[]> {
  const key = process.env.PYTH_API_KEY;
  if (!key) return [];
  // grid boundaries at or before now (a point Hermes can't serve yet is just retried later)
  const end = Math.floor(nowMs / BACKFILL_STEP_MS) * BACKFILL_STEP_MS;
  const start = end - BACKFILL_MS;
  const fineEnd = Math.floor(nowMs / RECENT_STEP_MS) * RECENT_STEP_MS;
  const grid = new Set<number>();
  for (let t = fineEnd; t > fineEnd - RECENT_MS; t -= RECENT_STEP_MS) grid.add(t);
  for (let t = end; t >= start; t -= BACKFILL_STEP_MS) grid.add(t);
  const times = [...grid].sort((a, b) => b - a); // newest first
  let fetched = 0;
  for (const t of times) {
    if (known.has(t)) continue;
    const started = Date.now();
    const r = await solAt(t / 1000, key).catch(() => null);
    if (r === "rate-limited") break;
    if (r && r.sol > 0) known.set(t, r.sol);
    // Points already in the shared fetch cache come back in a few ms and never reach Hermes, so a
    // fresh instance loads the cached day at once; only real requests count against the cap.
    if (Date.now() - started > 40 && ++fetched >= MAX_FETCHES_PER_CALL) break;
  }
  for (const t of known.keys()) if (t < start) known.delete(t);
  return times
    .filter((t) => known.has(t))
    .reverse()
    .map((t) => ({ t, index: known.get(t)! ** 2, mark: null }));
}

/** Pyth's latest SOL/USD from Hermes (never cached here: the route sets a 1 s CDN cache). */
export async function pythLatest(): Promise<{ t: number; sol: number } | null> {
  const key = process.env.PYTH_API_KEY;
  if (!key) return null;
  const res = await fetch(`${HERMES}/v2/updates/price/latest?ids[]=${FEED}&parsed=true&encoding=hex`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: "no-store",
  });
  if (!res.ok) return null;
  const price = ((await res.json()) as HermesBody).parsed?.[0]?.price;
  return price ? { t: price.publish_time * 1000, sol: sol(price) } : null;
}
