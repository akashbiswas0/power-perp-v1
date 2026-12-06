import type { Wallet } from "@coral-xyz/anchor";
import { HermesClient } from "@pythnetwork/hermes-client";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import { sendTransactions } from "@pythnetwork/solana-utils";
import { Connection, type Keypair, type Transaction, type VersionedTransaction } from "@solana/web3.js";
import { getCluster, getRpcUrl, loadDeployment, loadFaucetKeypair } from "@/lib/server/env";

const SOL_USD_FEED_ID = "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const SHARD_ID = 0;
/** A post this recent is fresh enough for the 30-slot oracle window; reuse it. */
const REUSE_MS = 3_000;

/** Anchor's NodeWallet isn't in its ESM build; the receiver only needs this much of it. */
function keypairWallet(payer: Keypair): Wallet {
  const sign = <T extends Transaction | VersionedTransaction>(tx: T): T => {
    if ("version" in tx) tx.sign([payer]);
    else tx.partialSign(payer);
    return tx;
  };
  return {
    payer,
    publicKey: payer.publicKey,
    signTransaction: async (tx) => sign(tx),
    signAllTransactions: async (txs) => txs.map(sign),
  } as Wallet;
}

type PostResult = { signatures: string[]; price: number; publishTime: number };

const state = globalThis as typeof globalThis & {
  __sol2Price?: { inflight?: Promise<PostResult>; last?: { at: number; result: PostResult } };
};
state.__sol2Price ??= {};

async function postFreshPrice(apiKey: string): Promise<PostResult> {
  const cluster = getCluster();
  const deployment = loadDeployment(cluster);
  const connection = new Connection(getRpcUrl(cluster, deployment), "confirmed");
  const wallet = keypairWallet(loadFaucetKeypair());
  const hermes = new HermesClient(process.env.HERMES_URL ?? "https://hermes.pyth.network", {
    accessToken: apiKey,
  });
  const update = await hermes.getLatestPriceUpdates([SOL_USD_FEED_ID], { encoding: "base64" });
  const receiver = new PythSolanaReceiver({ connection, wallet });
  const builder = receiver.newTransactionBuilder({ closeUpdateAccounts: true });
  await builder.addUpdatePriceFeed(update.binary.data, SHARD_ID);
  const txs = await builder.buildVersionedTransactions({ computeUnitPriceMicroLamports: 0 });
  const signatures = await sendTransactions(txs, connection, wallet);
  const parsed = update.parsed?.[0]?.price;
  return {
    signatures,
    price: parsed ? Number(parsed.price) * 10 ** parsed.expo : NaN,
    publishTime: parsed?.publish_time ?? 0,
  };
}

/**
 * POST /api/price → posts the latest Hermes SOL/USD update into the sponsored feed account the
 * SOL² market reads, so the next AMM fill sees a fresh oracle. Needs PYTH_API_KEY (server only;
 * Hermes has required a key since Aug 26, 2026). The faucet key pays the fees.
 */
export async function POST() {
  const apiKey = process.env.PYTH_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "PYTH_API_KEY is not set on the server, so it can't post prices" },
      { status: 501 },
    );
  }
  const s = state.__sol2Price!;
  if (s.last && Date.now() - s.last.at < REUSE_MS) {
    return Response.json({ ...s.last.result, reused: true });
  }
  s.inflight ??= postFreshPrice(apiKey)
    .then((result) => {
      s.last = { at: Date.now(), result };
      return result;
    })
    .finally(() => {
      s.inflight = undefined;
    });
  try {
    return Response.json(await s.inflight);
  } catch (e) {
    console.error("[price]", e);
    const message = e instanceof Error ? e.message : String(e);
    return Response.json(
      { error: /401|403|unauthori[sz]ed|forbidden/i.test(message) ? "Hermes rejected the Pyth API key" : message.slice(0, 200) },
      { status: 502 },
    );
  }
}
