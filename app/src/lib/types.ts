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

/** An order type, as the program names it (Order.orderType's variant). */
export type OrderKind = "market" | "limit" | "oracle" | "triggerMarket" | "triggerLimit";

/** One fill of the trader's SOL² orders (the program's OrderActionRecord). */
export type TradeRecord = {
  /** Chain unix seconds. */
  ts: number;
  signature: string;
  orderId: number | null;
  /** The trader's side in this fill. */
  side: "long" | "short";
  /** Contracts, and USD. */
  base: number;
  quote: number;
  price: number;
  /** USD the trader paid; negative is a rebate. */
  fee: number;
  /** Contracts of an existing position this fill closed; 0 when it only opened. */
  closedBase: number;
  /** Price PnL realized on the closed part, before the fee; null when it closed nothing. */
  closedPnl: number | null;
  /** The liquidator took the position over. */
  liquidation: boolean;
};

/** A funding settlement (the program's FundingPaymentRecord): what accrued since the previous one. */
export type FundingRecord = {
  ts: number;
  signature: string;
  /** Signed contracts when it settled. */
  base: number;
  /** USD, positive = received. */
  payment: number;
};

export type OrderStatus = "open" | "filled" | "canceled" | "expired";

/** An order the trader placed (OrderRecord), with what its fills and cancel did. */
export type OrderHistoryRecord = {
  ts: number;
  signature: string;
  orderId: number;
  kind: OrderKind;
  side: "long" | "short";
  reduceOnly: boolean;
  base: number;
  filledBase: number;
  filledQuote: number;
  /** Limit price, USD; null for orders without one (market orders). */
  price: number | null;
  status: OrderStatus;
  /** The program's reason for canceling it, when it gave one. */
  reason: string | null;
};

/** GET /api/account-history: the wallet's SOL² activity, newest first. */
export type AccountHistory = {
  trades: TradeRecord[];
  funding: FundingRecord[];
  orders: OrderHistoryRecord[];
  /** Transactions read; `limited` when there may be older ones. */
  transactions: number;
  limited: boolean;
};
