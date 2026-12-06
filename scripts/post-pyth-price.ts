// Posts a fresh SOL/USD price from Pyth's Hermes service into Pyth's sponsored devnet price
// feed account (shard 0, 7UVimffx…). The SOL² market reads that account with
// OracleSource.PYTH_PULL_SQUARED, so this script is what keeps its oracle fresh. It uses
// Pyth's own receiver and push-oracle programs; Drift's built-in Pyth posting instructions
// were removed upstream.
//
//   KEYPAIR=../keys/admin.json yarn post:price              post once and report the cost
//   KEYPAIR=../keys/admin.json yarn post:price --loop 30    post every 30 s (keeper mode)
//   RPC_URL overrides https://api.devnet.solana.com, HERMES_URL overrides https://hermes.pyth.network
//   PYTH_API_KEY is required (Hermes needs a key since Aug 2026); put it in scripts/.env
import { Wallet } from '@coral-xyz/anchor';
import { HermesClient } from '@pythnetwork/hermes-client';
import { PythSolanaReceiver } from '@pythnetwork/pyth-solana-receiver';
import { sendTransactions } from '@pythnetwork/solana-utils';
import { Connection, Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { readFileSync } from 'fs';

export const SOL_USD_FEED_ID =
	'0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d'; // Crypto.SOL/USD (Hermes)
export const SHARD_ID = 0;

/**
 * Since Aug 26, 2026 Hermes requires a Pyth API key on every price-update request
 * (Authorization: Bearer). Keep the key in scripts/.env (gitignored) or the environment.
 * Never put it in browser code.
 */
export function hermesClient(): HermesClient {
	const apiKey = process.env.PYTH_API_KEY;
	if (!apiKey) {
		throw new Error(
			'PYTH_API_KEY is not set. Hermes requires a Pyth API key (free trial: https://app.pyth.com/signup)'
		);
	}
	return new HermesClient(
		process.env.HERMES_URL ?? 'https://hermes.pyth.network',
		{ accessToken: apiKey }
	);
}

export function loadKeypair(path: string): Keypair {
	return Keypair.fromSecretKey(
		Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')))
	);
}

/** Fetch the latest signed SOL/USD update from Hermes and write it to the sponsored feed account. */
export async function postSolPrice(
	connection: Connection,
	wallet: Wallet,
	hermes: HermesClient,
	priorityFeeMicroLamports = 0
): Promise<string[]> {
	const receiver = new PythSolanaReceiver({ connection, wallet });
	const update = await hermes.getLatestPriceUpdates([SOL_USD_FEED_ID], {
		encoding: 'base64',
	});
	const builder = receiver.newTransactionBuilder({ closeUpdateAccounts: true });
	await builder.addUpdatePriceFeed(update.binary.data, SHARD_ID);
	const txs = await builder.buildVersionedTransactions({
		computeUnitPriceMicroLamports: priorityFeeMicroLamports,
	});
	return sendTransactions(txs, connection, wallet);
}

async function describeFeed(
	receiver: PythSolanaReceiver,
	connection: Connection
) {
	const feed = await receiver.fetchPriceFeedAccount(SHARD_ID, SOL_USD_FEED_ID);
	if (!feed) return 'not found';
	const price =
		feed.priceMessage.price.toNumber() * 10 ** feed.priceMessage.exponent;
	const ageSlots = (await connection.getSlot()) - feed.postedSlot.toNumber();
	return `$${price.toFixed(
		4
	)} posted slot ${feed.postedSlot.toString()} (${ageSlots} slots ago), publish time ${new Date(
		feed.priceMessage.publishTime.toNumber() * 1000
	).toISOString()}`;
}

async function main() {
	const rpcUrl = process.env.RPC_URL ?? 'https://api.devnet.solana.com';
	const keypairPath = process.env.KEYPAIR ?? '../keys/admin.json';
	const loopIdx = process.argv.indexOf('--loop');
	const loopSeconds = loopIdx > 0 ? Number(process.argv[loopIdx + 1]) : 0;

	const connection = new Connection(rpcUrl, 'confirmed');
	const wallet = new Wallet(loadKeypair(keypairPath));
	const hermes = hermesClient();
	const receiver = new PythSolanaReceiver({ connection, wallet });

	console.log(`payer      : ${wallet.publicKey.toBase58()}`);
	console.log(
		`feed acct  : ${receiver
			.getPriceFeedAccountAddress(SHARD_ID, SOL_USD_FEED_ID)
			.toBase58()} (shard ${SHARD_ID})`
	);
	console.log(`before     : ${await describeFeed(receiver, connection)}`);

	do {
		const balanceBefore = await connection.getBalance(wallet.publicKey);
		const sigs = await postSolPrice(connection, wallet, hermes);
		const balanceAfter = await connection.getBalance(wallet.publicKey);
		console.log(
			`posted     : ${sigs.length} tx(s), cost ${(
				(balanceBefore - balanceAfter) /
				LAMPORTS_PER_SOL
			).toFixed(6)} SOL, last ${sigs[sigs.length - 1]}`
		);
		console.log(`after      : ${await describeFeed(receiver, connection)}`);
		if (loopSeconds > 0)
			await new Promise((r) => setTimeout(r, loopSeconds * 1000));
	} while (loopSeconds > 0);
}

if (require.main === module) {
	main().catch((e) => {
		console.error(e);
		process.exit(1);
	});
}
