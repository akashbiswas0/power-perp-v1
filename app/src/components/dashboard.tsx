"use client";

import Link from "next/link";
import { AlertCircleIcon } from "lucide-react";
import { AccountPanel } from "@/components/account-panel";
import { AccountTables } from "@/components/account-tables";
import { Header } from "@/components/header";
import { MarketPanel } from "@/components/market-panel";
import { PanelBoundary } from "@/components/panel-boundary";
import { PriceChart } from "@/components/price-chart";
import { Providers } from "@/components/providers";
import { TradeBox } from "@/components/trade-box";
import { Button } from "@/components/ui/button";
import { useDrift } from "@/lib/drift/provider";
import { TradeFormProvider } from "@/lib/trade-form";
import type { AppConfig } from "@/lib/types";

function ConnectionBanner() {
  const { status, error, retry, config } = useDrift();
  if (status !== "error") return null;
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1">
        <p className="flex items-center gap-2 text-sm font-medium">
          <AlertCircleIcon className="size-4 text-destructive" aria-hidden="true" />
          Can&apos;t load the SOL² market from {config.rpcUrl}
        </p>
        <p className="text-xs text-muted-foreground">
          {error}{" "}
          {config.cluster === "localnet" && "Is the local validator running (scripts/start-localnet.sh)?"}
        </p>
      </div>
      <Button variant="secondary" className="h-10" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

export function Dashboard({ config }: { config: AppConfig }) {
  return (
    <Providers config={config}>
      <div className="flex min-h-dvh flex-col">
        <Header />
        <main className="mx-auto w-full max-w-7xl flex-1 space-y-4 px-4 py-4 md:px-6">
          <ConnectionBanner />
          <PanelBoundary name="market">
            <MarketPanel />
          </PanelBoundary>
          {/* DOM order = small-screen order (trade, account, chart, positions), so tab
              order matches what's on screen; on large screens the trade column moves right. */}
          <TradeFormProvider>
            <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
              <div className="flex flex-col gap-4 lg:col-start-2 lg:row-start-1">
                <PanelBoundary name="trade">
                  <TradeBox />
                </PanelBoundary>
                <PanelBoundary name="account">
                  <AccountPanel />
                </PanelBoundary>
              </div>
              <div className="flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-start-1">
                <PanelBoundary name="chart">
                  <PriceChart />
                </PanelBoundary>
                <PanelBoundary name="positions">
                  <AccountTables />
                </PanelBoundary>
              </div>
            </div>
          </TradeFormProvider>
        </main>
        <footer className="mx-auto flex w-full max-w-7xl flex-wrap gap-x-4 gap-y-1 px-4 pb-6 text-xs text-muted-foreground md:px-6">
          <span>Test market on {config.cluster}. Mock USDC, no real funds.</span>
          <Link href="/docs" className="rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            How it works
          </Link>
        </footer>
      </div>
    </Providers>
  );
}
