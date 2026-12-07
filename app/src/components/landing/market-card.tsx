"use client";

import { Num } from "@/components/num";
import { BrandMark } from "@/components/landing/brand";
import { asOfTime, useLandingMarket } from "@/components/landing/use-landing-market";

/** A tilted ticket for the one market, with the live index. Decorative tilt only; the numbers are real. */
export function MarketCard() {
  const m = useLandingMarket();
  return (
    <div className="w-72 -rotate-6 bg-paper shadow-lg ring-1 ring-ink/10 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:hover:-rotate-3">
      <div className="grain bg-iris-gradient corner-cut relative h-36">
        <BrandMark className="absolute top-4 right-4 size-7 text-paper" />
      </div>
      <div className="space-y-3 p-5">
        <p className="font-mono text-xs text-ink-soft">001</p>
        <p className="text-2xl font-medium tracking-tight text-ink">SOL²-PERP</p>
        <div className="flex items-baseline justify-between gap-3 text-sm">
          {m.status === "ready" ? (
            <>
              <Num value={m.index} type="token_price" context="detailed" className="text-ink" />
              {m.change !== null && (
                <Num
                  value={m.change * 100}
                  type="percent"
                  context="detailed"
                  sign="always"
                  className={m.change >= 0 ? "text-emerald-700" : "text-red-700"}
                />
              )}
            </>
          ) : m.status === "error" ? (
            <span className="text-ink-soft">Price unavailable</span>
          ) : (
            <span className="h-4 w-24 animate-pulse bg-mist motion-reduce:animate-none" aria-label="Loading the live price" />
          )}
        </div>
        {m.status === "ready" && m.stale ? (
          <p className="text-xs text-ink-soft">Price as of {asOfTime(m.asOf)} · updating…</p>
        ) : (
          <p className="flex items-center gap-2 text-xs text-ink-soft">
            <span aria-hidden="true" className="live-square size-2 bg-mint" />
            Live on devnet
          </p>
        )}
      </div>
    </div>
  );
}
