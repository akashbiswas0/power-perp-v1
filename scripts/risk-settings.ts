// Risk settings for the SOL² market at 5x, and the insurance fund stakes. Run from the machine that
// holds the admin key; it only changes what differs, so it's safe to re-run, and re-running it
// recomputes the open-interest cap from the pools.
//
//   CLUSTER=devnet DRY_RUN=1 yarn risk-settings     show what would change
//   CLUSTER=devnet           yarn risk-settings     apply
//
// What it sets, and why (docs/funding-design.md has the derivations):
//   - contract tier C: the program never lets a speculative-tier market draw on the insurance fund
//     (INSURANCE_SPECULATIVE_MAX = 0); tier C can claim up to $100,000
//   - insurance fund seeded to IF_SEED_USDC ($5,000): the keeper's 1,000 USDC stake, which
//     update_perp_bid_ask_twap requires, plus the admin's stake for the rest; one documented seed
//   - the market may claim the whole fund (quote max insurance = the fund's balance)
//   - liquidator fee 1%, so outside liquidators are paid for taking over positions
//   - size-based margin (imf factor 0.02): full 5x up to about 4 contracts, then more margin as
//     positions grow (22% at 9 contracts, 24% at 16)
//   - open-interest cap per side = (fee pool + insurance fund) / 16.7%, the one-hour SOL² move that
//     2021–26 data exceeded once in 1,000 hours: the pools cover the AMM's worst likely hour
import {
	AdminClient,
	BN,
	BulkAccountLoader,
	ContractTier,
	DriftClient,
	OracleSource,
	PRICE_PRECISION,
	PublicKey,
	SpotBalanceType,
	Wallet,
	getInsuranceFundStakeAccountPublicKey,
	getInsuranceFundVaultPublicKey,
	getTokenAmount,
	getUserStatsAccountPublicKey,
	isVariant,
} from '@drift-labs/sdk';
import { Connection, Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token';
import { readFileSync } from 'fs';
import { join } from 'path';
import { loadKeypair } from './post-pyth-price';

const CLUSTER = process.env.CLUSTER ?? 'devnet';
const ROOT = join(__dirname, '..');
const deployment = JSON.parse(
	readFileSync(join(ROOT, 'deployments', `${CLUSTER}.json`), 'utf8')
);
const RPC_URL = process.env.RPC_URL ?? deployment.rpcUrl;
const DRY_RUN = process.env.DRY_RUN === '1';
const MARKET_INDEX = 0;

const IF_SEED_USDC = Number(process.env.IF_SEED_USDC ?? 5_000);
const KEEPER_STAKE_USDC = 1_000; // update_perp_bid_ask_twap's minimum
const LIQUIDATOR_FEE = 10_000; // 1% (LIQUIDATION_FEE_PRECISION 1e6)
const IMF_FACTOR = 20_000; // 0.02 (IMF precision 1e6)
const ONE_HOUR_P999_MOVE = 0.167; // 99.9th-percentile one-hour SOL² move, 2021–26

const usd = (n: number) => new BN(Math.round(n * 1e6));
const fmt = (b: BN) => (b.toNumber() / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });

function client(connection: Connection, keypair: Keypair, admin = false) {
	const config = {
		connection,
		wallet: new Wallet(keypair),
		programID: new PublicKey(deployment.programId),
		// no lookup tables: the SDK's default is upstream Drift's devnet table, which isn't ours
		marketLookupTables: [],
		opts: { commitment: 'confirmed' as const, preflightCommitment: 'confirmed' as const },
		activeSubAccountId: 0,
		perpMarketIndexes: [MARKET_INDEX],
		spotMarketIndexes: [0],
		subAccountIds: [],
		oracleInfos: [
			{
				publicKey: new PublicKey(deployment.perpMarkets[MARKET_INDEX].oracle),
				source: OracleSource.PYTH_PULL_SQUARED,
			},
		],
		accountSubscription: {
			type: 'polling' as const,
			accountLoader: new BulkAccountLoader(connection, 'confirmed', 1_000),
		},
		txVersion: 'legacy' as const,
	};
	return admin ? new AdminClient(config) : new DriftClient(config);
}

async function step(description: string, apply: () => Promise<unknown>) {
	if (DRY_RUN) {
		console.log(`would: ${description}`);
		return;
	}
	await apply();
	console.log(`done:  ${description}`);
}

/** Make sure `staker` has at least `amountUsdc` in the insurance fund, minting mock USDC if needed. */
async function ensureStake(
	connection: Connection,
	adminKeypair: Keypair,
	staker: Keypair,
	amountUsdc: number,
	label: string
) {
	const drift = client(connection, staker);
	const programId = drift.program.programId;
	const statsPk = getUserStatsAccountPublicKey(programId, staker.publicKey);
	const stakePk = getInsuranceFundStakeAccountPublicKey(programId, staker.publicKey, 0);
	const stake = await drift.program.account.insuranceFundStake.fetchNullable(stakePk);
	const stats = await drift.program.account.userStats.fetchNullable(statsPk);
	const staked: BN = (stats?.ifStakedQuoteAssetAmount as BN | undefined) ?? new BN(0);
	const missing = usd(amountUsdc).sub(staked);
	if (missing.lten(0)) {
		console.log(`ok:    ${label} has ${fmt(staked)} USDC staked`);
		return;
	}
	await step(`${label}: stake ${fmt(missing)} more USDC (${fmt(staked)} → ${amountUsdc.toLocaleString()})`, async () => {
		if (CLUSTER === 'localnet' && (await connection.getBalance(staker.publicKey)) < LAMPORTS_PER_SOL) {
			await connection.confirmTransaction(
				await connection.requestAirdrop(staker.publicKey, 2 * LAMPORTS_PER_SOL),
				'confirmed'
			);
		}
		await drift.subscribe();
		if (!stats) {
			await drift.sendTransaction(await drift.buildTransaction(await drift.getInitializeUserStatsIx()), [], drift.opts);
		}
		if (!stake) await drift.initializeInsuranceFundStake(0);
		const usdcMint = new PublicKey(deployment.usdcMint);
		const ata = await getOrCreateAssociatedTokenAccount(connection, staker, usdcMint, staker.publicKey);
		if (new BN(ata.amount.toString()).lt(missing)) {
			await mintTo(connection, adminKeypair, usdcMint, ata.address, adminKeypair, BigInt(missing.toString()));
		}
		await drift.addInsuranceFundStake({
			marketIndex: 0,
			amount: missing,
			collateralAccountPublicKey: ata.address,
		});
		await drift.unsubscribe();
	});
}

async function main() {
	const connection = new Connection(RPC_URL, 'confirmed');
	const adminKeypair = loadKeypair(join(ROOT, 'keys', 'admin.json'));
	const keeperKeypair = loadKeypair(process.env.KEEPER_KEYPAIR ?? join(ROOT, 'keys', 'keeper.json'));
	const admin = client(connection, adminKeypair, true) as AdminClient;
	await admin.subscribe();
	console.log(`${CLUSTER} via ${new URL(RPC_URL).host}: program ${deployment.programId}${DRY_RUN ? ' (dry run: nothing is sent)' : ''}`);

	let market = admin.getPerpMarketAccount(MARKET_INDEX);

	// 1. tier C
	if (!isVariant(market.contractTier, 'c')) {
		await step(`contract tier ${Object.keys(market.contractTier)[0]} → c`, () =>
			admin.updatePerpMarketContractTier(MARKET_INDEX, ContractTier.C)
		);
	} else console.log('ok:    contract tier c');

	// 2. liquidator fee
	if (market.liquidatorFee !== LIQUIDATOR_FEE) {
		await step(`liquidator fee ${market.liquidatorFee / 1e4}% → ${LIQUIDATOR_FEE / 1e4}%`, () =>
			admin.updatePerpMarketLiquidationFee(MARKET_INDEX, LIQUIDATOR_FEE, market.ifLiquidationFee)
		);
	} else console.log('ok:    liquidator fee 1%');

	// 3. size-based margin
	if (market.imfFactor !== IMF_FACTOR) {
		await step(`imf factor ${market.imfFactor / 1e6} → ${IMF_FACTOR / 1e6}`, () =>
			admin.updatePerpMarketImfFactor(MARKET_INDEX, IMF_FACTOR, market.unrealizedPnlImfFactor)
		);
	} else console.log('ok:    imf factor 0.02');

	// 4. insurance fund: the keeper's stake first (needed for mark sampling), the admin's for the rest
	await ensureStake(connection, adminKeypair, keeperKeypair, KEEPER_STAKE_USDC, 'keeper');
	await ensureStake(connection, adminKeypair, adminKeypair, IF_SEED_USDC - KEEPER_STAKE_USDC, 'admin');

	// 5. the market may claim the whole fund, and the open-interest cap follows the pools
	await admin.fetchAccounts();
	market = admin.getPerpMarketAccount(MARKET_INDEX);
	const vault = await getInsuranceFundVaultPublicKey(admin.program.programId, 0);
	const fund = DRY_RUN
		? usd(IF_SEED_USDC)
		: new BN((await connection.getTokenAccountBalance(vault)).value.amount);
	if (!market.insuranceClaim.quoteMaxInsurance.eq(fund)) {
		await step(`max insurance claim ${fmt(market.insuranceClaim.quoteMaxInsurance)} → ${fmt(fund)} USDC`, () =>
			admin.updatePerpMarketMaxImbalances(
				MARKET_INDEX,
				market.unrealizedPnlMaxImbalance,
				market.insuranceClaim.maxRevenueWithdrawPerPeriod,
				fund
			)
		);
	} else console.log(`ok:    max insurance claim ${fmt(fund)} USDC`);

	const feePool = getTokenAmount(market.amm.feePool.scaledBalance, admin.getSpotMarketAccount(0), SpotBalanceType.DEPOSIT);
	const index = admin.getOracleDataForPerpMarket(MARKET_INDEX).price;
	const capUsd = (feePool.add(fund).toNumber() / 1e6) / ONE_HOUR_P999_MOVE;
	const capContracts = capUsd / (index.toNumber() / PRICE_PRECISION.toNumber());
	const capBase = new BN(Math.floor(capContracts * 1e4)).mul(new BN(1e5)); // 0.0001 step
	console.log(
		`       cap = (fee pool ${fmt(feePool)} + insurance fund ${fmt(fund)}) / ${ONE_HOUR_P999_MOVE} = $${Math.round(capUsd).toLocaleString()} ≈ ${capContracts.toFixed(4)} contracts at $${(index.toNumber() / 1e6).toFixed(2)}`
	);
	if (!market.amm.maxOpenInterest.eq(capBase)) {
		await step(`open-interest cap ${market.amm.maxOpenInterest.toNumber() / 1e9} → ${capBase.toNumber() / 1e9} contracts per side`, () =>
			admin.updatePerpMarketMaxOpenInterest(MARKET_INDEX, capBase)
		);
	} else console.log('ok:    open-interest cap');

	await admin.unsubscribe();
}

// exit explicitly: web3.js keeps the WebSocket it opened for confirmations alive
main()
	.then(() => process.exit(0))
	.catch((e) => {
	console.error(String((e as Error)?.message ?? e).replace(/(api-key=)[^&"\s]+/gi, '$1<hidden>'));
	process.exit(1);
});
