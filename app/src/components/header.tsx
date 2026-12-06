"use client";

import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { cn } from "@/lib/utils";
import { useDrift } from "@/lib/drift/provider";

export function Header() {
  const { config } = useDrift();
  const devnet = config.cluster === "devnet";
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 md:px-6">
        <div className="flex items-center gap-3">
          <h1 className="text-base font-semibold tracking-tight">SOL² Perp</h1>
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-xs font-medium",
              devnet
                ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                : "border-sky-400/40 bg-sky-400/10 text-sky-300",
            )}
          >
            {devnet ? "Devnet" : "Localnet"}
          </span>
        </div>
        <WalletMultiButton />
      </div>
    </header>
  );
}
