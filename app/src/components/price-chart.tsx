"use client";

import { AlertCircleIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { clock, linear, linePath, niceTicks, timeTicks, useWidth } from "@/lib/chart";
import { formatNumber } from "@/lib/format";
import type { HistoryPoint } from "@/lib/types";

const POLL_MS = 10_000;
const M = { top: 10, right: 12, left: 72 };
const PRICE_H = 168;
const PANEL_GAP = 28; // room for the premium panel's label
const PREMIUM_H = 64;
const AXIS_H = 24;
const HEIGHT = M.top + PRICE_H + PANEL_GAP + PREMIUM_H + AXIS_H;

/** "Last 24 hours" once the server has a full day of samples; otherwise when its samples begin. */
function spanLabel(points: HistoryPoint[] | null): string {
  const first = points?.[0];
  if (!first || Date.now() - first.t >= 23.5 * 3_600_000) return "Last 24 hours";
  return `Since ${new Date(first.t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

function useHistory() {
  const [points, setPoints] = useState<HistoryPoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/history?points=1200", { cache: "no-store" });
      const body = (await res.json()) as { points?: HistoryPoint[]; error?: string };
      if (!res.ok || !body.points) throw new Error(body.error ?? `HTTP ${res.status}`);
      setPoints(body.points);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const id = setInterval(load, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [load]);
  return { points, error, retry: load };
}

const premiumOf = (p: HistoryPoint) => (p.mark / p.index - 1) * 100;
const usd = (v: number) => formatNumber(v, { type: "token_price", context: "detailed" }).display;
const pct = (v: number) =>
  formatNumber(v, { type: "percent", decimals: 3, sign: "always" }).display;

function LineKey({ color }: { color: string }) {
  return <span aria-hidden="true" className="inline-block h-0.5 w-3 rounded-full" style={{ background: color }} />;
}

export function PriceChart() {
  const { points, error, retry } = useHistory();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);

  const geometry = useMemo(() => {
    if (!points || points.length === 0 || width < 200) return null;
    const x0 = M.left;
    const x1 = width - M.right;
    const tEnd = points[points.length - 1].t;
    const tStart = Math.min(points[0].t, tEnd - 60_000);
    const x = linear(tStart, tEnd, x0, x1);

    // At least ±0.1% of price on the axis so sub-cent noise (or a static test price) doesn't
    // get stretched into cliffs and 10-decimal tick labels.
    const prices = points.flatMap((p) => [p.index, p.mark]);
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    const half = Math.max((hi - lo) / 2, ((lo + hi) / 2) * 0.001);
    const py = niceTicks((lo + hi) / 2 - half, (lo + hi) / 2 + half, 4);
    const yPrice = linear(py.lo, py.hi, M.top + PRICE_H, M.top);

    const premiums = points.map(premiumOf);
    // Symmetric around zero (sign = who pays funding), at least ±0.05%, three ticks: −s, 0, +s.
    const span = Math.max(0.05, ...premiums.map(Math.abs));
    const s = niceTicks(0, span, 1);
    const pp = { lo: -s.hi, hi: s.hi, ticks: [-s.hi, 0, s.hi], decimals: s.decimals };
    const premTop = M.top + PRICE_H + PANEL_GAP;
    const yPrem = linear(pp.lo, pp.hi, premTop + PREMIUM_H, premTop);

    // Draw at most ~2 points per pixel; always keep the latest sample.
    const stride = Math.max(1, Math.ceil(points.length / ((x1 - x0) * 2)));
    const drawn = points.filter((_, i) => i % stride === 0 || i === points.length - 1);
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
      index: linePath(drawn.map((p) => [x(p.t), yPrice(p.index)])),
      mark: linePath(drawn.map((p) => [x(p.t), yPrice(p.mark)])),
      premium: linePath(drawn.map((p) => [x(p.t), yPrem(premiumOf(p))])),
      times: timeTicks(tStart, tEnd, Math.max(2, Math.floor((x1 - x0) / 90))),
    };
  }, [points, width]);

  const nearest = useCallback(
    (clientX: number, rect: DOMRect) => {
      if (!points || !geometry) return null;
      const t = geometry.tStart + ((clientX - rect.left - geometry.x0) / (geometry.x1 - geometry.x0)) * (geometry.tEnd - geometry.tStart);
      let lo = 0;
      let hi = points.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (points[mid].t < t) lo = mid + 1;
        else hi = mid;
      }
      return lo > 0 && Math.abs(points[lo - 1].t - t) < Math.abs(points[lo].t - t) ? lo - 1 : lo;
    },
    [points, geometry],
  );

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) =>
    setActive(nearest(e.clientX, e.currentTarget.getBoundingClientRect()));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!points?.length) return;
    const last = points.length - 1;
    const step = e.shiftKey ? 30 : 1; // Shift: 5 minutes
    const moves: Record<string, number> = {
      ArrowLeft: Math.max(0, (active ?? last) - step),
      ArrowRight: Math.min(last, (active ?? last) + step),
      Home: 0,
      End: last,
    };
    if (e.key in moves) {
      e.preventDefault();
      setActive(moves[e.key]);
    } else if (e.key === "Escape") {
      setActive(null);
    }
  };

  const hovered = active !== null && points?.[active] ? points[active] : null;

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
        <p className="max-w-xs text-xs text-muted-foreground">
          The server samples the index and mark every 10 seconds. The first point appears shortly; the chart keeps 24 hours.
        </p>
      </div>
    );
  } else if (geometry) {
    const g = geometry;
    const hx = hovered ? g.x(hovered.t) : null;
    body = (
      <div
        className="relative rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        tabIndex={0}
        role="group"
        aria-label="SOL² index and mark price chart. Use the left and right arrow keys to read values."
        onKeyDown={onKeyDown}
        onFocus={() => setActive((a) => a ?? points.length - 1)}
        onBlur={() => setActive(null)}
      >
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={`SOL² index and AMM mark, ${clock(g.tStart)} to ${clock(g.tEnd)}`}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setActive(null)}
          className="block touch-none select-none"
        >
          {/* price panel grid + y ticks */}
          {g.py.ticks.map((v) => (
            <g key={`p${v}`}>
              <line x1={g.x0} x2={g.x1} y1={g.yPrice(v)} y2={g.yPrice(v)} stroke="var(--viz-grid)" strokeWidth={1} />
              <text x={g.x0 - 8} y={g.yPrice(v)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
                {`$${v.toLocaleString("en-US", { minimumFractionDigits: g.py.decimals, maximumFractionDigits: g.py.decimals })}`}
              </text>
            </g>
          ))}
          {/* Index (the reference) drawn last, so it stays visible where the mark sits exactly on it. */}
          <path d={g.mark} fill="none" stroke="var(--viz-series-2)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <path d={g.index} fill="none" stroke="var(--viz-series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

          {/* premium panel */}
          <text x={g.x0} y={g.premTop - 10} className="fill-muted-foreground text-xs">
            Mark premium over index (drives funding)
          </text>
          {g.pp.ticks.map((v) => (
            <g key={`m${v}`}>
              <line
                x1={g.x0}
                x2={g.x1}
                y1={g.yPrem(v)}
                y2={g.yPrem(v)}
                stroke={v === 0 ? "var(--viz-axis)" : "var(--viz-grid)"}
                strokeWidth={1}
              />
              <text x={g.x0 - 8} y={g.yPrem(v)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
                {v === 0 ? "0%" : `${v > 0 ? "+" : ""}${v.toFixed(g.pp.decimals)}%`}
              </text>
            </g>
          ))}
          <path d={g.premium} fill="none" stroke="var(--viz-series-2)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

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
              {[
                [g.yPrice(hovered.mark), "var(--viz-series-2)"],
                [g.yPrice(hovered.index), "var(--viz-series-1)"],
                [g.yPrem(premiumOf(hovered)), "var(--viz-series-2)"],
              ].map(([y, color], i) => (
                <circle key={i} cx={hx} cy={y as number} r={4} fill={color as string} stroke="var(--card)" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
        {hovered && hx !== null && (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-44 rounded-md border border-border bg-popover px-3 py-2 text-xs shadow-md"
            style={hx > width - 200 ? { right: width - hx + 12 } : { left: hx + 12 }}
            aria-live="polite"
          >
            <p className="mb-1 text-muted-foreground tabular-nums">{clock(hovered.t)}</p>
            {[
              ["Index", usd(hovered.index), "var(--viz-series-1)"],
              ["Mark", usd(hovered.mark), "var(--viz-series-2)"],
              ["Premium", pct(premiumOf(hovered)), null],
            ].map(([label, value, color]) => (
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
    if (!points?.length) return [];
    const n = Math.min(24, points.length);
    return Array.from({ length: n }, (_, i) => points[Math.round((i * (points.length - 1)) / Math.max(1, n - 1))]);
  }, [points]);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="space-y-1">
          <CardTitle>
            <h2>SOL² index vs mark</h2>
          </CardTitle>
          <CardDescription>{spanLabel(points)}, sampled every 10 seconds</CardDescription>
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
      </CardHeader>
      <CardContent>
        <div ref={ref} className={error && points ? "opacity-70" : undefined}>
          {body}
        </div>
        {error && points && (
          <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <AlertCircleIcon className="size-3.5" aria-hidden="true" />
            Couldn&apos;t refresh ({error}). Showing the last data.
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
                    <td className="py-1 text-right">{usd(p.mark)}</td>
                    <td className="py-1 text-right">{pct(premiumOf(p))}</td>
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
