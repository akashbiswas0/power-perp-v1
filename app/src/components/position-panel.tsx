"use client";

import { Loader2Icon } from "lucide-react";
import type { ReactNode } from "react";
import { Num } from "@/components/num";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useDrift } from "@/lib/drift/provider";
import { marketView, positionView } from "@/lib/drift/views";
import { cn } from "@/lib/utils";

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

const tone = (v: number) => (v > 0 ? "text-emerald-400" : v < 0 ? "text-red-400" : undefined);

export function PositionPanel() {
  const { client, user, config, wallet, hasAccount, pending, close, nowSec } = useDrift();
  const view = client ? marketView(client, config.marketIndex, nowSec) : null;
  const pos = user && view ? positionView(user, config.marketIndex, view.index) : null;
  const busy = pending === "close";

  let body: ReactNode;
  if (!wallet) {
    body = <p className="text-sm text-muted-foreground">Connect a wallet to see your SOL² position.</p>;
  } else if (!pos || !view) {
    body = (
      <div className="space-y-1">
        <p className="text-sm font-medium">No open position</p>
        <p className="text-xs text-muted-foreground">
          {hasAccount === false
            ? "Deposit USDC, then go long or short in the trade panel."
            : "Open a long or a short in the trade panel. It shows here with live PnL and funding."}
        </p>
      </div>
    );
  } else {
    body = (
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Field
            label="Size"
            hint={
              <>
                <Num value={pos.notional} type="fiat_value" context="detailed" /> at index
              </>
            }
          >
            <span className={cn("mr-1.5 rounded px-1.5 py-0.5 text-xs font-semibold uppercase", pos.side === "long" ? "bg-emerald-400/15 text-emerald-300" : "bg-red-400/15 text-red-300")}>
              {pos.side}
            </span>
            <Num value={Math.abs(pos.base)} type="token_amount" context="detailed" tokenPriceUsd={view.index} />
          </Field>
          <Field label="Entry price">
            <Num value={pos.entry} type="token_price" context="detailed" />
          </Field>
          <Field label="Mark price" hint={<>Index <Num value={view.index} type="token_price" context="detailed" /></>}>
            <Num value={view.mark} type="token_price" context="detailed" />
          </Field>
          <Field
            label="Unrealized PnL"
            hint={
              <>
                <Num value={pos.pnlPct} type="percent" sign="always" /> at index, before funding
              </>
            }
          >
            <Num value={pos.pnl} type="fiat_value" context="detailed" sign="always" className={tone(pos.pnl)} />
          </Field>
          <Field label="Funding, net" hint={pos.funding > 0 ? "received (account total)" : pos.funding < 0 ? "paid (account total)" : "none yet"}>
            <Num value={pos.funding} type="fiat_value" context="detailed" sign="always" className={tone(pos.funding)} />
          </Field>
          <Field
            label="Convexity carry, per day"
            hint={
              view.carry.ready ? (
                <>
                  at SOL vol <Num value={view.carry.volatilityPct} type="percent" decimals={1} />:{" "}
                  {pos.side === "long" ? "longs pay" : "shorts receive, while the sides balance"}{" "}
                  <Num value={view.carry.dailyPct} type="percent" decimals={3} /> a day
                </>
              ) : (
                "starts once SOL's volatility is measured"
              )
            }
          >
            {view.carry.ready ? (
              <Num
                value={(pos.side === "long" ? -1 : 1) * pos.notional * (view.carry.dailyPct / 100)}
                type="fiat_value"
                context="detailed"
                sign="always"
                className={tone(pos.side === "long" ? -1 : 1)}
              />
            ) : (
              <Num value={null} type="fiat_value" context="detailed" />
            )}
          </Field>
          <Field
            label="Liquidation price"
            hint={
              pos.liqPrice ? (
                <>
                  SOL at <Num value={Math.sqrt(pos.liqPrice)} type="token_price" context="detailed" />
                </>
              ) : (
                "no liquidation price at this size"
              )
            }
          >
            <Num value={pos.liqPrice} type="token_price" context="detailed" />
          </Field>
        </dl>
        <Button variant="outline" className="h-10 w-full sm:w-auto" onClick={() => void close()} disabled={pending !== null} aria-busy={busy || undefined}>
          {busy ? (
            <>
              <Loader2Icon className="animate-spin" aria-hidden="true" />
              Closing…
            </>
          ) : (
            "Close position"
          )}
        </Button>
        <p className="text-xs text-muted-foreground">
          Closes at market against the AMM and settles the realized PnL into your USDC collateral in the same transaction.
        </p>
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Position</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}
