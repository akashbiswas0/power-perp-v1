// Atomic oracle updates for AMM fills on a live cluster.
//
// Drift's AMM fills a market order at once only when the oracle was posted in the order's slot
// or later (Order::is_low_risk_for_amm in programs/drift/src/state/user.rs). Otherwise it needs
// the AMM to want the other side (JIT), which a balanced AMM doesn't, and the order waits for a
// filler. So the order transaction has to carry its own price update, as Drift's UI does.
//
// prepareAtomicPriceUpdate posts and verifies the Wormhole VAA of the latest Hermes SOL/USD
// update (a few transactions paid by `wallet`), then returns the Pyth push-oracle
// updatePriceFeed instruction for the caller's own transaction. That instruction's only signer
// is `payer`, so a trader can put it in front of placeAndTake and sign once.
import { Wallet } from '@coral-xyz/anchor';
import {
	DriftClient,
	MarketType,
	OptionalOrderParams,
	PlaceAndTakeOrderSuccessCondition,
} from '@drift-labs/sdk';
import { HermesClient } from '@pythnetwork/hermes-client';
import {
	parseAccumulatorUpdateData,
	parsePriceFeedMessage,
} from '@pythnetwork/price-service-sdk';
import { PythSolanaReceiver } from '@pythnetwork/pyth-solana-receiver';
import {
	getConfigPda,
	getRandomTreasuryId,
	getTreasuryPda,
} from '@pythnetwork/pyth-solana-receiver/address';
import {
	TransactionBuilder,
	sendTransactions,
} from '@pythnetwork/solana-utils';
import {
	Connection,
	Keypair,
	PublicKey,
	Transaction,
	TransactionInstruction,
} from '@solana/web3.js';
import { SHARD_ID, SOL_USD_FEED_ID } from './post-pyth-price';

export type AtomicPriceUpdate = {
	/** Push-oracle updatePriceFeed; put it right before the order in the same transaction. */
	instruction: TransactionInstruction;
	encodedVaa: PublicKey;
	price: number;
	publishTime: number;
	/** Close the encoded VAA account and refund its rent to `wallet`. */
	close: () => Promise<void>;
};

export async function prepareAtomicPriceUpdate(
	connection: Connection,
	wallet: Wallet,
	hermes: HermesClient,
	payer: PublicKey
): Promise<AtomicPriceUpdate> {
	const receiver = new PythSolanaReceiver({ connection, wallet });
	const latest = await hermes.getLatestPriceUpdates([SOL_USD_FEED_ID], {
		encoding: 'base64',
	});
	const { vaa, updates } = parseAccumulatorUpdateData(
		Buffer.from(latest.binary.data[0], 'base64')
	);
	const { postInstructions, encodedVaaAddress, closeInstructions } =
		await receiver.buildPostEncodedVaaInstructions(vaa);
	await sendTransactions(
		await TransactionBuilder.batchIntoVersionedTransactions(
			wallet.publicKey,
			connection,
			postInstructions,
			{ computeUnitPriceMicroLamports: 0 }
		),
		connection,
		wallet
	);

	const update = updates[0]; // one feed was requested
	const feedId = parsePriceFeedMessage(update.message).feedId;
	const treasuryId = getRandomTreasuryId();
	const receiverProgram = receiver.receiver.programId;
	const instruction = await receiver.pushOracle.methods
		.updatePriceFeed({ merklePriceUpdate: update, treasuryId }, SHARD_ID, [
			...feedId,
		])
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
		encodedVaa: encodedVaaAddress,
		price: parsed ? Number(parsed.price) * 10 ** parsed.expo : NaN,
		publishTime: parsed?.publish_time ?? 0,
		close: async () => {
			await sendTransactions(
				await TransactionBuilder.batchIntoVersionedTransactions(
					wallet.publicKey,
					connection,
					closeInstructions,
					{ computeUnitPriceMicroLamports: 0 }
				),
				connection,
				wallet
			);
		},
	};
}

/** Failures that a fresh price update fixes: a newer price landed first, or the AMM didn't fill. */
export function isStalePriceFailure(error: unknown): boolean {
	const text = `${(error as Error)?.message ?? error}\n${(
		(error as { logs?: string[] })?.logs ?? []
	).join('\n')}`;
	return /UpdatesNotMonotonic|PlaceAndTakeOrderSuccessConditionFailed|AMM cannot fill/i.test(
		text
	);
}

/**
 * Market order against the AMM, FullFill by default: it fills completely or the transaction
 * reverts. PartialFill keeps whatever the AMM fills at once and cancels the rest of the order in
 * the same transaction (an immediate-or-cancel; the program allows that flag only on limit
 * orders); it reverts only if nothing fills.
 * With Hermes, the order carries its own price update and is retried if a newer price landed
 * between preparing the update and the order (Pyth's sponsor posts every ~40 s). Without Hermes
 * (localnet) it's a plain placeAndTake.
 */
export async function placeAndTakeWithPrice(
	drift: DriftClient,
	connection: Connection,
	signer: Keypair,
	hermes: HermesClient | undefined,
	orderParams: OptionalOrderParams,
	log: (line: string) => void = () => undefined,
	successCondition: PlaceAndTakeOrderSuccessCondition = PlaceAndTakeOrderSuccessCondition.FullFill
): Promise<string> {
	for (let attempt = 1; ; attempt++) {
		const pre = hermes
			? await prepareAtomicPriceUpdate(
					connection,
					new Wallet(signer),
					hermes,
					signer.publicKey
			  )
			: undefined;
		try {
			const orderIx = await drift.getPlaceAndTakePerpOrderIx(
				orderParams,
				undefined,
				undefined,
				successCondition
			);
			const ixs = pre ? [pre.instruction, orderIx] : [orderIx];
			if (successCondition === PlaceAndTakeOrderSuccessCondition.PartialFill) {
				// what the AMM didn't fill stays open as a resting order: cancel it right away
				ixs.push(
					await drift.getCancelOrdersIx(
						MarketType.PERP,
						orderParams.marketIndex,
						orderParams.direction
					)
				);
			}
			const tx = await drift.buildTransaction(ixs);
			// Measure against the 1,232-byte limit (the SDK sets payer and blockhash again when sending).
			const legacy = tx as Transaction;
			legacy.feePayer = signer.publicKey;
			legacy.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
			const size = legacy.serialize({
				requireAllSignatures: false,
				verifySignatures: false,
			}).length;
			log(
				`  order tx ${size} bytes${
					pre ? ` (with price update, $${pre.price.toFixed(4)})` : ''
				}`
			);
			const { txSig } = await drift.sendTransaction(tx, [], drift.opts);
			return txSig;
		} catch (e) {
			if (attempt >= 3 || !isStalePriceFailure(e)) throw e;
			log(`  attempt ${attempt}: a newer price landed first, retrying`);
		} finally {
			await pre?.close().catch(() => undefined);
		}
	}
}
