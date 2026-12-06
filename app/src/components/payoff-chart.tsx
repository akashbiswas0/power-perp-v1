"use client";

import { useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { linear, linePath, useWidth } from "@/lib/chart";
import { squaredReturn } from "@/lib/funding";

const HEIGHT = 216;
const M = { top: 12, right: 44, bottom: 24, left: 48 };
const MOVES = Array.from({ length: 101 }, (_, i) => (i - 50) / 100); // SOL −50% … +50%
const Y_TICKS = [-50, 0, 50, 100];
const X_TICKS = [-50, -25, 0, 25, 50];
const TABLE = [-0.5, -0.25, -0.1, 0, 0.1, 0.25, 0.5];

const signed = (v: number, decimals = 0) =>
  `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(decimals)}%`;

function LineKey({ color }: { color: string }) {
  return <span aria-hidden="true" className="inline-block h-0.5 w-3 rounded-full" style={{ background: color }} />;
}

/**
 * Static explainer: what a SOL move does to the SOL² index (before funding and fees).
 * showHeader=false drops the card's own title and text, for pages that introduce the chart themselves.
 */
export function PayoffChart({ showHeader = true }: { showHeader?: boolean } = {}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);

  const g = useMemo(() => {
    if (width < 160) return null;
    const x = linear(-0.5, 0.5, M.left, width - M.right);
    const y = linear(-0.75, 1.25, HEIGHT - M.bottom, M.top);
    return {
      x,
      y,
      squared: linePath(MOVES.map((r) => [x(r), y(squaredReturn(r))])),
      sol: linePath(MOVES.map((r) => [x(r), y(r)])),
    };
  }, [width]);

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!g) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const r = ((e.clientX - rect.left - M.left) / (width - M.left - M.right)) - 0.5;
    setActive(Math.max(0, Math.min(100, Math.round((r + 0.5) * 100))));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 1;
    const current = active ?? 60;
    const next =
      e.key === "ArrowLeft" ? current - step : e.key === "ArrowRight" ? current + step : e.key === "Home" ? 0 : e.key === "End" ? 100 : null;
    if (next !== null) {
      e.preventDefault();
      setActive(Math.max(0, Math.min(100, next)));
    } else if (e.key === "Escape") setActive(null);
  };

  const r = active !== null ? MOVES[active] : null;

  return (
    <Card>
      {showHeader && (
        <CardHeader className="gap-1">
          <CardTitle>
            <h2>Why SOL²</h2>
          </CardTitle>
          <CardDescription>
            The index moves with the square of SOL: SOL +10% → SOL² +21%, SOL −10% → SOL² −19%. Gains grow
            faster than losses; longs pay for that convexity through funding.
          </CardDescription>
        </CardHeader>
      )}
      <CardContent className="space-y-2">
        <ul className="flex items-center gap-4 text-xs text-muted-foreground" aria-label="Legend">
          <li className="flex items-center gap-1.5">
            <LineKey color="var(--viz-series-1)" />
            SOL² return
          </li>
          <li className="flex items-center gap-1.5">
            <LineKey color="var(--viz-series-3)" />
            SOL return
          </li>
        </ul>
        <div
          ref={ref}
          className="relative rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          tabIndex={0}
          role="group"
          aria-label="Payoff chart of SOL² versus SOL returns. Use the arrow keys to read values."
          onKeyDown={onKeyDown}
          onFocus={() => setActive((a) => a ?? 60)}
          onBlur={() => setActive(null)}
        >
          {g ? (
            <svg
              width={width}
              height={HEIGHT}
              role="img"
              aria-label="SOL² return is (1 + SOL return)² − 1, for SOL moves from −50% to +50%"
              onPointerMove={onPointerMove}
              onPointerLeave={() => setActive(null)}
              className="block touch-none select-none"
            >
              {Y_TICKS.map((v) => (
                <g key={`y${v}`}>
                  <line
                    x1={M.left}
                    x2={width - M.right}
                    y1={g.y(v / 100)}
                    y2={g.y(v / 100)}
                    stroke={v === 0 ? "var(--viz-axis)" : "var(--viz-grid)"}
                    strokeWidth={1}
                  />
                  <text x={M.left - 8} y={g.y(v / 100)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
                    {signed(v)}
                  </text>
                </g>
              ))}
              <line x1={g.x(0)} x2={g.x(0)} y1={M.top} y2={HEIGHT - M.bottom} stroke="var(--viz-grid)" strokeWidth={1} />
              {X_TICKS.map((v) => (
                <text key={`x${v}`} x={g.x(v / 100)} y={HEIGHT - 6} textAnchor="middle" className="fill-muted-foreground text-xs tabular-nums">
                  {signed(v)}
                </text>
              ))}

              <path d={g.sol} fill="none" stroke="var(--viz-series-3)" strokeWidth={2} strokeLinecap="round" />
              <path d={g.squared} fill="none" stroke="var(--viz-series-1)" strokeWidth={2} strokeLinecap="round" />

              {/* direct labels: line ends, and the ±10% points the plan calls out */}
              <text x={width - M.right + 6} y={g.y(squaredReturn(0.5))} dy="0.32em" className="fill-foreground text-xs">
                SOL²
              </text>
              <text x={width - M.right + 6} y={g.y(0.5)} dy="0.32em" className="fill-foreground text-xs">
                SOL
              </text>
              {[0.1, -0.1].map((m) => (
                <g key={m}>
                  <circle cx={g.x(m)} cy={g.y(squaredReturn(m))} r={4} fill="var(--viz-series-1)" stroke="var(--card)" strokeWidth={2} />
                  <text
                    x={g.x(m) + (m > 0 ? -6 : 6)}
                    y={g.y(squaredReturn(m)) + (m > 0 ? -10 : 14)}
                    textAnchor={m > 0 ? "end" : "start"}
                    className="fill-foreground text-xs tabular-nums"
                  >
                    {signed(squaredReturn(m) * 100)}
                  </text>
                </g>
              ))}

              {r !== null && (
                <g pointerEvents="none">
                  <line x1={g.x(r)} x2={g.x(r)} y1={M.top} y2={HEIGHT - M.bottom} stroke="var(--viz-axis)" strokeWidth={1} />
                  <circle cx={g.x(r)} cy={g.y(r)} r={4} fill="var(--viz-series-3)" stroke="var(--card)" strokeWidth={2} />
                  <circle cx={g.x(r)} cy={g.y(squaredReturn(r))} r={4} fill="var(--viz-series-1)" stroke="var(--card)" strokeWidth={2} />
                </g>
              )}
            </svg>
          ) : (
            <div style={{ height: HEIGHT }} />
          )}
          {g && r !== null && (
            <div
              className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-md border border-border bg-popover px-3 py-2 text-xs shadow-md"
              style={g.x(r) > width / 2 ? { right: width - g.x(r) + 12 } : { left: g.x(r) + 12 }}
              aria-live="polite"
            >
              <p className="mb-1 text-muted-foreground tabular-nums">SOL moves {signed(r * 100)}</p>
              <p className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <LineKey color="var(--viz-series-1)" />
                  SOL²
                </span>
                <span className="font-mono font-medium tabular-nums">{signed(squaredReturn(r) * 100, 1)}</span>
              </p>
              <p className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <LineKey color="var(--viz-series-3)" />
                  SOL
                </span>
                <span className="font-mono font-medium tabular-nums">{signed(r * 100, 1)}</span>
              </p>
            </div>
          )}
        </div>
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Table view</summary>
          <table className="mt-2 w-full tabular-nums">
            <thead className="text-muted-foreground">
              <tr>
                <th scope="col" className="py-1 text-left font-normal">SOL move</th>
                <th scope="col" className="py-1 text-right font-normal">SOL² move</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {TABLE.map((m) => (
                <tr key={m} className="border-t border-border">
                  <td className="py-1">{signed(m * 100)}</td>
                  <td className="py-1 text-right">{signed(squaredReturn(m) * 100, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </CardContent>
    </Card>
  );
}
