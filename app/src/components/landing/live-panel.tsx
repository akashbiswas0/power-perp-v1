"use client";

import { Num } from "@/components/num";
import { asOfTime, retryLandingMarket, useLandingMarket } from "@/components/landing/use-landing-market";
import type { HistoryPoint } from "@/lib/types";

const STATS = [
  ["Index", "(SOL / USD)²"],
  ["Funding", "Every hour"],
  ["Leverage", "Up to 5×"],
  ["Collateral", "USDC"],
  ["Oracle", "Pyth"],
] as const;

/** The parabola y = x² with SOL on x and SOL² on y; the mint square marks today's SOL price. */
function Parabola({ sol }: { sol: number | null }) {
  const W = 600;
  const H = 380;
  const MAX = 120; // SOL price range drawn, USD
  const px = (s: number) => (s / MAX) * W;
  const py = (s: number) => H - 8 - (s / MAX) ** 2 * (H - 24);
  const curve = Array.from({ length: 61 }, (_, i) => {
    const s = (i / 60) * MAX;
    return `${i ? "L" : "M"}${px(s).toFixed(1)},${py(s).toFixed(1)}`;
  }).join("");
  const on = sol !== null && sol > 0 && sol < MAX;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full" aria-hidden="true" preserveAspectRatio="xMaxYMax meet">
      <path d={`M0,${H - 8}H${W}`} stroke="white" strokeOpacity="0.28" strokeDasharray="3 5" />
      <path d={curve} fill="none" stroke="white" strokeOpacity="0.55" strokeWidth="1.5" />
      {on && (
        <g>
          <path
            d={`M${px(sol)},${H - 8}V${py(sol)}H0`}
            fill="none"
            stroke="white"
            strokeOpacity="0.45"
            strokeDasharray="3 5"
          />
          <rect x={px(sol) - 6} y={py(sol) - 6} width="12" height="12" fill="var(--color-mint)" />
        </g>
      )}
    </svg>
  );
}

function Sparkline({ points }: { points: HistoryPoint[] }) {
  const W = 240;
  const H = 56;
  if (points.length < 2) return null;
  const lo = Math.min(...points.map((p) => p.index));
  const hi = Math.max(...points.map((p) => p.index));
  const span = hi - lo || 1;
  const d = points
    .map((p, i) => {
      const x = (i / (points.length - 1)) * W;
      const y = H - 4 - ((p.index - lo) / span) * (H - 8);
      return `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join("");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-14 w-60" aria-hidden="true">
      <path d={d} fill="none" stroke="white" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function LivePanel() {
  const m = useLandingMarket();
  return (
    <section
      aria-labelledby="live-index-label"
      className="grain bg-iris-gradient corner-cut relative overflow-hidden text-paper"
    >
      <div className="pointer-events-none absolute inset-y-0 right-0 hidden w-3/5 pt-10 pr-6 md:block">
        <Parabola sol={m.status === "ready" ? m.sol : null} />
      </div>

      <div className="relative px-6 pt-10 pb-8 md:px-10 md:pt-14 md:pb-12">
        <p id="live-index-label" className="text-sm text-paper/85">
          <span aria-hidden="true">/ </span>SOL² index ·{" "}
          {m.status === "ready" && m.stale ? `as of ${asOfTime(m.asOf)} on devnet, updating…` : "live on devnet"}
        </p>

        <div className="mt-3 min-h-36" aria-live="polite">
          {m.status === "loading" && (
            <div className="space-y-3" aria-label="Loading the live price">
              <div className="h-16 w-72 max-w-full animate-pulse bg-white/15 motion-reduce:animate-none" />
              <div className="h-4 w-52 animate-pulse bg-white/15 motion-reduce:animate-none" />
            </div>
          )}
          {m.status === "error" && (
            <div className="max-w-sm">
              <p className="text-2xl font-light">The live price isn&apos;t available right now.</p>
              <button
                type="button"
                onClick={retryLandingMarket}
                className="mt-4 inline-flex h-10 items-center border border-white/60 px-4 text-sm transition-colors duration-100 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper focus-visible:ring-offset-2 focus-visible:ring-offset-iris-700"
              >
                Try again
              </button>
            </div>
          )}
          {m.status === "ready" && (
            <>
              <Num value={m.index} type="token_price" context="detailed" className="font-sans text-5xl font-light tracking-tight md:text-7xl" />
              <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-paper/85">
                <span>
                  = (<Num value={m.sol} type="token_price" context="detailed" />)²
                </span>
                {m.change !== null && (
                  <span>
                    <Num value={m.change * 100} type="percent" context="detailed" sign="always" /> over the last{" "}
                    {m.windowHours >= 23 ? "24 h" : `${Math.max(1, Math.round(m.windowHours))} h`}
                  </span>
                )}
              </p>
              <div className="mt-6">
                <Sparkline points={m.points} />
              </div>
            </>
          )}
        </div>
      </div>

      <dl className="relative grid grid-cols-2 bg-ink/55 sm:grid-cols-3 lg:grid-cols-5">
        {STATS.map(([term, value]) => (
          <div key={term} className="border-t border-white/15 px-6 py-4 lg:border-l lg:px-8 lg:first:border-l-0">
            <dt className="text-xs text-paper/75">{term}</dt>
            <dd className="mt-1 text-sm font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
