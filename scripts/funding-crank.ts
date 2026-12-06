// Keeper for the SOL² market. Each iteration:
//   1. posts a fresh SOL/USD price from Hermes (only if PYTH_API_KEY is set)
//   2. cranks update_amms: keeps the AMM re-pegged toward the oracle and its mark/oracle TWAPs
//      accruing. Drift also refuses funding updates when the AMM hasn't been updated within
//      funding_period slots.
//   3. calls updateFundingRate once Drift's on-the-hour funding window opens
//
//   CLUSTER=devnet   yarn crank              loop every 60 s (CRANK_INTERVAL_S overrides)
//   CLUSTER=localnet yarn crank --once
//
// Signs with KEEPER_KEYPAIR (default keys/admin.json); all three instructions are permissionless.
import { Wallet as AnchorWallet } from '@coral-xyz/anchor';
import {
	BulkAccountLoader,
	DriftClient,
	FUNDING_RATE_PRECISION,
	OracleSource,
	PRICE_PRECISION,
	PublicKey,
	Wallet,
	calculateReservePrice,
} from '@drift-labs/sdk';
import { Connection } from '@solana/web3.js';
import { readFileSync } from 'fs';
import { join } from 'path';
import { hermesClient, loadKeypair, postSolPrice } from './post-pyth-price';

const CLUSTER = process.env.CLUSTER ?? 'devnet';
const ROOT = join(__dirname, '..');
const deployment = JSON.parse(
	readFileSync(join(ROOT, 'deployments', `${CLUSTER}.json`), 'utf8')
);
const RPC_URL = process.env.RPC_URL ?? deployment.rpcUrl;
const MARKET_INDEX = 0;
const INTERVAL_S = Number(process.env.CRANK_INTERVAL_S ?? 60);

/** Port of Drift's on_the_hour_update (programs/drift/src/math/helpers.rs). */
export function secondsUntilFunding(
	now: number,
	lastTs: number,
	period: number
): number {
	const sinceLast = now - lastTs;
	let wait = period;
	if (period > 1) {
		const lastDelay = ((lastTs % period) + period) % period;
		if (lastDelay !== 0) {
			const maxDelayForNext = Math.floor(period / 3);
			const twoPeriods = period * 2;
			wait =
				lastDelay > maxDelayForNext
					? twoPeriods - lastDelay
					: period - lastDelay;
			if (wait > twoPeriods) wait -= period;
		}
	}
	return Math.max(0, wait - sinceLast);
}

async function main() {
	const once = process.argv.includes('--once');
	const connection = new Connection(RPC_URL, 'confirmed');
	const keeper = loadKeypair(
		process.env.KEEPER_KEYPAIR ?? join(ROOT, 'keys', 'admin.json')
	);
	const oracle = new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle);
	const drift = new DriftClient({
		connection,
		wallet: new Wallet(keeper),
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
	const hermes = process.env.PYTH_API_KEY ? hermesClient() : undefined;
	if (!hermes) {
		console.warn(
			'PYTH_API_KEY not set: not posting prices; relying on Pyth sponsored updates'
		);
	}

	do {
		const stamp = new Date().toISOString().slice(11, 19);
		try {
			if (hermes) {
				await postSolPrice(connection, new AnchorWallet(keeper), hermes);
			}
			await drift.updateAMMs([MARKET_INDEX]);
			await drift.fetchAccounts();

			const market = drift.getPerpMarketAccount(MARKET_INDEX);
			const slot = await connection.getSlot();
			// The RPC can throw "Block not available" for the newest slot (a server next to it asks
			// too soon): fall back to the server clock rather than skip the funding check.
			const now =
				(await connection.getBlockTime(slot).catch(() => null)) ?? Math.floor(Date.now() / 1000);
			const wait = secondsUntilFunding(
				now,
				market.amm.lastFundingRateTs.toNumber(),
				market.amm.fundingPeriod.toNumber()
			);
			if (wait === 0) {
				await drift.updateFundingRate(MARKET_INDEX, oracle);
				await drift.fetchAccounts();
				console.log(`${stamp} funding updated`);
			}

			const amm = drift.getPerpMarketAccount(MARKET_INDEX).amm;
			const oracleData = drift.getOracleDataForPerpMarket(MARKET_INDEX);
			const mark = calculateReservePrice(
				drift.getPerpMarketAccount(MARKET_INDEX),
				drift.getMMOracleDataForPerpMarket(MARKET_INDEX)
			);
			const index = oracleData.price.toNumber() / PRICE_PRECISION.toNumber();
			const premiumPct =
				(mark.toNumber() / oracleData.price.toNumber() - 1) * 100;
			const fundingPctPerHour =
				(amm.lastFundingRate.toNumber() /
					FUNDING_RATE_PRECISION.toNumber() /
					(amm.historicalOracleData.lastOraclePriceTwap.toNumber() /
						PRICE_PRECISION.toNumber())) *
				100;
			console.log(
				`${stamp} SOL² index $${index.toFixed(
					4
				)} | mark premium ${premiumPct.toFixed(3)}% | ` +
					`oracle age ${slot - oracleData.slot.toNumber()} slots | ` +
					`last funding ${fundingPctPerHour.toFixed(
						5
					)}%/h | next funding in ${wait} s`
			);
		} catch (e) {
			console.error(`${stamp} crank error: ${(e as Error).message}`);
		}
		if (!once) await new Promise((r) => setTimeout(r, INTERVAL_S * 1000));
	} while (!once);

	await drift.unsubscribe();
}

if (require.main === module) {
	main().catch((e) => {
		console.error(e);
		process.exit(1);
	});
}
