"use client";

import { AlertCircleIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { clock, linear, niceTicks, smoothPath, timeTicks, useWidth } from "@/lib/chart";
import { useDrift } from "@/lib/drift/provider";
import { marketView } from "@/lib/drift/views";
import { formatNumber } from "@/lib/format";
import type { HistoryPoint } from "@/lib/types";

const LIVE_MS = 2_000;
/** Longer than the Pyth backfill's 15-minute grid: the lines break where data is missing. */
const GAP_MS = 20 * 60_000;
const HISTORY_REFRESH_MS = 5 * 60_000;
const KEEP_MS = 24 * 3_600_000;
const RANGES = [
  { key: "1H", label: "1 hour", ms: 3_600_000 },
  { key: "6H", label: "6 hours", ms: 6 * 3_600_000 },
  { key: "24H", label: "24 hours", ms: 24 * 3_600_000 },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];

const M = { top: 12, right: 92, left: 72 }; // the right margin holds the live price tag
const PRICE_H = 184;
const PANEL_GAP = 28; // room for the premium panel's label
const PREMIUM_H = 64;
const AXIS_H = 24;
const HEIGHT = M.top + PRICE_H + PANEL_GAP + PREMIUM_H + AXIS_H;

/**
 * index: SOL² (live Pyth while the page is open, the server's on-chain samples and Pyth's history
 * before that). mark: the AMM's on-chain mark, null where it wasn't measured. premium: the on-chain
 * mark against the on-chain index, in %, the premium funding is computed from.
 */
type ChartPoint = { t: number; index: number; mark: number | null; premium: number | null };

const fromHistory = (p: HistoryPoint): ChartPoint => ({
  t: p.t,
  index: p.index,
  mark: p.mark,
  premium: p.mark === null ? null : (p.mark / p.index - 1) * 100,
});

/** Merge two time-sorted series. On equal timestamps, keep the point that has a measured mark. */
function merge(a: ChartPoint[], b: ChartPoint[]): ChartPoint[] {
  const out: ChartPoint[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const next = j >= b.length || (i < a.length && a[i].t <= b[j].t) ? a[i++] : b[j++];
    const last = out[out.length - 1];
    if (last && last.t === next.t) {
      if (last.mark === null && next.mark !== null) out[out.length - 1] = next;
      continue;
    }
    out.push(next);
  }
  return out;
}

const trim = (points: ChartPoint[]) => {
  const end = points[points.length - 1]?.t ?? 0;
  const i = points.findIndex((p) => p.t >= end - KEEP_MS);
  return i > 0 ? points.slice(i) : points;
};

function useLiveSeries() {
  const { client, config, nowSec } = useDrift();
  const view = client ? marketView(client, config.marketIndex, nowSec) : null;
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  });
  // On devnet the index line follows Pyth's live price, the feed the oracle posts. Elsewhere
  // (the local validator's static test price) it follows the chain.
  const pythLive = config.cluster === "devnet" && config.pricePosting;
  const [points, setPoints] = useState<ChartPoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<"connecting" | "live" | "retrying">("connecting");

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/history", { cache: "no-store" });
      const body = (await res.json()) as { points?: HistoryPoint[]; error?: string };
      if (!res.ok || !body.points) throw new Error(body.error ?? `HTTP ${res.status}`);
      const history = body.points.filter((p) => p.index > 0).map(fromHistory);
      setPoints((prev) => trim(merge(history, prev ?? [])));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPoints((prev) => prev ?? null);
    }
  }, []);

  const tick = useCallback(async () => {
    if (document.visibilityState === "hidden") return;
    const v = viewRef.current;
    try {
      let point: ChartPoint | null = null;
      if (pythLive) {
        const res = await fetch("/api/live", { cache: "no-store" });
        const body = (await res.json()) as { t?: number; index?: number; error?: string };
        if (!res.ok || !body.t || !body.index) throw new Error(body.error ?? `HTTP ${res.status}`);
        point = { t: body.t, index: body.index, mark: v?.mark ?? null, premium: v ? v.premiumPct : null };
      } else if (v) {
        point = { t: Date.now(), index: v.index, mark: v.mark, premium: v.premiumPct };
      }
      if (point) {
        const p = point;
        setPoints((prev) => trim(merge(prev ?? [], [p])));
      }
      setLive("live");
    } catch {
      setLive("retrying");
    }
  }, [pythLive]);

  useEffect(() => {
    const first = setTimeout(loadHistory, 0);
    const firstTick = setTimeout(tick, 400);
    const history = setInterval(loadHistory, HISTORY_REFRESH_MS);
    const ticker = setInterval(tick, LIVE_MS);
    // a hidden tab skips live ticks; reload the history when it comes back so there's no gap
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadHistory();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first);
      clearTimeout(firstTick);
      clearInterval(history);
      clearInterval(ticker);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadHistory, tick]);

  return { points, error, live, pythLive, retry: loadHistory };
}

const usd = (v: number) => formatNumber(v, { type: "token_price", context: "detailed" }).display;
const pct = (v: number) => formatNumber(v, { type: "percent", decimals: 3, sign: "always" }).display;

function LineKey({ color }: { color: string }) {
  return <span aria-hidden="true" className="inline-block h-0.5 w-3 rounded-full" style={{ background: color }} />;
}

/**
 * Runs of consecutive points that have a value, split wherever the value is missing or the time
 * gap exceeds GAP_MS, so a line never bridges data that doesn't exist.
 */
function segments(points: ChartPoint[], value: (p: ChartPoint) => number | null, x: (t: number) => number, y: (v: number) => number) {
  const out: Array<Array<[number, number]>> = [];
  let run: Array<[number, number]> = [];
  let prevT = -Infinity;
  for (const p of points) {
    const v = value(p);
    if (v === null || p.t - prevT > GAP_MS) {
      if (run.length) out.push(run);
      run = [];
    }
    if (v !== null) run.push([x(p.t), y(v)]);
    prevT = p.t;
  }
  if (run.length) out.push(run);
  return out;
}

export function PriceChart() {
  const { points, error, live, pythLive, retry } = useLiveSeries();
  const [range, setRange] = useState<RangeKey>("1H");
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const rangeMs = RANGES.find((r) => r.key === range)!.ms;

  // The window ends at the latest point, so the chart moves with every new price.
  const visible = useMemo(() => {
    if (!points?.length) return points;
    const from = points[points.length - 1].t - rangeMs;
    const i = points.findIndex((p) => p.t >= from);
    // keep one point before the window so the line starts at the edge, unless it's across a gap
    const edge = i > 0 && from - points[i - 1].t <= GAP_MS ? i - 1 : i;
    return points.slice(Math.max(0, edge));
  }, [points, rangeMs]);

  const geometry = useMemo(() => {
    if (!visible || visible.length === 0 || width < 240) return null;
    const x0 = M.left;
    const x1 = width - M.right;
    const tEnd = visible[visible.length - 1].t;
    const tStart = tEnd - rangeMs;
    const x = linear(tStart, tEnd, x0, x1);

    // 12% headroom, and at least ±0.05% of price so sub-cent noise isn't stretched into cliffs.
    const prices = visible.flatMap((p) => (p.mark === null ? [p.index] : [p.index, p.mark]));
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    const mid = (lo + hi) / 2;
    const half = Math.max(((hi - lo) / 2) * 1.12, mid * 0.0005);
    const py = niceTicks(mid - half, mid + half, 4);
    const yPrice = linear(py.lo, py.hi, M.top + PRICE_H, M.top);

    // Premium: symmetric around zero (the sign is who pays funding), at least ±0.05%.
    const span = Math.max(0.05, ...visible.map((p) => (p.premium === null ? 0 : Math.abs(p.premium))));
    const s = niceTicks(0, span, 1);
    const pp = { lo: -s.hi, hi: s.hi, ticks: [-s.hi, 0, s.hi], decimals: s.decimals };
    const premTop = M.top + PRICE_H + PANEL_GAP;
    const yPrem = linear(pp.lo, pp.hi, premTop + PREMIUM_H, premTop);

    // Draw at most ~1.5 points per pixel; always keep the latest.
    const stride = Math.max(1, Math.ceil(visible.length / Math.max(60, (x1 - x0) * 1.5)));
    const drawn = visible.filter((_, i) => i % stride === 0 || i === visible.length - 1);
    const bottom = (M.top + PRICE_H).toFixed(1);
    const indexSegs = segments(drawn, (p) => p.index, x, yPrice);
    const last = visible[visible.length - 1];
    const firstMark = visible.find((p) => p.mark !== null)?.t ?? null;
    return {
      x0,
      x1,
      x,
      tStart,
      tEnd,
      py,
      yPrice,
      pp,
      premTop,
      yPrem,
      indexLines: indexSegs.map(smoothPath),
      indexAreas: indexSegs.map((seg) => `${smoothPath(seg)}L${seg[seg.length - 1][0].toFixed(1)},${bottom}L${seg[0][0].toFixed(1)},${bottom}Z`),
      markLines: segments(drawn, (p) => p.mark, x, yPrice).map(smoothPath),
      premiumLines: segments(drawn, (p) => p.premium, x, yPrem).map(smoothPath),
      last,
      lastY: yPrice(last.index),
      markSince: firstMark !== null && firstMark > tStart + 60_000 ? firstMark : null,
      times: timeTicks(tStart, tEnd, Math.max(2, Math.floor((x1 - x0) / 90))),
    };
  }, [visible, width, rangeMs]);

  const nearest = useCallback(
    (clientX: number, rect: DOMRect) => {
      if (!visible?.length || !geometry) return null;
      const t = geometry.tStart + ((clientX - rect.left - geometry.x0) / (geometry.x1 - geometry.x0)) * (geometry.tEnd - geometry.tStart);
      let lo = 0;
      let hi = visible.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (visible[mid].t < t) lo = mid + 1;
        else hi = mid;
      }
      return lo > 0 && Math.abs(visible[lo - 1].t - t) < Math.abs(visible[lo].t - t) ? lo - 1 : lo;
    },
    [visible, geometry],
  );

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => setActive(nearest(e.clientX, e.currentTarget.getBoundingClientRect()));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!visible?.length) return;
    const lastIdx = visible.length - 1;
    const step = e.shiftKey ? 30 : 1;
    const moves: Record<string, number> = {
      ArrowLeft: Math.max(0, (active ?? lastIdx) - step),
      ArrowRight: Math.min(lastIdx, (active ?? lastIdx) + step),
      Home: 0,
      End: lastIdx,
    };
    if (e.key in moves) {
      e.preventDefault();
      setActive(moves[e.key]);
    } else if (e.key === "Escape") {
      setActive(null);
    }
  };

  const hovered = active !== null && visible?.[active] ? visible[active] : null;

  let body: React.ReactNode;
  if (!points && !error) {
    body = <Skeleton className="w-full" style={{ height: HEIGHT }} />;
  } else if (!points) {
    body = (
      <div style={{ height: HEIGHT }} className="flex flex-col items-start justify-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
        <p className="flex items-center gap-2 text-sm font-medium">
          <AlertCircleIcon className="size-4 text-destructive" aria-hidden="true" />
          Couldn&apos;t load price history
        </p>
        <p className="text-xs text-muted-foreground">{error}</p>
        <Button variant="secondary" size="lg" onClick={() => void retry()}>
          Try again
        </Button>
      </div>
    );
  } else if (points.length === 0) {
    body = (
      <div style={{ height: HEIGHT }} className="flex flex-col items-center justify-center gap-1 text-center">
        <p className="text-sm font-medium">Collecting prices</p>
        <p className="max-w-xs text-xs text-muted-foreground">The first point appears within a few seconds.</p>
      </div>
    );
  } else if (geometry) {
    const g = geometry;
    const hx = hovered ? g.x(hovered.t) : null;
    const tagW = 80;
    body = (
      <div
        className="relative rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        tabIndex={0}
        role="group"
        aria-label="SOL² index and mark price chart. Use the left and right arrow keys to read values."
        onKeyDown={onKeyDown}
        onFocus={() => setActive((a) => a ?? (visible?.length ?? 1) - 1)}
        onBlur={() => setActive(null)}
      >
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={`SOL² index and AMM mark, ${clock(g.tStart)} to ${clock(g.tEnd)}. Latest index ${usd(g.last.index)}.`}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setActive(null)}
          className="block touch-none select-none"
        >
          <defs>
            <linearGradient id="price-chart-index-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--viz-series-1)" stopOpacity={0.22} />
              <stop offset="100%" stopColor="var(--viz-series-1)" stopOpacity={0} />
            </linearGradient>
            <clipPath id="price-chart-plot">
              <rect x={g.x0} y={0} width={g.x1 - g.x0 + 1} height={HEIGHT} />
            </clipPath>
          </defs>

          {/* price panel grid + y ticks */}
          {g.py.ticks.map((v) => (
            <g key={`p${v}`}>
              <line x1={g.x0} x2={g.x1} y1={g.yPrice(v)} y2={g.yPrice(v)} stroke="var(--viz-grid)" strokeWidth={1} />
              <text x={g.x0 - 8} y={g.yPrice(v)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
                {`$${v.toLocaleString("en-US", { minimumFractionDigits: g.py.decimals, maximumFractionDigits: g.py.decimals })}`}
              </text>
            </g>
          ))}

          <g clipPath="url(#price-chart-plot)">
            {g.indexAreas.map((d, i) => (
              <path key={`ia${i}`} d={d} fill="url(#price-chart-index-fill)" stroke="none" />
            ))}
            {g.markLines.map((d, i) => (
              <path key={`mk${i}`} d={d} fill="none" stroke="var(--viz-series-2)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {/* the index (the reference) is drawn last so it stays visible where the mark sits on it */}
            {g.indexLines.map((d, i) => (
              <path key={`ix${i}`} d={d} fill="none" stroke="var(--viz-series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
          </g>

          {/* live point: pulsing dot and price tag */}
          <circle cx={g.x1} cy={g.lastY} r={8} fill="var(--viz-series-1)" opacity={0.35} className="origin-center [transform-box:fill-box] motion-safe:animate-ping" />
          <circle cx={g.x1} cy={g.lastY} r={4} fill="var(--viz-series-1)" stroke="var(--card)" strokeWidth={2} />
          <g transform={`translate(${g.x1 + 8}, ${Math.min(Math.max(g.lastY, M.top + 10), M.top + PRICE_H - 10)})`}>
            <rect x={0} y={-11} width={tagW} height={22} rx={6} fill="var(--viz-series-1)" />
            <text x={tagW / 2} y={0} dy="0.34em" textAnchor="middle" className="fill-background text-xs font-medium tabular-nums">
              {usd(g.last.index)}
            </text>
          </g>

          {/* premium panel */}
          <text x={g.x0} y={g.premTop - 10} className="fill-muted-foreground text-xs">
            Mark premium over index (drives funding)
          </text>
          {g.pp.ticks.map((v) => (
            <g key={`m${v}`}>
              <line x1={g.x0} x2={g.x1} y1={g.yPrem(v)} y2={g.yPrem(v)} stroke={v === 0 ? "var(--viz-axis)" : "var(--viz-grid)"} strokeWidth={1} />
              <text x={g.x0 - 8} y={g.yPrem(v)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
                {v === 0 ? "0%" : `${v > 0 ? "+" : ""}${v.toFixed(g.pp.decimals)}%`}
              </text>
            </g>
          ))}
          <g clipPath="url(#price-chart-plot)">
            {g.premiumLines.map((d, i) => (
              <path key={`pr${i}`} d={d} fill="none" stroke="var(--viz-series-2)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
          </g>

          {/* time axis */}
          {g.times.map((t) => (
            <text key={t} x={g.x(t)} y={HEIGHT - 6} textAnchor="middle" className="fill-muted-foreground text-xs tabular-nums">
              {clock(t)}
            </text>
          ))}

          {/* hover: crosshair across both panels, ringed dots on each line */}
          {hovered && hx !== null && (
            <g pointerEvents="none">
              <line x1={hx} x2={hx} y1={M.top} y2={g.premTop + PREMIUM_H} stroke="var(--viz-axis)" strokeWidth={1} />
              {(
                [
                  hovered.mark !== null ? [g.yPrice(hovered.mark), "var(--viz-series-2)"] : null,
                  [g.yPrice(hovered.index), "var(--viz-series-1)"],
                  hovered.premium !== null ? [g.yPrem(hovered.premium), "var(--viz-series-2)"] : null,
                ].filter(Boolean) as Array<[number, string]>
              ).map(([y, color], i) => (
                <circle key={i} cx={hx} cy={y} r={4} fill={color} stroke="var(--card)" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
        {hovered && hx !== null && (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-44 rounded-md border border-border bg-popover px-3 py-2 text-xs shadow-md"
            style={hx > width - 220 ? { right: width - hx + 12 } : { left: hx + 12 }}
            aria-live="polite"
          >
            <p className="mb-1 text-muted-foreground tabular-nums">{clock(hovered.t)}</p>
            {(
              [
                ["Index", usd(hovered.index), "var(--viz-series-1)"],
                ["Mark", hovered.mark === null ? "Not measured" : usd(hovered.mark), "var(--viz-series-2)"],
                ["Premium", hovered.premium === null ? "Not measured" : pct(hovered.premium), null],
              ] as Array<[string, string, string | null]>
            ).map(([label, value, color]) => (
              <p key={label} className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  {color ? <LineKey color={color} /> : <span className="inline-block w-3" aria-hidden="true" />}
                  {label}
                </span>
                <span className="font-mono font-medium tabular-nums text-foreground">{value}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    );
  } else {
    body = <div style={{ height: HEIGHT }} />;
  }

  const rows = useMemo(() => {
    if (!visible?.length) return [];
    const n = Math.min(24, visible.length);
    return Array.from({ length: n }, (_, i) => visible[Math.round((i * (visible.length - 1)) / Math.max(1, n - 1))]);
  }, [visible]);

  const rangeLabel = RANGES.find((r) => r.key === range)!.label;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <h2>SOL² index vs mark</h2>
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs font-normal text-muted-foreground"
              aria-label={live === "live" ? "Live" : live === "retrying" ? "Reconnecting" : "Connecting"}
            >
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${live === "live" ? "bg-emerald-400 motion-safe:animate-pulse" : "bg-amber-400"}`}
              />
              {live === "live" ? "Live" : live === "retrying" ? "Reconnecting" : "Connecting"}
            </span>
          </CardTitle>
          <CardDescription>
            Last {rangeLabel}.{" "}
            {pythLive ? "Index: Pyth SOL/USD squared, updated every 2 s. Mark: the AMM on-chain." : "Index and mark read from the chain every 2 s."}
          </CardDescription>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div role="group" aria-label="Time range" className="inline-flex rounded-md border border-border p-0.5">
            {RANGES.map((r) => (
              <Button
                key={r.key}
                type="button"
                size="sm"
                variant={range === r.key ? "secondary" : "ghost"}
                aria-pressed={range === r.key}
                className="h-7 px-2.5 text-xs"
                onClick={() => {
                  setRange(r.key);
                  setActive(null);
                }}
              >
                {r.key}
              </Button>
            ))}
          </div>
          <ul className="flex items-center gap-4 text-xs text-muted-foreground" aria-label="Legend">
            <li className="flex items-center gap-1.5">
              <LineKey color="var(--viz-series-1)" />
              Index (SOL/USD)²
            </li>
            <li className="flex items-center gap-1.5">
              <LineKey color="var(--viz-series-2)" />
              Mark (AMM)
            </li>
          </ul>
        </div>
      </CardHeader>
      <CardContent>
        <div ref={ref} className={error && points ? "opacity-90" : undefined}>
          {body}
        </div>
        {geometry?.markSince && (
          <p className="mt-2 text-xs text-muted-foreground">
            The mark is shown from {clock(geometry.markSince)}, when this server started reading it on-chain. Before that, the
            index comes from Pyth&apos;s price history.
          </p>
        )}
        {error && points && (
          <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <AlertCircleIcon className="size-3.5" aria-hidden="true" />
            Couldn&apos;t refresh the history ({error}). Live prices keep updating.
          </p>
        )}
        {rows.length > 0 && (
          <details className="mt-3 text-xs">
            <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Table view</summary>
            <table className="mt-2 w-full text-left tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  <th scope="col" className="py-1 font-normal">Time</th>
                  <th scope="col" className="py-1 text-right font-normal">Index</th>
                  <th scope="col" className="py-1 text-right font-normal">Mark</th>
                  <th scope="col" className="py-1 text-right font-normal">Premium</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {rows.map((p) => (
                  <tr key={p.t} className="border-t border-border">
                    <td className="py-1">{clock(p.t)}</td>
                    <td className="py-1 text-right">{usd(p.index)}</td>
                    <td className="py-1 text-right">{p.mark === null ? "--" : usd(p.mark)}</td>
                    <td className="py-1 text-right">{p.premium === null ? "--" : pct(p.premium)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
