import {
  BulkAccountLoader,
  DriftClient,
  OracleSource,
  SettlePnlMode,
  Wallet,
  getUserAccountPublicKeySync,
  isVariant,
  type UserAccount,
} from "@drift-labs/sdk";
import { ComputeBudgetProgram, Connection, PublicKey, Transaction } from "@solana/web3.js";
import { after } from "next/server";
import { getCluster, getServerRpcUrl, loadDeployment, loadFaucetKeypair, publicDeployment } from "@/lib/server/env";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";
import { hermesClient, keypairWallet, prepareAtomicPriceUpdate } from "@/lib/server/pyth-atomic";

export type FillResponse = { signature: string; filled: boolean; error?: string };

/**
 * POST /api/fill { owner } → fills the owner's open SOL² orders through the AMM, in one
 * transaction the server signs with its faucet key: a fresh Pyth price, then a fill of each open
 * order (and for reduce-only orders, settling the realized PnL into collateral).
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
const CONFIRM_TIMEOUT_MS = 30_000;

let clientPromise: Promise<DriftClient> | null = null;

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

async function confirm(connection: Connection, signature: string): Promise<void> {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error(`fill transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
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
  try {
    const body = (await request.json()) as { owner?: string };
    owner = new PublicKey(body.owner ?? "");
  } catch {
    return Response.json({ error: "Send { owner: <wallet address> }." }, { status: 400 });
  }
  if (publicDeployment()) {
    const wait = rateLimit(`fill:${clientIp(request)}`, 30, 10 * 60_000);
    if (wait > 0) {
      return Response.json({ error: `Too many fill requests. Try again in ${Math.ceil(wait / 1000)} s.` }, { status: 429 });
    }
  }

  try {
    const client = await fillerClient();
    const connection = client.connection;
    const userAccountPk = getUserAccountPublicKeySync(client.program.programId, owner, 0);
    const slot = await connection.getSlot("confirmed");
    const user = (await client.program.account.user.fetchNullable(userAccountPk)) as UserAccount | null;
    if (!user) return Response.json({ error: "No trading account for this wallet." }, { status: 404 });
    // only the newest open order: an older one left unfilled (a retry while it was still alive)
    // must not fill as well, or the position would double. It expires on its own.
    const newest = user.orders
      .filter(
        (o) =>
          isVariant(o.status, "open") &&
          isVariant(o.marketType, "perp") &&
          o.marketIndex === 0 &&
          slot - o.slot.toNumber() <= RECENT_ORDER_SLOTS,
      )
      .sort((a, b) => b.orderId - a.orderId)[0];
    const orders = newest ? [newest] : [];
    if (orders.length === 0) {
      return Response.json({ error: "No recent open order to fill." }, { status: 404 });
    }

    await client.fetchAccounts();
    const faucet = loadFaucetKeypair();
    const { instruction: priceIx, close } = await prepareAtomicPriceUpdate(
      connection,
      keypairWallet(faucet),
      hermesClient(apiKey),
      faucet.publicKey,
    );
    after(close); // the VAA account is only needed until the fill lands

    const fillIxs = await Promise.all(
      // the faucet key's trading account fills (named by its authority, so the client needn't load it)
      orders.map((o) =>
        client.getFillPerpOrderIx(userAccountPk, user, { marketIndex: 0, orderId: o.orderId }, undefined, undefined, 0, false, faucet.publicKey),
      ),
    );
    const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), priceIx, ...fillIxs];
    if (orders.some((o) => o.reduceOnly)) {
      // a close: settle the realized PnL into collateral (a no-op when there's nothing to settle)
      ixs.push(await client.settleMultiplePNLsIx(userAccountPk, user, [0], SettlePnlMode.TRY_SETTLE));
    }
    const tx = new Transaction().add(...ixs);
    tx.feePayer = faucet.publicKey;
    tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(faucet);
    const signature = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
    await confirm(connection, signature);

    const after_ = (await client.program.account.user.fetch(userAccountPk)) as UserAccount;
    const stillOpen = after_.orders.some(
      (o) => isVariant(o.status, "open") && orders.some((filled) => filled.orderId === o.orderId),
    );
    const body: FillResponse = stillOpen
      ? { signature, filled: false, error: "The AMM didn't take the order. It expires within a minute." }
      : { signature, filled: true };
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
  }
}
