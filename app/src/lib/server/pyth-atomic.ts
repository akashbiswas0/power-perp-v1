import "server-only";

import type { Wallet } from "@coral-xyz/anchor";
import { HermesClient } from "@pythnetwork/hermes-client";
import { parseAccumulatorUpdateData, parsePriceFeedMessage } from "@pythnetwork/price-service-sdk";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import {
  getConfigPda,
  getRandomTreasuryId,
  getTreasuryPda,
} from "@pythnetwork/pyth-solana-receiver/address";
import { TransactionBuilder, sendTransactions } from "@pythnetwork/solana-utils";
import {
  Connection,
  type Keypair,
  type PublicKey,
  type Transaction,
  type TransactionInstruction,
  type VersionedTransaction,
} from "@solana/web3.js";

export const SOL_USD_FEED_ID = "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const SHARD_ID = 0;

/** Anchor's NodeWallet isn't in its ESM build; the Pyth SDK only needs this much of a wallet. */
export function keypairWallet(payer: Keypair): Wallet {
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

export function hermesClient(apiKey: string): HermesClient {
  return new HermesClient(process.env.HERMES_URL ?? "https://hermes.pyth.network", {
    accessToken: apiKey,
  });
}

/**
 * Drift's AMM fills a market order at once only if the oracle was posted in the order's slot or
 * later (Order::is_low_risk_for_amm), so the order transaction must carry its own price update.
 * This posts and verifies the Wormhole VAA of the latest Hermes SOL/USD update (paid by the
 * server's faucet key) and returns the push-oracle updatePriceFeed instruction with the trader as
 * payer, its only signer. Call the returned close() once the order has had time to land: it closes
 * the VAA account and refunds its rent to the server key.
 */
export async function prepareAtomicPriceUpdate(
  connection: Connection,
  serverWallet: Wallet,
  hermes: HermesClient,
  payer: PublicKey,
): Promise<{ instruction: TransactionInstruction; price: number; publishTime: number; close: () => Promise<void> }> {
  const receiver = new PythSolanaReceiver({ connection, wallet: serverWallet });
  const latest = await hermes.getLatestPriceUpdates([SOL_USD_FEED_ID], { encoding: "base64" });
  const { vaa, updates } = parseAccumulatorUpdateData(Buffer.from(latest.binary.data[0], "base64"));
  const { postInstructions, encodedVaaAddress, closeInstructions } =
    await receiver.buildPostEncodedVaaInstructions(vaa);

  const close = async () => {
    try {
      const txs = await TransactionBuilder.batchIntoVersionedTransactions(
        serverWallet.publicKey,
        connection,
        closeInstructions,
        { computeUnitPriceMicroLamports: 0 },
      );
      await sendTransactions(txs, connection, serverWallet);
    } catch (e) {
      console.error("[price] closing encoded VAA failed", e);
    }
  };

  try {
    await sendTransactions(
      await TransactionBuilder.batchIntoVersionedTransactions(
        serverWallet.publicKey,
        connection,
        postInstructions,
        { computeUnitPriceMicroLamports: 0 },
      ),
      connection,
      serverWallet,
    );
  } catch (e) {
    // Posting takes several transactions and the first creates the VAA account: if a later one
    // fails, close what was created so its rent isn't stranded.
    await close();
    throw e;
  }

  const update = updates[0]; // one feed was requested
  const feedId = parsePriceFeedMessage(update.message).feedId;
  const treasuryId = getRandomTreasuryId();
  const receiverProgram = receiver.receiver.programId;
  const instruction = await receiver.pushOracle.methods
    .updatePriceFeed({ merklePriceUpdate: update, treasuryId }, SHARD_ID, [...feedId])
    .accounts({
      payer,
      pythSolanaReceiver: receiverProgram,
      encodedVaa: encodedVaaAddress,
      config: getConfigPda(receiverProgram),
      treasury: getTreasuryPda(treasuryId, receiverProgram),
      priceFeedAccount: receiver.getPriceFeedAccountAddress(SHARD_ID, feedId),
    })
    .instruction();

  const parsed = latest.parsed?.[0]?.price;
  return {
    instruction,
    price: parsed ? Number(parsed.price) * 10 ** parsed.expo : NaN,
    publishTime: parsed?.publish_time ?? 0,
    close,
  };
}
