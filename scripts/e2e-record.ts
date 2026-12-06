// Phase 6 recorder: snapshots of the SOL² market and the two end-to-end wallets, appended as JSON
// lines to docs/e2e/snapshots.jsonl. Read-only: it never signs anything.
//
//   CLUSTER=devnet yarn e2e:record --label open           one snapshot
//   CLUSTER=devnet yarn e2e:record --watch-funding 2      a snapshot at every funding update (and every
//                                                         10 minutes) until 2 updates, then exit
//
// Wallets: E2E_A / E2E_B keypair files (default keys/e2e-a.json, keys/e2e-b.json); only their public
// keys are used.
import {
	BASE_PRECISION,
	BulkAccountLoader,
	DriftClient,
	FUNDING_RATE_PRECISION,
	OracleSource,
	PRICE_PRECISION,
	PublicKey,
	PythPullClient,
	QUOTE_PRECISION,
	User,
	Wallet,
	calculateBidAskPrice,
	calculateEntryPrice,
	calculateReservePrice,
	getUserAccountPublicKeySync,
} from '@drift-labs/sdk';
import { Connection, Keypair } from '@solana/web3.js';
import { appendFileSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { loadKeypair } from './post-pyth-price';

const CLUSTER = process.env.CLUSTER ?? 'devnet';
const ROOT = join(__dirname, '..');
const deployment = JSON.parse(
	readFileSync(join(ROOT, 'deployments', `${CLUSTER}.json`), 'utf8')
);
const RPC_URL = process.env.RPC_URL ?? deployment.rpcUrl;
const MARKET_INDEX = 0;
const OUT_DIR = join(ROOT, 'docs', 'e2e');
const OUT = join(OUT_DIR, 'snapshots.jsonl');
const TICK_MS = 10 * 60_000;
const POLL_MS = 30_000;

type Num = { toString(): string };
const num = (v: Num, precision: Num) =>
	Number(v.toString()) / Number(precision.toString());
const arg = (name: string) => {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : undefined;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Tracked = { name: string; authority: PublicKey; user: User };

async function snapshot(
	label: string,
	connection: Connection,
	drift: DriftClient,
	pythPull: PythPullClient,
	wallets: Tracked[]
) {
	await drift.fetchAccounts();
	for (const w of wallets) await w.user.fetchAccounts();
	const market = drift.getPerpMarketAccount(MARKET_INDEX);
	const amm = market.amm;
	const oracleKey = new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle);
	const index = drift.getOracleDataForPerpMarket(MARKET_INDEX);
	const mm = drift.getMMOracleDataForPerpMarket(MARKET_INDEX);
	const sol = await pythPull.getOraclePriceData(oracleKey);
	const [bid, ask] = calculateBidAskPrice(amm, mm, false);
	const slot = await connection.getSlot();
	const oracleTwap = num(amm.historicalOracleData.lastOraclePriceTwap, PRICE_PRECISION);
	const lastRate = num(amm.lastFundingRate, FUNDING_RATE_PRECISION);
	const record = {
		label,
		at: new Date().toISOString(),
		slot,
		chainTime: await connection.getBlockTime(slot),
		sol: num(sol.price, PRICE_PRECISION),
		index: num(index.price, PRICE_PRECISION),
		oracleSlot: index.slot.toNumber(),
		bid: num(bid, PRICE_PRECISION),
		ask: num(ask, PRICE_PRECISION),
		mark: (num(bid, PRICE_PRECISION) + num(ask, PRICE_PRECISION)) / 2,
		reserve: num(calculateReservePrice(market, mm), PRICE_PRECISION),
		markTwap: num(amm.lastMarkPriceTwap, PRICE_PRECISION),
		oracleTwap,
		funding: {
			// rates are in quote per unit of base for one funding period
			lastRate,
			lastRatePctPerPeriod: oracleTwap > 0 ? (lastRate / oracleTwap) * 100 : null,
			lastRateLong: num(amm.lastFundingRateLong, FUNDING_RATE_PRECISION),
			lastRateShort: num(amm.lastFundingRateShort, FUNDING_RATE_PRECISION),
			lastTs: amm.lastFundingRateTs.toNumber(),
			periodS: amm.fundingPeriod.toNumber(),
			cumulativeLong: num(amm.cumulativeFundingRateLong, FUNDING_RATE_PRECISION),
			cumulativeShort: num(amm.cumulativeFundingRateShort, FUNDING_RATE_PRECISION),
		},
		openInterest: {
			long: num(amm.baseAssetAmountLong, BASE_PRECISION),
			short: num(amm.baseAssetAmountShort, BASE_PRECISION),
			netUserBase: num(amm.baseAssetAmountWithAmm, BASE_PRECISION),
		},
		wallets: {} as Record<string, unknown>,
	};
	for (const w of wallets) {
		const pos = w.user.getPerpPosition(MARKET_INDEX);
		const open = pos !== undefined && !pos.baseAssetAmount.isZero();
		record.wallets[w.name] = {
			authority: w.authority.toBase58(),
			base: pos ? num(pos.baseAssetAmount, BASE_PRECISION) : 0,
			quoteAssetAmount: pos ? num(pos.quoteAssetAmount, QUOTE_PRECISION) : 0,
			quoteEntryAmount: pos ? num(pos.quoteEntryAmount, QUOTE_PRECISION) : 0,
			quoteBreakEvenAmount: pos ? num(pos.quoteBreakEvenAmount, QUOTE_PRECISION) : 0,
			entryPrice: open ? num(calculateEntryPrice(pos), PRICE_PRECISION) : null,
			lastCumulativeFundingRate: pos
				? num(pos.lastCumulativeFundingRate, FUNDING_RATE_PRECISION)
				: 0,
			settledPnl: pos ? num(pos.settledPnl, QUOTE_PRECISION) : 0,
			unrealizedPnl: num(w.user.getUnrealizedPNL(false, MARKET_INDEX), QUOTE_PRECISION),
			unsettledFunding: num(w.user.getUnrealizedFundingPNL(MARKET_INDEX), QUOTE_PRECISION),
			totalCollateral: num(w.user.getTotalCollateral(), QUOTE_PRECISION),
		};
	}
	mkdirSync(OUT_DIR, { recursive: true });
	appendFileSync(OUT, JSON.stringify(record) + '\n');
	const brief = wallets
		.map((w) => {
			const s = record.wallets[w.name] as { base: number; unrealizedPnl: number; unsettledFunding: number };
			return `${w.name} base ${s.base.toFixed(4)} pnl ${s.unrealizedPnl.toFixed(2)} funding ${s.unsettledFunding.toFixed(4)}`;
		})
		.join(' | ');
	console.log(
		`${record.at.slice(11, 19)} [${label}] SOL $${record.sol.toFixed(4)} | SOL² $${record.index.toFixed(4)} | ` +
			`mark $${record.mark.toFixed(4)} | last funding ${record.funding.lastRatePctPerPeriod?.toFixed(5)}%/period | ${brief}`
	);
}

async function main() {
	const connection = new Connection(RPC_URL, 'confirmed');
	const loader = new BulkAccountLoader(connection, 'confirmed', 0);
	const programId = new PublicKey(deployment.programId);
	const drift = new DriftClient({
		connection,
		wallet: new Wallet(Keypair.generate()), // read-only: never signs
		programID: programId,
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
		accountSubscription: { type: 'polling', accountLoader: loader },
		txVersion: 'legacy',
		skipLoadUsers: true,
	});
	await drift.subscribe();
	const pythPull = new PythPullClient(connection);

	const wallets: Tracked[] = [];
	for (const [name, file] of [
		['A', process.env.E2E_A ?? join(ROOT, 'keys', 'e2e-a.json')],
		['B', process.env.E2E_B ?? join(ROOT, 'keys', 'e2e-b.json')],
	]) {
		const authority = loadKeypair(file).publicKey;
		const userAccountPublicKey = getUserAccountPublicKeySync(programId, authority, 0);
		if (!(await connection.getAccountInfo(userAccountPublicKey))) {
			throw new Error(`wallet ${name} (${authority.toBase58()}) has no account on this market yet`);
		}
		const user = new User({
			driftClient: drift,
			userAccountPublicKey,
			accountSubscription: { type: 'polling', accountLoader: loader },
		});
		await user.subscribe();
		wallets.push({ name, authority, user });
	}

	const watch = arg('--watch-funding');
	if (!watch) {
		await snapshot(arg('--label') ?? 'manual', connection, drift, pythPull, wallets);
	} else {
		const target = Number(watch);
		let lastTs = drift.getPerpMarketAccount(MARKET_INDEX).amm.lastFundingRateTs.toNumber();
		const periodMs = drift.getPerpMarketAccount(MARKET_INDEX).amm.fundingPeriod.toNumber() * 1000;
		// never wait forever: if the crank stops, no funding update arrives
		const deadline = Date.now() + (target + 1) * periodMs + 15 * 60_000;
		await snapshot('watch-start', connection, drift, pythPull, wallets);
		let seen = 0;
		let lastSnap = Date.now();
		while (seen < target) {
			if (Date.now() > deadline) {
				throw new Error(`only ${seen} of ${target} funding updates arrived in time: is the crank running?`);
			}
			await sleep(POLL_MS);
			try {
				await drift.fetchAccounts();
				const ts = drift.getPerpMarketAccount(MARKET_INDEX).amm.lastFundingRateTs.toNumber();
				if (ts > lastTs) {
					seen += 1;
					lastTs = ts;
					await snapshot(`funding-${seen}`, connection, drift, pythPull, wallets);
					lastSnap = Date.now();
				} else if (Date.now() - lastSnap >= TICK_MS) {
					await snapshot('tick', connection, drift, pythPull, wallets);
					lastSnap = Date.now();
				}
			} catch (e) {
				console.error(`${new Date().toISOString().slice(11, 19)} read error (retrying): ${(e as Error).message}`);
			}
		}
	}
	for (const w of wallets) await w.user.unsubscribe();
	await drift.unsubscribe();
	process.exit(0);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
