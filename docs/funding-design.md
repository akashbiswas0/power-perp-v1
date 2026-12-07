# Funding design: the convexity carry

How SOL² funding works after the funding upgrade, why, and how it was tested. The research behind
it is in [research-notes.md](research-notes.md).

## The problem

A long on SOL² gains more on a rise than it loses on an equal fall: SOL +10% is SOL² +21%, SOL −10%
is SOL² −19%. By Itô, d(S²)/S² has drift 2μ + σ², so holding S² earns σ² a year (σ = SOL's
volatility) over a 2x position in S. Whoever is short pays that convexity, so a fair perp charges
longs about σ² a year through funding: 49% a year at 70% volatility, 0.13% a day.

Before the upgrade, funding was the mark–index premium plus a fixed 7.3% a year inherited from the
base protocol (`FUNDING_RATE_OFFSET_DENOMINATOR = 5000`), and two things went wrong:

- **Convexity wasn't paid for.** Over 2021–26 SOL prices, that design paid shorts back 6% of what
  convexity cost them. The AMM's premium comes from its spread skew, which contains no convexity.
- **The premium was noise.** With no trades, the mark's average got one sample per hour, at
  settlement, compared with the index's full-hour average. So funding measured the last hour's
  price move. Devnet overnight on 2026-12-06/07: the AMM sat on the index in all 595 minute checks,
  yet funding swung between −0.093% and +0.070% an hour with the sign of the hour's move.

## The design

Funding for squared-index markets (`OracleSource::PythPullSquared`) is

    rate per hour = clamp(markTWAP − oracleTWAP + oracleTWAP · σ̂²/365, ±5% a day at tier C) / 24

The carry `oracleTWAP · σ̂²/365` replaces the fixed offset; other markets keep the offset, so the
program's upstream behavior and tests are unchanged.

### Measuring σ̂² on-chain (`programs/drift/src/math/carry.rs`)

At each funding update the program samples the oracle price P (SOL²):

| Step | Formula | Why |
|---|---|---|
| Underlying return | ln(S₁/S₀) = ln(P₁/P₀)/2 = atanh(z), z = (P₁−P₀)/(P₁+P₀) ≈ z + z³/3 | The index is S²; the carry is SOL's variance, not SOL²'s (that would be 4x). Within 0.2% for a 36% move |
| Sample | x = r² / Δt, annualized | Time-scaled: a gap between updates (keepers down) doesn't inflate the estimate. Without it, outages overcharged 59x in the backtest |
| Cap | x ≤ 400 · σ̂² (20 σ √Δt) once an estimate exists | One bad price can't move the estimate much: $56 → $0.43 on a $1,000 long in the backtest |
| Average | σ̂² = (w·S·σ̂² + (1−w)·x) / S′, S′ = w·S + (1−w), w = 2^(−Δt / 7 days) | Weights halve every 7 days (Paragon's half-life). Dividing by the weight sum S makes it a plain average while samples are few, so no starting value is needed |

State lives in 16 of the market account's 22 spare bytes (`underlying_variance_weight` u32,
`underlying_variance` u64, `last_variance_sample_price` u64), so the account keeps its 1,216 bytes
and the upgrade needs no migration: the live account's spare bytes are zero, which means "no
estimate yet". The first funding update after the upgrade records the price; the second gives the
first estimate. Integer math only; the decay uses a 1e12 Taylor series.

Funding can update with a stale price (the program relaxes staleness for funding), but it is
blocked once the AMM hasn't been updated for a funding period of slots (~24 min), so a long outage
takes no samples and the first update after it divides by the whole gap. A briefly stale price only
moves a little variance from one hourly sample to the next.

### Where else the offset was assumed

- `PerpMarket::get_last_funding_basis` (trigger prices for stop orders) takes the carry out of the
  last funding rate, so it keeps measuring only the premium.
- The SDK mirrors the program integer for integer (`sdk/src/math/carry.ts`); the funding estimate
  and the trigger basis use it, and the "Next funding" estimate includes the sample the next update
  will take.
- `math/amm_spread.rs::calculate_reference_price_offset` also subtracts the fixed offset, but this
  program never calls it (the reference price offset is an admin setting, 0 here), so it's unchanged.

### Sampling the mark's average (keepers, no program change)

The crank calls `update_perp_bid_ask_twap` every 45 s, counted from the start of each round, so a slow round doesn't stretch the gap. It samples the mark's average, re-pegs the
AMM and settles funding on the hour. The program accepts it only from a keeper with 1,000 USDC
staked in the insurance fund. Samples must stay under 60 s apart; further apart, the program pulls
the mark's average toward the oracle's.

### Risk settings for 5x (`scripts/risk-settings.ts`)

| Setting | Value | Derivation |
|---|---|---|
| Contract tier | C | Speculative-tier markets can't claim from the insurance fund (`INSURANCE_SPECULATIVE_MAX = 0`). Tier C also caps funding at 5% a day |
| Insurance fund | $5,000 | The keeper's 1,000 USDC stake plus a one-time seed |
| Max insurance claim | the fund's balance + what the fund already paid out | One market. The program's limit is lifetime (it pays at most the limit minus past payouts), so past payouts are added back |
| Open-interest cap per side | (fee pool + insurance fund) / 16.7% | 16.7% is the one-hour SOL² move exceeded once in 1,000 hours of 2021–26 data: the pools cover the AMM's worst likely hour. About $41,000 today; re-run the script as the pools grow. Never set at or below today's open interest: the program checks open interest < cap after every fill, closes included, so the script then holds it one step above |
| Liquidator fee | 1% | Outside liquidators are paid for taking positions over |
| Size-based margin (imf) | 0.02 | Full 5x up to about 4 contracts; 22% initial margin at 9, 24% at 16 |
| Margins | 20% initial, 10% maintenance | Unchanged |

The liquidator runs the full sequence every 15 s: take the position over, take the deposit for
negative PnL, resolve bankruptcy (the insurance fund pays), then close what it took over. It also
clears expired orders, so their margin isn't held until the trader's next order.

## Not covered

- **Hedge financing.** The full carry is σ² + 2·f, where f is SOL perp funding (Paragon's formula).
  Devnet has no SOL perp to read, so the term is 0 here; a mainnet version needs it.
- **Lag.** The estimate trails volatility shocks: in the FTX simulation longs paid 53% of the
  realized carry over the crash, and the tier C cap (5% a day) bound at the peak.
- **A valid but wrong price at the funding instant** can raise the estimate up to ~2.6x before
  the cap, decaying by half each week. Pyth prices with wide confidence are rejected first.
- **When the AMM is the long side** it pays the carry from its fee pool, and the program caps that
  payment, so shorts can receive less than longs pay.

## Tests

| Test | Result |
|---|---|
| Rust unit tests (`math/carry/tests.rs`, `state/perp_market/tests.rs::squared_index_carry`) | 29 new, hand-computed values; the full suite: 926 passed |
| SDK tests (`sdk/tests/math/carry.ts`) | 7 new: same vectors as Rust, plus decoding the live devnet market account; the 17 failing upstream SDK tests fail identically before and after |
| Bankrun end to end (`tests/powerPerpCarry.ts`) | 14 passed: every funding update equals the SDK's reconstruction; keeper stake required; a 2% move within an hour gave 0.0478%/h of premium with the old crank and 0.0069%/h with sampling; two-hour outage; 30σ move capped; AMM long and short sides; OI cap; size-based margin; a 4.8x long liquidated through bankruptcy with the insurance fund paying $948.98 |
| Existing SOL² tests (`tests/powerPerp.ts`) | 5 passed on the new program |
| Upgrade rehearsal on a devnet snapshot (bankrun) | The new program on all 45 live accounts: new fields zero; risk settings apply (cap 10.47 contracts, $41,231); three hours of funding exact; a real wallet trades; a real 4.8x account liquidated through bankruptcy |
| Rehearsal validator | The new program on a copy of devnet with live Pyth prices: risk-settings.ts applies and is idempotent; the new crank samples every 45 s; the liquidator scans every 15 s; the browser test (two tabs, new and returning wallet: faucet, deposit, long, short, close, withdraw) passes with transactions through the app's proxy |
| Trading simulation, FTX crash, 48 h, 5x settings | 15 liquidations, 0 bankruptcies, 0 bad debt, AMM peak $36,558; measured volatility rose from 46% to 530% (realized 521%) |
