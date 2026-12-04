# Power perps: research notes

Compiled 2026-12-05 from the reference list. Where a listed source was blocked, I used primary sources instead: Paragon's docs, Opyn's docs and contracts, Perennial's docs, and Paradigm's pricing code. Anything marked *(derived)* is my own algebra and is not quoted from a source. Source status is in §7.

## 1. The instrument

- **Index:** `I = P^p / K`.
  - Paragon fixes `K = P0^(p−1)` at launch, so the index opens at the underlying's price. Paradigm's notebook normalises the same way.
  - Squeeth used `ETH² / 10,000`. Perennial v1 used `ETH² / 1,000`.
- **Payoff:** a move `r` in the underlying moves the index by `(1+r)^p − 1`.
  - For p = 2: +50% → +125%, +10% → +21%, −10% → −19%, −50% → −75%.
  - Elasticity is constant at p.
- **Greeks per contract (Paragon):**
  - Delta is `pP^(p−1)/K`. That is 2 units at launch for p = 2, and it doubles when P doubles.
  - Gamma is `p(p−1)P^(p−2)/K`, constant for p = 2.
  - Dollar gamma is `p(p−1)·I`.
  - Vega is 0, because vol exposure comes through funding.
- **Path independence:**
  - The index depends only on the current price. A p× position rebalanced on a clock lags it by about `exp(p(p−1)/2 · σ²_realised)`.
  - Paragon's HYPE² example over 180 days: HYPE +101%, HYPE² +303.9%, and a 2× position rebalanced hourly +182.7%. The 42.9% gap matches `e^0.358 − 1` at 35.8% realised variance.
- **What a long is buying:** gamma, paid for through funding. Net P&L ≈ `p(p−1)/2 · I · (realised variance − variance charged by funding)` *(derived)*. It is a vol trade wrapped in a perp.
- **Other powers:**
  - p = 0.5 tracks a Uni v2 LP position. Perennial's example payoff is `sqrt(ETH)`, and Opyn Markets planned "0.5-perps".
  - p = 0 is a stablecoin perp and p = 1 is a linear perp.

## 2. Fair funding: the math every source agrees on

Under GBM with vol σ, `E[S_T^p] = S^p · exp(p·r·T + p(p−1)/2 · σ²·T)`. The convexity carry is the index's expected drift above the cost of financing the underlying.

| Source | Carry per unit of index per unit of time |
|---|---|
| Angeris et al. Thm 2 (fully funded: the long pays φ(S0) up front) | `(p−1)(r + pσ²/2)` |
| Ackerer et al., everlasting payoff φ (from summary; verify) | `p(r_a − r_b) + p(p−1)/2 · σ²` |
| Paragon, live (margined; hedge financed through the underlying perp) | `p(p−1)/2 · σ̂² + p · f̂`, where `f̂` is the underlying perp's funding |
| Kim–Park, anchored funding | `H(φ,y) − ∂_sφ − ½tr(σσᵀ∂²φ) − r∂φ·x + r·y`, with anchor `H = ℓ(φ − y)` |

- **p = 2 with no financing:**
  - The carry is σ² per year. At 80% vol that is 64% APR, about 0.175% per day or 0.0585% per 8h.
  - Adding 2× a 10% APR perp funding rate brings it to about 84% APR *(derived)*.
- **Paragon's HYPE² table:**
  - At 58%, 74% and 116% vol (p10, median, p90), the rate is 0.060%, 0.079% and 0.152% per 8h. That is roughly 66%, 87% and 167% APR.
  - Financing is 0.0293% per 8h of each figure.
- **Jumps** add `ψ(p) = Σ λ_j[(e^(p·z_j) − 1) − p(e^(z_j) − 1)]` (Angeris Thm 10/12). This needs jump intensities under the pricing measure, which can't be observed.

## 3. Funding designs

### A. Premium only: mark − index (Paradigm, Squeeth)

- **Paradigm's model:** funding = mark − index, paid each period. The perp is equivalent to a geometric basket of expiring power contracts: ½ expiring next period, ¼ the period after, and so on.
- **Paradigm's code** (`para-dave/powerperps/power_perp.py`):
  - Expiring contract: `S^p · exp((p−1)(r + pσ²/2)·t)`.
  - Everlasting: `S^p / (2·exp(−(f/2)(p−1)(2r + pσ²)) − 1)`, which equals `S^p·e^(af) / (2 − e^(af))` with `a = (p−1)(r + pσ²/2)` and f the funding period.
  - The price exists only if `a·f < ln 2`. A long funding period combined with high vol and high p diverges.
- **Squeeth's implementation** (`Controller.sol`, `Power2Base.sol`):
  - Funding is paid in kind by shrinking a global normalization factor: `NF_new = NF_old · (index/mark)^(Δt / 420h)`. The funding period is 17.5 days, and the update runs on every controller call, so funding is close to continuous.
  - Index is `(ETH/USDC Uni v3 TWAP)² / 10⁴`. The TWAP is taken first, then squared.
  - Mark is the oSQTH price ÷ NF × 10⁴. Funding uses mark and index TWAPs over the same window: the time since the last update.
  - Inside the funding calculation, mark is clamped to [0.8, 1.4] × index. That caps funding at about 1.9% per day when longs pay and 1.3% per day when shorts pay *(derived)*.
- **Steady state** *(derived)*:
  - `mark/index = exp(p(p−1)/2 · σ² · τ)`, so implied vol = `sqrt(ln(mark/index) / τ)`.
  - With τ = 17.5 days and σ = 80%, the premium is 3.1%.
  - Opyn's docs example: a 5.47% premium gives 0.30% funding per day, about 105% implied vol.
- **Pros:**
  - The market sets implied vol, and no vol estimator is needed.
  - In-kind funding keeps oSQTH a fungible ERC-20 that other protocols can use.
  - It is the "discounting" variant in Angeris et al., Thm 7 / Example 8.
- **Cons:**
  - The perp holds a persistent premium, so UX and margin must handle mark ≠ index.
  - Funding is read from a thin AMM TWAP and can spike.
  - Discrete funding creates an arbitrage at each funding time (Paradigm), which is why Squeeth made it near-continuous.

### B. Carry estimate plus clamped premium (Paragon, live since Nov 2026)

- **Formula:** `funding_8h = premium + clamp(interest − premium, −w, +w)`, paid hourly at ⅛ of the 8h rate. This is Hyperliquid's HIP-3 formula with a dynamic interest term.
- **Interest:** `interest_8h = 8 · (p(p−1)/2 · σ̂²_h + p · f̂_h)`.
  - σ̂²_h is an EWMA of squared hourly log returns of the underlying perp's close.
  - f̂_h is an EWMA of the underlying perp's hourly funding.
  - Both use a 7-day half-life (`α = 1 − 2^(−1/168)`) and recalibrate hourly at :05 UTC.
- **Premium:** the order book's impact mid relative to the index, sampled every 5 s and averaged hourly.
- **HYPE² parameters:**

  | Parameter | Value |
  |---|---|
  | w | 0.0015 per 8h (3× Hyperliquid's default 0.0005) |
  | Max leverage | 3× |
  | OI cap | $25M |
  | Margin | Cross |
  | Oracle | "Pyth + exchanges", 24/7 |

- **Behaviour:** inside the band, funding equals the carry estimate and the perp should trade near the index. Implied vol shows up only as premium beyond ±w.
- **Theory behind it:** Angeris Thm 2 and Kim–Park's anchored funding, made discrete.
  - Kim–Park show that averaging funding over a window δ leaves an O(√δ) tracking error. Their bound for 8h is loose.
  - The anchor strength ℓ must clear a threshold that grows with p. They prove this for integer p only.
- **Risks:**
  - The estimator lags vol regime shifts, and jumps are not priced.
  - Paragon says the rate is "not a settlement". It reviews funding paid against realised variance plus hedge funding, and may change any parameter.

### C. Skew or utilization rate (Perennial)

- **Market structure:** oracle-priced and three-sided: longs, shorts and makers. Makers absorb the net skew.
- **v2 funding:** a P-controller on skew, `r' = clamp(r + Δt·skew/k, rMin, rMax)`, plus a utilization-curve interest that pays makers.
- **v1 Squeeth market:** `ETH²/1000` on Chainlink, operated by Opyn.

  | Parameter | Value |
  |---|---|
  | Utilization curve | Min 30%, 70% at 80% utilization, max 1,200% APR |
  | Maintenance | 20% |
  | Open/close fees | 0% |

- **Weakness:** funding is not tied to vol, so makers carry the gamma and must hedge it themselves.

### D. Evidence from linear perps (He et al., Binance; Ackerer et al.)

- **Binance's formula:** `Φ(p) = κp + clamp(ι − κp, −γ, γ)`, with κ = 1, γ = 0.05% and ι = 0.01% per 8h. The clamp creates a dead band of premium −0.04% to +0.06%.
- **Clamp effects:**
  - It binds 36–45% of hours.
  - It cuts funding volatility: BTC funding std is 27.8 annualised with the clamp vs 87.1 for a linear rule.
- **Perp–spot deviations:**
  - Over the full sample, mean |deviation| as an annualised rate wedge was 52–90%. After 2022 the mean fell to 9–18%.
  - Deviations have a half-life of 1.7–9.5 h.
- **Capital constraints:** portfolio margin (Apr 2022) narrowed deviations, so capital constraints drive the basis.
- **Ackerer et al.:**
  - The perp equals the expected spot price at a horizon of about 1/κ funding periods.
  - Basis ≈ rate mismatch / κ.

## 4. Venue and liquidity models

| | Squeeth (Ethereum, 2022–24) | Perennial (Arbitrum) | Paragon (Hyperliquid HIP-3) |
|---|---|---|---|
| Trading | ERC-20 oSQTH on a Uni v3 oSQTH/ETH pool | Oracle-priced, against makers | CLOB (Hyperliquid's matching engine) |
| Short side | Over-collateralised vaults (ERC-721) and the Crab vault | Makers and vaults | Market makers, hedged with HYPE spot and perps |
| Funding | In kind via NF, mark/index, τ = 17.5 d | Skew P-controller plus utilization interest | Carry estimate plus clamped premium, hourly |
| Margin | 150% CR, collateral in ETH or Uni LP NFTs | 20% maintenance (v1 Squeeth market) | Maintenance = ½ the initial margin at max leverage (16.7% at 3×) |

- **Squeeth's TVL (DefiLlama):**

  | Date | TVL |
  |---|---|
  | 12 Jan 2022 (launch) | $8.6M |
  | 4 Apr 2022 (peak) | $26.8M |
  | Through mid-2024 | mostly $7–18M |
  | 3 Aug 2024 | last day above $10M |
  | 1 Nov 2024 | $6.1M |
  | Jan 2025 | $1.5M |
  | Today | $0.37M (unclaimed) |

  Squeeth shut down on 4 Nov 2024 at 16:00 UTC. Opyn's figures: 18k+ users, $1.8B+ of ETH exposure traded, Crab up 50% since inception, no token incentives.
- **Crab v2** (`CrabStrategyV2.sol` and docs):
  - It holds short oSQTH and long ETH, delta-neutral.
  - It hedges when about 2 days have passed or ETH has moved 20%. In practice auctions ran Mon/Wed/Fri at 16:30 UTC.
  - Rebalancing is a batch auction of signed orders, sorted best-first. All fills clear at one price: the worst accepted order. Partial fills are allowed.
  - The auction price must be within 5% (max 20%) of the Uni v3 TWAP.
  - `CrabNetting` queues USDC deposits against Crab withdrawals (`netAtPrice`) and auctions only the net.
- **Oracle-priced pool with inventory skew (Mohanty et al.):**
  - Mark is `P_m = fair · (1 + k(V/Q0)²)`, with daily mark − intrinsic funding and a delta-hedged LP.
  - GBM simulations show positive LP P&L. They ignore hedge costs and jumps, and the AMM baseline is undefined, so treat the result as a hypothesis.
- **Solana precedents (Pennella et al.):**
  - Jupiter: pool counterparty, borrow fee only, 0.06% open/close, 100×.
  - Drift: hybrid. Hourly funding is 1/24 of the gap between the 1h EWMA mid and the oracle. Maintenance margin is 3–16.67%.

## 5. Risk engine notes

- **Liquidation distance (Paragon):**
  - A long is liquidated when the index falls to `(1 − 1/L)/(1 − μ)` of entry, and a short when it rises to `(1 + 1/L)/(1 + μ)`. The underlying's move is that ratio^(1/p) − 1.
  - HYPE² at μ = 16.7%:

    | Leverage | Long liquidates at (underlying move) | Short liquidates at |
    |---|---|---|
    | 1× | never | +30.9% |
    | 2× | −22.5% | +13.4% |
    | 3× | −10.6% | +6.9% |

  - Funding can still drain a 1× long.
- **Short-side liability:** it is convex and unbounded, so margin must be charged on current notional, which grows as P^p.
- **Squeeth liquidation:**
  - A vault below 150% CR can be liquidated. The liquidator burns oSQTH and receives 110% of its value in ETH.
  - At most 50% of a vault can be liquidated per call, unless what remains would be dust (0.5 ETH minimum collateral).
  - Vaults holding LP NFTs get a reduceDebt step first, with a 2% bounty.
  - Owner pauses were limited: 24h each, after which anyone can unpause, and only a few times.
- **Oracle error is amplified p×:** 0.5% on SOL becomes about 1% on SOL².
  - Squeeth took a TWAP of the underlying, then squared it. Paragon uses an aggregated spot price.
  - HIP-3 requires a 500k HYPE stake, which can be slashed for oracle misbehaviour.
- **Settlement path from day one (Squeeth):**
  - `shutDown()` is irreversible.
  - The settlement index is the 7-minute ETH TWAP, squared.
  - `redeemLong` pays settlement index × NF. `redeemShort` returns collateral minus debt valued the same way.
  - It was used on 4 Nov 2024 at about 0.032719 ETH per oSQTH.
- **Bound the funding inputs:** Squeeth clamped mark at [0.8, 1.4] × index, and Paragon bands the premium. Blocmates reports Squeeth funding spiking to 0.4–0.5% around The Merge, which made it hard to use as a hedge.

## 6. Open design questions for Solana (my synthesis)

1. **Funding design:** carry estimate plus clamped premium (B), premium-only in kind (A), or skew/utilization (C)? B is what the theory recommends and what's live today. It needs a variance estimator (Pyth samples on a crank) and a financing input such as SOL perp funding.
2. **Mark source:** our own CLOB, an oracle-priced pool with inventory skew, or an AMM pool like Squeeth. Without a liquid mark, B reduces to "funding = estimator" and A has nothing to read.
3. **Position form:**
   - A fungible SPL token with in-kind funding (normalization factor) is composable.
   - A margin-account perp with cash funding is easier for traders.
4. **Short-side liquidity:**
   - Options are professional MMs (Paragon), a maker pool (Perennial) or a delta-hedged vault (Crab).
   - On Solana, a vault can hedge far more often than Crab's three auctions a week.
5. **MM hedge venue:** SOL spot and perps on other Solana venues add basis and latency risk. Paragon's MMs hedge on the same exchange.
6. **Power and market set:**
   - p = 2 first, with constant gamma.
   - p = 3 later. Convergence and margin get harder.
   - p = 0.5 could be an LP-hedge product.
7. **Oracle and index:**
   - Use Pyth price plus its confidence interval.
   - Decide whether to TWAP before or after raising to the power.
   - Set staleness rules and the K normalization.

## 7. Source status

| Source | Status |
|---|---|
| Paradigm: Power Perpetuals, Everlasting Options | Prose read, but the formulas were stripped in extraction. Recovered from Paradigm's code. The Everlasting Options PDF link is 404. |
| Paradigm pricing notebook | Read, plus `power_perp.py` and `test_pricing.py` from the same repo |
| arXiv 2506.08573 (Kim–Park), 2209.03307 (Angeris et al.) | Read |
| arXiv 2310.11771 (Ackerer et al.) | Partly read: discrete-time sections verbatim; continuous-time and everlasting sections from a summary only |
| arXiv 2212.06888 (He et al.) | Partly read (about 60% verbatim) |
| arXiv 2508.07068 (Mohanty et al.), 2512.19113 (Pennella et al.) | Read. Neither covers power perps. |
| Opyn Medium posts (Primer, Insides vol 1, Crab auction hedging, Crab v2, shutdown) and Perennial Medium post | **Blocked**: Medium refuses automated reads. I used Opyn's gitbook docs, the squeeth-monorepo contracts and Perennial's docs instead. Shutdown figures come from Opyn's site and a search snippet of the shutdown post. |
| Harvard mirror post (Squeeth vol prediction) | **Blocked** (403). No substitute. |
| DefiLlama Squeeth TVL | Read via the DefiLlama API |
| Paragon launch thread on X | **Blocked**. Used docs.paragon.trade instead, which is more detailed. |
| Delphi report | Paywalled; title only |
| Blocmates, Crypto Briefing, Castle Labs | Read |
