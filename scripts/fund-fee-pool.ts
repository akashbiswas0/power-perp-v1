// Admin: deposit mock USDC into the SOL² market's AMM fee pool.
//
// The AMM pays for re-pegging toward the oracle out of this pool. When a large open-interest
// imbalance meets a fast move and the pool is too small, the program skips the re-peg
// ("repeg cost not applied for check_lower_bound=true") and then refuses funding updates
// (FundingWasNotUpdated) until the AMM can update again. A new market's pool only holds the
// fees traders have paid so far, so seed it.
//
//   CLUSTER=devnet yarn tsx --env-file-if-exists=.env fund-fee-pool.ts 2000     (USDC)
//
// Signs with keys/admin.json (the state admin and the mock USDC mint authority).
import {
	AdminClient,
	BN,
	BulkAccountLoader,
	OracleSource,
	PublicKey,
	QUOTE_PRECISION,
	Wallet,
} from '@drift-labs/sdk';
import { getAssociatedTokenAddressSync, getAccount } from '@solana/spl-token';
import { Connection } from '@solana/web3.js';
import { readFileSync } from 'fs';
import { join } from 'path';
import { loadKeypair } from './post-pyth-price';

const CLUSTER = process.env.CLUSTER ?? 'devnet';
const ROOT = join(__dirname, '..');
const deployment = JSON.parse(
	readFileSync(join(ROOT, 'deployments', `${CLUSTER}.json`), 'utf8')
);
const RPC_URL = process.env.RPC_URL ?? deployment.rpcUrl;
const MARKET_INDEX = 0;

const usdc = (v: { toString(): string }) =>
	(Number(v.toString()) / Number(QUOTE_PRECISION.toString())).toFixed(2);

async function main() {
	const amount = Number(process.argv[2]);
	if (!Number.isFinite(amount) || amount <= 0) {
		throw new Error('usage: fund-fee-pool.ts <amount in USDC>');
	}
	const connection = new Connection(RPC_URL, 'confirmed');
	const admin = loadKeypair(join(ROOT, 'keys', 'admin.json'));
	const client = new AdminClient({
		connection,
		wallet: new Wallet(admin),
		programID: new PublicKey(deployment.programId),
		marketLookupTables: [],
		opts: { commitment: 'confirmed', preflightCommitment: 'confirmed' },
		perpMarketIndexes: [MARKET_INDEX],
		spotMarketIndexes: [0],
		oracleInfos: [
			{
				publicKey: new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle),
				source: OracleSource.PYTH_PULL_SQUARED,
			},
		],
		accountSubscription: {
			type: 'polling',
			accountLoader: new BulkAccountLoader(connection, 'confirmed', 1_000),
		},
		txVersion: 'legacy',
	});
	await client.subscribe();
	const source = getAssociatedTokenAddressSync(new PublicKey(deployment.usdcMint), admin.publicKey);
	const balance = (await getAccount(connection, source)).amount;
	if (balance < BigInt(Math.round(amount * 1e6))) {
		throw new Error(`admin USDC account ${source.toBase58()} holds only ${Number(balance) / 1e6} USDC`);
	}

	const before = client.getPerpMarketAccount(MARKET_INDEX).amm;
	console.log(
		`before: total fee $${usdc(before.totalFee)} | fee minus distributions $${usdc(before.totalFeeMinusDistributions)}`
	);
	const signature = await client.depositIntoPerpMarketFeePool(
		MARKET_INDEX,
		new BN(Math.round(amount * 1e6)),
		source
	);
	await client.fetchAccounts();
	const after = client.getPerpMarketAccount(MARKET_INDEX).amm;
	console.log(
		`after:  total fee $${usdc(after.totalFee)} | fee minus distributions $${usdc(after.totalFeeMinusDistributions)}`
	);
	console.log(`deposited ${amount} USDC into the SOL² fee pool: ${signature}`);
	await client.unsubscribe();
	process.exit(0);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
