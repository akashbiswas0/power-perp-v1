// Smoke test for a deployed SOL² market: two traders (keys/trader-a.json long, keys/trader-b.json
// short) are funded with SOL for fees and mock USDC, open Drift accounts with collateral, and
// trade SMOKE_USD of notional each against the AMM via placeAndTakePerpOrder.
//
//   CLUSTER=localnet yarn smoke:trade
//   CLUSTER=devnet   yarn smoke:trade      (with PYTH_API_KEY: each order carries its own Pyth
//                                          price update, see pyth-atomic.ts)
import { Wallet as AnchorWallet } from '@coral-xyz/anchor';
import {
	BASE_PRECISION,
	BN,
	BulkAccountLoader,
	DriftClient,
	OracleSource,
	PRICE_PRECISION,
	PlaceAndTakeOrderSuccessCondition,
	PositionDirection,
	PublicKey,
	QUOTE_PRECISION,
	Wallet,
	calculateReservePrice,
	getMarketOrderParams,
	getUserAccountPublicKeySync,
} from '@drift-labs/sdk';
import {
	Connection,
	Keypair,
	LAMPORTS_PER_SOL,
	SystemProgram,
	Transaction,
	sendAndConfirmTransaction,
} from '@solana/web3.js';
import { getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { HermesClient } from '@pythnetwork/hermes-client';
import { hermesClient, loadKeypair } from './post-pyth-price';
import { isStalePriceFailure, prepareAtomicPriceUpdate } from './pyth-atomic';

const CLUSTER = process.env.CLUSTER ?? 'devnet';
const ROOT = join(__dirname, '..');
const deployment = JSON.parse(
	readFileSync(join(ROOT, 'deployments', `${CLUSTER}.json`), 'utf8')
);
const RPC_URL = process.env.RPC_URL ?? deployment.rpcUrl;
const MARKET_INDEX = 0;
const SMOKE_USD = Number(process.env.SMOKE_USD ?? 1_000);
const COLLATERAL_USDC = Number(process.env.SMOKE_COLLATERAL_USDC ?? 2_000);
const FEE_SOL = CLUSTER === 'devnet' ? 0.05 : 1;

const usd = (x: BN, decimals = 2) =>
	(x.toNumber() / PRICE_PRECISION.toNumber()).toFixed(decimals);

function traderKeypair(name: string): Keypair {
	const path = join(ROOT, 'keys', `${name}.json`);
	if (!existsSync(path)) {
		writeFileSync(
			path,
			JSON.stringify(Array.from(Keypair.generate().secretKey)),
			{
				mode: 0o600,
			}
		);
	}
	return loadKeypair(path);
}

/**
 * Market order against the AMM, FullFill: it fills completely or the transaction reverts.
 * With Hermes, the order carries its own price update (pyth-atomic.ts) and is retried if a newer
 * price landed between preparing the update and the order (Pyth's sponsor posts every ~40 s).
 */
async function placeAndTake(
	drift: DriftClient,
	connection: Connection,
	trader: Keypair,
	hermes: HermesClient | undefined,
	orderParams: ReturnType<typeof getMarketOrderParams>
): Promise<string> {
	for (let attempt = 1; ; attempt++) {
		const pre = hermes
			? await prepareAtomicPriceUpdate(
					connection,
					new AnchorWallet(trader),
					hermes,
					trader.publicKey
			  )
			: undefined;
		try {
			const orderIx = await drift.getPlaceAndTakePerpOrderIx(
				orderParams,
				undefined,
				undefined,
				PlaceAndTakeOrderSuccessCondition.FullFill
			);
			const tx = await drift.buildTransaction(
				pre ? [pre.instruction, orderIx] : [orderIx]
			);
			// Measure against the 1,232-byte limit (the SDK sets payer and blockhash again when sending).
			const legacy = tx as Transaction;
			legacy.feePayer = trader.publicKey;
			legacy.recentBlockhash = (
				await connection.getLatestBlockhash()
			).blockhash;
			const size = legacy.serialize({
				requireAllSignatures: false,
				verifySignatures: false,
			}).length;
			console.log(
				`  order tx ${size} bytes${
					pre ? ` (with price update, $${pre.price.toFixed(4)})` : ''
				}`
			);
			const { txSig } = await drift.sendTransaction(tx, [], drift.opts);
			return txSig;
		} catch (e) {
			if (attempt >= 3 || !isStalePriceFailure(e)) throw e;
			console.log(`  attempt ${attempt}: a newer price landed first, retrying`);
		} finally {
			await pre?.close().catch(() => undefined);
		}
	}
}

async function main() {
	const connection = new Connection(RPC_URL, 'confirmed');
	const admin = loadKeypair(join(ROOT, 'keys', 'admin.json'));
	const usdcMint = new PublicKey(deployment.usdcMint);
	const oracle = new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle);

	const hermes = process.env.PYTH_API_KEY ? hermesClient() : undefined;

	const traders: {
		name: string;
		direction: PositionDirection;
		drift: DriftClient;
		kp: Keypair;
	}[] = [];
	for (const [name, direction] of [
		['trader-a', PositionDirection.LONG],
		['trader-b', PositionDirection.SHORT],
	] as const) {
		const kp = traderKeypair(name);
		if (
			(await connection.getBalance(kp.publicKey)) <
			(FEE_SOL / 2) * LAMPORTS_PER_SOL
		) {
			await sendAndConfirmTransaction(
				connection,
				new Transaction().add(
					SystemProgram.transfer({
						fromPubkey: admin.publicKey,
						toPubkey: kp.publicKey,
						lamports: FEE_SOL * LAMPORTS_PER_SOL,
					})
				),
				[admin]
			);
		}
		const drift = new DriftClient({
			connection,
			wallet: new Wallet(kp),
			programID: new PublicKey(deployment.programId),
			// no lookup tables: the SDK's default is upstream Drift's devnet table, which isn't ours
			marketLookupTables: [],
			opts: { commitment: 'confirmed', preflightCommitment: 'confirmed' },
			perpMarketIndexes: [MARKET_INDEX],
			spotMarketIndexes: [0],
			oracleInfos: [
				{ publicKey: oracle, source: OracleSource.PYTH_PULL_SQUARED },
			],
			accountSubscription: {
				type: 'polling',
				accountLoader: new BulkAccountLoader(connection, 'confirmed', 1_000),
			},
			txVersion: 'legacy',
		});
		await drift.subscribe();
		const userPk = getUserAccountPublicKeySync(
			new PublicKey(deployment.programId),
			kp.publicKey,
			0
		);
		if (!(await connection.getAccountInfo(userPk))) {
			const ata = await getOrCreateAssociatedTokenAccount(
				connection,
				kp,
				usdcMint,
				kp.publicKey
			);
			const amount = new BN(COLLATERAL_USDC).mul(QUOTE_PRECISION);
			await mintTo(
				connection,
				admin,
				usdcMint,
				ata.address,
				admin,
				BigInt(amount.toString())
			);
			await drift.initializeUserAccountAndDepositCollateral(
				amount,
				ata.address
			);
			console.log(
				`${name} ${kp.publicKey.toBase58()}: Drift account funded with ${COLLATERAL_USDC} USDC`
			);
		}
		await drift.addUser(0);
		traders.push({ name, direction, drift, kp });
	}

	for (const { name, direction, drift, kp } of traders) {
		await drift.fetchAccounts();
		const index = drift.getOracleDataForPerpMarket(MARKET_INDEX).price;
		const baseAssetAmount = new BN(SMOKE_USD)
			.mul(PRICE_PRECISION)
			.mul(BASE_PRECISION)
			.div(index)
			.div(BASE_PRECISION.divn(10_000)) // round to the 0.0001-contract step size
			.mul(BASE_PRECISION.divn(10_000));
		const sig = await placeAndTake(
			drift,
			connection,
			kp,
			hermes,
			getMarketOrderParams({
				marketIndex: MARKET_INDEX,
				direction,
				baseAssetAmount,
			})
		);
		console.log(
			`${name} ${Object.keys(direction)[0]} ${
				baseAssetAmount.toNumber() / 1e9
			} contracts: ${sig}`
		);
	}

	for (const { name, drift } of traders) {
		await drift.fetchAccounts();
		const user = drift.getUser();
		await user.fetchAccounts();
		const pos = user.getPerpPosition(MARKET_INDEX);
		const base = pos ? pos.baseAssetAmount.toNumber() / 1e9 : 0;
		const entry =
			pos && !pos.baseAssetAmount.isZero()
				? Math.abs(pos.quoteEntryAmount.toNumber() / 1e6 / base)
				: 0;
		console.log(
			`${name}: ${base} contracts @ $${entry.toFixed(
				4
			)} | unrealized PnL $${usd(
				user.getUnrealizedPNL(false, MARKET_INDEX),
				4
			)}`
		);
	}
	const d = traders[0].drift;
	const market = d.getPerpMarketAccount(MARKET_INDEX);
	console.log(
		`index $${usd(
			d.getOracleDataForPerpMarket(MARKET_INDEX).price,
			4
		)} | mark $${usd(
			calculateReservePrice(
				market,
				d.getMMOracleDataForPerpMarket(MARKET_INDEX)
			),
			4
		)}`
	);
	for (const { drift } of traders) await drift.unsubscribe();
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
