import {
  BN,
  BulkAccountLoader,
  DriftClient,
  OracleSource,
  SettlePnlMode,
  Wallet,
  ZERO,
  decodeUser,
  getUserAccountPublicKeySync,
  isVariant,
  type UserAccount,
} from "@drift-labs/sdk";
import { ComputeBudgetProgram, Connection, PublicKey, Transaction } from "@solana/web3.js";
import { after } from "next/server";
import { getCluster, getServerRpcUrl, loadDeployment, loadFaucetKeypair, publicDeployment } from "@/lib/server/env";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";
import { hermesClient, keypairWallet, prepareAtomicPriceUpdate } from "@/lib/server/pyth-atomic";

/** What the fill transaction did to the order, measured on the account before and after it. */
export type FillStatus = "filled" | "partial" | "unfilled" | "expired" | "canceled";

export type FillResponse = {
  signature: string;
  /** The fill's slot: an account read at this slot or later shows its result. */
  slot: number;
  orderId: number;
  status: FillStatus;
  /** true only when the whole order is filled */
  filled: boolean;
  /** Base filled by this transaction, and still unfilled after it (precision 1e9). */
  executedBase: string;
  remainingBase: string;
  error?: string;
};

const STATUS_MESSAGES: Record<Exclude<FillStatus, "filled">, string> = {
  partial: "The AMM filled only part of the order.",
  unfilled: "The AMM didn't take the order.",
  expired: "The order expired before it could be filled.",
  canceled: "The program canceled the order without filling it.",
};

/** The wallet's SOL² position (base, precision 1e9); empty position slots hold 0. */
function perpBase(user: UserAccount): BN {
  return user.perpPositions
    .filter((p) => p.marketIndex === 0)
    .reduce((sum, p) => sum.add(p.baseAssetAmount), new BN(0));
}

/**
 * POST /api/fill { owner, orderId } → fills that one open SOL² order through the AMM, with
 * transactions the server signs with its faucet key: a fresh Pyth price, then the fill (and for a
 * reduce-only order, settling the realized PnL into collateral), again while the order is still
 * open, every 2 s for up to 25 s (see FILL_WINDOW_MS). It reports what the fills did,
 * measured on the account before and after: an order can leave the open list without filling
 * (an expired order is canceled by the fill attempt), so "no longer open" isn't "filled".
 *
 * Why the server fills: the program's AMM fills an order at once only if the oracle was posted in
 * the order's slot or later (Order::is_low_risk_for_amm). On devnet the shared Pyth SOL/USD feed
 * is updated about every second, so a price update inside the trader's own order transaction is
 * usually older than one posted while they approved it in their wallet, and the feed skips it. So
 * the trader only places the order, and the server fills it: any price posted after the order,
 * the server's or anyone's, makes it low risk for the AMM. Filling is permissionless; the faucet
 * key fills as its own trading account, created on first use, and receives the filler reward.
 * An order nobody fills expires after 60 s (the program's market-order time in force).
 */
export const maxDuration = 60;
const RECENT_ORDER_SLOTS = 300; // fill only orders placed in about the last two minutes
// How long to keep trying an order the AMM doesn't take yet: its auction can take ~25 s to reach
// the AMM's price (tier C runs 60 slots per 1% of auction range), well inside its 60 s life.
const FILL_WINDOW_MS = 25_000;
const RETRY_DELAY_MS = 2_000;
const CONFIRM_TIMEOUT_MS = 30_000;

let clientPromise: Promise<DriftClient> | null = null;
// Orders this server instance is filling: a second request for one of them (a retry, a double
// submit) waits its turn instead of sending a fill of its own, which would find the order gone
// and, measured by the position, report the first request's fill as its own.
const filling = new Set<string>();

/** One client per server instance, signing as the faucet key (the filler). */
function fillerClient(): Promise<DriftClient> {
  clientPromise ??= (async () => {
    const cluster = getCluster();
    const deployment = loadDeployment(cluster);
    const connection = new Connection(getServerRpcUrl(cluster, deployment), "confirmed");
    const market = deployment.perpMarkets["0"];
    const client = new DriftClient({
      connection,
      wallet: new Wallet(loadFaucetKeypair()),
      programID: new PublicKey(deployment.programId),
      // no lookup tables: the SDK's default is upstream Drift's devnet table, which isn't ours
      marketLookupTables: [],
      opts: { commitment: "confirmed", preflightCommitment: "confirmed" },
      activeSubAccountId: 0,
      subAccountIds: [],
      perpMarketIndexes: [0],
      spotMarketIndexes: [0],
      oracleInfos: [{ publicKey: new PublicKey(market.oracle), source: OracleSource.PYTH_PULL_SQUARED }],
      accountSubscription: { type: "polling", accountLoader: new BulkAccountLoader(connection, "confirmed", 60_000) },
      skipLoadUsers: true,
      txVersion: "legacy",
    });
    if (!(await client.subscribe())) throw new Error("couldn't load the SOL² market");
    // the filler's own trading account (no deposit needed: it only receives filler rewards)
    const fillerAccount = getUserAccountPublicKeySync(client.program.programId, client.wallet.publicKey, 0);
    if (!(await connection.getAccountInfo(fillerAccount))) {
      await client.initializeUserAccount(0, "filler");
    }
    return client;
  })().catch((e) => {
    clientPromise = null;
    throw e;
  });
  return clientPromise;
}

/** Waits for the transaction to confirm; returns the slot it landed in. */
async function confirm(connection: Connection, signature: string): Promise<number> {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error(`fill transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return status.slot;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("fill transaction not confirmed in time");
}

export async function POST(request: Request) {
  const apiKey = process.env.PYTH_API_KEY;
  if (!apiKey) {
    return Response.json({ error: "PYTH_API_KEY is not set on the server, so it can't post prices" }, { status: 501 });
  }
  let owner: PublicKey;
  let orderId: number;
  try {
    const body = (await request.json()) as { owner?: string; orderId?: unknown };
    owner = new PublicKey(body.owner ?? "");
    orderId = typeof body.orderId === "number" ? body.orderId : NaN;
    if (!Number.isInteger(orderId) || orderId < 1 || orderId > 0xffff_ffff) throw new Error("orderId");
  } catch {
    return Response.json({ error: "Send { owner: <wallet address>, orderId: <order id> }." }, { status: 400 });
  }
  if (publicDeployment()) {
    const wait = rateLimit(`fill:${clientIp(request)}`, 30, 10 * 60_000);
    if (wait > 0) {
      return Response.json({ error: `Too many fill requests. Try again in ${Math.ceil(wait / 1000)} s.` }, { status: 429 });
    }
  }

  const fillKey = `${owner.toBase58()}:${orderId}`;
  if (filling.has(fillKey)) {
    return Response.json({ error: "That order is already being filled." }, { status: 409 });
  }
  filling.add(fillKey);
  try {
    const client = await fillerClient();
    const connection = client.connection;
    const userAccountPk = getUserAccountPublicKeySync(client.program.programId, owner, 0);
    const before = await connection.getAccountInfoAndContext(userAccountPk, "confirmed");
    if (!before.value) return Response.json({ error: "No trading account for this wallet." }, { status: 404 });
    const user = decodeUser(before.value.data);
    // Only the order the browser just placed, by its id: another open order of this wallet (an
    // earlier one left unfilled) must not fill as well, or the position would double. It expires.
    const order = user.orders.find((o) => o.orderId === orderId && isVariant(o.status, "open"));
    if (!order) {
      return Response.json(
        { error: "That order isn't open any more: it was filled, canceled or expired." },
        { status: 409 },
      );
    }
    if (!isVariant(order.marketType, "perp") || order.marketIndex !== 0) {
      return Response.json({ error: "Only SOL² orders are filled here." }, { status: 400 });
    }
    if (before.context.slot - order.slot.toNumber() > RECENT_ORDER_SLOTS) {
      return Response.json({ error: "That order is too old to fill: it has expired." }, { status: 409 });
    }

    await client.fetchAccounts();
    const faucet = loadFaucetKeypair();
    const long = isVariant(order.direction, "long");
    const remainingBefore = order.baseAssetAmount.sub(order.baseAssetAmountFilled);
    // A resting market order fills only once its auction price reaches the AMM's price ("taker
    // does not cross amm" before that). While the market's 24 h volume is under $100k the program
    // starts auctions 1% past the oracle, so they cross at once; above it the start follows the
    // price averages and can sit on the near side for up to ~25 s. So while the order is still
    // open, try again every RETRY_DELAY_MS within FILL_WINDOW_MS.
    let current = user; // the account before this attempt
    let currentOrder = order;
    let executed = new BN(0); // what all attempts filled
    let signature = "";
    let slot = 0;
    let stillOpen: (typeof order) | undefined = order;
    const closes: (() => Promise<void>)[] = [];
    after(() => Promise.all(closes.map((close) => close().catch(() => undefined)))); // VAA accounts
    // ...and at least until the order's auction has ended (about 400 ms a slot): after that its
    // limit is the AMM's own price, so it fills. Within the route's 60 s (an attempt takes ~3 s).
    const auctionLeftMs = (order.slot.toNumber() + order.auctionDuration - before.context.slot) * 400 + RETRY_DELAY_MS;
    const deadline = Date.now() + Math.min(50_000, Math.max(FILL_WINDOW_MS, auctionLeftMs));
    for (let attempt = 1; stillOpen; attempt++) {
      if (attempt > 1) {
        if (Date.now() + RETRY_DELAY_MS > deadline) break;
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
      const { instruction: priceIx, close } = await prepareAtomicPriceUpdate(
        connection,
        keypairWallet(faucet),
        hermesClient(apiKey),
        faucet.publicKey,
      );
      closes.push(close);
      // the faucet key's trading account fills (named by its authority, so the client needn't load it)
      const fillIx = await client.getFillPerpOrderIx(
        userAccountPk,
        current,
        { marketIndex: 0, orderId },
        undefined,
        undefined,
        0,
        false,
        faucet.publicKey,
      );
      const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), priceIx, fillIx];
      if (order.reduceOnly) {
        // a close: settle the realized PnL into collateral (a no-op when there's nothing to settle)
        ixs.push(await client.settleMultiplePNLsIx(userAccountPk, current, [0], SettlePnlMode.TRY_SETTLE));
      }
      const tx = new Transaction().add(...ixs);
      tx.feePayer = faucet.publicKey;
      tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
      tx.sign(faucet);
      try {
        signature = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
      } catch (e) {
        // Right where the auction reaches the AMM, the fill's average price can come out a hair
        // past the order's limit ("fill price > limit price"): the transaction fails, nothing
        // changes, and the auction moves on, so the next attempt fills.
        const text = `${e instanceof Error ? e.message : String(e)} ${((e as { logs?: string[] }).logs ?? []).join(" ")}`;
        if (/InvalidOrderFillPrice/.test(text)) {
          console.warn(`[fill] order ${orderId}: fill price just past its limit, trying again`);
          continue;
        }
        throw e;
      }
      slot = await confirm(connection, signature);

      // What the fill did: read the account at the fill's slot or later (an RPC node can lag).
      const afterInfo = await connection.getAccountInfoAndContext(userAccountPk, {
        commitment: "confirmed",
        minContextSlot: slot,
      });
      if (!afterInfo.value) throw new Error("the trading account disappeared after the fill");
      const next = decodeUser(afterInfo.value.data);
      stillOpen = next.orders.find((o) => o.orderId === orderId && isVariant(o.status, "open"));
      const moved = perpBase(next).sub(perpBase(current));
      executed = executed.add(
        stillOpen
          ? stillOpen.baseAssetAmountFilled.sub(currentOrder.baseAssetAmountFilled)
          : BN.max(ZERO, long ? moved : moved.neg()),
      );
      current = next;
      if (stillOpen) currentOrder = stillOpen;
    }

    // gone without filling: expired if the chain's clock passed the order's max time
    const chainNow = async () => (await connection.getBlockTime(slot).catch(() => null)) ?? Date.now() / 1000;
    const status: FillStatus = executed.gte(remainingBefore)
      ? "filled"
      : executed.gt(ZERO)
        ? "partial"
        : stillOpen
          ? "unfilled"
          : order.maxTs.gt(ZERO) && (await chainNow()) >= order.maxTs.toNumber()
            ? "expired"
            : "canceled";
    const body: FillResponse = {
      signature,
      slot,
      orderId,
      status,
      filled: status === "filled",
      executedBase: BN.min(executed, remainingBefore).toString(),
      remainingBase: BN.max(ZERO, remainingBefore.sub(executed)).toString(),
      ...(status === "filled" ? {} : { error: STATUS_MESSAGES[status] }),
    };
    return Response.json(body);
  } catch (e) {
    console.error("[fill]", e);
    const logs = (e as { logs?: string[] })?.logs?.join(" ") ?? "";
    const message = `${e instanceof Error ? e.message : String(e)} ${logs}`;
    return Response.json(
      {
        error: /401|403|unauthori[sz]ed|forbidden/i.test(message)
          ? "Hermes rejected the Pyth API key"
          : message.replace(/(api-key=)[^&"\s]+/gi, "$1<hidden>").slice(0, 300),
      },
      { status: 502 },
    );
  } finally {
    filling.delete(fillKey);
  }
}
