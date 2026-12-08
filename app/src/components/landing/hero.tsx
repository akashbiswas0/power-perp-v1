"use client";

import { ArrowRight } from "lucide-react";
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Num } from "@/components/num";
import { BrandMark, display, Eyebrow, focusRing, PrimaryLink, SecondaryLink } from "@/components/landing/brand";
import { asOfTime, retryLandingMarket, useLandingMarket } from "@/components/landing/use-landing-market";
import { linear, linePath, useWidth } from "@/lib/chart";
import { squaredReturn } from "@/lib/funding";
import { cn } from "@/lib/utils";

export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="mx-auto max-w-7xl px-4 md:px-8">
      <div className="grid items-center gap-14 pt-16 pb-20 md:pt-24 lg:grid-cols-12 lg:gap-10 lg:pt-28 lg:pb-28">
        <div className="lg:col-span-5">
          <Eyebrow>Power perpetual · Solana devnet</Eyebrow>
          <h1 id="hero-title" className={cn(display, "mt-7 text-6xl md:text-7xl")}>
            Trade SOL, squared.
          </h1>
          <p className="mt-7 max-w-md text-lg/relaxed text-chalk/70">
            A perpetual future on SOL², the square of SOL&apos;s price. When SOL rises 10%, SOL² rises 21%. When it falls
            10%, SOL² falls 19%.
          </p>
          <p className="mt-4 max-w-md text-lg/relaxed text-chalk">Gains compound. Losses taper.</p>
          <div className="mt-9 flex flex-wrap items-center gap-3">
            <PrimaryLink href="/trade">
              Launch app <ArrowRight aria-hidden="true" className="size-4" />
            </PrimaryLink>
            <SecondaryLink href="#payoff">See the payoff</SecondaryLink>
          </div>
          <p className="mt-6 flex items-center gap-2 text-sm text-chalk/60">
            <span aria-hidden="true" className="live-square size-2 bg-mint" />
            Live on devnet with test USDC. Nothing here is real money.
          </p>
        </div>
        <div className="lg:col-span-7">
          <CurvePanel />
        </div>
      </div>
    </section>
  );
}

/** The live index above the payoff curve, in one bordered panel. */
function CurvePanel() {
  const m = useLandingMarket();
  return (
    <figure className="border border-chalk/10 bg-night-2/60" aria-labelledby="curve-title">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-chalk/10 px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center border border-dashed border-chalk/20">
            <BrandMark className="size-5 text-chalk" />
          </span>
          <div>
            <p id="curve-title" className="text-lg tracking-tight">
              SOL² <span className="text-chalk/60">index</span>
            </p>
            <p className="text-sm text-chalk/60">
              {m.status === "ready" && m.stale ? `As of ${asOfTime(m.asOf)}, updating…` : "(SOL / USD)², live on devnet"}
            </p>
          </div>
        </div>
        <div className="min-h-12 w-full sm:w-auto sm:text-right" aria-live="polite">
          {m.status === "loading" && (
            <div className="space-y-2" aria-label="Loading the live price">
              <div className="h-6 w-32 animate-pulse sm:ml-auto bg-chalk/10 motion-reduce:animate-none" />
              <div className="h-3.5 w-24 animate-pulse sm:ml-auto bg-chalk/10 motion-reduce:animate-none" />
            </div>
          )}
          {m.status === "error" && (
            <button
              type="button"
              onClick={retryLandingMarket}
              className={cn("h-10 text-sm text-chalk/70 underline-offset-4 hover:text-chalk hover:underline", focusRing)}
            >
              Live price unavailable. Try again
            </button>
          )}
          {m.status === "ready" && (
            <>
              <Num value={m.index} type="token_price" context="detailed" className="text-2xl tracking-tight" />
              <p className="mt-0.5 font-mono text-xs text-chalk/60 tabular-nums">
                = (<Num value={m.sol} type="token_price" context="detailed" />)²
                {m.change !== null && (
                  <>
                    {" · "}
                    <Num value={m.change * 100} type="percent" context="detailed" sign="always" className="text-chalk/80" />{" "}
                    {m.windowHours >= 23 ? "24 h" : `${Math.max(1, Math.round(m.windowHours))} h`}
                  </>
                )}
              </p>
            </>
          )}
        </div>
      </div>
      <PayoffCurve />
      <figcaption className="border-t border-chalk/10 px-5 py-3 text-xs text-chalk/60">
        What a SOL move does to SOL² and to a 2× SOL position, before funding and fees.
      </figcaption>
    </figure>
  );
}

const HEIGHT = 420;
const M = { top: 28, right: 64, bottom: 40, left: 52 };
const R_MIN = -0.4;
const R_MAX = 0.5;
const STEPS = Math.round((R_MAX - R_MIN) * 100); // one step per 1% of SOL
const MOVES = Array.from({ length: STEPS + 1 }, (_, i) => R_MIN + i / 100);
const LABELLED = [-0.3, -0.2, -0.1, 0.1, 0.2, 0.3, 0.4];
const Y_TICKS = [-0.5, 0, 0.5, 1];
const X_TICKS = [-0.4, -0.2, 0, 0.2, 0.4];
const TABLE = [-0.4, -0.2, -0.1, 0.1, 0.2, 0.4, 0.5];

const pct = (v: number, decimals = 0) => {
  const rounded = Number((v * 100).toFixed(decimals));
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded).toFixed(decimals)}%`;
};

/** SOL² against 2× SOL over SOL moves of −40%…+50%, with a crosshair readout (pointer and arrow keys). */
function PayoffCurve() {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const glow = useId();

  const g = useMemo(() => {
    if (width < 200) return null;
    const x = linear(R_MIN, R_MAX, M.left, width - M.right);
    const y = linear(-0.9, 1.3, HEIGHT - M.bottom, M.top);
    return {
      x,
      y,
      squared: linePath(MOVES.map((r) => [x(r), y(squaredReturn(r))])),
      twice: linePath(MOVES.map((r) => [x(r), y(2 * r)])),
      narrow: width < 520,
    };
  }, [width]);

  const step = (e: PointerEvent<SVGSVGElement>) => {
    if (!g) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const r = R_MIN + ((e.clientX - rect.left - M.left) / (width - M.left - M.right)) * (R_MAX - R_MIN);
    setActive(Math.max(0, Math.min(STEPS, Math.round((r - R_MIN) * 100))));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const current = active ?? 50;
    const by = e.shiftKey ? 10 : 1;
    const next =
      e.key === "ArrowLeft" ? current - by : e.key === "ArrowRight" ? current + by : e.key === "Home" ? 0 : e.key === "End" ? STEPS : null;
    if (next !== null) {
      e.preventDefault();
      setActive(Math.max(0, Math.min(STEPS, next)));
    } else if (e.key === "Escape") setActive(null);
  };

  const r = active !== null ? MOVES[active] : null;

  return (
    <div
      ref={ref}
      className="relative outline-none focus-visible:ring-2 focus-visible:ring-iris-300/60 focus-visible:ring-inset"
      tabIndex={0}
      role="group"
      aria-label="Payoff curve. Use the left and right arrow keys to read values."
      onKeyDown={onKeyDown}
      onFocus={() => setActive((a) => a ?? 50)}
      onBlur={() => setActive(null)}
    >
      {g ? (
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label="SOL² return is (1 + SOL return)² − 1. It bends above a 2× SOL position on both sides: +21% against +20% when SOL rises 10%, −19% against −20% when it falls 10%."
          onPointerMove={step}
          onPointerLeave={() => setActive(null)}
          className="block touch-none select-none"
        >
          <defs>
            <filter id={glow} x="-10%" y="-10%" width="120%" height="120%">
              <feGaussianBlur stdDeviation="7" />
            </filter>
          </defs>

          {Y_TICKS.map((v) => (
            <g key={`y${v}`}>
              <line
                x1={M.left}
                x2={width - M.right}
                y1={g.y(v)}
                y2={g.y(v)}
                stroke={v === 0 ? "var(--viz-axis)" : "var(--viz-grid)"}
                strokeWidth={1}
              />
              <text x={M.left - 10} y={g.y(v)} dy="0.32em" textAnchor="end" className="fill-chalk/60 font-mono text-[11px]">
                {pct(v)}
              </text>
            </g>
          ))}
          <line x1={M.left} x2={width - M.right} y1={HEIGHT - M.bottom} y2={HEIGHT - M.bottom} stroke="var(--viz-axis)" />
          {X_TICKS.map((v) => (
            <g key={`x${v}`}>
              <line x1={g.x(v)} x2={g.x(v)} y1={HEIGHT - M.bottom} y2={HEIGHT - M.bottom + 5} stroke="var(--viz-axis)" />
              <text x={g.x(v)} y={HEIGHT - 14} textAnchor="middle" className="fill-chalk/60 font-mono text-[11px]">
                {v === 0 ? "SOL 0%" : pct(v)}
              </text>
            </g>
          ))}

          {/* drop lines under the labelled points */}
          {LABELLED.map((m) => (
            <line
              key={`d${m}`}
              x1={g.x(m)}
              x2={g.x(m)}
              y1={g.y(squaredReturn(m))}
              y2={HEIGHT - M.bottom}
              stroke="var(--color-chalk)"
              strokeOpacity={0.14}
              strokeDasharray="2 4"
            />
          ))}

          <path d={g.twice} fill="none" stroke="var(--color-chalk)" strokeOpacity={0.4} strokeWidth={1.5} strokeDasharray="5 5" />
          <path d={g.squared} fill="none" stroke="var(--color-iris-500)" strokeOpacity={0.75} strokeWidth={6} filter={`url(#${glow})`} />
          <path
            d={g.squared}
            pathLength={1}
            fill="none"
            stroke="var(--color-iris-300)"
            strokeWidth={2}
            strokeLinecap="round"
            className="draw-in"
          />

          {LABELLED.map((m) => {
            const above = m > 0;
            const show = !g.narrow || Math.abs(Math.round(m * 10)) % 2 === 1; // fewer labels on a phone
            return (
              <g key={`p${m}`} className="fade-in" style={{ animationDelay: `${0.6 + (m + 0.3) * 0.9}s` }}>
                <circle cx={g.x(m)} cy={g.y(squaredReturn(m))} r={3.5} fill="var(--color-chalk)" stroke="var(--color-night)" strokeWidth={2} />
                {show && (
                  <text
                    x={g.x(m) + (above ? -8 : 8)}
                    y={g.y(squaredReturn(m)) + (above ? -10 : 16)}
                    textAnchor={above ? "end" : "start"}
                    className="fill-chalk font-mono text-xs"
                  >
                    {pct(squaredReturn(m))}
                  </text>
                )}
              </g>
            );
          })}

          {/* direct labels at the right end of each line */}
          <text x={width - M.right + 8} y={g.y(squaredReturn(R_MAX))} dy="0.32em" className="fill-iris-300 text-xs font-medium">
            SOL²
          </text>
          <text x={width - M.right + 8} y={g.y(2 * R_MAX)} dy="0.32em" className="fill-chalk/60 text-xs">
            2× SOL
          </text>

          {r !== null && (
            <g pointerEvents="none">
              <line x1={g.x(r)} x2={g.x(r)} y1={M.top} y2={HEIGHT - M.bottom} stroke="var(--color-chalk)" strokeOpacity={0.35} />
              <circle cx={g.x(r)} cy={g.y(2 * r)} r={4} fill="var(--color-night)" stroke="var(--color-chalk)" strokeOpacity={0.7} strokeWidth={1.5} />
              <circle cx={g.x(r)} cy={g.y(squaredReturn(r))} r={4.5} fill="var(--color-iris-300)" stroke="var(--color-night)" strokeWidth={2} />
            </g>
          )}
        </svg>
      ) : (
        <div style={{ height: HEIGHT }} />
      )}

      {g && r !== null && (
        <div
          className="pointer-events-none absolute top-3 z-10 min-w-44 border border-chalk/15 bg-night-3 px-3 py-2.5 text-xs shadow-lg"
          style={g.x(r) > width / 2 ? { right: width - g.x(r) + 14 } : { left: g.x(r) + 14 }}
          aria-live="polite"
        >
          <p className="mb-1.5 font-mono text-chalk/60">SOL {pct(r)}</p>
          <p className="flex justify-between gap-6">
            <span className="text-iris-300">SOL²</span>
            <span className="font-mono tabular-nums">{pct(squaredReturn(r), 1)}</span>
          </p>
          <p className="flex justify-between gap-6">
            <span className="text-chalk/70">2× SOL</span>
            <span className="font-mono tabular-nums">{pct(2 * r, 1)}</span>
          </p>
          <p className="mt-1.5 flex justify-between gap-6 border-t border-chalk/10 pt-1.5">
            <span className="text-chalk/70">Edge, r²</span>
            <span className="font-mono tabular-nums">{pct(r * r, 1)}</span>
          </p>
        </div>
      )}

      <table className="sr-only">
        <caption>SOL² and 2× SOL returns for SOL moves</caption>
        <thead>
          <tr>
            <th scope="col">SOL move</th>
            <th scope="col">SOL²</th>
            <th scope="col">2× SOL</th>
          </tr>
        </thead>
        <tbody>
          {TABLE.map((m) => (
            <tr key={m}>
              <td>{pct(m)}</td>
              <td>{pct(squaredReturn(m), 1)}</td>
              <td>{pct(2 * m, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
