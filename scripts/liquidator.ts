// Liquidator for the SOL² market. Every LIQ_INTERVAL_S seconds (default 15) it loads all user
// accounts and, for each one that needs it, runs the full liquidation sequence:
//   1. liquidatePerp: takes over the SOL² position of an account below maintenance margin
//   2. liquidatePerpPnlForDeposit: if the account's losses exceed its collateral, takes its
//      deposit in exchange for the negative PnL
//   3. resolvePerpBankruptcy: if losses remain with no deposit left, the insurance fund covers
//      them (the market must be tier C or safer), then other traders through funding
// Then it closes any position it took over, so its own risk doesn't build up in a crash. It
// closes in pieces: each one a reduce-only market order of at most one AMM fill
// (1/max_fill_reserve_fraction of the base reserve, and half of one side's room). The AMM fills
// what it can at once (a same-slot fill stops at the order's auction start price, about 1% from
// the oracle, so a large piece fills only in part) and the rest of the order is canceled in the
// same transaction; the next piece is sized from what is left. Up to LIQ_MAX_CLOSE_PIECES per
// round; the next rounds close the rest.
//
// Last, it clears expired orders. An order that expired unfilled keeps its initial margin held (a
// withdrawal sees less) until something cancels it: the owner's next order does, and so does a fill
// call on it, which the program turns into a cancel (it checks expiry first), moving the flat filler
// fee ($0.01) from the owner to the caller, as upstream keepers clear them. Only orders whose max_ts
// is EXPIRY_BUFFER_S behind the chain's clock, so the call can't fill an order late; limit orders are
// left to the owner's next order, as upstream leaves them.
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
	type AMM,
	BN,
	BulkAccountLoader,
	DriftClient,
	type Order,
	OracleSource,
	PlaceAndTakeOrderSuccessCondition,
	PositionDirection,
	PublicKey,
	QUOTE_PRECISION,
	QUOTE_SPOT_MARKET_INDEX,
	User,
	type UserAccount,
	Wallet,
	ZERO,
	getMarketOrderParams,
	getUserAccountPublicKeySync,
	isOrderExpired,
	isVariant,
	standardizeBaseAssetAmount,
} from '@drift-labs/sdk';
import { HermesClient } from '@pythnetwork/hermes-client';
import { Connection, Keypair, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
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
const MAX_CLOSE_PIECES = Number(process.env.LIQ_MAX_CLOSE_PIECES ?? 5);
// take any amount of negative PnL in one call (the program limits it to what the account owes)
const MAX_PNL_TRANSFER = new BN(1_000_000_000).mul(QUOTE_PRECISION);
// expired orders: cleared once max_ts is this many seconds behind the chain's clock, at most
// MAX_EXPIRE_PER_ROUND a round; one whose clearing failed is tried again after EXPIRE_RETRY_S
const EXPIRY_BUFFER_S = 5;
const MAX_EXPIRE_PER_ROUND = 20;
const EXPIRE_RETRY_S = 60;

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
	const expireTries = new Map<string, number>();

	do {
		const stamp = new Date().toISOString().slice(11, 19);
		try {
			await drift.fetchAccounts();
			const accounts = await drift.program.account.user.all();
			const pending: { publicKey: PublicKey; user: User }[] = [];
			const others: { publicKey: PublicKey; account: UserAccount }[] = [];
			let checked = 0;
			for (const { publicKey, account } of accounts) {
				if (publicKey.equals(liquidatorUserPk)) continue;
				others.push({ publicKey, account: account as UserAccount });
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
			await closeOwnPosition(drift, connection, liquidatorKeypair, hermes, stamp);
			// liquidation already canceled the orders of the accounts it worked on
			await clearExpiredOrders(
				drift,
				connection,
				others.filter(({ publicKey }) => !pending.some((p) => p.publicKey.equals(publicKey))),
				expireTries,
				stamp
			);
			console.log(`${stamp} checked ${checked} user account(s)`);
		} catch (e) {
			console.error(`${stamp} liquidator error: ${(e as Error).message}`);
		}
		if (!once) await new Promise((r) => setTimeout(r, INTERVAL_S * 1000));
	} while (!once);

	await drift.unsubscribe();
}

/**
 * The largest order the AMM fills at once in `direction`: the program's
 * calculate_amm_available_liquidity (programs/drift/src/math/amm.rs) at 90%, since the AMM moves
 * between this read and the fill. Rounded down to the order step.
 */
export function ammPieceSize(amm: AMM, direction: PositionDirection): BN {
	const maxFill = amm.baseAssetReserve.div(new BN(amm.maxFillReserveFraction));
	const room = isVariant(direction, 'long')
		? amm.baseAssetReserve.sub(amm.minBaseAssetReserve)
		: amm.maxBaseAssetReserve.sub(amm.baseAssetReserve);
	const onSide = BN.max(ZERO, room).divn(2); // one fill takes at most half of a side's room
	return standardizeBaseAssetAmount(
		BN.min(maxFill, onSide).muln(9).divn(10),
		amm.orderStepSize
	);
}

/**
 * Closes the liquidator's own position piece by piece: a reduce-only market order of at most
 * ammPieceSize, which keeps what the AMM fills at once and cancels the rest (PartialFill: it
 * reverts only if nothing fills). One FullFill order for the whole position reverted every round
 * once the position was more than the AMM fills at once. After each piece it reads the account
 * again (at the piece's slot or later) and sizes the next from what is left.
 * Stops after MAX_CLOSE_PIECES, on a failure, or when a piece fills nothing; the next round goes on.
 */
async function closeOwnPosition(
	drift: DriftClient,
	connection: Connection,
	signer: Keypair,
	hermes: HermesClient | undefined,
	stamp: string
): Promise<void> {
	const user = drift.getUser();
	await drift.fetchAccounts();
	for (let piece = 1; piece <= MAX_CLOSE_PIECES; piece++) {
		const own = user.getPerpPosition(MARKET_INDEX);
		if (!own || own.baseAssetAmount.isZero()) return;
		const direction = own.baseAssetAmount.gt(ZERO)
			? PositionDirection.SHORT
			: PositionDirection.LONG;
		const limit = ammPieceSize(drift.getPerpMarketAccount(MARKET_INDEX).amm, direction);
		if (limit.isZero()) {
			console.error(
				`${stamp} can't close the liquidator's position (base ${own.baseAssetAmount.toString()}): the AMM has no room on that side`
			);
			return;
		}
		const size = BN.min(own.baseAssetAmount.abs(), limit);
		let sig: string;
		try {
			sig = await placeAndTakeWithPrice(
				drift,
				connection,
				signer,
				hermes,
				getMarketOrderParams({
					marketIndex: MARKET_INDEX,
					direction,
					baseAssetAmount: size,
					reduceOnly: true,
				}),
				undefined,
				PlaceAndTakeOrderSuccessCondition.PartialFill
			);
		} catch (e) {
			console.error(
				`${stamp} closing ${size.toString()} of the liquidator's position (base ${own.baseAssetAmount.toString()}) failed: ${(e as Error).message}`
			);
			return;
		}
		// read the account and the AMM at the piece's slot or later before sizing the next one
		const landed = (await connection.getSignatureStatuses([sig])).value[0]?.slot ?? 0;
		for (let i = 0; i < 20; i++) {
			await drift.fetchAccounts();
			if ((user.getUserAccountAndSlot()?.slot ?? 0) >= landed) break;
			await new Promise((r) => setTimeout(r, 500));
		}
		const left = user.getPerpPosition(MARKET_INDEX)?.baseAssetAmount ?? ZERO;
		console.log(
			`${stamp} closing the liquidator's position, piece ${piece} (up to ${size.toString()}): base ${own.baseAssetAmount.toString()} → ${left.toString()}: ${sig}`
		);
		if (left.abs().gte(own.baseAssetAmount.abs())) {
			console.error(`${stamp} that piece didn't reduce the position: stopping until the next round`);
			return;
		}
	}
	const left = user.getPerpPosition(MARKET_INDEX)?.baseAssetAmount ?? ZERO;
	if (!left.isZero()) {
		console.log(
			`${stamp} the liquidator still holds base ${left.toString()} after ${MAX_CLOSE_PIECES} pieces: the next round closes more`
		);
	}
}

/**
 * The account's orders to clear: open perp orders, other than limit orders, whose max_ts is more
 * than bufferS seconds behind the chain's clock `now`.
 */
export function expiredOrders(
	account: UserAccount,
	now: number,
	bufferS = EXPIRY_BUFFER_S
): Order[] {
	return account.orders.filter(
		(order) =>
			isVariant(order.marketType, 'perp') &&
			!isVariant(order.orderType, 'limit') &&
			isOrderExpired(order, now - bufferS)
	);
}

/**
 * unix_timestamp from the Clock sysvar's data (slot, epoch_start_timestamp, epoch,
 * leader_schedule_epoch, unix_timestamp): the time the program compares with max_ts.
 */
export function clockUnixTimestamp(data: Buffer): number {
	return Number(data.readBigInt64LE(32));
}

/**
 * Clears expired orders (see the top of the file) with a fill call on each, which the program turns
 * into a cancel. Then reads the account again to report whether the order is gone.
 */
async function clearExpiredOrders(
	drift: DriftClient,
	connection: Connection,
	accounts: { publicKey: PublicKey; account: UserAccount }[],
	tries: Map<string, number>,
	stamp: string
): Promise<void> {
	const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
	if (!clock) throw new Error('the Clock sysvar is missing');
	const now = clockUnixTimestamp(clock.data);
	const retryBefore = Date.now() - EXPIRE_RETRY_S * 1000;
	for (const [key, at] of tries) if (at < retryBefore) tries.delete(key);
	let sent = 0;
	for (const { publicKey, account } of accounts) {
		for (const order of expiredOrders(account, now)) {
			const key = `${publicKey.toBase58()}:${order.orderId}`;
			if (tries.has(key)) continue;
			if (sent === MAX_EXPIRE_PER_ROUND) return;
			tries.set(key, Date.now());
			sent++;
			const what = `expired order #${order.orderId} of ${publicKey.toBase58()} (${now - order.maxTs.toNumber()} s past its max_ts)`;
			try {
				const sig = await drift.fillPerpOrder(publicKey, account, order);
				const after = (await drift.program.account.user.fetch(publicKey)) as UserAccount;
				const open = after.orders.some(
					(o) => o.orderId === order.orderId && isVariant(o.status, 'open')
				);
				console.log(`${stamp} ${what}: ${open ? 'still open after' : 'cleared by'} ${sig}`);
			} catch (e) {
				console.error(`${stamp} clearing ${what} failed: ${(e as Error).message}`);
			}
		}
	}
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

if (require.main === module) {
	main().catch((e) => {
		console.error(e);
		process.exit(1);
	});
}
