import { connection } from "next/server";
import { Suspense } from "react";
import { AppSkeleton } from "@/components/app-skeleton";
import { TradingApp } from "@/components/trading-app";
import { getAppConfig, SetupError } from "@/lib/server/env";
import type { AppConfig } from "@/lib/types";

export default function Page() {
  return (
    <Suspense fallback={<AppSkeleton />}>
      <App />
    </Suspense>
  );
}

async function App() {
  // Read CLUSTER, RPC_URL and deployments/<cluster>.json per request, not at build time.
  await connection();
  let config: AppConfig | null = null;
  let setupError: string | null = null;
  try {
    config = getAppConfig();
  } catch (e) {
    if (!(e instanceof SetupError)) throw e;
    setupError = e.message;
  }
  if (!config) return <SetupMissing message={setupError ?? "Unknown setup error"} />;
  return <TradingApp config={config} />;
}

function SetupMissing({ message }: { message: string }) {
  return (
    <main className="mx-auto max-w-xl px-6 py-24">
      <h1 className="text-lg font-semibold">The SOL² market isn&apos;t set up for this cluster</h1>
      <p className="mt-2 text-sm text-muted-foreground">{message}</p>
      <p className="mt-4 text-sm text-muted-foreground">
        For a local test market: start <code className="font-mono">scripts/start-localnet.sh</code>, run{" "}
        <code className="font-mono">CLUSTER=localnet yarn setup</code> in <code className="font-mono">scripts/</code>,
        then start this app with <code className="font-mono">CLUSTER=localnet</code>.
      </p>
    </main>
  );
}
