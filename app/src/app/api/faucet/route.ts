import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { clientIp, rateLimit, undoRateLimit } from "@/lib/server/rate-limit";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  FAUCET_USDC,
  SetupError,
  getCluster,
  getServerRpcUrl,
  loadDeployment,
  loadFaucetKeypair,
  publicDeployment,
} from "@/lib/server/env";

const USDC_DECIMALS = 6;
const COOLDOWN_MS = 30_000;
const IP_LIMIT = 10; // faucet sends per visitor per 10 minutes, on public deployments
const lastRequest = new Map<string, number>();

/**
 * POST /api/faucet { owner } → sends FAUCET_USDC mock USDC from the faucet treasury
 * (keys/faucet.json) to the owner's token account, creating it if needed. On localnet it also
 * airdrops SOL for fees. The server signs with the faucet key only, never the admin key.
 */
export async function POST(request: Request) {
  let owner: PublicKey;
  try {
    const body = (await request.json()) as { owner?: string };
    owner = new PublicKey(body.owner ?? "");
    getAssociatedTokenAddressSync(PublicKey.default, owner); // rejects off-curve (PDA) owners
  } catch {
    return Response.json({ error: "Send { owner: <wallet address> }." }, { status: 400 });
  }

  // The wallet's cooldown first: a request it turns away mustn't use up the visitor's quota.
  const key = owner.toBase58();
  const waitMs = (lastRequest.get(key) ?? 0) + COOLDOWN_MS - Date.now();
  if (waitMs > 0) {
    return Response.json(
      { error: `Faucet used recently. Try again in ${Math.ceil(waitMs / 1000)} s.` },
      { status: 429 },
    );
  }

  // Per visitor (IP): several people on one network (a venue's Wi-Fi) share it. A request that
  // sends nothing gives its hit back (undoRateLimit below).
  const ipKey = `faucet:${clientIp(request)}`;
  if (publicDeployment()) {
    const wait = rateLimit(ipKey, IP_LIMIT, 10 * 60_000);
    if (wait > 0) {
      return Response.json(
        { error: `Faucet limit reached. Try again in ${Math.ceil(wait / 60_000)} min.` },
        { status: 429 },
      );
    }
  }
  lastRequest.set(key, Date.now());
  if (lastRequest.size > 1_000) {
    // forget wallets whose cooldown is over, so the map doesn't grow without bound
    for (const [k, t] of lastRequest) if (Date.now() - t >= COOLDOWN_MS) lastRequest.delete(k);
  }

  try {
    const cluster = getCluster();
    const deployment = loadDeployment(cluster);
    const faucet = loadFaucetKeypair();
    const connection = new Connection(getServerRpcUrl(cluster, deployment), "confirmed");
    const mint = new PublicKey(deployment.usdcMint);

    if (cluster === "localnet" && (await connection.getBalance(owner)) < 0.5 * LAMPORTS_PER_SOL) {
      const airdrop = await connection.requestAirdrop(owner, 2 * LAMPORTS_PER_SOL);
      await connection.confirmTransaction(airdrop, "confirmed");
    }

    const source = getAssociatedTokenAddressSync(mint, faucet.publicKey);
    const destination = getAssociatedTokenAddressSync(mint, owner);
    if (publicDeployment()) {
      // one faucet's worth per wallet at a time: a chain read, so it holds across server instances
      const held = await connection.getTokenAccountBalance(destination).catch(() => null);
      if (held && Number(held.value.amount) >= FAUCET_USDC * 10 ** USDC_DECIMALS) {
        lastRequest.delete(key);
        undoRateLimit(ipKey);
        return Response.json(
          { error: `This wallet already has ${FAUCET_USDC.toLocaleString("en-US")}+ test USDC.` },
          { status: 429 },
        );
      }
    }
    const tx = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(faucet.publicKey, destination, owner, mint),
      createTransferCheckedInstruction(
        source,
        mint,
        destination,
        faucet.publicKey,
        BigInt(FAUCET_USDC) * BigInt(10 ** USDC_DECIMALS),
        USDC_DECIMALS,
      ),
    );
    const signature = await sendAndConfirmTransaction(connection, tx, [faucet], {
      commitment: "confirmed",
    });
    return Response.json({ signature, amount: FAUCET_USDC });
  } catch (e) {
    lastRequest.delete(key);
    if (publicDeployment()) undoRateLimit(ipKey);
    const message = e instanceof Error ? e.message : String(e);
    console.error("[faucet]", e);
    return Response.json(
      {
        error:
          e instanceof SetupError
            ? message
            : /insufficient|0x1\b/i.test(message)
              ? "The faucet treasury is empty. Rerun `yarn setup` in scripts/ to refill it."
              : `Faucet transaction failed: ${message.slice(0, 200)}`,
      },
      { status: 500 },
    );
  }
}
