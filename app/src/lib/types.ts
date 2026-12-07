export type Cluster = "localnet" | "devnet";

/** What the server tells the browser at request time (from env + deployments/<cluster>.json). */
export type AppConfig = {
  cluster: Cluster;
  /** JSON-RPC endpoint for the browser; may be relative ("/api/rpc", the server's proxy). */
  rpcUrl: string;
  /** JSON-RPC endpoint for transactions (blockhash, send, confirm) when it isn't rpcUrl: "/api/rpc"
   * on hosts whose browsers read from the public RPC. */
  txRpcUrl?: string;
  /** WebSocket endpoint for subscriptions (transaction confirmations), when it isn't derivable from rpcUrl. */
  wsUrl?: string;
  programId: string;
  usdcMint: string;
  marketIndex: number;
  marketName: string;
  /** Pyth SOL/USD feed account; the market reads it as PYTH_PULL_SQUARED. */
  oracle: string;
  fundingPeriodSeconds: number;
  /** MARGIN_PRECISION (1e4): 2000 = 20% initial margin → 5x max leverage. */
  marginRatioInitial: number;
  marginRatioMaintenance: number;
  /** The server has PYTH_API_KEY and posts a fresh Hermes price before each trade. */
  pricePosting: boolean;
  /** Offer the in-browser dev wallet (localnet, or DEV_WALLET=1). */
  devWallet: boolean;
  faucetUsdc: number;
};

export type HistoryPoint = {
  /** Unix ms */
  t: number;
  /** SOL² index (oracle), USD */
  index: number;
  /** AMM mark (bid/ask mid), USD. null where only the index is known: the backfill from Pyth's
   * price history, before the app started sampling the on-chain market. */
  mark: number | null;
};

/** One candle of the SOL² index. t: bucket start, unix seconds. o/h/l/c: USD. */
export type Candle = { t: number; o: number; h: number; l: number; c: number };
