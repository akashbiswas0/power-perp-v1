"use client";

import { Providers } from "@/components/providers";
import { useDrift } from "@/lib/drift/provider";
import type { AppConfig } from "@/lib/types";

export function Dashboard({ config }: { config: AppConfig }) {
  return (
    <Providers config={config}>
      <Probe />
    </Providers>
  );
}

function Probe() {
  const { client, status, error } = useDrift();
  const oracle = client?.getOracleDataForPerpMarket(0);
  return (
    <pre className="p-6 font-mono text-sm">
      {status} {error ?? ""} index={oracle ? oracle.price.toNumber() / 1e6 : "--"}
    </pre>
  );
}
