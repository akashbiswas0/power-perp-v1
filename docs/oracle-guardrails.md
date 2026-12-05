# Oracle guard rails vs a squared index (Phase 1, plan §4.5)

Squaring changes three things:

- **Returns:** an underlying move `r` becomes `(1+r)² − 1`, about 2r.
- **Confidence:** relative confidence doubles (`2c/p`).
- **Staleness:** unchanged. The delay is counted in slots and is identical to `PythPull`; this is unit-tested.

The table gives each threshold in the program, what it means for SOL² in SOL terms, and what to do about it.

| Guard rail | Default | Rejects SOL² when | SOL equivalent | Risk | Proposal |
|---|---|---|---|---|---|
| `validity.too_volatile_ratio` (`math/oracle.rs::oracle_validity`) | 5 | max(price, twap)/min(price, twap) > 5 | SOL ×2.24 or −55% vs the oracle TWAP | low | keep |
| `validity.confidence_interval_max_size` × contract-tier multiplier | 2% × (A/B 1, C 2, Speculative 10, Highly Speculative/Isolated 50) | conf/price > 2% at tier A/B, 20% at Speculative | SOL conf > 1% (A/B), > 10% (Speculative) | low: SOL conf ≈ 0.08% today, 0.15% squared | Speculative tier, keep the global value |
| `validity.slots_before_stale_for_amm` | 10 slots (~4 s) | delay > 10 | same, slot-based | **high on devnet**: the sponsored SOL/USD feed was 209 s old when sampled | not a squaring issue; see the next two rows |
| `validity.slots_before_stale_for_margin` | 120 slots (~48 s) | delay > 120 → StaleForMargin (blocks margin actions) | same | **high on devnet** | fresh updates (Phase 4) |
| `amm.oracle_slot_delay_override` (per market, AMM default −1) | −1 → stale if delay > 0 | `FillOrderAmmImmediate` needs `Valid`, so the price must be posted **in the same slot** | same | **blocks immediate AMM fills in placeAndTake** unless the oracle update lands in the same slot | post the Pyth update in the same transaction as placeAndTake (what Drift's UI does), or set the override to N slots and run a crank |
| `amm.oracle_low_risk_slot_delay_override` (per market) | 0 → falls back to 10 slots | `FillOrderAmmLowRisk` | same | as above | as above |
| `price_divergence.mark_oracle_percent_divergence` (`math/amm.rs`, `controller/orders.rs` reserve check) | 10% (also the minimum) | AMM reserve price vs 5-min oracle TWAP > 10% | SOL +4.9% / −5.1% | **medium**: AMM fills stop when SOL moves ~5% before the AMM re-pegs | per market: `curve_update_intensity` > 0 so the AMM re-pegs formulaically. If fills still stop, raise the global value to 20% (≈ SOL ±9.5%) with `update_oracle_guard_rails` |
| `price_divergence.oracle_twap_5min_percent_divergence` | 50% (also the minimum) | fill and margin prices vs 5-min TWAP | SOL +22.5% / −29% | low | keep |

So the only squaring-specific pressure point is the 10% mark/oracle divergence. The real devnet risk is oracle freshness, and that applies to `PythPull` and `PythPullSquared` alike.
