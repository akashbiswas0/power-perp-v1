import { Connection, PublicKey } from "@solana/web3.js";
import { getCluster, getServerRpcUrl, loadDeployment, loadFaucetKeypair } from "@/lib/server/env";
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
 */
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

  try {
    const cluster = getCluster();
    const deployment = loadDeployment(cluster);
    const connection = new Connection(getServerRpcUrl(cluster, deployment), "confirmed");
    const { instruction, price, publishTime } = await prepareAtomicPriceUpdate(
      connection,
      keypairWallet(loadFaucetKeypair()),
      hermesClient(apiKey),
      payer,
    );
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
