"use client";

import { BN } from "@drift-labs/sdk";
import { DropletIcon, Loader2Icon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Num } from "@/components/num";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { parseUnits } from "@/lib/amount";
import { useDrift } from "@/lib/drift/provider";
import { accountView } from "@/lib/drift/views";

type AmountFormProps = {
  action: "Deposit" | "Withdraw";
  /** false until this wallet's Drift account has loaded */
  ready: boolean;
  /** another action is in flight (one transaction at a time) */
  locked: boolean;
  max: number | null;
  maxLabel: string;
  busy: boolean;
  note?: string;
  onSubmit: (amount: BN) => Promise<boolean>;
};

// Above 2^53 base units BN.toNumber() throws; no real balance is anywhere near that (about 9 billion USDC).
const MAX_AMOUNT = new BN(Number.MAX_SAFE_INTEGER.toString());

function AmountForm({ action, ready, locked, max, maxLabel, busy, note, onSubmit }: AmountFormProps) {
  const id = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const amount = parseUnits(text, 6);
    if (!amount || amount.isZero()) return setError("Enter an amount above 0, e.g. 1000.");
    if (amount.gt(MAX_AMOUNT)) return setError("That amount is too large.");
    if (max !== null && amount.toNumber() / 1e6 > max + 1e-6) {
      return setError(`That's more than ${maxLabel.toLowerCase()} (${max.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC).`);
    }
    setError(null);
    if (await onSubmit(amount)) setText("");
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-3">
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between">
          <Label htmlFor={`${id}-amount`}>Amount</Label>
          <span className="text-xs text-muted-foreground">
            {maxLabel}: <Num value={max} type="stable_value" context="detailed" />
          </span>
        </div>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Input
              id={`${id}-amount`}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              placeholder="1000"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (error) setError(null);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : note ? `${id}-note` : undefined}
              className="h-10 pr-14 font-mono tabular-nums"
            />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
              USDC
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-10"
            disabled={!max}
            onClick={() => setText(max ? (Math.floor(max * 1e6) / 1e6).toString() : "")}
          >
            Max
          </Button>
        </div>
        {error ? (
          <p id={`${id}-error`} className="text-xs text-destructive">
            {error}
          </p>
        ) : note ? (
          <p id={`${id}-note`} className="text-xs text-muted-foreground">
            {note}
          </p>
        ) : null}
      </div>
      <Button type="submit" size="lg" className="h-10 w-full" disabled={busy || locked || !ready} aria-busy={busy || undefined}>
        {busy ? (
          <>
            <Loader2Icon className="animate-spin" aria-hidden="true" />
            {action === "Deposit" ? "Depositing…" : "Withdrawing…"}
          </>
        ) : !ready ? (
          "Loading your account…"
        ) : (
          `${action} USDC`
        )}
      </Button>
    </form>
  );
}

export function AccountPanel() {
  const { wallet, user, hasAccount, balances, pending, faucet, deposit, withdraw, config, status } = useDrift();
  // Actions wait until this wallet's client has loaded its account (it takes a moment on devnet).
  const ready = status === "ready" && hasAccount !== null;
  const account = user ? accountView(user) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Account</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!wallet ? (
          <p className="text-sm text-muted-foreground">Connect a wallet to get test USDC, deposit and trade.</p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div className="space-y-1">
                <dt className="text-muted-foreground">Wallet USDC</dt>
                <dd className="text-sm">
                  {balances.usdc === null ? <Skeleton className="h-4 w-20" /> : <Num value={balances.usdc} type="stable_value" context="detailed" />}
                </dd>
              </div>
              <div className="space-y-1">
                <dt className="text-muted-foreground">Wallet SOL (fees)</dt>
                <dd className="text-sm">
                  {balances.sol === null ? (
                    <Skeleton className="h-4 w-16" />
                  ) : (
                    <Num value={balances.sol} type="token_amount" context="detailed" tokenPriceUsd={60} />
                  )}
                </dd>
              </div>
              {hasAccount === null ? (
                <div className="col-span-2">
                  <Skeleton className="h-9 w-full" />
                </div>
              ) : account ? (
                <>
                  <div className="space-y-1">
                    <dt className="text-muted-foreground">Collateral</dt>
                    <dd className="text-sm">
                      <Num value={account.totalCollateral} type="stable_value" context="detailed" />
                    </dd>
                  </div>
                  <div className="space-y-1">
                    <dt className="text-muted-foreground">Free collateral</dt>
                    <dd className="text-sm">
                      <Num value={account.freeCollateral} type="stable_value" context="detailed" />
                    </dd>
                  </div>
                </>
              ) : null}
            </dl>

            {config.cluster === "devnet" && balances.sol !== null && balances.sol < 0.05 && (
              <p className="text-xs text-muted-foreground">
                You need a little devnet SOL for fees and the account deposit (about 0.04 SOL):{" "}
                <a href="https://faucet.solana.com" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
                  faucet.solana.com
                </a>
              </p>
            )}

            <Button variant="secondary" className="h-10 w-full" onClick={() => void faucet()} disabled={pending !== null || !ready} aria-busy={pending === "faucet" || undefined}>
              {pending === "faucet" ? (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              ) : (
                <DropletIcon aria-hidden="true" />
              )}
              Get {config.faucetUsdc.toLocaleString("en-US")} test USDC
            </Button>

            <Tabs defaultValue="deposit">
              <TabsList className="w-full">
                <TabsTrigger value="deposit">Deposit</TabsTrigger>
                <TabsTrigger value="withdraw" disabled={!account}>
                  Withdraw
                </TabsTrigger>
              </TabsList>
              <TabsContent value="deposit" className="pt-3">
                <AmountForm
                  action="Deposit"
                  max={balances.usdc}
                  maxLabel="Wallet balance"
                  ready={ready}
                  locked={pending !== null}
                  busy={pending === "deposit"}
                  note={
                    hasAccount === false
                      ? "Your first deposit also creates your Drift account (about 0.035 SOL rent)."
                      : undefined
                  }
                  onSubmit={deposit}
                />
              </TabsContent>
              <TabsContent value="withdraw" className="pt-3">
                <AmountForm
                  action="Withdraw"
                  max={account ? account.maxWithdraw : null}
                  maxLabel="Withdrawable"
                  ready={ready}
                  locked={pending !== null}
                  busy={pending === "withdraw"}
                  note={
                    account && account.unsettledPnl !== 0
                      ? "Open positions keep margin locked; closing a position settles its PnL into collateral."
                      : undefined
                  }
                  onSubmit={withdraw}
                />
              </TabsContent>
            </Tabs>
          </>
        )}
      </CardContent>
    </Card>
  );
}
