import "server-only";

import {
  BulkAccountLoader,
  DriftClient,
  OracleSource,
  PRICE_PRECISION,
  PublicKey,
  Wallet,
  calculateBidAskPrice,
} from "@drift-labs/sdk";
import { Connection, Keypair } from "@solana/web3.js";
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { dataDir, getCluster, getServerRpcUrl, loadDeployment } from "@/lib/server/env";
import type { HistoryPoint } from "@/lib/types";

const SAMPLE_MS = 10_000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const PERSIST_EVERY = 6; // samples (one minute)

/**
 * Samples the SOL² index and the AMM mark every 10 s for the price chart. Runs inside the Next.js
 * server process (one per process via globalThis) and keeps the last 24 h in app/.data/.
 */
class HistorySampler {
  private points: HistoryPoint[] = [];
  private refreshing: Promise<void> | null = null;
  private sinceSave = 0;

  private constructor(
    private readonly client: DriftClient,
    private readonly file: string,
  ) {}

  static async start(): Promise<HistorySampler> {
    const cluster = getCluster();
    const deployment = loadDeployment(cluster);
    const market = deployment.perpMarkets["0"];
    const connection = new Connection(getServerRpcUrl(cluster, deployment), "confirmed");
    const client = new DriftClient({
      connection,
      wallet: new Wallet(Keypair.generate()),
      programID: new PublicKey(deployment.programId),
      // no lookup tables: the SDK's default is upstream Drift's devnet table, which isn't ours
      marketLookupTables: [],
      opts: { commitment: "confirmed" },
      activeSubAccountId: 0,
      subAccountIds: [],
      perpMarketIndexes: [0],
      spotMarketIndexes: [0],
      oracleInfos: [{ publicKey: new PublicKey(market.oracle), source: OracleSource.PYTH_PULL_SQUARED }],
      accountSubscription: {
        type: "polling",
        accountLoader: new BulkAccountLoader(connection, "confirmed", SAMPLE_MS / 2),
      },
      skipLoadUsers: true,
    });
    if (!(await client.subscribe())) throw new Error("couldn't subscribe to the SOL² market");

    const file = path.join(dataDir(), `history-${cluster}.json`);
    const sampler = new HistorySampler(client, file);
    sampler.load();
    sampler.sample();
    setInterval(() => sampler.sample(), SAMPLE_MS).unref();
    return sampler;
  }

  /**
   * Serverless hosts can freeze this process's timer between requests, so the history route also
   * samples on demand when the newest sample is older than SAMPLE_MS.
   */
  async refreshIfStale(): Promise<void> {
    const stale = () => Date.now() - (this.points.at(-1)?.t ?? 0) >= SAMPLE_MS;
    if (!stale()) return;
    // one refresh at a time: concurrent requests share it instead of each fetching and sampling
    this.refreshing ??= (async () => {
      try {
        await this.client.fetchAccounts();
        if (stale()) this.sample();
      } catch (e) {
        console.error("[history] refresh failed", e);
      } finally {
        this.refreshing = null;
      }
    })();
    await this.refreshing;
  }

  series(): HistoryPoint[] {
    const cutoff = Date.now() - WINDOW_MS;
    return this.points.filter((p) => p.t >= cutoff);
  }

  private sample() {
    try {
      const market = this.client.getPerpMarketAccount(0);
      const oracle = this.client.getOracleDataForPerpMarket(0);
      if (!market || !oracle) return;
      // On-chain AMM quotes (withUpdate = false), the same as the UI's mark.
      const [bid, ask] = calculateBidAskPrice(market.amm, this.client.getMMOracleDataForPerpMarket(0), false);
      const scale = PRICE_PRECISION.toNumber();
      this.points.push({
        t: Date.now(),
        index: oracle.price.toNumber() / scale,
        mark: (bid.toNumber() + ask.toNumber()) / 2 / scale,
      });
      const cutoff = Date.now() - WINDOW_MS;
      const first = this.points[0];
      if (first && first.t < cutoff) this.points = this.points.filter((p) => p.t >= cutoff);
      if (++this.sinceSave >= PERSIST_EVERY) this.save();
    } catch (e) {
      console.error("[history] sample failed", e);
    }
  }

  private load() {
    if (!existsSync(/*turbopackIgnore: true*/ this.file)) return;
    try {
      const saved = JSON.parse(readFileSync(/*turbopackIgnore: true*/ this.file, "utf8")) as HistoryPoint[];
      const cutoff = Date.now() - WINDOW_MS;
      this.points = saved.filter((p) => p.t >= cutoff);
    } catch {
      this.points = [];
    }
  }

  private save() {
    this.sinceSave = 0;
    try {
      mkdirSync(/*turbopackIgnore: true*/ path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(/*turbopackIgnore: true*/ tmp, JSON.stringify(this.points));
      renameSync(/*turbopackIgnore: true*/ tmp, this.file);
    } catch (e) {
      console.error("[history] save failed", e);
    }
  }
}

const store = globalThis as typeof globalThis & { __sol2History?: Promise<HistorySampler> };

export function getHistorySampler(): Promise<HistorySampler> {
  if (!store.__sol2History) {
    store.__sol2History = HistorySampler.start().catch((e) => {
      store.__sol2History = undefined; // retry on the next request
      throw e;
    });
  }
  return store.__sol2History;
}
