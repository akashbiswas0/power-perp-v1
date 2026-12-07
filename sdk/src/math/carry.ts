import { BN } from '@coral-xyz/anchor';
import { isVariant, PerpMarketAccount } from '../types';
import {
	FUNDING_RATE_OFFSET_DENOMINATOR,
	FUNDING_RATE_PRECISION,
	VARIANCE_HALF_LIFE,
	VARIANCE_PRECISION,
	VARIANCE_SAMPLE_CAP_SIGMAS,
	VARIANCE_WEIGHT_PRECISION,
	ZERO,
} from '../constants/numericConstants';

/**
 * Carry for squared-index (PythPullSquared) markets (power-perp fork). Mirrors the program's
 * math/carry.rs exactly, integer for integer: funding charges longs the underlying's measured
 * annualized variance (σ²) a year, in place of the fixed 7.3% offset, because a long on S² earns σ²
 * a year from convexity. σ² is an exponentially weighted average (7-day half-life) of time-scaled
 * squared log returns of the underlying, sampled from the oracle at each funding update.
 */

/** Precision of log returns and of the decay series: 1e12 */
export const RETURN_PRECISION = new BN(10).pow(new BN(12));
/** ln 2 in RETURN_PRECISION */
export const LN_2 = new BN('693147180560');
const ONE_YEAR_SECONDS = new BN(31_536_000);
const MAX_HALVINGS = new BN(40);
const DAYS_IN_YEAR = new BN(365);

export function isSquaredIndexMarket(market: PerpMarketAccount): boolean {
	return isVariant(market.amm.oracleSource, 'pythPullSquared');
}

/** |ln(S1/S0)| of the underlying from two prices of its square, in RETURN_PRECISION (z + z³/3) */
export function calculateUnderlyingAbsLogReturn(prevPrice: BN, price: BN): BN {
	const diff = price.sub(prevPrice).abs();
	const z = diff.mul(RETURN_PRECISION).div(price.add(prevPrice));
	const zCubed = z
		.mul(z)
		.div(RETURN_PRECISION)
		.mul(z)
		.div(RETURN_PRECISION);
	return z.add(zCubed.div(new BN(3)));
}

/** Squared log return of the underlying / dt, annualized, in VARIANCE_PRECISION */
export function calculateVarianceSample(prevPrice: BN, price: BN, dt: BN): BN {
	if (dt.lte(ZERO) || prevPrice.lte(ZERO) || price.lte(ZERO)) {
		return ZERO;
	}
	const r = calculateUnderlyingAbsLogReturn(prevPrice, price);
	const rSquared = r
		.mul(r)
		.div(RETURN_PRECISION.mul(RETURN_PRECISION.div(VARIANCE_PRECISION)));
	return rSquared.mul(ONE_YEAR_SECONDS).div(dt);
}

/** 2^(−dt / half-life) in VARIANCE_WEIGHT_PRECISION */
export function calculateVarianceDecay(dt: BN): BN {
	if (dt.lte(ZERO)) {
		return VARIANCE_WEIGHT_PRECISION;
	}
	const halvings = dt.div(VARIANCE_HALF_LIFE);
	if (halvings.gte(MAX_HALVINGS)) {
		return ZERO;
	}
	const y = LN_2.mul(dt.mod(VARIANCE_HALF_LIFE)).div(VARIANCE_HALF_LIFE);
	let sum = RETURN_PRECISION;
	let negatives = ZERO;
	let term = RETURN_PRECISION;
	for (let k = 1; term.gt(ZERO) && k <= 30; k++) {
		term = term.mul(y).div(RETURN_PRECISION.mul(new BN(k)));
		if (k % 2 === 1) {
			negatives = negatives.add(term);
		} else {
			sum = sum.add(term);
		}
	}
	return sum
		.sub(negatives)
		.shrn(halvings.toNumber())
		.div(RETURN_PRECISION.div(VARIANCE_WEIGHT_PRECISION));
}

/** One estimator update; returns [variance, weightSum] in VARIANCE_PRECISION / VARIANCE_WEIGHT_PRECISION */
export function updateVarianceEstimate(
	variance: BN,
	weightSum: BN,
	sample: BN,
	dt: BN
): [BN, BN] {
	const w = calculateVarianceDecay(dt);
	let x = sample;
	if (variance.gt(ZERO) && weightSum.gt(ZERO)) {
		x = BN.min(
			x,
			variance.mul(VARIANCE_SAMPLE_CAP_SIGMAS).mul(VARIANCE_SAMPLE_CAP_SIGMAS)
		);
	}
	const kept = w.mul(weightSum).div(VARIANCE_WEIGHT_PRECISION);
	const added = VARIANCE_WEIGHT_PRECISION.sub(w);
	const newWeightSum = kept.add(added);
	if (newWeightSum.isZero()) {
		return [variance, weightSum];
	}
	const newVariance = kept
		.mul(variance)
		.add(added.mul(x))
		.div(newWeightSum);
	return [newVariance, newWeightSum];
}

/** The carry longs pay per day in price units: price · variance / 365 */
export function calculateDailyCarry(price: BN, variance: BN): BN {
	return price.abs().mul(variance).div(VARIANCE_PRECISION.mul(DAYS_IN_YEAR));
}

/** The carry longs pay per day as a fraction, in `precision` */
export function calculateDailyCarryRate(variance: BN, precision: BN): BN {
	return variance.mul(precision).div(VARIANCE_PRECISION.mul(DAYS_IN_YEAR));
}

/**
 * The variance the market's next funding update will use if it happens at `now` with `oraclePrice`:
 * the stored estimate updated with one more sample, as the program does at the update.
 */
export function calculateNextUnderlyingVariance(
	market: PerpMarketAccount,
	oraclePrice: BN,
	now: BN
): BN {
	if (
		!isSquaredIndexMarket(market) ||
		oraclePrice.lte(ZERO) ||
		market.lastVarianceSamplePrice.lte(ZERO)
	) {
		return market.underlyingVariance;
	}
	const dt = now.sub(market.amm.lastFundingRateTs);
	const sample = calculateVarianceSample(
		market.lastVarianceSamplePrice,
		oraclePrice,
		dt
	);
	return updateVarianceEstimate(
		market.underlyingVariance,
		new BN(market.underlyingVarianceWeight),
		sample,
		dt
	)[0];
}

/**
 * What funding adds to the mark−oracle premium per day, in price units (the program's
 * PerpMarket::get_funding_offset): the carry for squared-index markets, else oracleTwap / 5000.
 */
export function getFundingOffset(
	market: PerpMarketAccount,
	oracleTwap: BN,
	variance: BN = market.underlyingVariance
): BN {
	if (isSquaredIndexMarket(market)) {
		return calculateDailyCarry(oracleTwap, variance);
	}
	return oracleTwap.abs().div(FUNDING_RATE_OFFSET_DENOMINATOR);
}

/** The same offset as a daily rate in FUNDING_RATE_PRECISION (PerpMarket::get_funding_offset_rate) */
export function getFundingOffsetRate(market: PerpMarketAccount): BN {
	if (isSquaredIndexMarket(market)) {
		return calculateDailyCarryRate(
			market.underlyingVariance,
			FUNDING_RATE_PRECISION
		);
	}
	return FUNDING_RATE_PRECISION.div(FUNDING_RATE_OFFSET_DENOMINATOR);
}

/** For display: the measured volatility (e.g. 0.7 for 70%) and what longs pay a year and a day */
export function getSquaredIndexCarryInfo(market: PerpMarketAccount): {
	volatility: number;
	annualRate: number;
	dailyRate: number;
	weight: number;
} {
	const variance =
		market.underlyingVariance.toNumber() / VARIANCE_PRECISION.toNumber();
	return {
		volatility: Math.sqrt(variance),
		annualRate: variance,
		dailyRate: variance / 365,
		weight:
			market.underlyingVarianceWeight / VARIANCE_WEIGHT_PRECISION.toNumber(),
	};
}
