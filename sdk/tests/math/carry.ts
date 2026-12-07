import { expect } from 'chai';
import { BN, BorshAccountsCoder, Idl } from '@coral-xyz/anchor';
import {
	calculateDailyCarry,
	calculateDailyCarryRate,
	calculateNextUnderlyingVariance,
	calculateUnderlyingAbsLogReturn,
	calculateVarianceDecay,
	calculateVarianceSample,
	getFundingOffset,
	getFundingOffsetRate,
	isSquaredIndexMarket,
	updateVarianceEstimate,
} from '../../src/math/carry';
import {
	FUNDING_RATE_PRECISION,
	VARIANCE_HALF_LIFE,
} from '../../src/constants/numericConstants';
import { OracleSource, PerpMarketAccount } from '../../src/types';
import driftIDL from '../../src/idl/drift.json';

// power-perp fork. The same vectors as the program's Rust tests in
// programs/drift/src/math/carry/tests.rs and state/perp_market/tests.rs::squared_index_carry: the SDK
// must compute exactly what the program charges.

const bn = (n: number | string) => new BN(n);

describe('squared-index carry (mirrors math/carry.rs)', () => {
	it('log return of the underlying from its square', () => {
		expect(calculateUnderlyingAbsLogReturn(bn(100e6), bn(121e6)).toString()).to.equal('95308620334');
		expect(calculateUnderlyingAbsLogReturn(bn(100e6), bn(81e6)).toString()).to.equal('105357946212');
		expect(calculateUnderlyingAbsLogReturn(bn(121e6), bn(100e6)).toString()).to.equal('95308620334');
		expect(calculateUnderlyingAbsLogReturn(bn(100e6), bn(400e6)).toString()).to.equal('672000000000');
		expect(calculateUnderlyingAbsLogReturn(bn(3800e6), bn(3800e6)).toString()).to.equal('0');
	});

	it('variance samples', () => {
		expect(calculateVarianceSample(bn(3800e6), bn(3838095000), bn(3600)).toString()).to.equal('217905000');
		expect(calculateVarianceSample(bn(3800e6), bn(3838095000), bn(7200)).toString()).to.equal('108952500');
		expect(calculateVarianceSample(bn(3800e6), bn(3885711201), bn(5 * 3600)).toString()).to.equal('217908504');
		expect(calculateVarianceSample(bn(3800e6), bn(3900e6), bn(0)).toString()).to.equal('0');
		expect(calculateVarianceSample(bn(0), bn(3900e6), bn(3600)).toString()).to.equal('0');
	});

	it('decay', () => {
		expect(calculateVarianceDecay(bn(0)).toString()).to.equal('1000000000');
		expect(calculateVarianceDecay(bn(3600)).toString()).to.equal('995882623');
		expect(calculateVarianceDecay(VARIANCE_HALF_LIFE).toString()).to.equal('500000000');
		expect(calculateVarianceDecay(VARIANCE_HALF_LIFE.muln(2).addn(3600)).toString()).to.equal('248970655');
		expect(calculateVarianceDecay(bn(100 * 86400)).toString()).to.equal('50069');
		expect(calculateVarianceDecay(VARIANCE_HALF_LIFE.muln(40)).toString()).to.equal('0');
	});

	it('estimator updates', () => {
		let [v, w] = updateVarianceEstimate(bn(0), bn(0), bn(217905000), bn(3600));
		expect([v.toString(), w.toString()]).to.deep.equal(['217905000', '4117377']);
		[v, w] = updateVarianceEstimate(v, w, bn(220095000), bn(3600));
		expect([v.toString(), w.toString()]).to.deep.equal(['219002258', '8217801']);

		const capped = updateVarianceEstimate(bn(490e6), bn(1e9), bn('1000000000000'), bn(3600));
		expect(capped[0].toString()).to.equal('1294988377');

		[v, w] = [bn(0), bn(0)];
		for (let i = 1; i <= 8760; i++) {
			[v, w] = updateVarianceEstimate(v, w, bn(490e6), bn(3600));
			if (i === 24) expect(w.toString()).to.equal('94276339');
			if (i === 168) expect(w.toString()).to.equal('499999993');
		}
		expect([v.toString(), w.toString()]).to.deep.equal(['490000000', '999999758']);

		[v, w] = updateVarianceEstimate(bn(0), bn(0), bn(1000), bn(3600));
		for (let i = 0; i < 48; i++) [v, w] = updateVarianceEstimate(v, w, bn(490e6), bn(3600));
		expect(v.toString()).to.equal('464264843');
	});

	it('daily carry', () => {
		expect(calculateDailyCarry(bn(3800e6), bn(490e6)).toString()).to.equal('5101369');
		expect(calculateDailyCarryRate(bn(490e6), FUNDING_RATE_PRECISION).toString()).to.equal('1342465');
	});
});

describe('squared-index market account (live devnet layout)', () => {
	// The devnet SOL² perp market account (FS4QfWLq…), 1,216 bytes, snapshotted 2026-12-07 before the
	// carry upgrade: the new fields sit where its zeroed padding was.
	const DEVNET_MARKET =
		'Ct8MLGv1N/fWbv2aCQwnF7tNGPdJAX1Ih/2BIurpaea2XMaulQhj82AxRwQ0De3fNx/UJHIUjySOnRptGl6yrDrNi3/V1rJDGISo6QAAAAAAAAAAAAAAAAMAAAAAAAAAx21e5wAAAADFnnDpAAAAADF5FmsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAO/kGtwEAAAAAAAAAAAAAAAAAAAAAAADPDtBn6AAAAAAAAAAAAAAAjepOyugAAAAAAAAAAAAAADiUFQAAAAAAAAAAAAAAAAA7Aht5pAAAAAAAAAAAAAAA34mY8EgBAAAAAAAAAAAAAABGCpnoAAAAAAAAAAAAAAA3p0XpAAAAAAAAAAAAAAAAUUEKmegAAAAAAAAAAAAAAICZx0EAAAAAAAAAAAAAAABgonLv////////////////4Ds6MQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQqubQv////////////////H5Ugf////////////////7m5c7AAAAAAAAAAAAAAAAt1ATB////////////////4taiDsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAStqOaAAAAABK2o5oAAAAAErajmgAAAAAeZ7ECgAAAABYGdMFAAAAAAAAAAAAAAAAPXe0AQAAAAAAAAAAAAAAABuiHgQAAAAAAAAAAAAAAADpUVJ5AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACtfl+AAQAAAAAAAAAAAAAArX5fgAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACL7qtQ6AAAAAAAAAAAAAAAmSh/4egAAAAAAAAAAAAAAER08WjoAAAAAAAAAAAAAADbCy3J6AAAAAAAAAAAAAAAGISo6QAAAAAAAAAAAAAAAJEYOekAAAAAdGla6QAAAAACwUnpAAAAAC0ETukAAAAAAnqdHwAAAADQAQAAAAAAAMbEp///////tXUWawAAAAAQDgAAAAAAAKCGAQAAAAAACgAAAAAAAACghgEAAAAAAAAAAAAAAAAAZ7W4zwcAAADhowC9AAAAAAAAAAAAAAAAblQWawAAAAAjfxQFAAAAAMKGVAIAAAAAtXUWawAAAAAAAAAApCwCAAoDAAAnAAAAAAAAAAAAAABkADIAZAAQAQAAAAAAAAAeAAAAAAAAAAC2WN7//////wAAAAAAAAAAAAAAAAAAAADuKtPmAAAAACCQCMIvAAAAAAAAAAAAAAAAAAAAAAAAAFNPTMKyLVBFUiAgICAgICAgICAgICAgICAgICAgICAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB0AAAAAAAAAFwAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAABAnAADQBwAA6AMAAAAAAAAQJwAAAwAAAAMAAAAAAAEAAwAAAAAAAAEBAAAAAAAAAAEAAAAxVObkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
	const coder = new BorshAccountsCoder(driftIDL as Idl);
	const market = coder.decode('PerpMarket', Buffer.from(DEVNET_MARKET, 'base64')) as PerpMarketAccount;

	it('decodes with the new fields at zero', () => {
		expect(market.marketIndex).to.equal(0);
		expect(isSquaredIndexMarket(market)).to.equal(true);
		expect(market.underlyingVarianceWeight).to.equal(0);
		expect(market.underlyingVariance.toString()).to.equal('0');
		expect(market.lastVarianceSamplePrice.toString()).to.equal('0');
		expect(market.amm.fundingPeriod.toString()).to.equal('3600');
	});

	it('funding offset and next variance', () => {
		const twap = bn(3800e6);
		// no estimate yet: no carry, and the next update only records the price
		expect(getFundingOffset(market, twap).toString()).to.equal('0');
		expect(getFundingOffsetRate(market).toString()).to.equal('0');
		expect(calculateNextUnderlyingVariance(market, bn(3800e6), market.amm.lastFundingRateTs.addn(3600)).toString()).to.equal('0');

		const withEstimate = {
			...market,
			underlyingVariance: bn(490e6),
			underlyingVarianceWeight: 1e9,
			lastVarianceSamplePrice: bn(3800e6),
		} as PerpMarketAccount;
		expect(getFundingOffset(withEstimate, twap).toString()).to.equal('5101369');
		expect(getFundingOffsetRate(withEstimate).toString()).to.equal('1342465');
		// an hour later at +0.5%: one more sample of 0.217905 averages in
		const next = calculateNextUnderlyingVariance(withEstimate, bn(3838095000), market.amm.lastFundingRateTs.addn(3600));
		expect(next.toString()).to.equal(
			updateVarianceEstimate(bn(490e6), bn(1e9), bn(217905000), bn(3600))[0].toString()
		);

		const plain = {
			...withEstimate,
			amm: { ...market.amm, oracleSource: OracleSource.PYTH_PULL },
		} as PerpMarketAccount;
		expect(getFundingOffset(plain, twap).toString()).to.equal('760000');
		expect(getFundingOffsetRate(plain).toString()).to.equal('200000');
	});
});
