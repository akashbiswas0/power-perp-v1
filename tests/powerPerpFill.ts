// power-perp fork: orders placed by the trader, filled by a server keeper, on the real program.
//
// On devnet the shared Pyth SOL/USD feed is updated about once a second by many posters. An order
// that carries its own price update in the same transaction often finds a newer price already
// posted while the trader approved it in the wallet: the feed skips the older update, the oracle
// isn't posted in the order's slot, and the AMM won't fill (Order::is_low_risk_for_amm). So the
// trader only places the order; a keeper then posts a fresh price and fills it. Any price posted
// after the order makes it low risk for the AMM, so the fill doesn't depend on who posts first.
import * as anchor from '@coral-xyz/anchor';
import { Program } from '@coral-xyz/anchor';
import { assert } from 'chai';
import { Keypair, PublicKey } from '@solana/web3.js';
import { startAnchor } from 'solana-bankrun';

import {
	AMM_RESERVE_PRECISION,
	BN,
	ContractTier,
	OracleSource,
	PEG_PRECISION,
	PositionDirection,
	SettlePnlMode,
	TestClient,
	User,
	ZERO,
	getMarketOrderParams,
	isVariant,
} from '../sdk/src';
import { TestBulkAccountLoader } from '../sdk/src/accounts/testBulkAccountLoader';
import { BankrunContextWrapper } from '../sdk/src/bankrun/bankrunConnection';
import { initializeQuoteSpotMarket, initUserAccounts, mockUSDCMint } from './testHelpers';
import { mockPythPullOracle, setPythPullPrice } from './powerPerpHelpers';

const usd = (n: number) => new BN(Math.round(n * 1e6));
const contracts = (n: number) => new BN(Math.round(n * 1e4)).mul(new BN(1e5));
const num = (b: BN, scale = 1e6) => Number(b.toString()) / scale;

describe('power perp: orders placed by the trader and filled by a keeper', () => {
	const chProgram = anchor.workspace.Drift as Program;
	let context: BankrunContextWrapper;
	let admin: TestClient, trader: TestClient, filler: TestClient;
	let traderUser: User;
	let oracle: PublicKey;
	const SOL = 62;

	const openOrders = () =>
		traderUser.getUserAccount().orders.filter((o) => isVariant(o.status, 'open'));
	const base = () => traderUser.getPerpPosition(0)?.baseAssetAmount ?? ZERO;

	before(async () => {
		const bankrun = await startAnchor('', [], []);
		context = new BankrunContextWrapper(bankrun);
		const loader = new TestBulkAccountLoader(context.connection, 'processed', 1);
		const usdcMint: Keypair = await mockUSDCMint(context);
		oracle = await mockPythPullOracle(context, SOL);
		const oracleInfos = [{ publicKey: oracle, source: OracleSource.PYTH_PULL_SQUARED }];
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
		// devnet: min perp auction duration 0, market orders live 60 s, AMM JIT off
		await admin.updatePerpAuctionDuration(new BN(0));
		await admin.initializePerpMarket(
			0,
			oracle,
			AMM_RESERVE_PRECISION.muln(1000),
			AMM_RESERVE_PRECISION.muln(1000),
			new BN(3600),
			new BN(SOL * SOL).mul(PEG_PRECISION),
			OracleSource.PYTH_PULL_SQUARED,
			ContractTier.C,
			2000,
			1000
		);
		const mk = async (deposit: number) => {
			const [, , cs, us] = await initUserAccounts(1, usdcMint, usd(deposit), context, [0], [0], oracleInfos, loader);
			return { c: cs[0] as TestClient, u: us[0] as User };
		};
		({ c: trader, u: traderUser } = await mk(10_000));
		({ c: filler } = await mk(1)); // the server's account: it only needs to exist (the helper deposits)
		await setPythPullPrice(context, oracle, SOL);
		for (const c of [admin, trader, filler]) await c.fetchAccounts();
		await traderUser.fetchAccounts();
	});

	after(async () => {
		if (traderUser) await traderUser.unsubscribe();
		for (const c of [admin, trader, filler]) if (c) await c.unsubscribe();
	});

	async function keeperFill() {
		// the server: a fresh price, then the fill, in its own transaction a slot or more later
		await context.moveTimeForward(1);
		await setPythPullPrice(context, oracle, SOL);
		await traderUser.fetchAccounts();
		await filler.fetchAccounts();
		const order = openOrders()[0];
		assert(order, 'an open order to fill');
		await filler.fillPerpOrder(
			await trader.getUserAccountPublicKey(),
			traderUser.getUserAccount(),
			{ marketIndex: 0, orderId: order.orderId }
		);
		await traderUser.fetchAccounts();
		await admin.fetchAccounts();
	}

	it('placing without a fresh price leaves the order open: the AMM won\'t take it in that slot', async () => {
		// the oracle was posted a slot before the order, as when someone else's newer price made the
		// trader's update a no-op
		await context.moveTimeForward(1);
		await trader.placePerpOrder(
			getMarketOrderParams({ marketIndex: 0, direction: PositionDirection.LONG, baseAssetAmount: contracts(0.25) })
		);
		await traderUser.fetchAccounts();
		assert.equal(openOrders().length, 1, 'order resting');
		assert(base().isZero(), 'nothing filled yet');
	});

	it('the keeper posts a price and fills it through the AMM, near the AMM price', async () => {
		const index = SOL * SOL;
		await keeperFill();
		assert.equal(openOrders().length, 0, 'order filled');
		assert(base().eq(contracts(0.25)), `filled ${base().toString()}`);
		const pos = traderUser.getPerpPosition(0);
		const entry = num(pos.quoteEntryAmount.abs()) / 0.25;
		console.log(`long 0.25 filled by the keeper at $${entry.toFixed(2)} (index $${index}, ${(((entry / index) - 1) * 100).toFixed(3)}% over)`);
		assert(entry > index && entry < index * 1.01, `entry ${entry}`);
	});

	it('closing: the trader places a reduce-only order; the keeper fills it and settles the PnL', async () => {
		await context.moveTimeForward(1);
		await setPythPullPrice(context, oracle, SOL);
		await trader.fetchAccounts();
		await trader.placePerpOrder(
			getMarketOrderParams({
				marketIndex: 0,
				direction: PositionDirection.SHORT,
				baseAssetAmount: base().abs(),
				reduceOnly: true,
			})
		);
		await keeperFill();
		assert(base().isZero(), 'position closed');
		const userPk = await trader.getUserAccountPublicKey();
		await filler.settlePNL(userPk, traderUser.getUserAccount(), 0, SettlePnlMode.TRY_SETTLE);
		await traderUser.fetchAccounts();
		const pos = traderUser.getPerpPosition(0);
		assert(!pos || pos.quoteAssetAmount.isZero(), 'PnL settled into collateral by the keeper');
	});

	it('an order nobody fills expires after 60 s; filling it then does nothing', async () => {
		await context.moveTimeForward(1);
		await setPythPullPrice(context, oracle, SOL);
		await trader.fetchAccounts();
		await trader.placePerpOrder(
			getMarketOrderParams({ marketIndex: 0, direction: PositionDirection.LONG, baseAssetAmount: contracts(0.1) })
		);
		await traderUser.fetchAccounts();
		const order = openOrders()[0];
		await context.moveTimeForward(61);
		await setPythPullPrice(context, oracle, SOL);
		await filler.fetchAccounts();
		try {
			await filler.fillPerpOrder(await trader.getUserAccountPublicKey(), traderUser.getUserAccount(), { marketIndex: 0, orderId: order.orderId });
		} catch (e) {
			// a fill of an expired order cancels it (or reports nothing to fill)
		}
		await traderUser.fetchAccounts();
		assert(base().isZero(), 'nothing filled after expiry');
	});
});
