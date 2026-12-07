"use client";

import { AlertCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CandlestickData, IChartApi, IPriceLine, ISeriesApi, UTCTimestamp } from "lightweight-charts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDrift } from "@/lib/drift/provider";
import { marketView } from "@/lib/drift/views";
import { formatNumber } from "@/lib/format";
import type { Candle } from "@/lib/types";

const INTERVALS = [
  { key: "1m", label: "1m", seconds: 60 },
  { key: "5m", label: "5m", seconds: 300 },
  { key: "15m", label: "15m", seconds: 900 },
  { key: "1h", label: "1h", seconds: 3_600 },
  { key: "4h", label: "4h", seconds: 14_400 },
  { key: "1d", label: "1D", seconds: 86_400 },
] as const;
type IntervalKey = (typeof INTERVALS)[number]["key"];

// The only colors in the plot: green up candles, red down candles, the blue mark line.
const GREEN = "#22c55e";
const RED = "#ef4444";
const BLUE = "#3b82f6";
const AXIS_TEXT = "#a1a1aa";
const GRID = "rgba(255, 255, 255, 0.05)";
const CROSSHAIR = "#71717a";

const LIVE_MS = 2_000;
const REFRESH_MS = 60_000;
const VISIBLE_BARS = 120;
const HEIGHT = 420;

const pad = (n: number) => String(n).padStart(2, "0");
const usd = (v: number) => formatNumber(v, { type: "token_price", context: "detailed" }).display;
const bar = (c: Candle): CandlestickData<UTCTimestamp> => ({ time: c.t as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c });

/**
 * Fresh history, then the chart's bars after it: the live candles, the forming one included, for
 * buckets Coinbase hasn't published yet (it serves 1m and 5m candles once they close). A live
 * candle in the history's last bucket keeps the history's open, with the live close.
 */
function withLive(history: Candle[], shown: Candle[]): Candle[] {
  const out = [...history];
  for (const c of shown) {
    const last = out[out.length - 1];
    if (!last || c.t > last.t) out.push(c);
    else if (c.t === last.t) out[out.length - 1] = { ...last, h: Math.max(last.h, c.h), l: Math.min(last.l, c.l), c: c.c };
  }
  return out;
}

/** Axis labels in local time; tick type: 0 year, 1 month, 2 day, 3 time, 4 time with seconds. */
function tickLabel(t: number, type: number): string {
  const d = new Date(t * 1000);
  if (type === 0) return String(d.getFullYear());
  if (type === 1) return d.toLocaleString("en-US", { month: "short" });
  if (type === 2) return `${d.getDate()} ${d.toLocaleString("en-US", { month: "short" })}`;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${type === 4 ? `:${pad(d.getSeconds())}` : ""}`;
}
const crosshairLabel = (t: number) =>
  new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

function KeySwatch({ color, dashed }: { color: string; dashed?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-0 w-3.5"
      style={{ borderTop: `2px ${dashed ? "dashed" : "solid"} ${color}` }}
    />
  );
}

export function PriceChart() {
  const { client, config, nowSec } = useDrift();
  const mark = client ? (marketView(client, config.marketIndex, nowSec)?.mark ?? null) : null;

  const [interval, setInterval_] = useState<IntervalKey>("5m");
  const seconds = INTERVALS.find((i) => i.key === interval)!.seconds;
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const markLineRef = useRef<IPriceLine | null>(null);
  const lineStyleRef = useRef<number>(2);
  const formingRef = useRef<Candle | null>(null);
  const [ready, setReady] = useState(false);
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [forming, setForming] = useState<Candle | null>(null);
  const [hover, setHover] = useState<Candle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<"connecting" | "live" | "retrying">("connecting");
  const [attempt, setAttempt] = useState(0);

  // Create the chart once (the library touches the DOM, so it loads in the browser only).
  useEffect(() => {
    let disposed = false;
    let chart: IChartApi | null = null;
    void import("lightweight-charts").then((lc) => {
      const el = containerRef.current;
      if (disposed || !el) return;
      lineStyleRef.current = lc.LineStyle.Dashed;
      chart = lc.createChart(el, {
        autoSize: true,
        layout: {
          background: { type: lc.ColorType.Solid, color: "transparent" },
          textColor: AXIS_TEXT,
          fontSize: 12,
          fontFamily: getComputedStyle(el).fontFamily,
          attributionLogo: true,
        },
        grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
        crosshair: {
          mode: lc.CrosshairMode.Normal,
          vertLine: { color: CROSSHAIR, labelBackgroundColor: "#27272a" },
          horzLine: { color: CROSSHAIR, labelBackgroundColor: "#27272a" },
        },
        rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.08 } },
        timeScale: {
          borderVisible: false,
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 6,
          barSpacing: 8,
          tickMarkFormatter: (time: unknown, type: number) => tickLabel(time as number, type),
        },
        localization: {
          timeFormatter: (time: unknown) => crosshairLabel(time as number),
          priceFormatter: (p: number) => `$${p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        },
      });
      const series = chart.addSeries(lc.CandlestickSeries, {
        upColor: GREEN,
        downColor: RED,
        wickUpColor: GREEN,
        wickDownColor: RED,
        borderVisible: false,
        priceFormat: { type: "price", precision: 2, minMove: 0.01 },
      });
      chart.subscribeCrosshairMove((param) => {
        const d = param.seriesData.get(series) as CandlestickData<UTCTimestamp> | undefined;
        setHover(d && param.time ? { t: param.time as number, o: d.open, h: d.high, l: d.low, c: d.close } : null);
      });
      chartRef.current = chart;
      seriesRef.current = series;
      setReady(true);
    });
    return () => {
      disposed = true;
      chart?.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markLineRef.current = null;
    };
  }, []);

  // Load the interval's candles; refresh every minute without moving the view.
  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    formingRef.current = null;
    const load = async (initial: boolean) => {
      try {
        const res = await fetch(`/api/candles?interval=${interval}`, { cache: "no-store" });
        const body = (await res.json()) as { candles?: Candle[]; error?: string };
        if (!res.ok || !body.candles) throw new Error(body.error ?? `HTTP ${res.status}`);
        const series = seriesRef.current;
        const chart = chartRef.current;
        if (stopped || !series || !chart) return;
        const timeScale = chart.timeScale();
        const first = initial || !formingRef.current;
        const shown = first
          ? []
          : series.data().flatMap((d) => ("open" in d ? [{ t: d.time as number, o: d.open, h: d.high, l: d.low, c: d.close }] : []));
        // Every bar, not only update() of the newest: update() can't insert older bars, so bars
        // missing before the live candle (a stale load, a tab hidden through a few) stayed a hole.
        const data = withLive(body.candles, shown);
        const range = first ? null : timeScale.getVisibleLogicalRange();
        series.setData(data.map(bar));
        if (range) {
          // Keep the view. Logical indices count from the oldest bar, which drops off as new ones
          // arrive, so shift by the change in bar count: the newest bars stay where they were.
          const added = data.length - shown.length;
          timeScale.setVisibleLogicalRange({ from: range.from + added, to: range.to + added });
        } else {
          timeScale.setVisibleLogicalRange({ from: Math.max(0, data.length - VISIBLE_BARS), to: data.length + 6 });
        }
        formingRef.current = data[data.length - 1] ?? null;
        setCandles(body.candles);
        setForming(formingRef.current);
        setError(null);
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load(true);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [ready, interval, attempt]);

  // Move the forming candle with Pyth's live price every 2 s (the oracle's own feed).
  useEffect(() => {
    if (!ready) return;
    // A reply that lands after an interval switch belongs to the old interval's candles: drop it.
    let stopped = false;
    const id = setInterval(async () => {
      if (document.visibilityState === "hidden" || !formingRef.current) return;
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        const body = (await res.json()) as { t?: number; index?: number; error?: string };
        if (stopped) return;
        if (!res.ok || !body.t || !body.index) throw new Error(body.error ?? `HTTP ${res.status}`);
        const price = body.index;
        const bucket = Math.floor(body.t / 1000 / seconds) * seconds;
        const last = formingRef.current;
        let next: Candle | null = null;
        if (bucket > last.t) next = { t: bucket, o: price, h: price, l: price, c: price };
        else if (bucket === last.t) next = { ...last, h: Math.max(last.h, price), l: Math.min(last.l, price), c: price };
        if (next) {
          seriesRef.current?.update(bar(next));
          formingRef.current = next;
          setForming(next);
        }
        setLive("live");
      } catch {
        if (!stopped) setLive("retrying");
      }
    }, LIVE_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [ready, seconds]);

  // The AMM's on-chain mark as a blue dashed line on the price axis.
  useEffect(() => {
    const series = seriesRef.current;
    if (!ready || !series || mark === null) return;
    if (!markLineRef.current) {
      markLineRef.current = series.createPriceLine({
        price: mark,
        color: BLUE,
        lineWidth: 1,
        lineStyle: lineStyleRef.current,
        axisLabelVisible: true,
        title: "Mark",
      });
    } else {
      markLineRef.current.applyOptions({ price: mark });
    }
  }, [ready, mark]);

  const shown = hover ?? forming;
  const change = shown ? (shown.c / shown.o - 1) * 100 : null;
  const tone = shown ? (shown.c >= shown.o ? "text-emerald-400" : "text-red-400") : "";
  const rows = (candles ?? []).slice(-20).reverse();

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <h2>SOL² index</h2>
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
            {shown ? (
              <span className="flex flex-wrap gap-x-3 gap-y-1 font-mono tabular-nums">
                <span>O {usd(shown.o)}</span>
                <span>H {usd(shown.h)}</span>
                <span>L {usd(shown.l)}</span>
                <span>C <span className={tone}>{usd(shown.c)}</span></span>
                {change !== null && <span className={tone}>{formatNumber(change, { type: "percent", decimals: 2, sign: "always" }).display}</span>}
              </span>
            ) : (
              "SOL/USD squared, as candles."
            )}
          </CardDescription>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div role="group" aria-label="Candle interval" className="inline-flex rounded-md border border-border p-0.5">
            {INTERVALS.map((i) => (
              <Button
                key={i.key}
                type="button"
                size="sm"
                variant={interval === i.key ? "secondary" : "ghost"}
                aria-pressed={interval === i.key}
                className="h-7 px-2.5 text-xs"
                onClick={() => {
                  setInterval_(i.key);
                  setHover(null);
                }}
              >
                {i.label}
              </Button>
            ))}
          </div>
          <ul className="flex items-center gap-4 text-xs text-muted-foreground" aria-label="Legend">
            <li className="flex items-center gap-1.5">
              <KeySwatch color={GREEN} />
              <KeySwatch color={RED} />
              Index candles
            </li>
            <li className="flex items-center gap-1.5">
              <KeySwatch color={BLUE} dashed />
              Mark (AMM)
            </li>
          </ul>
        </div>
      </CardHeader>
      <CardContent>
        <div className="relative" style={{ height: HEIGHT }}>
          <div
            ref={containerRef}
            className="absolute inset-0"
            role="img"
            aria-label={
              forming
                ? `SOL² index candles, ${interval} interval. Latest: open ${usd(forming.o)}, high ${usd(forming.h)}, low ${usd(forming.l)}, close ${usd(forming.c)}.`
                : "SOL² index candles"
            }
          />
          {!candles && !error && <Skeleton className="absolute inset-0" />}
          {!candles && error && (
            <div className="absolute inset-0 flex flex-col items-start justify-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
              <p className="flex items-center gap-2 text-sm font-medium">
                <AlertCircleIcon className="size-4 text-destructive" aria-hidden="true" />
                Couldn&apos;t load candles
              </p>
              <p className="text-xs text-muted-foreground">{error}</p>
              <Button variant="secondary" size="lg" onClick={() => setAttempt((a) => a + 1)}>
                Try again
              </Button>
            </div>
          )}
        </div>
        {error && candles && (
          <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <AlertCircleIcon className="size-3.5" aria-hidden="true" />
            Couldn&apos;t refresh the candles ({error}). The live price keeps updating.
          </p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Candles: Coinbase SOL-USD, squared (Pyth publishes no candle history). The latest candle moves every 2 s
          with Pyth&apos;s SOL/USD, the oracle&apos;s feed. Blue: the AMM&apos;s mark on-chain.
        </p>
        {rows.length > 0 && (
          <details className="mt-3 text-xs">
            <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Table view</summary>
            <table className="mt-2 w-full text-left tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  <th scope="col" className="py-1 font-normal">Time</th>
                  <th scope="col" className="py-1 text-right font-normal">Open</th>
                  <th scope="col" className="py-1 text-right font-normal">High</th>
                  <th scope="col" className="py-1 text-right font-normal">Low</th>
                  <th scope="col" className="py-1 text-right font-normal">Close</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {rows.map((c) => (
                  <tr key={c.t} className="border-t border-border">
                    <td className="py-1">{crosshairLabel(c.t)}</td>
                    <td className="py-1 text-right">{usd(c.o)}</td>
                    <td className="py-1 text-right">{usd(c.h)}</td>
                    <td className="py-1 text-right">{usd(c.l)}</td>
                    <td className="py-1 text-right">{usd(c.c)}</td>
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
