// Keeper for the SOL² market. Each iteration (one starts every 45 s, counted from the start of
// the previous one, so a slow round doesn't stretch the gap between mark samples):
//   1. posts a fresh SOL/USD price from Hermes (only if PYTH_API_KEY is set)
//   2. samples the mark's average with update_perp_bid_ask_twap. That also re-pegs the AMM and
//      settles funding when the hour comes, so funding reflects the whole hour's prices rather
//      than the moment of settlement. The program accepts it only from a keeper with 1,000 USDC
//      staked in the insurance fund (scripts/risk-settings.ts stakes it). Samples must stay under
//      60 s apart: further apart, the program pulls the mark's average toward the oracle's.
//      Without the stake, or when the mark's average hasn't moved, it cranks update_amms instead.
//   3. calls updateFundingRate if the funding window is open and step 2 didn't settle it
//
//   CLUSTER=devnet   yarn crank              loop every 45 s (CRANK_INTERVAL_S overrides)
//   CLUSTER=localnet yarn crank --once
//
// Signs with KEEPER_KEYPAIR (default keys/admin.json); all these instructions are permissionless.
import { Wallet as AnchorWallet } from '@coral-xyz/anchor';
import {
	BulkAccountLoader,
	DriftClient,
	FUNDING_RATE_PRECISION,
	OracleSource,
	PRICE_PRECISION,
	PublicKey,
	QUOTE_PRECISION,
	Wallet,
	calculateReservePrice,
	getSquaredIndexCarryInfo,
	getUserStatsAccountPublicKey,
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
const INTERVAL_S = Number(process.env.CRANK_INTERVAL_S ?? 45);
// update_perp_bid_ask_twap's requirement (programs/drift/src/instructions/keeper.rs)
const MIN_IF_STAKE = QUOTE_PRECISION.muln(1000);

/** Milliseconds to wait before the next round: rounds start every interval, however long one takes. */
export function delayUntilNextRound(startedMs: number, nowMs: number, intervalMs: number): number {
	return Math.max(0, startedMs + intervalMs - nowMs);
}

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

	const stats = await drift.program.account.userStats.fetchNullable(
		getUserStatsAccountPublicKey(drift.program.programId, keeper.publicKey)
	);
	const canSample = !!stats && (stats.ifStakedQuoteAssetAmount as typeof MIN_IF_STAKE).gte(MIN_IF_STAKE);
	console.log(
		canSample
			? 'sampling the mark average every iteration (keeper has the insurance fund stake)'
			: 'keeper has no 1,000 USDC insurance fund stake: cranking update_amms only (run scripts/risk-settings.ts)'
	);
	if (!hermes) {
		console.warn(
			'PYTH_API_KEY not set: not posting prices; relying on Pyth sponsored updates'
		);
	}

	do {
		const started = Date.now();
		const stamp = new Date(started).toISOString().slice(11, 19);
		try {
			if (hermes) {
				await postSolPrice(connection, new AnchorWallet(keeper), hermes);
			}
			const fundedBefore = drift.getPerpMarketAccount(MARKET_INDEX).amm.lastFundingRateTs.toNumber();
			let sampled = false;
			if (canSample) {
				try {
					await drift.updatePerpBidAskTwap(MARKET_INDEX, []);
					sampled = true;
				} catch (e) {
					// "unchanged" within 60 s is harmless: re-peg with update_amms instead
					if (!/CantUpdatePerpBidAskTwap|0x186d/.test(`${(e as Error).message} ${((e as { logs?: string[] }).logs ?? []).join(' ')}`))
						console.error(`${stamp} mark sampling failed: ${(e as Error).message}`);
				}
			}
			if (!sampled) await drift.updateAMMs([MARKET_INDEX]);
			await drift.fetchAccounts();
			if (drift.getPerpMarketAccount(MARKET_INDEX).amm.lastFundingRateTs.toNumber() !== fundedBefore) {
				// the sampling call settles funding itself when the hour comes
				console.log(`${stamp} funding updated (with the mark sample)`);
			}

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
			const carry = getSquaredIndexCarryInfo(drift.getPerpMarketAccount(MARKET_INDEX));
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
					`last funding ${fundingPctPerHour.toFixed(5)}%/h | ` +
					`SOL vol ${(carry.volatility * 100).toFixed(1)}% → carry ${(carry.annualRate * 100).toFixed(1)}%/yr | ` +
					`${sampled ? 'mark sampled' : 'amm cranked'} | next funding in ${wait} s`
			);
		} catch (e) {
			console.error(`${stamp} crank error: ${(e as Error).message}`);
		}
		if (!once) {
			const delay = delayUntilNextRound(started, Date.now(), INTERVAL_S * 1000);
			if (delay === 0) {
				console.warn(
					`${stamp} this round took ${((Date.now() - started) / 1000).toFixed(1)} s, longer than the ${INTERVAL_S} s interval: starting the next one now`
				);
			}
			await new Promise((r) => setTimeout(r, delay));
		}
	} while (!once);

	await drift.unsubscribe();
}

if (require.main === module) {
	main().catch((e) => {
		console.error(e);
		process.exit(1);
	});
}
