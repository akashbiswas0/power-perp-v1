import "server-only";

import {
  BulkAccountLoader,
  DriftClient,
  Wallet,
  getUserAccountPublicKeySync,
  isVariant,
  parseLogs,
  type BN,
  type FundingPaymentRecord,
  type OrderActionRecord,
  type OrderRecord,
} from "@drift-labs/sdk";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { getCluster, getServerRpcUrl, loadDeployment } from "@/lib/server/env";
import type {
  AccountHistory,
  FundingRecord,
  OrderHistoryRecord,
  OrderKind,
  TradeRecord,
} from "@/lib/types";

/** The account's latest transactions to read: a test market's whole history, or close to it. */
export const HISTORY_TRANSACTIONS = 100;
/** getTransaction calls per batch request, kept small for the provider's rate limit. */
const BATCH = 10;
/** Transactions never change once confirmed, so their events are kept (per server instance). */
const MAX_CACHED_TRANSACTIONS = 20_000;
const MARKET_INDEX = 0;
const EVENTS = new Set(["OrderRecord", "OrderActionRecord", "FundingPaymentRecord"]);

type DriftEvent = { name: string; data: unknown; signature: string };

/** Why the program canceled an order (OrderActionExplanation), in words. */
const CANCEL_REASONS: Record<string, string> = {
  insufficientFreeCollateral: "Not enough free collateral",
  oraclePriceBreachedLimitPrice: "The price moved past its limit",
  marketOrderFilledToLimitPrice: "Filled up to its limit price",
  reduceOnlyOrderIncreasedPosition: "A reduce-only order would have grown the position",
  liquidation: "Canceled by a liquidation",
  riskingIncreasingOrder: "It would have increased risk",
  marketExpired: "The market expired",
};

let context: { connection: Connection; program: DriftClient["program"]; programId: PublicKey } | null = null;

function historyContext() {
  if (!context) {
    const cluster = getCluster();
    const deployment = loadDeployment(cluster);
    const connection = new Connection(getServerRpcUrl(cluster, deployment), "confirmed");
    const programId = new PublicKey(deployment.programId);
    // Only for its program's event decoder: never subscribed, so it reads no accounts.
    const client = new DriftClient({
      connection,
      wallet: new Wallet(Keypair.generate()),
      programID: programId,
      marketLookupTables: [],
      accountSubscription: { type: "polling", accountLoader: new BulkAccountLoader(connection, "confirmed", 60_000) },
      perpMarketIndexes: [],
      spotMarketIndexes: [],
      oracleInfos: [],
      skipLoadUsers: true,
      txVersion: "legacy",
    });
    context = { connection, program: client.program, programId };
  }
  return context;
}

const txEvents = new Map<string, DriftEvent[]>();

function remember(signature: string, events: DriftEvent[]) {
  txEvents.set(signature, events);
  if (txEvents.size > MAX_CACHED_TRANSACTIONS) {
    const oldest = txEvents.keys().next().value;
    if (oldest !== undefined) txEvents.delete(oldest);
  }
}

/** BN (or null) at a fixed-point scale → number. Test-market amounts are far below 2^53. */
const num = (value: BN | null | undefined, scale: number) => (value == null ? 0 : Number(value.toString()) / scale);
const sideOf = (direction: object): "long" | "short" => (isVariant(direction, "long") ? "long" : "short");
const variant = (value: object) => Object.keys(value)[0] ?? "";

/** The order types the program has; anything else reads as a market order. */
function orderKind(orderType: object): OrderKind {
  const name = variant(orderType);
  return name === "limit" || name === "oracle" || name === "triggerMarket" || name === "triggerLimit" ? name : "market";
}

/**
 * The SOL² trades, funding payments and orders of `authority`'s trading account (sub-account 0),
 * from the program's events in the account's latest HISTORY_TRANSACTIONS transactions. Every
 * instruction that changes the account lists it, so they include the keepers' fills, expiries and
 * liquidations as well as the trader's own transactions.
 */
export async function accountHistory(authority: PublicKey): Promise<AccountHistory> {
  const { connection, program, programId } = historyContext();
  const user = getUserAccountPublicKeySync(programId, authority, 0);
  const signatures = await connection.getSignaturesForAddress(user, { limit: HISTORY_TRANSACTIONS }, "confirmed");
  // failed transactions changed nothing
  const landed = signatures.filter((s) => s.err === null).map((s) => s.signature);
  const missing = landed.filter((s) => !txEvents.has(s));
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const txs = await connection.getTransactions(batch, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    txs.forEach((tx, j) => {
      if (!tx) return; // not on this RPC node yet: read it next time
      const signature = batch[j];
      let events: DriftEvent[] = [];
      try {
        events = parseLogs(program, tx.meta?.logMessages ?? [], programId.toBase58())
          .filter((e) => EVENTS.has(e.name))
          .map((e) => ({ name: e.name, data: e.data, signature }));
      } catch (e) {
        console.error(`account-history: couldn't parse the logs of ${signature}: ${e instanceof Error ? e.message : e}`);
      }
      remember(signature, events);
    });
  }
  // oldest first, in the order the program emitted them
  const events = landed
    .slice()
    .reverse()
    .flatMap((s) => txEvents.get(s) ?? []);
  return {
    ...fromEvents(events, user.toBase58()),
    transactions: signatures.length,
    limited: signatures.length >= HISTORY_TRANSACTIONS,
  };
}

/** Builds the history from events in the order they happened; returns it newest first. */
function fromEvents(events: DriftEvent[], user: string): Omit<AccountHistory, "transactions" | "limited"> {
  const trades: TradeRecord[] = [];
  const funding: FundingRecord[] = [];
  const orders = new Map<number, OrderHistoryRecord>();

  for (const { name, data, signature } of events) {
    if (name === "FundingPaymentRecord") {
      const r = data as FundingPaymentRecord;
      if (r.user.toBase58() !== user || r.marketIndex !== MARKET_INDEX) continue;
      funding.push({
        ts: num(r.ts, 1),
        signature,
        base: num(r.baseAssetAmount, 1e9),
        payment: num(r.fundingPayment, 1e6),
      });
    } else if (name === "OrderRecord") {
      const { order, ...r } = data as OrderRecord;
      if (r.user.toBase58() !== user || !isVariant(order.marketType, "perp") || order.marketIndex !== MARKET_INDEX) {
        continue;
      }
      orders.set(order.orderId, {
        ts: num(r.ts, 1),
        signature,
        orderId: order.orderId,
        kind: orderKind(order.orderType),
        side: sideOf(order.direction),
        reduceOnly: order.reduceOnly,
        base: num(order.baseAssetAmount, 1e9),
        filledBase: 0,
        filledQuote: 0,
        price: order.price.gtn(0) ? num(order.price, 1e6) : null,
        status: "open",
        reason: null,
      });
    } else if (name === "OrderActionRecord") {
      const r = data as OrderActionRecord;
      if (!isVariant(r.marketType, "perp") || r.marketIndex !== MARKET_INDEX) continue;
      const taker = r.taker?.toBase58() === user;
      if (!taker && r.maker?.toBase58() !== user) continue;
      const orderId = taker ? r.takerOrderId : r.makerOrderId;
      const order = orderId == null ? undefined : orders.get(orderId);

      if (isVariant(r.action, "fill")) {
        const direction = taker ? r.takerOrderDirection : r.makerOrderDirection;
        const base = num(r.baseAssetAmountFilled, 1e9);
        const quote = num(r.quoteAssetAmountFilled, 1e6);
        if (!direction || base <= 0) continue;
        const side = sideOf(direction);
        // Set when the fill reduced an existing position: the closed part's entry cost, and the
        // whole existing size only when the fill went past it (a flip).
        const existingQuote = taker ? r.takerExistingQuoteEntryAmount : r.makerExistingQuoteEntryAmount;
        const existingBase = taker ? r.takerExistingBaseAssetAmount : r.makerExistingBaseAssetAmount;
        let closedBase = 0;
        let closedPnl: number | null = null;
        if (existingQuote != null) {
          closedBase = existingBase != null ? num(existingBase, 1e9) : base;
          const exit = (quote * closedBase) / base;
          const entry = num(existingQuote, 1e6);
          // a short order closes a long (sold for `exit`), a long order closes a short (bought back)
          closedPnl = side === "short" ? exit - entry : entry - exit;
        }
        trades.push({
          ts: num(r.ts, 1),
          signature,
          orderId: orderId ?? null,
          side,
          base,
          quote,
          price: quote / base,
          fee: taker ? num(r.takerFee, 1e6) : num(r.makerFee, 1e6),
          closedBase,
          closedPnl,
          liquidation: isVariant(r.actionExplanation, "liquidation"),
        });
        if (order) {
          const cumulativeBase = taker ? r.takerOrderCumulativeBaseAssetAmountFilled : r.makerOrderCumulativeBaseAssetAmountFilled;
          const cumulativeQuote = taker ? r.takerOrderCumulativeQuoteAssetAmountFilled : r.makerOrderCumulativeQuoteAssetAmountFilled;
          order.filledBase = cumulativeBase != null ? num(cumulativeBase, 1e9) : order.filledBase + base;
          order.filledQuote = cumulativeQuote != null ? num(cumulativeQuote, 1e6) : order.filledQuote + quote;
          if (order.filledBase >= order.base) order.status = "filled";
        }
      } else if (order && order.status === "open" && (isVariant(r.action, "cancel") || isVariant(r.action, "expire"))) {
        // an expired order is canceled by the next fill attempt (the keepers make one)
        const expired = isVariant(r.action, "expire") || isVariant(r.actionExplanation, "orderExpired");
        order.status = expired ? "expired" : "canceled";
        const why = variant(r.actionExplanation);
        order.reason = expired || why === "none" ? null : (CANCEL_REASONS[why] ?? why.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`));
      }
    }
  }

  return {
    trades: trades.reverse(),
    funding: funding.reverse(),
    orders: [...orders.values()].reverse(),
  };
}
