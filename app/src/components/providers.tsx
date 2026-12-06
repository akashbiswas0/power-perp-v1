"use client";

import "@solana/wallet-adapter-react-ui/styles.css";

import { WalletAdapterNetwork } from "@solana/wallet-adapter-base";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { useMemo, type ReactNode } from "react";
import { DevWalletAdapter } from "@/lib/dev-wallet";
import { DriftProvider } from "@/lib/drift/provider";
import type { AppConfig } from "@/lib/types";

export function Providers({ config, children }: { config: AppConfig; children: ReactNode }) {
  // Phantom and Solflare explicitly (shown with an install link when missing); other Wallet
  // Standard wallets are detected automatically. Signing happens in the wallet; transactions are
  // sent through this app's RPC, so the wallet's own network setting doesn't matter.
  const wallets = useMemo(
    () => [
      new PhantomWalletAdapter(),
      new SolflareWalletAdapter({ network: WalletAdapterNetwork.Devnet }),
      ...(config.devWallet ? [new DevWalletAdapter()] : []),
    ],
    [config.devWallet],
  );

  return (
    <ConnectionProvider endpoint={config.rpcUrl} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <DriftProvider config={config}>{children}</DriftProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
