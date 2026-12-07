"use client";

import { useId, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { parseUsd } from "@/lib/amount";
import { linear, linePath, niceTicks, useWidth } from "@/lib/chart";
import { useDrift } from "@/lib/drift/provider";
import { marketView, previewTrade } from "@/lib/drift/views";
import { formatNumber } from "@/lib/format";
import { squaredReturn } from "@/lib/funding";
import { useTradeForm } from "@/lib/trade-form";
import { cn } from "@/lib/utils";

// Layout: the payoff plot on top, the SOL² − 2x SOL strip under it, both on one x axis.
const TOP = 10;
const MAIN_BOTTOM = 196;
const EDGE_TOP = MAIN_BOTTOM + 18;
const EDGE_BOTTOM = EDGE_TOP + 64;
const HEIGHT = EDGE_BOTTOM + 22;
const M = { left: 60, right: 56 };
const POINTS = 121;

const HORIZONS = [
  { days: 1, label: "1 day", span: "a day" },
  { days: 7, label: "1 week", span: "a week" },
  { days: 30, label: "1 month", span: "a month" },
] as const;
type Horizon = (typeof HORIZONS)[number];
/** The SOL moves shown: about 2.5 standard deviations over the holding period, on a round step. */
const RANGES = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5];

const pct = (fraction: number, decimals = 1) =>
  formatNumber(fraction * 100, { type: "percent", decimals, sign: "always" }).display;
const usd = (v: number, sign: "always" | "auto" = "auto") =>
  formatNumber(v, { type: "fiat_value", context: "detailed", sign }).display;
/** A SOL move for an axis label: whole percents, or one decimal where needed (e.g. 7.5%). */
const moveLabel = (r: number) => pct(r, Math.abs(r * 100 - Math.round(r * 100)) < 1e-9 ? 0 : 1);

function LineKey({ color, dashed }: { color: string; dashed?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block w-3.5 border-t-2", dashed && "border-dashed")}
      style={{ borderColor: color }}
    />
  );
}

/**
 * The trade page's payoff explainer. It follows the trade box (side, amount × leverage) and a
 * holding period, and compares a SOL² position after the period's funding with a 2x SOL position,
 * which moves the same at first: SOL² gains (1 + r)² − 1 = 2r + r² on a SOL move r, 2x SOL gains
 * 2r. The extra r² pays for the convexity carry (σ² a year, the funding's carry part) exactly when
 * |r| is more than one standard deviation of SOL over the period, σ·√t. That band is shaded.
 */
export function PayoffExplainer() {
  const { client, user, config, nowSec } = useDrift();
  const { side, amountText, leverage } = useTradeForm();
  const [horizon, setHorizon] = useState<Horizon>(HORIZONS[1]);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const clipId = useId();

  const view = client ? marketView(client, config.marketIndex, nowSec) : null;
  const carry = view?.carry.ready ? view.carry : null;
  const years = horizon.days / 365;
  // the period's carry as a fraction of the position's value (longs pay it, shorts receive it)
  const cost = carry ? (carry.annualPct / 100) * years : 0;
  const sigma = carry ? (carry.volatilityPct / 100) * Math.sqrt(years) : null;
  const range = sigma === null ? 0.5 : (RANGES.find((r) => r >= 2.5 * sigma) ?? 0.5);

  // Dollars on the order's position value once an amount is entered, else % of it.
  const amount = parseUsd(amountText);
  const notional = amount > 0 ? amount * leverage : null;
  const unit = notional ?? 100;
  const dir = side === "long" ? 1 : -1;
  const squared = (r: number) => dir * (squaredReturn(r) - cost) * unit;
  const twice = (r: number) => dir * 2 * r * unit;
  const edge = (r: number) => squared(r) - twice(r);
  const value = (v: number) =>
    notional !== null ? usd(v, "always") : formatNumber(v, { type: "percent", decimals: 1, sign: "always" }).display;

  // Where this order would be liquidated (the account's liquidation price, before funding).
  const preview =
    client && view && user && notional
      ? previewTrade(client, user, config.marketIndex, view, side, notional, config.marginRatioInitial, nowSec)
      : null;
  const liqPrice = preview && !preview.error ? preview.liqPrice : null;
  const liqMove = liqPrice && view ? Math.sqrt(liqPrice / view.index) - 1 : null;

  const moves = Array.from({ length: POINTS }, (_, i) => -range + (2 * range * i) / (POINTS - 1));
  const sideName = side === "long" ? "long" : "short";

  let g = null;
  if (width >= 240) {
    const x = linear(-range, range, M.left, width - M.right);
    const both = moves.flatMap((r) => [squared(r), twice(r)]);
    const main = niceTicks(Math.min(...both), Math.max(...both), 4);
    const y = linear(main.lo, main.hi, MAIN_BOTTOM, TOP);
    const edges = moves.map(edge);
    const strip = niceTicks(Math.min(0, ...edges), Math.max(0, ...edges), 2);
    const ye = linear(strip.lo, strip.hi, EDGE_BOTTOM, EDGE_TOP);
    const area =
      `M${x(-range).toFixed(1)},${ye(0).toFixed(1)}` +
      moves.map((r, i) => `L${x(r).toFixed(1)},${ye(edges[i]).toFixed(1)}`).join("") +
      `L${x(range).toFixed(1)},${ye(0).toFixed(1)}Z`;
    // direct labels at the line ends, pushed apart when the lines end close together
    const ends = [
      { text: "SOL²", y: y(squared(range)) },
      { text: "2x SOL", y: y(twice(range)) },
    ].sort((a, b) => a.y - b.y);
    if (ends[1].y - ends[0].y < 13) {
      const mid = (ends[0].y + ends[1].y) / 2;
      ends[0].y = mid - 6.5;
      ends[1].y = mid + 6.5;
    }
    g = {
      x,
      y,
      ye,
      main,
      strip,
      area,
      ends,
      squaredPath: linePath(moves.map((r) => [x(r), y(squared(r))])),
      twicePath: linePath(moves.map((r) => [x(r), y(twice(r))])),
    };
  }

  const indexAt = (clientX: number, rect: DOMRect) =>
    Math.max(0, Math.min(POINTS - 1, Math.round(((clientX - rect.left - M.left) / (width - M.left - M.right)) * (POINTS - 1))));
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (g) setActive(indexAt(e.clientX, e.currentTarget.getBoundingClientRect()));
  };
  const start = Math.round(((sigma !== null ? Math.min(sigma, range) : range / 2) / range + 1) * ((POINTS - 1) / 2));
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 1;
    const current = active ?? start;
    const next =
      e.key === "ArrowLeft"
        ? current - step
        : e.key === "ArrowRight"
          ? current + step
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? POINTS - 1
              : null;
    if (next !== null) {
      e.preventDefault();
      setActive(Math.max(0, Math.min(POINTS - 1, next)));
    } else if (e.key === "Escape") setActive(null);
  };
  const r = active !== null ? moves[active] : null;

  let verdict: ReactNode;
  if (!carry || sigma === null) {
    verdict =
      "Funding has no carry yet: the program starts charging it once it has measured SOL's volatility. Until then SOL² gains more than 2x SOL on any move.";
  } else if (side === "long") {
    verdict = (
      <>
        Held for {horizon.span} at today&apos;s SOL volatility ({carry.volatilityPct.toFixed(1)}% a year), a SOL² long
        beats a 2x SOL long if SOL moves more than <strong className="font-medium text-foreground">±{(sigma * 100).toFixed(1)}%</strong>{" "}
        either way. Inside that range, {horizon.span}&apos;s funding ({(cost * 100).toFixed(2)}%
        {notional !== null && <>, about {usd(cost * notional)}</>}) costs more than the extra gain.
      </>
    );
  } else {
    verdict = (
      <>
        Held for {horizon.span}, a SOL² short beats a 2x SOL short if SOL stays within{" "}
        <strong className="font-medium text-foreground">±{(sigma * 100).toFixed(1)}%</strong>: it collects about{" "}
        {(cost * 100).toFixed(2)}% in funding{notional !== null && <> ({usd(cost * notional)})</>}. A bigger move either way
        costs it more than that.
      </>
    );
  }

  const tableMoves = [
    ...new Set(
      [-range, -range / 2, 0, range / 2, range, ...(sigma !== null && sigma < range ? [-sigma, sigma] : [])].map(
        (v) => Math.round(v * 1e6) / 1e6,
      ),
    ),
  ].sort((a, b) => a - b);

  return (
    <Card>
      <CardHeader className="gap-1">
        <CardTitle>
          <h2>Why SOL²</h2>
        </CardTitle>
        <CardDescription>
          SOL² moves with SOL squared: SOL +10% → SOL² +21%, SOL −10% → SOL² −19%. Longs pay for that curve in funding
          {carry ? (
            <>
              : about {carry.dailyPct.toFixed(2)}% of the position a day right now, at SOL&apos;s {carry.volatilityPct.toFixed(1)}%
              volatility.
            </>
          ) : (
            ", once the program has measured SOL's volatility."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {notional !== null ? (
              <>
                Your order: <span className={side === "long" ? "text-emerald-400" : "text-red-400"}>{side === "long" ? "Long" : "Short"}</span>{" "}
                {usd(notional)} position ({usd(amount)} at {formatNumber(leverage, { type: "ratio" }).display})
              </>
            ) : (
              <>
                Following the trade box:{" "}
                <span className={side === "long" ? "text-emerald-400" : "text-red-400"}>{side === "long" ? "Long" : "Short"}</span>. Enter an
                amount there to see dollars.
              </>
            )}
          </p>
          <div role="group" aria-label="Holding period" className="inline-flex border border-border">
            {HORIZONS.map((h) => (
              <button
                key={h.days}
                type="button"
                aria-pressed={h.days === horizon.days}
                onClick={() => setHorizon(h)}
                className={cn(
                  "h-8 px-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  h.days === horizon.days ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {h.label}
              </button>
            ))}
          </div>
        </div>

        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
          <li className="flex items-center gap-1.5">
            <LineKey color="var(--viz-series-1)" />
            SOL² {sideName}, after {horizon.span} of funding
          </li>
          <li className="flex items-center gap-1.5">
            <LineKey color="var(--viz-series-3)" dashed />
            2x SOL {sideName}
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-flex">
              <span className="size-2.5 bg-emerald-400/60" />
              <span className="size-2.5 bg-red-400/60" />
            </span>
            SOL² ahead / behind 2x SOL
          </li>
        </ul>

        <div
          ref={ref}
          className="relative outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          tabIndex={0}
          role="group"
          aria-label={`Payoff of a SOL² ${sideName} after ${horizon.span} of funding, against 2x SOL. Use the arrow keys to read values.`}
          onKeyDown={onKeyDown}
          onFocus={() => setActive((a) => a ?? start)}
          onBlur={() => setActive(null)}
        >
          {g ? (
            <svg
              width={width}
              height={HEIGHT}
              role="img"
              aria-label={typeof verdict === "string" ? verdict : `SOL² ${sideName} against 2x SOL for SOL moves of ±${Math.round(range * 100)}%`}
              onPointerMove={onPointerMove}
              onPointerLeave={() => setActive(null)}
              className="block touch-none select-none"
            >
              <defs>
                <clipPath id={`${clipId}-above`}>
                  <rect x={0} y={EDGE_TOP} width={width} height={Math.max(0, g.ye(0) - EDGE_TOP)} />
                </clipPath>
                <clipPath id={`${clipId}-below`}>
                  <rect x={0} y={g.ye(0)} width={width} height={Math.max(0, EDGE_BOTTOM - g.ye(0))} />
                </clipPath>
              </defs>

              {/* the band where the carry outweighs the convexity */}
              {sigma !== null && sigma < range && (
                <g>
                  <rect
                    x={g.x(-sigma)}
                    y={TOP}
                    width={g.x(sigma) - g.x(-sigma)}
                    height={EDGE_BOTTOM - TOP}
                    fill="var(--viz-grid)"
                    fillOpacity={0.55}
                  />
                  <text x={g.x(0)} y={TOP + 12} textAnchor="middle" className="fill-muted-foreground text-xs">
                    ±{(sigma * 100).toFixed(1)}%: {side === "long" ? "2x SOL ahead" : "SOL² short ahead"}
                  </text>
                </g>
              )}

              {/* payoff plot */}
              {g.main.ticks.map((v) => (
                <g key={`y${v}`}>
                  <line
                    x1={M.left}
                    x2={width - M.right}
                    y1={g.y(v)}
                    y2={g.y(v)}
                    stroke={v === 0 ? "var(--viz-axis)" : "var(--viz-grid)"}
                    strokeWidth={1}
                  />
                  <text x={M.left - 8} y={g.y(v)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
                    {notional !== null
                      ? `${v > 0 ? "+" : v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: g.main.decimals })}`
                      : `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(g.main.decimals)}%`}
                  </text>
                </g>
              ))}
              <line x1={g.x(0)} x2={g.x(0)} y1={TOP} y2={EDGE_BOTTOM} stroke="var(--viz-grid)" strokeWidth={1} />
              <path d={g.twicePath} fill="none" stroke="var(--viz-series-3)" strokeWidth={2} strokeDasharray="5 4" />
              <path d={g.squaredPath} fill="none" stroke="var(--viz-series-1)" strokeWidth={2} strokeLinecap="round" />
              {g.ends.map((end) => (
                <text key={end.text} x={width - M.right + 6} y={end.y} dy="0.32em" className="fill-foreground text-xs">
                  {end.text}
                </text>
              ))}

              {/* where this order would be liquidated */}
              {liqMove !== null && Math.abs(liqMove) <= range && (
                <g>
                  <line
                    x1={g.x(liqMove)}
                    x2={g.x(liqMove)}
                    y1={TOP}
                    y2={MAIN_BOTTOM}
                    stroke="var(--color-red-400)"
                    strokeWidth={1.5}
                    strokeDasharray="3 3"
                  />
                  <text
                    x={g.x(liqMove) + (liqMove < 0 ? 4 : -4)}
                    y={MAIN_BOTTOM - 6}
                    textAnchor={liqMove < 0 ? "start" : "end"}
                    className="fill-red-400 text-xs"
                  >
                    Liquidation
                  </text>
                </g>
              )}

              {/* SOL² minus 2x SOL: green where SOL² is ahead, red where it's behind */}
              <path d={g.area} fill="var(--color-emerald-400)" fillOpacity={0.45} clipPath={`url(#${clipId}-above)`} />
              <path d={g.area} fill="var(--color-red-400)" fillOpacity={0.45} clipPath={`url(#${clipId}-below)`} />
              <line x1={M.left} x2={width - M.right} y1={g.ye(0)} y2={g.ye(0)} stroke="var(--viz-axis)" strokeWidth={1} />
              <text x={M.left - 8} y={(EDGE_TOP + EDGE_BOTTOM) / 2} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs">
                vs 2x
              </text>

              {[-range, -range / 2, 0, range / 2, range].map((v) => (
                <text key={`x${v}`} x={g.x(v)} y={HEIGHT - 6} textAnchor="middle" className="fill-muted-foreground text-xs tabular-nums">
                  {moveLabel(v)}
                </text>
              ))}

              {r !== null && (
                <g pointerEvents="none">
                  <line x1={g.x(r)} x2={g.x(r)} y1={TOP} y2={EDGE_BOTTOM} stroke="var(--viz-axis)" strokeWidth={1} />
                  <circle cx={g.x(r)} cy={g.y(twice(r))} r={4} fill="var(--viz-series-3)" stroke="var(--card)" strokeWidth={2} />
                  <circle cx={g.x(r)} cy={g.y(squared(r))} r={4} fill="var(--viz-series-1)" stroke="var(--card)" strokeWidth={2} />
                </g>
              )}
            </svg>
          ) : (
            <div style={{ height: HEIGHT }} />
          )}
          {g && r !== null && (
            <div
              className="pointer-events-none absolute top-1 z-10 min-w-44 border border-border bg-popover px-3 py-2 text-xs shadow-md"
              style={g.x(r) > width / 2 ? { right: width - g.x(r) + 12 } : { left: g.x(r) + 12 }}
              aria-live="polite"
            >
              <p className="mb-1 text-muted-foreground tabular-nums">SOL moves {pct(r)}</p>
              <p className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <LineKey color="var(--viz-series-1)" />
                  SOL²
                </span>
                <span className="font-mono font-medium tabular-nums">{value(squared(r))}</span>
              </p>
              <p className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <LineKey color="var(--viz-series-3)" dashed />
                  2x SOL
                </span>
                <span className="font-mono font-medium tabular-nums">{value(twice(r))}</span>
              </p>
              <p className="mt-1 flex items-center justify-between gap-4 border-t border-border pt-1">
                <span className="text-muted-foreground">SOL² vs 2x</span>
                <span className={cn("font-mono font-medium tabular-nums", edge(r) >= 0 ? "text-emerald-400" : "text-red-400")}>
                  {value(edge(r))}
                </span>
              </p>
            </div>
          )}
        </div>

        <p className="text-sm text-muted-foreground">{verdict}</p>
        {liqMove !== null && liqPrice !== null && (
          <p className="text-sm text-muted-foreground">
            This order would be liquidated if SOL moves <span className="text-red-400">{pct(liqMove)}</span> (SOL at{" "}
            {formatNumber(Math.sqrt(liqPrice), { type: "token_price", context: "detailed" }).display}), before funding.
          </p>
        )}

        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Table view</summary>
          <table className="mt-2 w-full tabular-nums">
            <caption className="sr-only">
              SOL² {sideName} after {horizon.span} of funding, against 2x SOL
            </caption>
            <thead className="text-muted-foreground">
              <tr>
                <th scope="col" className="py-1 text-left font-normal">SOL move</th>
                <th scope="col" className="py-1 text-right font-normal">SOL² {sideName}</th>
                <th scope="col" className="py-1 text-right font-normal">2x SOL {sideName}</th>
                <th scope="col" className="py-1 text-right font-normal">SOL² vs 2x</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {tableMoves.map((m) => (
                <tr key={m} className="border-t border-border">
                  <td className="py-1">{pct(m)}</td>
                  <td className="py-1 text-right">{value(squared(m))}</td>
                  <td className="py-1 text-right">{value(twice(m))}</td>
                  <td className={cn("py-1 text-right", edge(m) >= 0 ? "text-emerald-400" : "text-red-400")}>{value(edge(m))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
        <p className="text-xs text-muted-foreground">
          Funding here is its convexity-carry part at today&apos;s measured volatility, before trading fees. The premium part
          moves with the market, and shorts receive the carry in full only while longs and shorts balance.
        </p>
      </CardContent>
    </Card>
  );
}
