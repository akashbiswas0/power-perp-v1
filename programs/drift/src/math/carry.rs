//! Carry for squared-index (PythPullSquared) markets (power-perp fork).
//!
//! A long on S² gains more on a rise than it loses on an equal fall: by Itô, d(S²)/S² has drift
//! 2μ + σ², so holding S² earns σ² a year over a 2x position in S. Funding charges longs that convexity
//! by adding the underlying's annualized variance σ² to the mark−oracle premium, in place of the fixed
//! 7.3%-a-year offset other markets use. Longs then pay σ²/365 a day: 0.13% a day at 70% volatility.
//!
//! σ² is measured from the oracle the market already reads, sampled at each funding update:
//! - each sample is the underlying's squared log return since the previous update divided by the
//!   time between them, so gaps between updates (keeper outages) don't inflate the estimate
//! - samples are averaged with weights that halve every 7 days (VARIANCE_HALF_LIFE), the half-life
//!   Paragon uses for its HYPE² carry
//! - the average is divided by the sum of its weights, so the estimate is a plain average of the
//!   samples while there are few, and needs no starting value
//! - one sample's return counts for at most 20 σ √dt, so a single bad price can't move it much
//!
//! The index is S², so the underlying's log return is half the index's: ln(S1/S0) = ln(P1/P0) / 2.

#[cfg(test)]
mod tests;

use crate::error::DriftResult;
use crate::math::casting::Cast;
use crate::math::constants::{
    ONE_YEAR, VARIANCE_HALF_LIFE, VARIANCE_PRECISION, VARIANCE_SAMPLE_CAP_SIGMAS,
    VARIANCE_WEIGHT_PRECISION,
};
use crate::math::safe_math::SafeMath;

/// Precision of log returns and of the decay factor's series: 1e12
pub const RETURN_PRECISION: u128 = 1_000_000_000_000;
/// ln 2 in RETURN_PRECISION
pub const LN_2: u128 = 693_147_180_560;
/// After this many half-lives the old estimate's weight is below 1e-12: treat it as gone
const MAX_HALVINGS: u128 = 40;

/// |ln(S1/S0)| of the underlying, from two prices of its square, in RETURN_PRECISION.
///
/// ln(S1/S0) = ln(P1/P0)/2 = atanh(z) with z = (P1 − P0)/(P1 + P0). atanh(z) = z + z³/3 + z⁵/5 + …,
/// and z + z³/3 is within 0.2% of it for |z| <= 0.3, a 36% move of the underlying.
pub fn calculate_underlying_abs_log_return(prev_price: u64, price: u64) -> DriftResult<u128> {
    let p0 = prev_price.cast::<u128>()?;
    let p1 = price.cast::<u128>()?;
    let diff = if p1 >= p0 { p1 - p0 } else { p0 - p1 };
    let z = diff
        .safe_mul(RETURN_PRECISION)?
        .safe_div(p1.safe_add(p0)?)?;
    let z_cubed = z
        .safe_mul(z)?
        .safe_div(RETURN_PRECISION)?
        .safe_mul(z)?
        .safe_div(RETURN_PRECISION)?;
    z.safe_add(z_cubed.safe_div(3)?)
}

/// One variance sample: the underlying's squared log return between two prices of its square, divided
/// by the time between them, annualized, in VARIANCE_PRECISION. 0 if there is no time or no price.
pub fn calculate_variance_sample(prev_price: u64, price: u64, dt: i64) -> DriftResult<u128> {
    if dt <= 0 || prev_price == 0 || price == 0 {
        return Ok(0);
    }
    let r = calculate_underlying_abs_log_return(prev_price, price)?;
    let r_squared = r
        .safe_mul(r)?
        .safe_div(RETURN_PRECISION.safe_mul(RETURN_PRECISION / VARIANCE_PRECISION)?)?;
    r_squared.safe_mul(ONE_YEAR)?.safe_div(dt.cast::<u128>()?)
}

/// How much of the old estimate is kept after dt seconds: 2^(−dt / VARIANCE_HALF_LIFE), in
/// VARIANCE_WEIGHT_PRECISION.
pub fn calculate_variance_decay(dt: i64) -> DriftResult<u128> {
    if dt <= 0 {
        return Ok(VARIANCE_WEIGHT_PRECISION);
    }
    let dt = dt.cast::<u128>()?;
    let half_life = VARIANCE_HALF_LIFE.cast::<u128>()?;
    let halvings = dt.safe_div(half_life)?;
    if halvings >= MAX_HALVINGS {
        return Ok(0);
    }

    // 2^(−f) = e^(−y) with y = f·ln 2 for the fraction f of a half-life left over, y in [0, ln 2):
    // the series 1 − y + y²/2 − y³/6 + … converges to the last unit of RETURN_PRECISION in ~15 terms
    let y = LN_2
        .safe_mul(dt % half_life)?
        .safe_div(half_life)?;
    let mut sum = RETURN_PRECISION;
    let mut negatives = 0_u128;
    let mut term = RETURN_PRECISION;
    let mut k = 1_u128;
    while term > 0 && k <= 30 {
        term = term.safe_mul(y)?.safe_div(RETURN_PRECISION.safe_mul(k)?)?;
        if k % 2 == 1 {
            negatives = negatives.safe_add(term)?;
        } else {
            sum = sum.safe_add(term)?;
        }
        k += 1;
    }
    let partial = sum.safe_sub(negatives)?;

    (partial >> halvings).safe_div(RETURN_PRECISION / VARIANCE_WEIGHT_PRECISION)
}

/// One update of the estimator with a new sample, dt seconds after the previous one.
///
/// weight_sum' = w·weight_sum + (1 − w)
/// variance'   = (w·weight_sum·variance + (1 − w)·min(sample, 400·variance)) / weight_sum'
/// with w = calculate_variance_decay(dt). Dividing by weight_sum' makes the estimate an average of the
/// samples so far, so the first sample is the first estimate. The cap (20 σ)² = 400·variance applies
/// once there is an estimate.
///
/// Returns (variance', weight_sum'), in VARIANCE_PRECISION and VARIANCE_WEIGHT_PRECISION.
pub fn update_variance_estimate(
    variance: u64,
    weight_sum: u32,
    sample: u128,
    dt: i64,
) -> DriftResult<(u64, u32)> {
    let w = calculate_variance_decay(dt)?;
    let variance = variance.cast::<u128>()?;
    let weight_sum = weight_sum.cast::<u128>()?;

    let cap_squared = VARIANCE_SAMPLE_CAP_SIGMAS.safe_mul(VARIANCE_SAMPLE_CAP_SIGMAS)?;
    let sample = if variance > 0 && weight_sum > 0 {
        sample.min(variance.safe_mul(cap_squared)?)
    } else {
        sample
    };

    let kept = w.safe_mul(weight_sum)?.safe_div(VARIANCE_WEIGHT_PRECISION)?;
    let added = VARIANCE_WEIGHT_PRECISION.safe_sub(w)?;
    let new_weight_sum = kept.safe_add(added)?;
    if new_weight_sum == 0 {
        return Ok((variance.cast()?, weight_sum.cast()?));
    }

    let new_variance = kept
        .safe_mul(variance)?
        .safe_add(added.safe_mul(sample)?)?
        .safe_div(new_weight_sum)?;

    Ok((new_variance.cast()?, new_weight_sum.cast()?))
}

/// The carry longs pay per day, in price units of `price`: price · variance / 365.
pub fn calculate_daily_carry(price: i64, variance: u64) -> DriftResult<i64> {
    price
        .unsigned_abs()
        .cast::<u128>()?
        .safe_mul(variance.cast()?)?
        .safe_div(VARIANCE_PRECISION.safe_mul(365)?)?
        .cast()
}

/// The carry longs pay per day as a fraction, in `precision`: variance / 365.
pub fn calculate_daily_carry_rate(variance: u64, precision: u128) -> DriftResult<i64> {
    variance
        .cast::<u128>()?
        .safe_mul(precision)?
        .safe_div(VARIANCE_PRECISION.safe_mul(365)?)?
        .cast()
}
