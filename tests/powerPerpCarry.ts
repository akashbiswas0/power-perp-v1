// power-perp fork: the SOL² funding upgrade, end to end in bankrun on the real program.
//
// Covers the measured-volatility carry (math/carry.rs), the keeper that samples the mark's average
// every 45 s (update_perp_bid_ask_twap), and the risk settings that go with them: tier C so the
// insurance fund can cover bad debt, the open-interest cap, size-based margin and a complete
// liquidation (position, then PnL against the deposit, then bankruptcy).
//
// Every funding update is checked against the SDK's mirror of the program's math, integer for integer.
import * as anchor from '@coral-xyz/anchor';
import { Program } from '@coral-xyz/anchor';
import { assert } from 'chai';
import { Keypair, PublicKey } from '@solana/web3.js';
import { startAnchor } from 'solana-bankrun';

import {
	AMM_RESERVE_PRECISION,
	BASE_PRECISION,
	BN,
	ContractTier,
	OracleSource,
	PEG_PRECISION,
	PerpMarketAccount,
	PositionDirection,
	PRICE_PRECISION,
	QUOTE_PRECISION,
	TestClient,
	User,
	ZERO,
	calculateDailyCarry,
	calculateVarianceSample,
	getMarketOrderParams,
	getSquaredIndexCarryInfo,
	updateVarianceEstimate,
} from '../sdk/src';
import { TestBulkAccountLoader } from '../sdk/src/accounts/testBulkAccountLoader';
import { BankrunContextWrapper } from '../sdk/src/bankrun/bankrunConnection';
import {
	initializeQuoteSpotMarket,
	initUserAccounts,
	mockUSDCMint,
	mockUserUSDCAccount,
} from './testHelpers';
import { mockPythPullOracle, setPythPullPrice } from './powerPerpHelpers';
import driftIDL from '../sdk/src/idl/drift.json';

const FUNDING_PERIOD = 3600;

// the program's on_the_hour_update: seconds until funding can update
function timeUntilFunding(now: number, last: number, period: number) {
	const since = now - last;
	let wait = period;
	const delay = ((last % period) + period) % period;
	if (delay !== 0) {
		const two = period * 2;
		wait = delay > Math.floor(period / 3) ? two - delay : period - delay;
		if (wait > two) wait -= period;
	}
	return Math.max(0, wait - since);
}

const usd = (n: number) => new BN(Math.round(n * 1e6));
const contracts = (n: number) => new BN(Math.round(n * 1e4)).mul(new BN(1e5));
const num = (b: BN, scale = 1e6) => Number(b.toString()) / scale;
// bankrun reports program errors as hex codes: map them to names through the IDL
const ERROR_NAMES = new Map<number, string>(
	(driftIDL as { errors: { code: number; name: string }[] }).errors.map((e) => [e.code, e.name])
);
const errCode = (e: any) => {
	const s = String(e?.message ?? e) + ' ' + (e?.logs ?? []).join(' ');
	const named = s.match(/Error Code: (\w+)/)?.[1];
	if (named) return named;
	const hex = s.match(/custom program error: (0x[0-9a-fA-F]+)/)?.[1];
	if (hex) return ERROR_NAMES.get(parseInt(hex, 16)) ?? hex;
	return s.slice(0, 120);
};
async function expectError(p: Promise<unknown>, code: string) {
	try {
		await p;
	} catch (e) {
		assert.equal(errCode(e), code);
		return;
	}
	assert.fail(`expected ${code}`);
}

describe('power perp: measured-volatility carry and the 5x risk settings', () => {
	const chProgram = anchor.workspace.Drift as Program;

	let context: BankrunContextWrapper;
	let loader: TestBulkAccountLoader;
	let admin: TestClient;
	let usdcMint: Keypair;
	let oracle: PublicKey;
	let oracleInfos: { publicKey: PublicKey; source: OracleSource }[];

	let longA: TestClient, shortB: TestClient, keeper: TestClient;
	let liquidator: TestClient, staker: TestClient;
	let userA: User, userB: User, userL: User;

	const SOL_START = 100; // SOL² index $10,000
	let sol = SOL_START;

	const clients = () =>
		[admin, longA, shortB, keeper, liquidator, staker].filter(Boolean);
	async function refresh() {
		for (const c of clients()) await c.fetchAccounts();
		for (const u of [userA, userB, userL]) if (u) await u.fetchAccounts();
	}
	async function post(price: number) {
		sol = price;
		await setPythPullPrice(context, oracle, price);
	}
	async function clockNow() {
		return Number((await context.context.banksClient.getClock()).unixTimestamp);
	}
	async function market(): Promise<PerpMarketAccount> {
		await admin.fetchAccounts();
		return admin.getPerpMarketAccount(0);
	}
	async function trade(
		client: TestClient,
		direction: PositionDirection,
		baseAssetAmount: BN
	) {
		await post(sol);
		await client.fetchAccounts();
		await client.placeAndTakePerpOrder(
			getMarketOrderParams({ marketIndex: 0, direction, baseAssetAmount })
		);
		await refresh();
	}

	/** Check one funding update against the SDK's mirror of the program's math. */
	function checkFundingUpdate(before: PerpMarketAccount, after: PerpMarketAccount) {
		assert(
			after.amm.lastFundingRateTs.gt(before.amm.lastFundingRateTs),
			'funding updated'
		);
		// variance: the first update only records the price, later ones add one sample
		if (before.lastVarianceSamplePrice.isZero()) {
			assert(after.lastVarianceSamplePrice.gt(ZERO));
			assert(after.underlyingVariance.isZero());
			assert.equal(after.underlyingVarianceWeight, 0);
		} else {
			const dt = after.amm.lastFundingRateTs.sub(before.amm.lastFundingRateTs);
			const sample = calculateVarianceSample(
				before.lastVarianceSamplePrice,
				after.lastVarianceSamplePrice,
				dt
			);
			const [v, w] = updateVarianceEstimate(
				before.underlyingVariance,
				new BN(before.underlyingVarianceWeight),
				sample,
				dt
			);
			assert.equal(after.underlyingVariance.toString(), v.toString(), 'variance');
			assert.equal(after.underlyingVarianceWeight, w.toNumber(), 'weight');
		}
		// funding rate = clamp(mark twap − oracle twap + carry, ±5% a day at tier C) / 24
		const twap = after.amm.lastFundingOracleTwap;
		const carry = calculateDailyCarry(twap, after.underlyingVariance);
		const spread = after.amm.lastMarkPriceTwap.sub(twap).add(carry);
		const max = twap.divn(20);
		const clamped = BN.min(BN.max(spread, max.neg()), max);
		assert.equal(
			after.amm.lastFundingRate.toString(),
			clamped.muln(1000).divn(24).toString(),
			'funding rate'
		);
	}

	/** The premium part of the last funding rate, as a fraction per hour (the carry taken out). */
	function premiumPerHour(m: PerpMarketAccount) {
		const twap = m.amm.lastFundingOracleTwap;
		const carryRate = calculateDailyCarry(twap, m.underlyingVariance).muln(1000).divn(24);
		return num(m.amm.lastFundingRate.sub(carryRate), 1e9) / num(twap);
	}

	/**
	 * Run until the next funding update, moving SOL linearly from its current price to `solTo`.
	 * With `keeperSampling` the keeper calls update_perp_bid_ask_twap every 45 s (its last call
	 * settles funding); without it a crank calls update_amms every 10 minutes and then
	 * update_funding_rate, the way the devnet crank works today.
	 */
	async function runToFunding(solTo: number, keeperSampling: boolean) {
		const before = await market();
		const last = before.amm.lastFundingRateTs.toNumber();
		const start = await clockNow();
		const total = Math.max(1, timeUntilFunding(start, last, FUNDING_PERIOD));
		const step = keeperSampling ? 45 : 600;
		const solFrom = sol;
		let unchanged = 0;
		let after = before;
		// the bank's clock also moves with each transaction, so step by the clock, not a count
		for (let guard = 0; guard < 1000; guard++) {
			const remaining = timeUntilFunding(await clockNow(), last, FUNDING_PERIOD);
			if (remaining > 0) await context.moveTimeForward(Math.min(step, remaining));
			const progress = Math.min(1, ((await clockNow()) - start) / total);
			await post(solFrom + (solTo - solFrom) * progress);
			if (keeperSampling) {
				try {
					await keeper.updatePerpBidAskTwap(0, []);
				} catch (e) {
					// nothing to sample when the price hasn't moved within 60 s: harmless
					assert.equal(errCode(e), 'CantUpdatePerpBidAskTwap');
					unchanged++;
				}
			} else {
				await admin.updateAMMs([0]);
			}
			after = await market();
			if (!after.amm.lastFundingRateTs.eq(before.amm.lastFundingRateTs)) break; // the keeper settled it
			if (remaining === 0) {
				await post(solTo);
				await admin.updateFundingRate(0, oracle);
				after = await market();
				break;
			}
		}
		checkFundingUpdate(before, after);
		await refresh();
		return { before, after, unchanged };
	}

	before(async () => {
		const bankrun = await startAnchor('', [], []);
		context = new BankrunContextWrapper(bankrun);
		loader = new TestBulkAccountLoader(context.connection, 'processed', 1);

		usdcMint = await mockUSDCMint(context);
		oracle = await mockPythPullOracle(context, SOL_START);
		oracleInfos = [{ publicKey: oracle, source: OracleSource.PYTH_PULL_SQUARED }];

		admin = new TestClient({
			connection: context.connection.toConnection(),
			wallet: context.provider.wallet,
			programID: chProgram.programId,
			opts: { commitment: 'confirmed' },
			activeSubAccountId: 0,
			perpMarketIndexes: [0],
			spotMarketIndexes: [0],
			subAccountIds: [],
			oracleInfos,
			accountSubscription: { type: 'polling', accountLoader: loader },
		});
		await admin.initialize(usdcMint.publicKey, true);
		await admin.subscribe();
		await initializeQuoteSpotMarket(admin, usdcMint.publicKey);
		await admin.updatePerpAuctionDuration(new BN(0));

		// the devnet market's shape: 1,000 contracts of AMM depth, 20% / 10% margins (5x)
		await admin.initializePerpMarket(
			0,
			oracle,
			AMM_RESERVE_PRECISION.muln(1000),
			AMM_RESERVE_PRECISION.muln(1000),
			new BN(FUNDING_PERIOD),
			new BN(SOL_START * SOL_START).mul(PEG_PRECISION),
			OracleSource.PYTH_PULL_SQUARED,
			ContractTier.SPECULATIVE,
			2000,
			1000
		);
		await admin.updatePerpMarketCurveUpdateIntensity(0, 100);
		const adminUsdc = await mockUserUSDCAccount(
			usdcMint,
			usd(2000),
			context,
			admin.wallet.publicKey
		);
		await admin.depositIntoPerpMarketFeePool(0, usd(2000), adminUsdc.publicKey);

		const mk = async (deposit: number) => {
			const [, , cs, us] = await initUserAccounts(
				1,
				usdcMint,
				usd(deposit),
				context,
				[0],
				[0],
				oracleInfos,
				loader
			);
			return { c: cs[0] as TestClient, u: us[0] as User };
		};
		({ c: longA, u: userA } = await mk(20_000));
		({ c: shortB, u: userB } = await mk(20_000));
		({ c: keeper } = await mk(100));
		({ c: liquidator, u: userL } = await mk(500_000));
		({ c: staker } = await mk(100));
		await refresh();
	});

	after(async () => {
		for (const u of [userA, userB, userL]) await u.unsubscribe();
		for (const c of clients()) await c.unsubscribe();
	});

	it('the market starts with no estimate and no carry (as the devnet market will after the upgrade)', async () => {
		const m = await market();
		assert.equal(m.underlyingVarianceWeight, 0);
		assert(m.underlyingVariance.isZero());
		assert(m.lastVarianceSamplePrice.isZero());
	});

	it('keeper sampling needs 1,000 USDC staked in the insurance fund', async () => {
		await post(SOL_START);
		await context.moveTimeForward(60);
		await post(SOL_START);
		await expectError(keeper.updatePerpBidAskTwap(0, []), 'CantUpdatePerpBidAskTwap');

		const usdc = await mockUserUSDCAccount(usdcMint, usd(1000), context, keeper.wallet.publicKey);
		await keeper.initializeInsuranceFundStake(0);
		await keeper.addInsuranceFundStake({
			marketIndex: 0,
			amount: usd(1000),
			collateralAccountPublicKey: usdc.publicKey,
		});
		await context.moveTimeForward(60);
		await post(SOL_START + 0.05);
		await keeper.updatePerpBidAskTwap(0, []);
		const m = await market();
		assert(Math.abs(m.amm.lastMarkPriceTwapTs.toNumber() - (await clockNow())) <= 2, 'mark twap sampled now');
	});

	it('A long and B short the same size: the AMM is flat', async () => {
		await trade(longA, PositionDirection.LONG, contracts(1));
		await trade(shortB, PositionDirection.SHORT, contracts(1));
		const m = await market();
		assert(m.amm.baseAssetAmountWithAmm.isZero(), m.amm.baseAssetAmountWithAmm.toString());
	});

	it('first funding update records the price; no estimate yet, so no carry and no fixed 7.3%', async () => {
		const { after } = await runToFunding(SOL_START, true);
		assert(after.underlyingVariance.isZero());
		// the old fixed offset alone would have been 0.02%/24 = 0.000833% an hour; now the rate is
		// the premium only, and the keeper keeps that near zero with a flat price
		const ratePerHour = num(after.amm.lastFundingRate, 1e9) / num(after.amm.lastFundingOracleTwap);
		assert(Math.abs(ratePerHour) < 0.000005, `rate ${ratePerHour}`);
	});

	const hourlySol = [100.5, 100.1, 101.0, 100.3, 100.9, 100.4, 100.6, 99.9, 100.2, 100.8, 100.3, 100.7];
	it('each funding update adds a variance sample, exactly as the SDK computes it', async () => {
		for (const s of hourlySol) await runToFunding(s, true);
		const m = await market();
		const info = getSquaredIndexCarryInfo(m);
		// moves of 0.3–0.9% an hour are about 30–80% annualized volatility
		console.log(
			`after ${hourlySol.length} hours: volatility ${(info.volatility * 100).toFixed(1)}%, longs pay ${(info.annualRate * 100).toFixed(1)}% a year (${(info.dailyRate * 100).toFixed(3)}% a day), weight ${info.weight.toFixed(4)}`
		);
		assert(info.volatility > 0.3 && info.volatility < 0.9, `${info.volatility}`);
	});

	it('longs pay the carry and shorts receive it', async () => {
		// settle what earlier hours owe, so the next settlement is exactly one hour
		await longA.settleFundingPayment(await longA.getUserAccountPublicKey());
		await shortB.settleFundingPayment(await shortB.getUserAccountPublicKey());
		await refresh();
		const quoteA0 = userA.getPerpPosition(0).quoteAssetAmount;
		const quoteB0 = userB.getPerpPosition(0).quoteAssetAmount;
		const m0 = await market();
		const { after } = await runToFunding(sol, true);

		const carryPerContract = calculateDailyCarry(after.amm.lastFundingOracleTwap, after.underlyingVariance)
			.muln(1000)
			.divn(24);
		assert(carryPerContract.gt(ZERO));
		// AMM flat: both sides settle at the same rate
		assert(after.amm.cumulativeFundingRateLong.sub(m0.amm.cumulativeFundingRateLong).eq(after.amm.lastFundingRateLong));
		assert(after.amm.lastFundingRateLong.eq(after.amm.lastFundingRateShort));

		await longA.settleFundingPayment(await longA.getUserAccountPublicKey());
		await shortB.settleFundingPayment(await shortB.getUserAccountPublicKey());
		await refresh();
		const paidA = userA.getPerpPosition(0).quoteAssetAmount.sub(quoteA0);
		const receivedB = userB.getPerpPosition(0).quoteAssetAmount.sub(quoteB0);
		console.log(
			`one hour, 1 contract each: A paid ${num(paidA).toFixed(6)}, B received ${num(receivedB).toFixed(6)} USDC; carry ${num(carryPerContract, 1e9).toFixed(6)} a contract, premium ${(premiumPerHour(after) * 100).toFixed(5)}% an hour`
		);
		assert(paidA.lt(ZERO), 'long pays');
		assert(receivedB.gt(ZERO), 'short receives');
		// exactly one hour of funding on one contract: the carry plus the (small) premium
		const expected = num(after.amm.lastFundingRateLong, 1e9);
		assert(Math.abs(-num(paidA) - expected) < 0.000002, `paid ${num(paidA)} vs ${expected}`);
		assert(Math.abs(premiumPerHour(after)) * num(after.amm.lastFundingOracleTwap) < num(carryPerContract, 1e9),
			'the premium is smaller than the carry: longs pay mostly for convexity');
	});

	it('keeper sampling removes the "last hour\'s price move" error the overnight funding showed', async () => {
		// the same 2% rise within the hour, sampled two ways
		await runToFunding(sol, true); // settle at a flat price first
		const crank = await runToFunding(sol * 1.01, false); // SOL +1% → SOL² +2% within the hour
		const sampled = await runToFunding(sol * 1.01, true);
		const p1 = premiumPerHour(crank.after);
		const p2 = premiumPerHour(sampled.after);
		console.log(
			`premium part of funding, per hour: crank only ${(p1 * 100).toFixed(5)}%, keeper sampling ${(p2 * 100).toFixed(5)}%`
		);
		// crank only: the mark's average is one sample at the settlement price, about 1% above the
		// hour's index average, so funding charges ~1%/24 for nothing
		assert(p1 > 0.0002, `crank-only premium ${p1}`);
		assert(Math.abs(p2) < Math.abs(p1) / 5, `sampled ${p2} vs crank ${p1}`);
	});

	it('keepers down for two hours: funding is blocked and no sample is taken; the next update is time-scaled', async () => {
		const before = await market();
		// nothing posts prices or updates the AMM: after 3,600 slots (~24 min) the program refuses to
		// update funding (a stale price alone doesn't block it: the program relaxes staleness for funding)
		await context.moveTimeForward(2 * FUNDING_PERIOD);
		await expectError(admin.updateFundingRate(0, oracle), 'FundingWasNotUpdated');
		const still = await market();
		assert(still.amm.lastFundingRateTs.eq(before.amm.lastFundingRateTs));
		assert(still.underlyingVariance.eq(before.underlyingVariance));
		assert(still.lastVarianceSamplePrice.eq(before.lastVarianceSamplePrice));

		// keepers back: the first update covers the whole gap, and checkFundingUpdate verifies that its
		// sample was divided by the full time since the last one
		const { after } = await runToFunding(sol * 1.004, true);
		const dt = after.amm.lastFundingRateTs.sub(before.amm.lastFundingRateTs).toNumber();
		assert(dt > 2 * FUNDING_PERIOD, `dt ${dt}`);
	});

	it('one outsized move is capped at 20 sigma', async () => {
		// a calm stretch first, then a move far beyond the measured volatility
		for (let i = 0; i < 6; i++) await runToFunding(sol * (i % 2 ? 1.0005 : 0.9995), true);
		const before = await market();
		const sigmaHour = Math.sqrt(num(before.underlyingVariance, 1e9) / 8760);
		const move = Math.exp(30 * sigmaHour); // ~30 sigma for the underlying in one hour
		const { after } = await runToFunding(sol * move, true);
		const dt = after.amm.lastFundingRateTs.sub(before.amm.lastFundingRateTs);
		const raw = calculateVarianceSample(before.lastVarianceSamplePrice, after.lastVarianceSamplePrice, dt);
		const cap = before.underlyingVariance.muln(400);
		console.log(
			`hourly sigma ${(sigmaHour * 100).toFixed(3)}%: SOL ${((move - 1) * 100).toFixed(1)}% in an hour is 30 sigma; sample ${raw.toString()} capped at ${cap.toString()}`
		);
		assert(raw.gt(cap), 'the move exceeds 20 sigma');
		// checkFundingUpdate already matched the capped update exactly
		assert(after.underlyingVariance.lt(raw), 'estimate below the raw sample');
	});

	it('users net long: the AMM holds the short and receives carry', async () => {
		await trade(longA, PositionDirection.LONG, contracts(1));
		const before = await market();
		assert(before.amm.baseAssetAmountWithAmm.gt(ZERO), 'users net long');
		const { after } = await runToFunding(sol, true);
		assert(after.amm.lastFundingRateLong.gt(ZERO), 'longs pay');
		// shorts receive no more than longs pay; the AMM keeps the rest
		assert(after.amm.lastFundingRateShort.lte(after.amm.lastFundingRateLong));
	});

	it('users net short: the AMM holds the long and pays carry from its fee pool, capped', async () => {
		await trade(shortB, PositionDirection.SHORT, contracts(3));
		const before = await market();
		assert(before.amm.baseAssetAmountWithAmm.lt(ZERO), 'users net short');
		const { after } = await runToFunding(sol, true);
		// longs pay the full rate; shorts receive at most that
		assert(after.amm.lastFundingRateLong.gte(after.amm.lastFundingRateShort));
		assert(after.amm.feePool.scaledBalance.gte(ZERO));
		await trade(shortB, PositionDirection.LONG, contracts(3)); // back to flat
		await trade(longA, PositionDirection.SHORT, contracts(1));
	});

	describe('risk settings for 5x', () => {
		let victimC: TestClient, userC: User;

		before(async () => {
			// tier C lets the market claim from the insurance fund; seed it to $5,000 and let the
			// market claim all of it; 1% liquidator fee
			await admin.updatePerpMarketContractTier(0, ContractTier.C);
			const usdc = await mockUserUSDCAccount(usdcMint, usd(4000), context, staker.wallet.publicKey);
			await staker.initializeInsuranceFundStake(0);
			await staker.addInsuranceFundStake({
				marketIndex: 0,
				amount: usd(4000),
				collateralAccountPublicKey: usdc.publicKey,
			});
			const m = await market();
			await admin.updatePerpMarketMaxImbalances(
				0,
				m.unrealizedPnlMaxImbalance,
				m.insuranceClaim.maxRevenueWithdrawPerPeriod,
				usd(5000)
			);
			await admin.updatePerpMarketLiquidationFee(0, 10_000, 10_000);
			const [, , cs, us] = await initUserAccounts(1, usdcMint, usd(2000), context, [0], [0], oracleInfos, loader);
			victimC = cs[0] as TestClient;
			userC = us[0] as User;
		});

		after(async () => {
			await userC.unsubscribe();
			await victimC.unsubscribe();
		});

		it('open-interest cap: opens past it are refused, closes are not', async () => {
			// (fee pool + insurance fund) / 16.7% at this price: about 4 contracts per side
			await admin.updatePerpMarketMaxOpenInterest(0, contracts(4));
			await trade(longA, PositionDirection.LONG, contracts(2));
			await post(sol);
			await expectError(
				longA.placeAndTakePerpOrder(
					getMarketOrderParams({ marketIndex: 0, direction: PositionDirection.LONG, baseAssetAmount: contracts(3) })
				),
				'MaxOpenInterest'
			);
			await trade(longA, PositionDirection.SHORT, contracts(2)); // reducing is allowed
			await admin.updatePerpMarketMaxOpenInterest(0, contracts(20));
		});

		it('size-based margin: small positions get 5x, large ones need more', async () => {
			await admin.updatePerpMarketImfFactor(0, 20_000, 0);
			await refresh();
			const m = await market();
			const ratio = (size: number) =>
				admin.getPerpMarketAccount(0) && (() => {
					const { calculateSizePremiumLiabilityWeight } = require('../sdk/src/math/margin');
					return num(
						calculateSizePremiumLiabilityWeight(contracts(size), new BN(m.imfFactor), new BN(m.marginRatioInitial), new BN(1e4)),
						1e4
					);
				})();
			console.log(
				`initial margin: 1 contract ${(Math.max(0.2, ratio(1)) * 100).toFixed(1)}%, 4 ${(Math.max(0.2, ratio(4)) * 100).toFixed(1)}%, 9 ${(Math.max(0.2, ratio(9)) * 100).toFixed(1)}%, 16 ${(Math.max(0.2, ratio(16)) * 100).toFixed(1)}%`
			);
			assert(Math.max(0.2, ratio(1)) === 0.2, 'full 5x for 1 contract');
			assert(ratio(16) > 0.23, 'about 4.2x at 16 contracts');
		});

		it('a 5x long wiped out by a crash: liquidated, losses taken from its deposit, the insurance fund covers the rest', async () => {
			// C deposits $2,000 and goes long 4.8x at the current index
			const index = num(admin.getOracleDataForPerpMarket(0).price);
			const size = contracts(Math.floor((2000 * 4.8 * 1e4) / index) / 1e4);
			await trade(victimC, PositionDirection.LONG, size);
			await userC.fetchAccounts();
			const ifVault = admin.getSpotMarketAccount(0).insuranceFund.vault;
			const ifBefore = (await context.connection.getTokenAccount(ifVault)).amount;

			// SOL −16% in one step: SOL² −29%, a loss of ~$2,800 on $2,000 of collateral
			await post(sol * 0.84);
			await refresh();
			assert(userC.canBeLiquidated().canBeLiquidated, 'below maintenance');
			const userPk = await victimC.getUserAccountPublicKey();

			await post(sol);
			await liquidator.fetchAccounts();
			await liquidator.liquidatePerp(userPk, userC.getUserAccount(), 0, size);
			await userC.fetchAccounts();
			assert(userC.getPerpPosition(0).baseAssetAmount.isZero(), 'position taken over');

			await post(sol);
			await liquidator.fetchAccounts();
			await liquidator.liquidatePerpPnlForDeposit(userPk, userC.getUserAccount(), 0, 0, usd(1e9));
			await userC.fetchAccounts();
			assert(userC.isBankrupt(), 'deposit gone, losses remain: bankrupt');

			await post(sol);
			await liquidator.fetchAccounts();
			await liquidator.resolvePerpBankruptcy(userPk, userC.getUserAccount(), 0);
			await userC.fetchAccounts();
			assert(!userC.isBankrupt(), 'bankruptcy resolved');
			// the position is gone entirely: no size and no debt left
			const pos = userC.getPerpPosition(0);
			assert(!pos || (pos.baseAssetAmount.isZero() && pos.quoteAssetAmount.isZero()), 'no debt left');

			const ifAfter = (await context.connection.getTokenAccount(ifVault)).amount;
			const paid = Number(ifBefore - ifAfter) / 1e6;
			console.log(`insurance fund paid ${paid.toFixed(2)} USDC of the bad debt`);
			assert(paid > 0 && paid <= 5000, `insurance paid ${paid}`);
			await refresh();
			await post(sol);
			await liquidator.closePosition(0);
		});
	});
});
