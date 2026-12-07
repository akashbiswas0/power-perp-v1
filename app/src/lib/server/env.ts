import "server-only";

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import type { AppConfig, Cluster } from "@/lib/types";

/** Repo root: the app runs from app/, deployments/ and keys/ live one level up. */
const REPO_ROOT = process.env.REPO_ROOT ?? path.resolve(process.cwd(), "..");

const DEFAULT_RPC: Record<Cluster, string> = {
  localnet: "http://127.0.0.1:8899",
  devnet: "https://api.devnet.solana.com",
};

export const FAUCET_USDC = 10_000;

export type Deployment = {
  cluster: Cluster;
  rpcUrl?: string;
  programId: string;
  usdcMint: string;
  faucet?: string;
  perpMarkets: Record<
    string,
    {
      name: string;
      oracle: string;
      fundingPeriodSeconds: number;
      marginRatioInitial: number;
      marginRatioMaintenance: number;
    }
  >;
};

export class SetupError extends Error {}

export function getCluster(): Cluster {
  const cluster = process.env.CLUSTER ?? "devnet";
  if (cluster !== "localnet" && cluster !== "devnet") {
    throw new SetupError(`CLUSTER must be "localnet" or "devnet", got "${cluster}"`);
  }
  return cluster;
}

export function loadDeployment(cluster: Cluster = getCluster()): Deployment {
  // Hosted (e.g. Vercel): the deployment file isn't shipped, so its contents come from DEPLOYMENT_JSON.
  // It holds only public addresses.
  if (process.env.DEPLOYMENT_JSON) {
    const deployment = JSON.parse(process.env.DEPLOYMENT_JSON) as Deployment;
    if (deployment.cluster !== cluster) {
      throw new SetupError(`DEPLOYMENT_JSON is for ${deployment.cluster}, but CLUSTER is ${cluster}`);
    }
    return deployment;
  }
  const file = path.join(REPO_ROOT, "deployments", `${cluster}.json`);
  if (!existsSync(/*turbopackIgnore: true*/ file)) {
    throw new SetupError(
      `deployments/${cluster}.json not found. Run \`CLUSTER=${cluster} yarn setup\` in scripts/ first.`,
    );
  }
  return JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, "utf8")) as Deployment;
}

export function getRpcUrl(cluster: Cluster, deployment: Deployment): string {
  // Sent to the browser too: use a devnet RPC URL you are happy to expose.
  return process.env.RPC_URL ?? deployment.rpcUrl ?? DEFAULT_RPC[cluster];
}

/**
 * RPC for the server routes only (price posting, faucet, history). SERVER_RPC_URL can carry a
 * provider API key (e.g. Helius) because it never leaves the server; the public endpoint
 * throttles the several transactions each price post needs.
 */
export function getServerRpcUrl(cluster: Cluster, deployment: Deployment): string {
  return process.env.SERVER_RPC_URL ?? getRpcUrl(cluster, deployment);
}

/**
 * How browsers use the server's /api/rpc proxy (provider rate limits, key kept on the server), on
 * devnet with SERVER_RPC_URL:
 * - "all" (no RPC_URL, the local setup): every call goes through the proxy.
 * - "tx" (RPC_URL set, public hosts): reads, including the 2 s polling, go to RPC_URL directly, so
 *   they don't spend the provider's quota; only transactions (blockhash, send, confirm) go through
 *   the proxy, so a trade doesn't fail on the public endpoint's rate limit.
 * null: browsers talk to RPC_URL / the deployment's public endpoint directly.
 */
export function rpcProxyMode(cluster: Cluster = getCluster()): "all" | "tx" | null {
  if (cluster !== "devnet" || !process.env.SERVER_RPC_URL) return null;
  return process.env.RPC_URL ? "tx" : "all";
}

// The proxy is HTTP only: subscriptions (transaction confirmations) use the public WebSocket, or
// WS_URL (e.g. a local validator holding a copy of devnet, for rehearsals).
const DEVNET_WS = "wss://api.devnet.solana.com/";

function browserRpc(cluster: Cluster, deployment: Deployment): Pick<AppConfig, "rpcUrl" | "txRpcUrl" | "wsUrl"> {
  const proxy = rpcProxyMode(cluster);
  const wsUrl = process.env.WS_URL || DEVNET_WS;
  if (proxy === "all") return { rpcUrl: "/api/rpc", wsUrl };
  if (proxy === "tx") return { rpcUrl: getRpcUrl(cluster, deployment), txRpcUrl: "/api/rpc", wsUrl };
  return { rpcUrl: getRpcUrl(cluster, deployment) };
}

/**
 * PUBLIC_DEPLOYMENT=1 (set on public hosts such as Vercel) turns on abuse limits for the routes
 * that spend the faucet's SOL or the server's API quotas: per-visitor rate limits on /api/faucet
 * and /api/price, a balance cap on the faucet, and price posts only for wallets with an account.
 */
export function publicDeployment(): boolean {
  return process.env.PUBLIC_DEPLOYMENT === "1";
}

export function getAppConfig(): AppConfig {
  const cluster = getCluster();
  const deployment = loadDeployment(cluster);
  const market = deployment.perpMarkets["0"];
  return {
    cluster,
    ...browserRpc(cluster, deployment),
    programId: deployment.programId,
    usdcMint: deployment.usdcMint,
    marketIndex: 0,
    marketName: market.name,
    oracle: market.oracle,
    fundingPeriodSeconds: market.fundingPeriodSeconds,
    marginRatioInitial: market.marginRatioInitial,
    marginRatioMaintenance: market.marginRatioMaintenance,
    pricePosting: Boolean(process.env.PYTH_API_KEY),
    devWallet: cluster === "localnet" || process.env.DEV_WALLET === "1",
    faucetUsdc: FAUCET_USDC,
  };
}

/**
 * The UI server's only key: keys/faucet.json holds a mock-USDC treasury and pays for Pyth
 * price posts. scripts/devnet-setup.ts creates and funds it; the admin key never reaches the app.
 */
export function loadFaucetKeypair(): Keypair {
  // Hosted: the key comes from an encrypted environment variable (the keypair file's JSON array).
  if (process.env.FAUCET_SECRET_KEY) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.FAUCET_SECRET_KEY) as number[]));
  }
  const file = process.env.FAUCET_KEYPAIR ?? path.join(REPO_ROOT, "keys", "faucet.json");
  if (!existsSync(/*turbopackIgnore: true*/ file)) {
    throw new SetupError(
      "keys/faucet.json not found. Run `yarn setup` in scripts/ to create and fund the faucet.",
    );
  }
  return Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, "utf8"))),
  );
}

export function dataDir(): string {
  // APP_DATA_DIR lets a second server (e.g. a preview) keep its own price history.
  return path.resolve(process.cwd(), process.env.APP_DATA_DIR || ".data");
}
