"use client";

import "@solana/wallet-adapter-react-ui/styles.css";

import type { WalletName } from "@solana/wallet-adapter-base";
import { PhantomWalletAdapter, PhantomWalletName } from "@solana/wallet-adapter-phantom";
import { ConnectionProvider, useWallet, WalletContext, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { useEffect, useMemo, type ReactNode } from "react";
import { DevWalletAdapter, DevWalletName } from "@/lib/dev-wallet";
import { DriftProvider } from "@/lib/drift/provider";
import { browserEndpoints } from "@/lib/rpc";
import type { AppConfig } from "@/lib/types";

export function Providers({ config, children }: { config: AppConfig; children: ReactNode }) {
  // Phantom only (shown with an install link when it's missing), plus the test-only dev wallet when
  // the server enables it. Signing happens in the wallet; transactions are sent through this app's
  // RPC, so the wallet's own network setting doesn't matter.
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), ...(config.devWallet ? [new DevWalletAdapter()] : [])],
    [config.devWallet],
  );
  const { http, ws } = useMemo(() => browserEndpoints(config), [config]);

  return (
    <ConnectionProvider endpoint={http} config={{ commitment: "confirmed", wsEndpoint: ws }}>
      <WalletProvider wallets={wallets} autoConnect>
        <OnlyWallets names={config.devWallet ? [PhantomWalletName, DevWalletName] : [PhantomWalletName]}>
          <WalletModalProvider>
            <DriftProvider config={config}>{children}</DriftProvider>
          </WalletModalProvider>
        </OnlyWallets>
      </WalletProvider>
    </ConnectionProvider>
  );
}

/**
 * The wallet provider also lists every other Wallet Standard wallet the browser has installed (Solflare,
 * Backpack…), with no option to turn that off. This narrows the wallet context, which the connect popup and
 * the app read, to the allowed wallets, and drops a remembered connection to any other wallet.
 */
function OnlyWallets({ names, children }: { names: WalletName[]; children: ReactNode }) {
  const ctx = useWallet();
  const key = names.join("|");
  const { wallet, disconnect, select } = ctx;
  const allowed = wallet === null || key.split("|").includes(wallet.adapter.name);

  useEffect(() => {
    if (allowed) return;
    disconnect().catch(() => {});
    select(null);
  }, [allowed, disconnect, select]);

  const value = useMemo(
    () => ({ ...ctx, wallets: ctx.wallets.filter((w) => key.split("|").includes(w.adapter.name)) }),
    [ctx, key],
  );
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
