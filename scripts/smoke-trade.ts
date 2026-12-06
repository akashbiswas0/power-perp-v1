// Smoke test for a deployed SOL² market: two traders (keys/trader-a.json long, keys/trader-b.json
// short) are funded with SOL for fees and mock USDC, open Drift accounts with collateral, and
// trade SMOKE_USD of notional each against the AMM via placeAndTakePerpOrder.
//
//   CLUSTER=localnet yarn smoke:trade
//   CLUSTER=devnet   yarn smoke:trade      (posts a fresh Pyth price first if PYTH_API_KEY is set)
import { Wallet as AnchorWallet } from '@coral-xyz/anchor';
import {
	BASE_PRECISION,
	BN,
	BulkAccountLoader,
	DriftClient,
	OracleSource,
	PRICE_PRECISION,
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
import { hermesClient, loadKeypair, postSolPrice } from './post-pyth-price';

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

async function main() {
	const connection = new Connection(RPC_URL, 'confirmed');
	const admin = loadKeypair(join(ROOT, 'keys', 'admin.json'));
	const usdcMint = new PublicKey(deployment.usdcMint);
	const oracle = new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle);

	if (process.env.PYTH_API_KEY) {
		await postSolPrice(connection, new AnchorWallet(admin), hermesClient());
		console.log('posted a fresh SOL/USD price');
	}

	const traders: {
		name: string;
		direction: PositionDirection;
		drift: DriftClient;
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
		traders.push({ name, direction, drift });
	}

	for (const { name, direction, drift } of traders) {
		await drift.fetchAccounts();
		const index = drift.getOracleDataForPerpMarket(MARKET_INDEX).price;
		const baseAssetAmount = new BN(SMOKE_USD)
			.mul(PRICE_PRECISION)
			.mul(BASE_PRECISION)
			.div(index)
			.div(BASE_PRECISION.divn(10_000)) // round to the 0.0001-contract step size
			.mul(BASE_PRECISION.divn(10_000));
		const sig = await drift.placeAndTakePerpOrder(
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
