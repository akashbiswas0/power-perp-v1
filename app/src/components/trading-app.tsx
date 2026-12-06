"use client";

import dynamic from "next/dynamic";
import { AppSkeleton } from "@/components/app-skeleton";
import type { AppConfig } from "@/lib/types";

// Wallet adapters and the Drift SDK only run in the browser; skip server rendering for them.
const Dashboard = dynamic(() => import("@/components/dashboard").then((m) => m.Dashboard), {
  ssr: false,
  loading: () => <AppSkeleton />,
});

export function TradingApp({ config }: { config: AppConfig }) {
  return <Dashboard config={config} />;
}
