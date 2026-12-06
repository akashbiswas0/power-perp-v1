// Idempotent setup of the SOL² power perp on a cluster: mock USDC, Drift state, the USDC quote
// spot market 0, and the SOL² perp market 0 on a PythPullSquared oracle. Re-running is safe:
// each step checks on-chain state first. Writes deployments/<CLUSTER>.json.
//
//   CLUSTER=devnet   yarn setup        (RPC_URL defaults to https://api.devnet.solana.com)
//   CLUSTER=localnet yarn setup        (RPC_URL defaults to http://127.0.0.1:8899)
//
// Signs with keys/admin.json (Drift admin, upgrade authority and USDC mint authority). The
// mock USDC mint keypair is keys/usdc-mint.json, and keys/faucet.json is the UI faucet (a
// mock-USDC treasury plus SOL for fees); all live in the gitignored keys/ folder.
import {
	AdminClient,
	AMM_RESERVE_PRECISION,
	BASE_PRECISION,
	BN,
	BulkAccountLoader,
	ContractTier,
	DRIFT_PROGRAM_ID,
	OracleSource,
	PEG_PRECISION,
	PRICE_PRECISION,
	PublicKey,
	PythPullSquaredClient,
	QUOTE_PRECISION,
	SPOT_MARKET_RATE_PRECISION,
	SPOT_MARKET_WEIGHT_PRECISION,
	Wallet,
	ZERO,
	getDriftStateAccountPublicKey,
	getPerpMarketPublicKey,
	getSpotMarketPublicKey,
	getSpotMarketVaultPublicKey,
} from '@drift-labs/sdk';
import {
	Connection,
	Keypair,
	LAMPORTS_PER_SOL,
	SystemProgram,
	Transaction,
	sendAndConfirmTransaction,
} from '@solana/web3.js';
import {
	createMint,
	getOrCreateAssociatedTokenAccount,
	mintTo,
} from '@solana/spl-token';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

// ---- cluster / keys --------------------------------------------------------------------
const CLUSTER = process.env.CLUSTER ?? 'devnet';
const PUBLIC_RPC_URL =
	CLUSTER === 'localnet'
		? 'http://127.0.0.1:8899'
		: 'https://api.devnet.solana.com';
// RPC_URL may carry a provider API key (e.g. Helius): use it, but never print or record it.
const RPC_URL = process.env.RPC_URL ?? PUBLIC_RPC_URL;
const redactUrl = (url: string) => url.replace(/(api[-_]?key=)[^&]+/i, '$1<hidden>');
const ROOT = join(__dirname, '..');
const KEYS = join(ROOT, 'keys');

// ---- oracle -----------------------------------------------------------------------------
// Pyth's sponsored SOL/USD feed account (push oracle, shard 0), owned by Pyth's receiver
// (rec5EKMG…). The fork's oracle map accepts that owner, and PythPullSquared squares the price.
const PYTH_SOL_USD_FEED_ID =
	'0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
const SOL_USD_FEED = new PublicKey(
	'7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE'
);

// ---- SOL² market parameters (see the Phase 4 report for the reasoning) ------------------
const MARKET_INDEX = 0;
// AMM depth: 1,000 contracts of base reserve per side, sqrt_k = 1,000. At an index of ~$3,200,
// a $1k buy (~0.31 contracts) pays ~0.03% curve slippage and a $10k buy (~3.1 contracts)
// ~0.31%. Drift caps each AMM fill at 1% of the base reserve, i.e. 10 contracts (~$32k).
const AMM_DEPTH_CONTRACTS = 1_000;
const FUNDING_PERIOD_SECONDS = 3_600; // hourly funding updates
const MARGIN_RATIO_INITIAL = 2_000; // 20% → 5x max leverage (MARGIN_PRECISION 1e4)
const MARGIN_RATIO_MAINTENANCE = 1_000; // 10%
// Immediate AMM fills need the oracle posted within this many slots. Posting a Pyth update
// takes its own transactions before the trade, so allow ~12 s (default −1 = same slot only).
const ORACLE_IMMEDIATE_SLOT_DELAY = 30;
// Lets the AMM re-peg toward the oracle on fills and keeper updates. SOL² moves ~2x faster
// than SOL, and an un-pegged AMM hits the 10% mark/oracle divergence guard after a ~5% SOL move.
const CURVE_UPDATE_INTENSITY = 100;
const MARKET_NAME = 'SOL²-PERP';
// UI faucet treasury (keys/faucet.json): the web server transfers from it and pays Pyth price
// posts with it, so it never needs the admin key (upgrade authority, Drift admin, mint authority).
const FAUCET_TREASURY_USDC = 100_000_000;
const FAUCET_SOL = CLUSTER === 'devnet' ? 0.5 : 10; // devnet: ATA rent for ~200 users + fees


// ---- helpers ----------------------------------------------------------------------------
function loadOrCreateKeypair(file: string): Keypair {
	const path = join(KEYS, file);
	if (!existsSync(path)) {
		mkdirSync(KEYS, { recursive: true });
		writeFileSync(
			path,
			JSON.stringify(Array.from(Keypair.generate().secretKey)),
			{
				mode: 0o600,
			}
		);
		console.log(`created keys/${file}`);
	}
	return Keypair.fromSecretKey(
		Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')))
	);
}

const fmtUsd = (x: BN) =>
	`$${x.div(PRICE_PRECISION).toString()}.${x
		.mod(PRICE_PRECISION)
		.toString()
		.padStart(6, '0')}`;

async function main() {
	const connection = new Connection(RPC_URL, 'confirmed');
	const adminKeypair = loadOrCreateKeypair('admin.json');
	const programId = new PublicKey(DRIFT_PROGRAM_ID);
	console.log(`cluster ${CLUSTER} @ ${redactUrl(RPC_URL)}`);
	console.log(
		`program ${programId.toBase58()} | admin ${adminKeypair.publicKey.toBase58()}`
	);

	if (!(await connection.getAccountInfo(programId))?.executable) {
		throw new Error(
			`program ${programId.toBase58()} is not deployed on ${CLUSTER}`
		);
	}

	// 1. mock USDC (6 decimals), admin is mint authority
	const usdcMintKeypair = loadOrCreateKeypair('usdc-mint.json');
	const usdcMint = usdcMintKeypair.publicKey;
	if (!(await connection.getAccountInfo(usdcMint))) {
		await createMint(
			connection,
			adminKeypair,
			adminKeypair.publicKey,
			null,
			6,
			usdcMintKeypair
		);
		console.log(`created mock USDC mint ${usdcMint.toBase58()}`);
	}
	const adminUsdc = await getOrCreateAssociatedTokenAccount(
		connection,
		adminKeypair,
		usdcMint,
		adminKeypair.publicKey
	);
	if (adminUsdc.amount < BigInt(100_000 * 10 ** 6)) {
		await mintTo(
			connection,
			adminKeypair,
			usdcMint,
			adminUsdc.address,
			adminKeypair,
			1_000_000 * 10 ** 6
		);
		console.log('minted 1,000,000 mock USDC to admin');
	}

	// 1b. UI faucet: mock-USDC treasury and SOL for fees
	const faucetKeypair = loadOrCreateKeypair('faucet.json');
	const faucetUsdc = await getOrCreateAssociatedTokenAccount(
		connection,
		adminKeypair,
		usdcMint,
		faucetKeypair.publicKey
	);
	if (faucetUsdc.amount < BigInt((FAUCET_TREASURY_USDC / 10) * 10 ** 6)) {
		await mintTo(
			connection,
			adminKeypair,
			usdcMint,
			faucetUsdc.address,
			adminKeypair,
			BigInt(FAUCET_TREASURY_USDC) * BigInt(10 ** 6)
		);
		console.log(
			`minted ${FAUCET_TREASURY_USDC.toLocaleString()} mock USDC to the faucet ${faucetKeypair.publicKey.toBase58()}`
		);
	}
	const faucetLamports = await connection.getBalance(faucetKeypair.publicKey);
	if (faucetLamports < (FAUCET_SOL / 4) * LAMPORTS_PER_SOL) {
		await sendAndConfirmTransaction(
			connection,
			new Transaction().add(
				SystemProgram.transfer({
					fromPubkey: adminKeypair.publicKey,
					toPubkey: faucetKeypair.publicKey,
					lamports: Math.round(FAUCET_SOL * LAMPORTS_PER_SOL) - faucetLamports,
				})
			),
			[adminKeypair]
		);
		console.log(`topped up the faucet to ${FAUCET_SOL} SOL`);
	}

	// 2. Drift state
	const admin = new AdminClient({
		connection,
		wallet: new Wallet(adminKeypair),
		programID: programId,
		// no lookup tables: the SDK's default is upstream Drift's devnet table, which isn't ours
		marketLookupTables: [],
		opts: { commitment: 'confirmed', preflightCommitment: 'confirmed' },
		activeSubAccountId: 0,
		perpMarketIndexes: [MARKET_INDEX],
		spotMarketIndexes: [0],
		subAccountIds: [],
		oracleInfos: [
			{ publicKey: SOL_USD_FEED, source: OracleSource.PYTH_PULL_SQUARED },
		],
		accountSubscription: {
			type: 'polling',
			accountLoader: new BulkAccountLoader(connection, 'confirmed', 1_000),
		},
		txVersion: 'legacy',
	});
	const statePk = await getDriftStateAccountPublicKey(programId);
	if (!(await connection.getAccountInfo(statePk))) {
		await admin.initialize(usdcMint, true);
		console.log(`initialized Drift state ${statePk.toBase58()}`);
	}
	await admin.subscribe();

	// 3. USDC quote spot market 0 (same parameters as upstream's test helper)
	if (admin.getStateAccount().numberOfSpotMarkets === 0) {
		await admin.initializeSpotMarket(
			usdcMint,
			SPOT_MARKET_RATE_PRECISION.divn(2).toNumber(), // optimal utilization 50%
			SPOT_MARKET_RATE_PRECISION.toNumber(), // optimal rate
			SPOT_MARKET_RATE_PRECISION.toNumber(), // max rate
			PublicKey.default, // quote asset has no oracle
			OracleSource.QUOTE_ASSET,
			SPOT_MARKET_WEIGHT_PRECISION.toNumber(), // initial asset weight 1
			SPOT_MARKET_WEIGHT_PRECISION.toNumber(), // maintenance asset weight 1
			SPOT_MARKET_WEIGHT_PRECISION.toNumber(), // initial liability weight 1
			SPOT_MARKET_WEIGHT_PRECISION.toNumber(), // maintenance liability weight 1
			0 // imf factor
		);
		await admin.updateWithdrawGuardThreshold(
			0,
			new BN(10 ** 10).mul(QUOTE_PRECISION)
		);
		console.log('initialized USDC spot market 0');
		await admin.fetchAccounts();
	}

	// 4. SOL² perp market 0, AMM pegged at the current SOL² index
	if (admin.getStateAccount().numberOfMarkets === 0) {
		const index = (
			await new PythPullSquaredClient(connection).getOraclePriceData(
				SOL_USD_FEED
			)
		).price;
		const peg = index.mul(PEG_PRECISION).div(PRICE_PRECISION);
		const reserve = AMM_RESERVE_PRECISION.muln(AMM_DEPTH_CONTRACTS);
		console.log(`SOL² index ${fmtUsd(index)} → peg ${peg.toString()}`);
		await admin.initializePerpMarket(
			MARKET_INDEX,
			SOL_USD_FEED,
			reserve, // base asset reserve
			reserve, // quote asset reserve (equal → price = peg)
			new BN(FUNDING_PERIOD_SECONDS),
			peg,
			OracleSource.PYTH_PULL_SQUARED,
			ContractTier.SPECULATIVE, // 10% funding clamp, 20% max oracle confidence
			MARGIN_RATIO_INITIAL,
			MARGIN_RATIO_MAINTENANCE,
			0, // liquidator fee (upstream default)
			10_000, // insurance fund liquidation fee 1% (upstream default)
			0, // imf factor: no size-based margin scaling
			true, // active
			0, // base spread (dynamic spreads still apply)
			142_500, // max spread 14.25% (upstream default)
			ZERO, // max open interest: no cap on devnet
			ZERO, // max revenue withdraw per period
			ZERO, // quote max insurance
			BASE_PRECISION.divn(10_000), // order step size 0.0001 contracts
			PRICE_PRECISION.divn(100_000), // order tick size $0.00001
			BASE_PRECISION.divn(10_000), // min order size 0.0001 contracts (~$0.32)
			new BN(1), // concentration coef scale (upstream default)
			CURVE_UPDATE_INTENSITY,
			0, // AMM JIT intensity: off
			MARKET_NAME
		);
		console.log(`initialized perp market ${MARKET_INDEX} (${MARKET_NAME})`);
		await admin.fetchAccounts();
	}

	// 5. market / exchange config (only sends what differs)
	if (admin.getStateAccount().minPerpAuctionDuration !== 0) {
		await admin.updatePerpAuctionDuration(new BN(0)); // market orders fill against the AMM at once
		console.log('min perp auction duration → 0');
	}
	let amm = admin.getPerpMarketAccount(MARKET_INDEX).amm;
	if (amm.curveUpdateIntensity !== CURVE_UPDATE_INTENSITY) {
		await admin.updatePerpMarketCurveUpdateIntensity(
			MARKET_INDEX,
			CURVE_UPDATE_INTENSITY
		);
		console.log(`curve update intensity → ${CURVE_UPDATE_INTENSITY}`);
	}
	if (amm.oracleSlotDelayOverride !== ORACLE_IMMEDIATE_SLOT_DELAY) {
		await admin.updatePerpMarketOracleSlotDelayOverride(
			MARKET_INDEX,
			ORACLE_IMMEDIATE_SLOT_DELAY
		);
		console.log(`oracle slot delay override → ${ORACLE_IMMEDIATE_SLOT_DELAY}`);
	}
	await admin.fetchAccounts();
	const market = admin.getPerpMarketAccount(MARKET_INDEX);
	amm = market.amm;

	// 6. deployments/<cluster>.json
	const deployment = {
		cluster: CLUSTER,
		rpcUrl: PUBLIC_RPC_URL, // committed file: never the keyed RPC_URL
		programId: programId.toBase58(),
		admin: adminKeypair.publicKey.toBase58(),
		usdcMint: usdcMint.toBase58(),
		faucet: faucetKeypair.publicKey.toBase58(),
		state: statePk.toBase58(),
		spotMarkets: {
			'0': {
				symbol: 'USDC',
				address: (await getSpotMarketPublicKey(programId, 0)).toBase58(),
				vault: (await getSpotMarketVaultPublicKey(programId, 0)).toBase58(),
			},
		},
		perpMarkets: {
			[MARKET_INDEX]: {
				name: MARKET_NAME,
				address: (
					await getPerpMarketPublicKey(programId, MARKET_INDEX)
				).toBase58(),
				oracle: SOL_USD_FEED.toBase58(),
				oracleSource: 'pythPullSquared',
				pythFeedId: PYTH_SOL_USD_FEED_ID,
				pythShardId: 0,
				fundingPeriodSeconds: amm.fundingPeriod.toNumber(),
				marginRatioInitial: market.marginRatioInitial,
				marginRatioMaintenance: market.marginRatioMaintenance,
				contractTier: Object.keys(market.contractTier)[0],
				sqrtK: amm.sqrtK.toString(),
				pegMultiplier: amm.pegMultiplier.toString(),
				curveUpdateIntensity: amm.curveUpdateIntensity,
				oracleSlotDelayOverride: amm.oracleSlotDelayOverride,
			},
		},
		updatedAt: new Date().toISOString(),
	};
	mkdirSync(join(ROOT, 'deployments'), { recursive: true });
	const out = join(ROOT, 'deployments', `${CLUSTER}.json`);
	writeFileSync(out, JSON.stringify(deployment, null, 2) + '\n');
	console.log(`wrote deployments/${CLUSTER}.json`);
	console.log(JSON.stringify(deployment.perpMarkets[MARKET_INDEX], null, 2));

	await admin.unsubscribe();
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
