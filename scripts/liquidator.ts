// Liquidator for the SOL² market. Every LIQ_INTERVAL_S seconds (default 15) it loads all user
// accounts and, for each one that needs it, runs the full liquidation sequence:
//   1. liquidatePerp: takes over the SOL² position of an account below maintenance margin
//   2. liquidatePerpPnlForDeposit: if the account's losses exceed its collateral, takes its
//      deposit in exchange for the negative PnL
//   3. resolvePerpBankruptcy: if losses remain with no deposit left, the insurance fund covers
//      them (the market must be tier C or safer), then other traders through funding
// Then it closes any position it took over, so its own risk doesn't build up in a crash.
//
// The liquidator needs its own account with collateral. On first run it creates one and
// deposits LIQ_DEPOSIT_USDC of mock USDC, minted with the admin key only if it lacks the USDC.
//
//   CLUSTER=devnet   yarn liquidator          loop
//   CLUSTER=localnet yarn liquidator --once
//
// LIQUIDATOR_KEYPAIR defaults to keys/admin.json. With PYTH_API_KEY set, it posts a fresh price
// before liquidating and closes positions with an order that carries its own price update.
import { Wallet as AnchorWallet } from '@coral-xyz/anchor';
import {
	BN,
	BulkAccountLoader,
	DriftClient,
	OracleSource,
	PositionDirection,
	PublicKey,
	QUOTE_PRECISION,
	QUOTE_SPOT_MARKET_INDEX,
	User,
	Wallet,
	ZERO,
	getMarketOrderParams,
	getUserAccountPublicKeySync,
} from '@drift-labs/sdk';
import { Connection } from '@solana/web3.js';
import { getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token';
import { readFileSync } from 'fs';
import { join } from 'path';
import { hermesClient, loadKeypair, postSolPrice } from './post-pyth-price';
import { placeAndTakeWithPrice } from './pyth-atomic';

const CLUSTER = process.env.CLUSTER ?? 'devnet';
const ROOT = join(__dirname, '..');
const deployment = JSON.parse(
	readFileSync(join(ROOT, 'deployments', `${CLUSTER}.json`), 'utf8')
);
const RPC_URL = process.env.RPC_URL ?? deployment.rpcUrl;
const MARKET_INDEX = 0;
const INTERVAL_S = Number(process.env.LIQ_INTERVAL_S ?? 15);
const DEPOSIT_USDC = Number(process.env.LIQ_DEPOSIT_USDC ?? 20_000);
// take any amount of negative PnL in one call (the program limits it to what the account owes)
const MAX_PNL_TRANSFER = new BN(1_000_000_000).mul(QUOTE_PRECISION);

async function main() {
	const once = process.argv.includes('--once');
	const connection = new Connection(RPC_URL, 'confirmed');
	const liquidatorKeypair = loadKeypair(
		process.env.LIQUIDATOR_KEYPAIR ?? join(ROOT, 'keys', 'admin.json')
	);
	const usdcMint = new PublicKey(deployment.usdcMint);
	const oracle = new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle);
	const loader = new BulkAccountLoader(connection, 'confirmed', 1_000);
	const hermes = process.env.PYTH_API_KEY ? hermesClient() : undefined;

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
			// the admin key is the mock USDC mint authority: load it only when minting
			const adminKeypair = loadKeypair(join(ROOT, 'keys', 'admin.json'));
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
			const pending: { publicKey: PublicKey; user: User }[] = [];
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
				if (needsAction(user)) pending.push({ publicKey, user });
				else await user.unsubscribe();
			}

			if (pending.length > 0) {
				// liquidation checks margin against the oracle: make sure it's fresh
				if (hermes) await postSolPrice(connection, new AnchorWallet(liquidatorKeypair), hermes);
				await drift.fetchAccounts();
				for (const { publicKey, user } of pending) {
					try {
						const steps = await liquidate(drift, publicKey, user);
						if (steps.length > 0)
							console.log(`${stamp} ${publicKey.toBase58()}: ${steps.join(', ')}`);
					} catch (e) {
						console.error(
							`${stamp} liquidation of ${publicKey.toBase58()} failed: ${(e as Error).message}`
						);
					}
					await user.unsubscribe();
				}
			}

			// close what was taken over, so the liquidator doesn't carry the risk
			await drift.fetchAccounts();
			const own = drift.getUser().getPerpPosition(MARKET_INDEX);
			if (own && !own.baseAssetAmount.isZero()) {
				const sig = await placeAndTakeWithPrice(
					drift,
					connection,
					liquidatorKeypair,
					hermes,
					getMarketOrderParams({
						marketIndex: MARKET_INDEX,
						direction: own.baseAssetAmount.gt(ZERO)
							? PositionDirection.SHORT
							: PositionDirection.LONG,
						baseAssetAmount: own.baseAssetAmount.abs(),
						reduceOnly: true,
					})
				);
				console.log(
					`${stamp} closed the liquidator's position (base ${own.baseAssetAmount.toString()}): ${sig}`
				);
			}
			console.log(`${stamp} checked ${checked} user account(s)`);
		} catch (e) {
			console.error(`${stamp} liquidator error: ${(e as Error).message}`);
		}
		if (!once) await new Promise((r) => setTimeout(r, INTERVAL_S * 1000));
	} while (!once);

	await drift.unsubscribe();
}

/** Below maintenance margin with a position, bankrupt, or with losses beyond its collateral. */
function needsAction(user: User): boolean {
	const position = user.getPerpPosition(MARKET_INDEX);
	const hasPosition = !!position && !position.baseAssetAmount.isZero();
	return (
		(hasPosition && user.canBeLiquidated().canBeLiquidated) ||
		user.isBankrupt() ||
		(!!position && user.getTotalCollateral().lt(ZERO))
	);
}

/** The full sequence for one account; returns the steps taken. */
async function liquidate(
	drift: DriftClient,
	publicKey: PublicKey,
	user: User
): Promise<string[]> {
	const steps: string[] = [];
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
		steps.push(`took over base ${position.baseAssetAmount.toString()} (${sig})`);
		await user.fetchAccounts();
		await drift.fetchAccounts();
	}
	if (!user.isBankrupt() && user.getTotalCollateral().lt(ZERO)) {
		const sig = await drift.liquidatePerpPnlForDeposit(
			publicKey,
			user.getUserAccount(),
			MARKET_INDEX,
			QUOTE_SPOT_MARKET_INDEX,
			MAX_PNL_TRANSFER
		);
		steps.push(`took the deposit for negative PnL (${sig})`);
		await user.fetchAccounts();
		await drift.fetchAccounts();
	}
	if (user.isBankrupt()) {
		const sig = await drift.resolvePerpBankruptcy(
			publicKey,
			user.getUserAccount(),
			MARKET_INDEX
		);
		steps.push(`resolved bankruptcy (${sig})`);
		await user.fetchAccounts();
	}
	return steps;
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
