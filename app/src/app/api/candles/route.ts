import { connection } from "next/server";
import type { Candle } from "@/lib/types";

/**
 * GET /api/candles?interval=1m|5m|15m|1h|4h|1d → { interval, seconds, candles: [{ t, o, h, l, c }] }
 *
 * Candles of the SOL² index: Coinbase's SOL-USD candles (a deep USD spot market; Pyth publishes no
 * candle history) with every price squared. Squaring keeps the order of prices, so open, high, low
 * and close stay what they are. 4h candles are built from 1h ones. The chart moves the forming
 * candle with Pyth's live price, the oracle's own feed.
 */
const INTERVALS = {
  "1m": { seconds: 60, granularity: 60, pages: 1, cache: 15 },
  "5m": { seconds: 300, granularity: 300, pages: 1, cache: 30 },
  "15m": { seconds: 900, granularity: 900, pages: 1, cache: 60 },
  "1h": { seconds: 3_600, granularity: 3_600, pages: 1, cache: 120 },
  "4h": { seconds: 14_400, granularity: 3_600, pages: 2, cache: 300 },
  "1d": { seconds: 86_400, granularity: 86_400, pages: 1, cache: 600 },
} as const;
type Interval = keyof typeof INTERVALS;
const PAGE = 300; // Coinbase serves at most 300 candles per request for a start/end range

/** Coinbase rows are [time, low, high, open, close, volume], newest first. */
type Row = [number, number, number, number, number, number];

async function page(granularity: number, end: number | null): Promise<Candle[]> {
  const params = new URLSearchParams({ granularity: String(granularity) });
  if (end !== null) {
    params.set("start", new Date((end - granularity * PAGE) * 1000).toISOString());
    params.set("end", new Date(end * 1000).toISOString());
  }
  // Fresh on every call: a revalidating data cache serves the stale copy first after an idle spell,
  // which left a hole before the live candle. The CDN caches the response (Cache-Control below).
  const res = await fetch(`https://api.exchange.coinbase.com/products/SOL-USD/candles?${params}`, {
    headers: { "User-Agent": "sol2-perp" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Coinbase candles: HTTP ${res.status}`);
  const rows = (await res.json()) as Row[];
  return rows.map(([t, l, h, o, c]) => ({ t, o, h, l, c }));
}

function squared(c: Candle): Candle {
  return { t: c.t, o: c.o * c.o, h: c.h * c.h, l: c.l * c.l, c: c.c * c.c };
}

/** Merge time-sorted candles into buckets of `seconds` (UTC-aligned). */
function aggregate(candles: Candle[], seconds: number): Candle[] {
  const out: Candle[] = [];
  for (const k of candles) {
    const t = Math.floor(k.t / seconds) * seconds;
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, k.h);
      last.l = Math.min(last.l, k.l);
      last.c = k.c;
    } else {
      out.push({ ...k, t });
    }
  }
  return out;
}

export async function GET(request: Request) {
  await connection();
  const key = new URL(request.url).searchParams.get("interval") ?? "5m";
  if (!(key in INTERVALS)) {
    return Response.json({ error: `interval must be one of ${Object.keys(INTERVALS).join(", ")}` }, { status: 400 });
  }
  const spec = INTERVALS[key as Interval];
  try {
    let rows = await page(spec.granularity, null);
    for (let p = 1; p < spec.pages && rows.length > 0; p++) {
      const oldest = Math.min(...rows.map((r) => r.t));
      rows = rows.concat(await page(spec.granularity, oldest));
    }
    const sorted = [...new Map(rows.map((r) => [r.t, r])).values()].sort((a, b) => a.t - b.t);
    const candles = (spec.granularity === spec.seconds ? sorted : aggregate(sorted, spec.seconds)).map(squared);
    return Response.json(
      { interval: key, seconds: spec.seconds, source: "Coinbase SOL-USD, squared", candles },
      { headers: { "Cache-Control": `public, s-maxage=${spec.cache}, stale-while-revalidate=${spec.cache * 2}` } },
    );
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}
