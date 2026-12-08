"use client";

import { CircleCheckIcon, FlaskConicalIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Num } from "@/components/num";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useDrift } from "@/lib/drift/provider";
import { marketView } from "@/lib/drift/views";

/** Max oracle age for immediate AMM fills, set by scripts/devnet-setup.ts. */
// Keepers post a fresh on-chain price about once a minute (~150 slots), and every order carries its
// own fresh price, so a minute-old on-chain index is normal. Warn only after two missed posts.
const ORACLE_FRESH_SLOTS = 300;

/** A label with its explanation on hover and focus (dotted underline), as in the account panel's headers. */
function Hint({ children, tip }: { children: ReactNode; tip: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger className="cursor-help rounded-sm underline decoration-muted-foreground/60 decoration-dotted underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {children}
      </TooltipTrigger>
      <TooltipContent className="max-w-64 text-left leading-snug">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** One stat: a short label, the value, and at most one quiet line of detail. */
function Stat({
  label,
  tip,
  value,
  detail,
  lead = false,
}: {
  label: string;
  tip?: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  lead?: boolean;
}) {
  return (
    <div className={cn("min-w-0 space-y-1 xl:border-l xl:border-border xl:pl-6 xl:first:border-l-0 xl:first:pl-0", lead && "col-span-2 sm:col-span-1")}>
      <dt className="text-xs text-muted-foreground">{tip ? <Hint tip={tip}>{label}</Hint> : label}</dt>
      <dd className={cn("font-medium whitespace-nowrap", lead ? "text-xl tracking-tight" : "text-base")}>{value}</dd>
      {detail && <dd className="text-xs text-muted-foreground">{detail}</dd>}
    </div>
  );
}

const countdown = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

export function MarketPanel() {
  const { client, config, slot, nowSec } = useDrift();
  const view = client ? marketView(client, config.marketIndex, nowSec) : null;

  if (!view) {
    return (
      <Card className="px-4">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-6" aria-busy="true" aria-label="Loading market data">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-5 w-24" />
            </div>
          ))}
        </div>
      </Card>
    );
  }

  const age = slot !== null ? slot - view.oracleSlot : null;
  // An oracle ahead of the polled slot is the static-price validator on localnet. On devnet it's a
  // price posted after the last poll: fresh.
  const oracle =
    age === null ? null : age < 0 && config.cluster === "localnet" ? (
      <span className="inline-flex items-center gap-1">
        <FlaskConicalIcon className="size-3.5" aria-hidden="true" />
        Static test price
      </span>
    ) : age <= ORACLE_FRESH_SLOTS ? (
      <span className="inline-flex items-center gap-1">
        <CircleCheckIcon className="size-3.5 text-emerald-400" aria-hidden="true" />
        Fresh · {Math.max(0, age)} slots
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 text-amber-400">
        <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
        Stale · {age} slots
      </span>
    );
  const payer = (rate: number) => (rate > 0 ? "longs pay" : rate < 0 ? "shorts pay" : "no payment");

  return (
    <Card className="px-4 md:px-5">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 xl:grid-cols-[1.25fr_repeat(5,1fr)]">
        <Stat
          lead
          label="SOL² index"
          tip="The SOL/USD price from Pyth, squared on-chain. The slot count is how long ago the price was last posted on-chain."
          value={<Num value={view.index} type="token_price" context="detailed" />}
          detail={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>
                = (<Num value={view.sol} type="token_price" context="detailed" />)²
              </span>
              {oracle}
            </span>
          }
        />
        <Stat
          label="Mark"
          tip="The AMM's price for SOL², which fills your orders."
          value={<Num value={view.mark} type="token_price" context="detailed" />}
          detail={
            <>
              <Num value={view.premiumPct} type="percent" decimals={3} sign="always" /> vs index
            </>
          }
        />
        <Stat
          label="Funding, 1 h"
          tip="The funding rate paid at the last hourly update. Positive: longs pay shorts."
          value={<Num value={view.fundingLastPctHour} type="percent" decimals={4} sign="always" />}
          detail={payer(view.fundingLastPctHour)}
        />
        <Stat
          label="Next funding"
          tip="Time to the next hourly funding payment, and its estimated rate."
          value={<span className="font-mono tabular-nums">{countdown(view.nextFundingSec)}</span>}
          detail={
            <>
              est. <Num value={view.fundingNextPctHour} type="percent" decimals={4} sign="always" /> ·{" "}
              {payer(view.fundingNextPctHour)}
            </>
          }
        />
        <Stat
          label="Carry"
          tip="The convexity carry inside funding: SOL's variance, measured on-chain from the oracle. Longs pay it to shorts."
          value={
            view.carry.ready ? (
              <>
                <Num value={view.carry.annualPct} type="percent" decimals={1} />
                <span className="text-sm font-normal text-muted-foreground"> / yr</span>
              </>
            ) : (
              "Measuring"
            )
          }
          detail={
            view.carry.ready ? (
              <>
                vol <Num value={view.carry.volatilityPct} type="percent" decimals={1} /> ·{" "}
                <Num value={view.carry.dailyPct} type="percent" decimals={3} />/day
              </>
            ) : (
              "SOL's volatility, sampled hourly"
            )
          }
        />
        <Stat
          label="Open interest"
          tip="Contracts held long and short, and what they're worth at the index."
          value={
            <span className="font-mono tabular-nums">
              <Num value={view.oiLong} type="token_amount" context="detailed" tokenPriceUsd={view.index} />
              <span className="text-muted-foreground"> / </span>
              <Num value={view.oiShort} type="token_amount" context="detailed" tokenPriceUsd={view.index} />
            </span>
          }
          detail={
            <>
              long / short · <Num value={view.oiLong * view.index} type="fiat_value" /> /{" "}
              <Num value={view.oiShort * view.index} type="fiat_value" />
            </>
          }
        />
      </dl>
    </Card>
  );
}
