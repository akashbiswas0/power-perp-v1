// power-perp fork, Phase 3: SOL² perp market on a PythPullSquared oracle, end to end in bankrun.
//
// Market 0 tracks the SOL² index (SOL/USD squared) and trades against Drift's AMM with
// placeAndTake. The test checks the payoff math (SOL +10% → +21%, SOL −10% → −19%), that
// longs pay shorts when the mark trades above the index, and that a short is liquidated
// when SOL rallies.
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
	PositionDirection,
	PRICE_PRECISION,
	QUOTE_PRECISION,
	TestClient,
	User,
	ZERO,
	calculateReservePrice,
	getMarketOrderParams,
	isVariant,
} from '../sdk/src';
import { TestBulkAccountLoader } from '../sdk/src/accounts/testBulkAccountLoader';
import { BankrunContextWrapper } from '../sdk/src/bankrun/bankrunConnection';
import {
	initializeQuoteSpotMarket,
	initUserAccounts,
	mockUSDCMint,
} from './testHelpers';
import { mockPythPullOracle, setPythPullPrice } from './powerPerpHelpers';

describe('power perp: SOL² market on a PythPullSquared oracle', () => {
	const chProgram = anchor.workspace.Drift as Program;

	let context: BankrunContextWrapper;
	let loader: TestBulkAccountLoader;
	let admin: TestClient;
	let usdcMint: Keypair;
	let solOracle: PublicKey;

	let longA: TestClient, shortB: TestClient, longC: TestClient;
	let liquidator: TestClient;
	let userA: User, userB: User, userC: User, userL: User;

	const SOL_START = 100; // $100 → SOL² index $10,000
	const HALF = BASE_PRECISION.divn(2); // 0.5 contracts ($5,000 at the start)
	const FUNDING_PERIOD = 3600;
	const usd = (n: number) => new BN(n).mul(QUOTE_PRECISION);
	const indexUsd = (n: number) => new BN(n).mul(PRICE_PRECISION);

	let solNow = SOL_START;

	const allClients = () => [admin, longA, shortB, longC, liquidator];
	const allUsers = () => [userA, userB, userC, userL];

	async function refresh() {
		for (const c of allClients()) if (c) await c.fetchAccounts();
		for (const u of allUsers()) if (u) await u.fetchAccounts();
	}

	/** Move SOL/USD (posted at the current slot) and refresh client caches. */
	async function setSol(price: number) {
		solNow = price;
		await setPythPullPrice(context, solOracle, price);
		await refresh();
	}

	/** Market order through placeAndTake against the AMM, with a same-slot oracle post first. */
	async function trade(
		client: TestClient,
		direction: PositionDirection,
		baseAssetAmount: BN
	) {
		await setSol(solNow);
		await client.placeAndTakePerpOrder(
			getMarketOrderParams({ marketIndex: 0, direction, baseAssetAmount })
		);
		await refresh();
	}

	const indexPrice = () => admin.getOracleDataForPerpMarket(0).price;
	const base = (u: User) => u.getPerpPosition(0)?.baseAssetAmount ?? ZERO;

	before(async () => {
		const bankrun = await startAnchor('', [], []);
		context = new BankrunContextWrapper(bankrun);
		loader = new TestBulkAccountLoader(context.connection, 'processed', 1);

		usdcMint = await mockUSDCMint(context);
		solOracle = await mockPythPullOracle(context, SOL_START);
		const oracleInfos = [
			{ publicKey: solOracle, source: OracleSource.PYTH_PULL_SQUARED },
		];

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
		await admin.updatePerpAuctionDuration(new BN(0)); // market orders fill against the AMM at once

		// AMM pegged at the SOL² index with 500 contracts of depth. Drift caps each AMM fill at 1%
		// of the base reserve (max_fill_reserve_fraction = 100), i.e. 5 contracts here.
		await admin.initializePerpMarket(
			0,
			solOracle,
			AMM_RESERVE_PRECISION.muln(500),
			AMM_RESERVE_PRECISION.muln(500),
			new BN(FUNDING_PERIOD),
			new BN(SOL_START * SOL_START).mul(PEG_PRECISION),
			OracleSource.PYTH_PULL_SQUARED,
			ContractTier.SPECULATIVE,
			2000, // initial margin 20% (5x)
			1000 // maintenance margin 10%
		);

		// A and B trade 0.5 contracts each at ~2.5x; C adds longs; L liquidates
		let clients: TestClient[], users: User[];
		[, , clients, users] = await initUserAccounts(
			2,
			usdcMint,
			usd(2000),
			context,
			[0],
			[0],
			oracleInfos,
			loader
		);
		[longA, shortB] = clients;
		[userA, userB] = users;
		[, , clients, users] = await initUserAccounts(
			1,
			usdcMint,
			usd(6000),
			context,
			[0],
			[0],
			oracleInfos,
			loader
		);
		[longC] = clients;
		[userC] = users;
		[, , clients, users] = await initUserAccounts(
			1,
			usdcMint,
			usd(20000),
			context,
			[0],
			[0],
			oracleInfos,
			loader
		);
		[liquidator] = clients;
		[userL] = users;
		await refresh();
	});

	after(async () => {
		for (const u of allUsers()) await u.unsubscribe();
		for (const c of allClients()) await c.unsubscribe();
	});

	it('prices the market off SOL² from a PythPullSquared oracle', async () => {
		const market = admin.getPerpMarketAccount(0);
		assert(isVariant(market.amm.oracleSource, 'pythPullSquared'));
		// SDK client view: $100² = $10,000
		assert(indexPrice().eq(indexUsd(10_000)), indexPrice().toString());
		// program view: price read by initialize_perp_market
		assert(
			market.amm.historicalOracleData.lastOraclePrice.eq(indexUsd(10_000)),
			market.amm.historicalOracleData.lastOraclePrice.toString()
		);
	});

	it('A goes long and B goes short against the AMM with placeAndTake', async () => {
		await trade(longA, PositionDirection.LONG, HALF);
		await trade(shortB, PositionDirection.SHORT, HALF);
		assert(base(userA).eq(HALF), base(userA).toString());
		assert(base(userB).eq(HALF.neg()), base(userB).toString());
	});

	it('PnL follows the squared index: SOL +10% → +21%, SOL −10% → −19%', async () => {
		await setSol(SOL_START);
		const index0 = indexPrice();
		// PnL change per unit of each position's notional at the starting index (0.5 × $10,000)
		const notional = (u: User) =>
			base(u).abs().mul(index0).div(BASE_PRECISION).toNumber();
		const pnlA0 = userA.getUnrealizedPNL(false, 0);
		const pnlB0 = userB.getUnrealizedPNL(false, 0);
		const pnlChange = (u: User, pnl0: BN) =>
			u.getUnrealizedPNL(false, 0).sub(pnl0).toNumber() / notional(u);

		await setSol(110);
		assert(indexPrice().eq(indexUsd(12_100)), indexPrice().toString()); // index +21%
		const upA = pnlChange(userA, pnlA0);
		const upB = pnlChange(userB, pnlB0);
		console.log(
			`SOL +10%: index +21%, long PnL ${(upA * 100).toFixed(4)}%, short PnL ${(
				upB * 100
			).toFixed(4)}%`
		);
		assert.closeTo(upA, 0.21, 1e-6);
		assert.closeTo(upB, -0.21, 1e-6);

		await setSol(90);
		assert(indexPrice().eq(indexUsd(8_100)), indexPrice().toString()); // index −19%
		const downA = pnlChange(userA, pnlA0);
		const downB = pnlChange(userB, pnlB0);
		console.log(
			`SOL −10%: index −19%, long PnL ${(downA * 100).toFixed(
				4
			)}%, short PnL ${(downB * 100).toFixed(4)}%`
		);
		assert.closeTo(downA, -0.19, 1e-6);
		assert.closeTo(downB, 0.19, 1e-6);

		await setSol(SOL_START);
	});

	it('funding: extra longs push the mark above the index and longs pay shorts', async () => {
		await setSol(SOL_START);
		// users end up net long 2 contracts; mark ≈ index × (500/498)² ≈ +0.8%
		await trade(longC, PositionDirection.LONG, BASE_PRECISION.muln(2));
		const mark = calculateReservePrice(
			admin.getPerpMarketAccount(0),
			admin.getMMOracleDataForPerpMarket(0)
		);
		const premium = mark.sub(indexPrice()).toNumber() / indexPrice().toNumber();
		console.log(
			`mark ${mark.toString()} vs index ${indexPrice().toString()} (premium ${(
				premium * 100
			).toFixed(3)}%)`
		);
		assert(premium > 0, 'mark above index');
		assert(premium < 0.1, 'inside the 10% mark/oracle divergence guard rail');

		const amm0 = admin.getPerpMarketAccount(0).amm;
		const quoteA0 = userA.getPerpPosition(0).quoteAssetAmount;
		const quoteB0 = userB.getPerpPosition(0).quoteAssetAmount;

		// Let two funding periods pass the way the devnet keeper will run them: every 10 minutes,
		// post a fresh oracle price and crank update_amms so the mark and oracle TWAPs keep
		// accruing with a valid oracle. One big jump leaves the oracle stale and Drift
		// "corrects" the mark TWAP. A trade would also update funding implicitly during the fill.
		for (let i = 0; i < 12; i++) {
			await context.moveTimeForward(FUNDING_PERIOD / 6);
			await setSol(solNow);
			await admin.updateAMMs([0]);
		}
		await setSol(solNow);
		await admin.updateFundingRate(0, solOracle);
		await refresh();

		const amm = admin.getPerpMarketAccount(0).amm;
		console.log(
			`last funding rate ${amm.lastFundingRate.toString()}, mark twap ${amm.lastMarkPriceTwap.toString()}, oracle twap ${amm.historicalOracleData.lastOraclePriceTwap.toString()}`
		);
		assert(amm.lastFundingRateTs.gt(amm0.lastFundingRateTs), 'funding updated');
		assert(amm.lastFundingRate.gt(ZERO), 'positive funding rate: longs pay');
		assert(amm.cumulativeFundingRateLong.gt(amm0.cumulativeFundingRateLong));
		assert(amm.cumulativeFundingRateShort.gt(amm0.cumulativeFundingRateShort));

		// owed funding: longs negative, the short positive
		assert(userA.getUnrealizedFundingPNL(0).lt(ZERO), 'A (long) pays');
		assert(userC.getUnrealizedFundingPNL(0).lt(ZERO), 'C (long) pays');
		assert(userB.getUnrealizedFundingPNL(0).gt(ZERO), 'B (short) receives');

		// settling moves the quote balances the same way
		await longA.settleFundingPayment(await longA.getUserAccountPublicKey());
		await shortB.settleFundingPayment(await shortB.getUserAccountPublicKey());
		await refresh();
		const paidA = userA.getPerpPosition(0).quoteAssetAmount.sub(quoteA0);
		const receivedB = userB.getPerpPosition(0).quoteAssetAmount.sub(quoteB0);
		console.log(
			`funding settled: A ${paidA.toString()}, B +${receivedB.toString()} (quote, 1e6)`
		);
		assert(paidA.lt(ZERO));
		assert(receivedB.gt(ZERO));
	});

	it('liquidation: SOL rallies against short B and a liquidator takes over', async () => {
		await setSol(115); // SOL +15% → index $13,225 (+32.25%)
		assert(indexPrice().eq(indexUsd(13_225)), indexPrice().toString());
		assert(
			userB.canBeLiquidated().canBeLiquidated,
			'B below maintenance margin'
		);
		assert(!userA.canBeLiquidated().canBeLiquidated, 'A is not');

		const baseB0 = base(userB);
		await setSol(115); // fresh oracle in the liquidation slot
		await liquidator.liquidatePerp(
			await shortB.getUserAccountPublicKey(),
			shortB.getUserAccount(),
			0,
			HALF
		);
		await refresh();

		const baseB1 = base(userB);
		const baseL = base(userL);
		console.log(
			`B short ${baseB0.toString()} → ${baseB1.toString()}, liquidator ${baseL.toString()}`
		);
		assert(baseL.lt(ZERO), 'liquidator took over a short');
		assert(baseB1.abs().lt(baseB0.abs()), 'B position reduced');
		assert(baseB1.sub(baseB0).eq(baseL.neg()), 'transferred size matches');
	});
});
