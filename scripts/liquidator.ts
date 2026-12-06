// Minimal liquidator for the SOL² market. Every LIQ_INTERVAL_S seconds it loads all Drift user
// accounts, checks which ones can be liquidated, and calls liquidatePerp on market 0 for their
// SOL² position. The liquidator takes the position over, so it needs its own Drift account
// with collateral. On first run it creates one and deposits LIQ_DEPOSIT_USDC of mock USDC.
//
//   CLUSTER=devnet   yarn liquidator          loop
//   CLUSTER=localnet yarn liquidator --once
//
// LIQUIDATOR_KEYPAIR defaults to keys/admin.json. The admin holds SOL and is the mock USDC
// mint authority, so it can fund itself.
import {
	BN,
	BulkAccountLoader,
	DriftClient,
	OracleSource,
	PublicKey,
	QUOTE_PRECISION,
	User,
	Wallet,
	getUserAccountPublicKeySync,
} from '@drift-labs/sdk';
import { Connection } from '@solana/web3.js';
import { getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token';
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
const INTERVAL_S = Number(process.env.LIQ_INTERVAL_S ?? 30);
const DEPOSIT_USDC = Number(process.env.LIQ_DEPOSIT_USDC ?? 20_000);

async function main() {
	const once = process.argv.includes('--once');
	const connection = new Connection(RPC_URL, 'confirmed');
	const liquidatorKeypair = loadKeypair(
		process.env.LIQUIDATOR_KEYPAIR ?? join(ROOT, 'keys', 'admin.json')
	);
	const adminKeypair = loadKeypair(join(ROOT, 'keys', 'admin.json'));
	const usdcMint = new PublicKey(deployment.usdcMint);
	const oracle = new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle);
	const loader = new BulkAccountLoader(connection, 'confirmed', 1_000);

	const drift = new DriftClient({
		connection,
		wallet: new Wallet(liquidatorKeypair),
		programID: new PublicKey(deployment.programId),
		// no lookup tables: the SDK's default is upstream Drift's devnet table, which isn't ours
		marketLookupTables: [],
		opts: { commitment: 'confirmed', preflightCommitment: 'confirmed' },
		perpMarketIndexes: [MARKET_INDEX],
		spotMarketIndexes: [0],
		oracleInfos: [
			{ publicKey: oracle, source: OracleSource.PYTH_PULL_SQUARED },
		],
		accountSubscription: { type: 'polling', accountLoader: loader },
		txVersion: 'legacy',
	});
	await drift.subscribe();

	// liquidator's own Drift account with collateral
	const liquidatorUserPk = getUserAccountPublicKeySync(
		new PublicKey(deployment.programId),
		liquidatorKeypair.publicKey,
		0
	);
	if (!(await connection.getAccountInfo(liquidatorUserPk))) {
		const ata = await getOrCreateAssociatedTokenAccount(
			connection,
			liquidatorKeypair,
			usdcMint,
			liquidatorKeypair.publicKey
		);
		const amount = new BN(DEPOSIT_USDC).mul(QUOTE_PRECISION);
		if (new BN(ata.amount.toString()).lt(amount)) {
			await mintTo(
				connection,
				adminKeypair,
				usdcMint,
				ata.address,
				adminKeypair,
				BigInt(amount.toString())
			);
		}
		await drift.initializeUserAccountAndDepositCollateral(amount, ata.address);
		console.log(
			`liquidator Drift account ${liquidatorUserPk.toBase58()} funded with ${DEPOSIT_USDC} USDC`
		);
	}
	await drift.addUser(0);

	do {
		const stamp = new Date().toISOString().slice(11, 19);
		try {
			await drift.fetchAccounts();
			const accounts = await drift.program.account.user.all();
			let checked = 0;
			for (const { publicKey } of accounts) {
				if (publicKey.equals(liquidatorUserPk)) continue;
				const user = new User({
					driftClient: drift,
					userAccountPublicKey: publicKey,
					accountSubscription: { type: 'polling', accountLoader: loader },
				});
				await user.subscribe();
				checked++;
				const position = user.getPerpPosition(MARKET_INDEX);
				if (
					position &&
					!position.baseAssetAmount.isZero() &&
					user.canBeLiquidated().canBeLiquidated
				) {
					const sig = await drift.liquidatePerp(
						publicKey,
						user.getUserAccount(),
						MARKET_INDEX,
						position.baseAssetAmount.abs()
					);
					console.log(
						`${stamp} liquidated ${publicKey.toBase58()} (base ${position.baseAssetAmount.toString()}): ${sig}`
					);
				}
				await user.unsubscribe();
			}
			console.log(`${stamp} checked ${checked} user account(s)`);
		} catch (e) {
			console.error(`${stamp} liquidator error: ${(e as Error).message}`);
		}
		if (!once) await new Promise((r) => setTimeout(r, INTERVAL_S * 1000));
	} while (!once);

	await drift.unsubscribe();
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
