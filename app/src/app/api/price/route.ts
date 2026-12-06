import { getUserAccountPublicKeySync } from "@drift-labs/sdk";
import { Connection, PublicKey } from "@solana/web3.js";
import { after } from "next/server";
import { getCluster, getServerRpcUrl, loadDeployment, loadFaucetKeypair, publicDeployment } from "@/lib/server/env";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";
import { hermesClient, keypairWallet, prepareAtomicPriceUpdate } from "@/lib/server/pyth-atomic";

export type PriceUpdateInstructionJson = {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  /** base64 */
  data: string;
  price: number;
  publishTime: number;
};

/**
 * POST /api/price { payer } → a Pyth push-oracle updatePriceFeed instruction (payer = the
 * trader, its only signer) carrying the latest Hermes SOL/USD price, for the trader's order
 * transaction. The server posts and verifies the VAA with its faucet key; PYTH_API_KEY stays here.
 * The VAA account is closed CLOSE_AFTER_MS after the response (after(): the host keeps the function
 * alive for it), which leaves the order plenty of time to land.
 */
const CLOSE_AFTER_MS = 30_000;
export const maxDuration = 60;
export async function POST(request: Request) {
  const apiKey = process.env.PYTH_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "PYTH_API_KEY is not set on the server, so it can't post prices" },
      { status: 501 },
    );
  }
  let payer: PublicKey;
  try {
    const body = (await request.json()) as { payer?: string };
    payer = new PublicKey(body.payer ?? "");
  } catch {
    return Response.json({ error: "Send { payer: <wallet address> }." }, { status: 400 });
  }

  if (publicDeployment()) {
    const wait = rateLimit(`price:${clientIp(request)}`, 30, 10 * 60_000);
    if (wait > 0) {
      return Response.json(
        { error: `Too many price requests. Try again in ${Math.ceil(wait / 1000)} s.` },
        { status: 429 },
      );
    }
  }

  try {
    const cluster = getCluster();
    const deployment = loadDeployment(cluster);
    const connection = new Connection(getServerRpcUrl(cluster, deployment), "confirmed");
    if (publicDeployment()) {
      // price posts cost the server SOL: only for wallets that have a trading account (made by a deposit)
      const userAccount = getUserAccountPublicKeySync(new PublicKey(deployment.programId), payer, 0);
      if (!(await connection.getAccountInfo(userAccount))) {
        return Response.json({ error: "Deposit first: prices are posted for wallets with an account." }, { status: 403 });
      }
    }
    const { instruction, price, publishTime, close } = await prepareAtomicPriceUpdate(
      connection,
      keypairWallet(loadFaucetKeypair()),
      hermesClient(apiKey),
      payer,
    );
    after(async () => {
      await new Promise((resolve) => setTimeout(resolve, CLOSE_AFTER_MS));
      await close();
    });
    const body: PriceUpdateInstructionJson = {
      programId: instruction.programId.toBase58(),
      keys: instruction.keys.map((k) => ({
        pubkey: k.pubkey.toBase58(),
        isSigner: k.isSigner,
        isWritable: k.isWritable,
      })),
      data: instruction.data.toString("base64"),
      price,
      publishTime,
    };
    return Response.json(body);
  } catch (e) {
    console.error("[price]", e);
    const message = e instanceof Error ? e.message : String(e);
    return Response.json(
      {
        error: /401|403|unauthori[sz]ed|forbidden/i.test(message)
          ? "Hermes rejected the Pyth API key"
          : message.slice(0, 200),
      },
      { status: 502 },
    );
  }
}
