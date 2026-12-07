"use client";

import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { Loader2Icon } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { Num } from "@/components/num";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider, sliderOffset } from "@/components/ui/slider";
import { parseUsd } from "@/lib/amount";
import { useDrift } from "@/lib/drift/provider";
import { marketView, previewTrade } from "@/lib/drift/views";
import { formatNumber } from "@/lib/format";
import { useTradeForm } from "@/lib/trade-form";
import { cn } from "@/lib/utils";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

export function TradeBox() {
  const { client, user, config, wallet, hasAccount, pending, trade, nowSec, status } = useDrift();
  const loading = Boolean(wallet) && (status !== "ready" || hasAccount === null);
  const { setVisible } = useWalletModal();
  // The trader picks how much collateral to put behind the trade and a leverage; the position is
  // amount × leverage. Moving the slider never rewrites the amount. (Shared: the payoff explainer
  // shows the order being entered.)
  const { side, setSide, amountText, setAmountText, leverage, setLeverage } = useTradeForm();

  const maxLeverage = 1e4 / config.marginRatioInitial;
  // 1x, 2x, … up to the max (and the max itself if it isn't a whole number)
  const leverageMarks = Array.from({ length: Math.floor(maxLeverage) }, (_, i) => i + 1);
  if (maxLeverage % 1 !== 0) leverageMarks.push(maxLeverage);
  const view = client ? marketView(client, config.marketIndex, nowSec) : null;
  const freeCollateral = user ? user.getFreeCollateral().toNumber() / 1e6 : 0;
  const amount = parseUsd(amountText);
  const sizeUsd = amount * leverage;
  const preview =
    client && view && amountText !== ""
      ? previewTrade(client, user, config.marketIndex, view, side, sizeUsd, config.marginRatioInitial, nowSec)
      : null;
  const invalidInput = amountText !== "" && !(amount >= 0);
  const overFree = Boolean(user) && amount > freeCollateral + 0.005;
  const busy = pending === "trade";
  const canSubmit = Boolean(preview && !preview.error && preview.contracts > 0 && !busy && !overFree);
  const notional = preview ? preview.contracts * (preview.entry ?? view?.index ?? 0) : 0;
  const sideLabel = side === "long" ? "Long" : "Short";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!wallet) return setVisible(true);
    if (!canSubmit || !preview) return;
    const label = `${sideLabel} ${formatNumber(notional, { type: "fiat_value", context: "detailed" }).display} of SOL²`;
    if (await trade(side, preview.base, label)) setAmountText("");
  }

  let blocker: string | null = null;
  if (!wallet) blocker = null;
  else if (hasAccount === false) blocker = "Deposit USDC below to open your account first.";
  else if (invalidInput) blocker = "Enter the amount as a number, e.g. 100.";
  else if (overFree)
    blocker = `That's more than your free collateral (${formatNumber(freeCollateral, { type: "stable_value", context: "detailed" }).display}). Deposit more or lower the amount.`;
  else if (preview?.error) blocker = preview.error;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Trade SOL²</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={onSubmit} noValidate>
          <div role="group" aria-label="Side" className="grid grid-cols-2 gap-2">
            {(["long", "short"] as const).map((s) => (
              <Button
                key={s}
                type="button"
                variant={side === s ? "default" : "outline"}
                aria-pressed={side === s}
                onClick={() => setSide(s)}
                className={cn(
                  "h-10",
                  side === s &&
                    (s === "long"
                      ? "bg-emerald-500 text-emerald-950 hover:bg-emerald-400"
                      : "bg-red-500 text-red-950 hover:bg-red-400"),
                )}
              >
                {s === "long" ? "Long" : "Short"}
              </Button>
            ))}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="trade-amount">Amount (USDC)</Label>
            <div className="relative">
              <Input
                id="trade-amount"
                name="amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder="100"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                aria-invalid={invalidInput || overFree || Boolean(preview?.error) || undefined}
                aria-describedby="trade-amount-help"
                className="h-10 pr-14 font-mono tabular-nums"
              />
              <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
                USDC
              </span>
            </div>
            <p id="trade-amount-help" className="text-xs text-muted-foreground">
              Collateral behind this trade
              {user && (
                <>
                  {" · free "}
                  <Num value={freeCollateral} type="stable_value" context="detailed" />
                </>
              )}
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <Label id="trade-leverage-label">Leverage</Label>
              <span className="font-mono text-sm tabular-nums">{formatNumber(leverage, { type: "ratio" }).display}</span>
            </div>
            <Slider
              min={1}
              max={maxLeverage}
              step={0.1}
              value={[leverage]}
              thumbLabel="Leverage"
              valueText={(v) => `${v.toFixed(1)}x leverage`}
              onValueChange={(v) => setLeverage(Math.round((Array.isArray(v) ? v[0] : v) * 10) / 10)}
              marks={leverageMarks}
              className="py-2"
            />
            {/* the scale under the track: each mark sits under its dot; the ends align to the edges */}
            <div className="relative -mt-1 h-4" role="group" aria-label="Leverage presets">
              {leverageMarks.map((mark, i) => {
                const last = i === leverageMarks.length - 1;
                return (
                  <button
                    key={mark}
                    type="button"
                    onClick={() => setLeverage(mark)}
                    aria-label={`${mark}x leverage`}
                    aria-pressed={leverage === mark}
                    className={cn(
                      "absolute top-0 rounded-sm font-mono text-xs tabular-nums outline-none before:absolute before:-inset-x-1.5 before:-inset-y-2.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                      leverage >= mark ? "text-foreground" : "text-muted-foreground",
                      i > 0 && !last && "-translate-x-1/2",
                    )}
                    style={i === 0 ? { left: 0 } : last ? { right: 0 } : { left: sliderOffset(mark, 1, maxLeverage) }}
                  >
                    {formatNumber(mark, { type: "ratio" }).display}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              Position size = amount × leverage. Max {maxLeverage}x (20% initial margin).
            </p>
          </div>

          <div className="flex items-baseline justify-between gap-4 text-sm" aria-live="polite">
            <span className="text-muted-foreground">Position size</span>
            <span className="text-right font-mono tabular-nums">
              {amountText !== "" && !invalidInput ? (
                <>
                  <Num value={sizeUsd} type="fiat_value" context="detailed" />
                  {preview && preview.contracts > 0 && (
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      (<Num value={preview.contracts} type="token_amount" context="detailed" tokenPriceUsd={view?.index} /> contracts)
                    </span>
                  )}
                </>
              ) : (
                <Num value={null} type="fiat_value" context="detailed" />
              )}
            </span>
          </div>

          <dl className="space-y-1.5 rounded-lg border border-border p-3 text-xs" aria-label="Order estimate">
            <Row label="Est. entry price">
              <Num value={preview?.entry} type="token_price" context="detailed" />
              {preview?.vsIndexPct != null && (
                <span className="text-muted-foreground">
                  {" "}
                  (<Num value={preview.vsIndexPct} type="percent" decimals={3} sign="always" /> vs index)
                </span>
              )}
            </Row>
            <Row label={`Taker fee (${view ? (view.takerFee * 100).toFixed(2) : "--"}%)`}>
              <Num value={preview?.entry ? preview.fee : null} type="fiat_value" context="detailed" />
            </Row>
            <Row label="Initial margin">
              <Num value={preview?.entry ? preview.margin : null} type="fiat_value" context="detailed" />
            </Row>
            <Row label="Liquidation price (account)">
              <Num value={preview?.liqPrice} type="token_price" context="detailed" />
              {preview?.liqPrice ? (
                <span className="text-muted-foreground">
                  {" "}
                  (SOL <Num value={Math.sqrt(preview.liqPrice)} type="token_price" context="detailed" />)
                </span>
              ) : null}
            </Row>
            <Row label="Account leverage after">
              <Num value={preview?.leverageAfter} type="ratio" />
            </Row>
          </dl>

          {blocker && (
            <p id="trade-blocker" className="text-xs text-destructive" role="status">
              {blocker}
            </p>
          )}

          <Button
            type="submit"
            size="lg"
            className="h-10 w-full"
            disabled={Boolean(wallet) && (!canSubmit || loading || pending !== null)}
            aria-busy={busy || undefined}
            aria-describedby={blocker ? "trade-blocker" : undefined}
          >
            {busy ? (
              <>
                <Loader2Icon className="animate-spin" aria-hidden="true" />
                Placing order…
              </>
            ) : loading ? (
              "Loading your account…"
            ) : !wallet ? (
              "Connect wallet"
            ) : preview && preview.contracts > 0 ? (
              `${sideLabel} ${formatNumber(notional, { type: "fiat_value", context: "detailed" }).display}`
            ) : (
              `Enter an amount to ${side === "long" ? "go long" : "go short"}`
            )}
          </Button>
          <p className="text-xs text-muted-foreground">
            Margin is shared across your account: a losing position can draw on all your collateral, not just
            this amount. Market order against the AMM.
            {config.pricePosting
              ? " Each order carries a fresh Pyth price; if a newer one lands first, the server fills it a few seconds later."
              : ""}
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
