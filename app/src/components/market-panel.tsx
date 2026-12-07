"use client";

import { CircleCheckIcon, FlaskConicalIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Num } from "@/components/num";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDrift } from "@/lib/drift/provider";
import { marketView } from "@/lib/drift/views";

/** Max oracle age for immediate AMM fills, set by scripts/devnet-setup.ts. */
// Keepers post a fresh on-chain price about once a minute (~150 slots), and every order carries its
// own fresh price, so a minute-old on-chain index is normal. Warn only after two missed posts.
const ORACLE_FRESH_SLOTS = 300;

function Stat({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-base font-medium">{value}</dd>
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
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6" aria-busy="true" aria-label="Loading market data">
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
      <span className="flex items-center gap-1">
        <FlaskConicalIcon className="size-3.5" aria-hidden="true" />
        Static test price
      </span>
    ) : age <= ORACLE_FRESH_SLOTS ? (
      <span className="flex items-center gap-1">
        <CircleCheckIcon className="size-3.5 text-emerald-400" aria-hidden="true" />
        Fresh · {Math.max(0, age)} slots old
      </span>
    ) : (
      <span className="flex items-center gap-1">
        <TriangleAlertIcon className="size-3.5 text-amber-400" aria-hidden="true" />
        Stale · {age} slots old
      </span>
    );
  const payer = (rate: number) => (rate > 0 ? "longs pay" : rate < 0 ? "shorts pay" : "no payment");

  return (
    <Card className="px-4">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
        <Stat
          label="SOL / USD (Pyth)"
          value={<Num value={view.sol} type="token_price" context="detailed" />}
          detail={oracle}
        />
        <Stat
          label="SOL² index"
          value={<Num value={view.index} type="token_price" context="detailed" />}
          detail="= (SOL / USD)²"
        />
        <Stat
          label="Mark"
          value={<Num value={view.mark} type="token_price" context="detailed" />}
          detail={
            <>
              <Num value={view.premiumPct} type="percent" decimals={3} sign="always" /> vs index
            </>
          }
        />
        <Stat
          label="Funding, last hour"
          value={<Num value={view.fundingLastPctHour} type="percent" decimals={4} sign="always" />}
          detail={payer(view.fundingLastPctHour)}
        />
        <Stat
          label="Next funding"
          value={<span className="font-mono tabular-nums">{countdown(view.nextFundingSec)}</span>}
          detail={
            <>
              est. <Num value={view.fundingNextPctHour} type="percent" decimals={4} sign="always" />,{" "}
              {payer(view.fundingNextPctHour)}
            </>
          }
        />
        <Stat
          label="Convexity carry"
          value={
            view.carry.ready ? (
              <>
                <Num value={view.carry.annualPct} type="percent" decimals={1} /> a year
              </>
            ) : (
              "Measuring"
            )
          }
          detail={
            view.carry.ready ? (
              <>
                SOL vol <Num value={view.carry.volatilityPct} type="percent" decimals={1} /> measured on-chain; longs pay{" "}
                <Num value={view.carry.dailyPct} type="percent" decimals={3} /> a day
              </>
            ) : (
              "SOL's volatility, from the oracle at each funding update"
            )
          }
        />
        <Stat
          label="Open interest (long / short)"
          value={
            <span className="font-mono tabular-nums">
              <Num value={view.oiLong} type="token_amount" context="detailed" tokenPriceUsd={view.index} />
              {" / "}
              <Num value={view.oiShort} type="token_amount" context="detailed" tokenPriceUsd={view.index} />
            </span>
          }
          detail={
            <>
              contracts, <Num value={view.oiLong * view.index} type="fiat_value" /> /{" "}
              <Num value={view.oiShort * view.index} type="fiat_value" />
            </>
          }
        />
      </dl>
    </Card>
  );
}
