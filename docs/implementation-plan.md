# Power Perp (SOL²) on Solana Devnet: Implementation Plan

The user's plan, saved verbatim so later phases and sessions can refer to it. Status and deviations are tracked in `CHANGES.md` and the phase reports.

---

You are building a power perpetual (SOL²) on Solana devnet by forking Drift Protocol v2. You already have the research context on power perps. Work in phases. After each phase: stop, report what you did, what failed, and what you verified, then wait for my go-ahead.

## 0. Context links (read before Phase 1)

Power perp theory

- Paradigm, Power Perpetuals: https://www.paradigm.xyz/writing/power-perpetuals
- Paradigm, Everlasting Options (funding model origin): https://www.paradigm.xyz/writing/everlasting-options
- Paradigm pricing notebook: https://github.com/para-dave/powerperps/blob/master/power_perp_prices.ipynb
- Funding design for power index perps: https://arxiv.org/pdf/2506.08573
- Opyn Squeeth, funding and volatility (funding ≈ variance): https://medium.com/opyn/squeeth-insides-volume-1-funding-and-volatility-f16bed146b7d
- Opyn Squeeth primer: https://medium.com/opyn/squeeth-primer-a-guide-to-understanding-opyns-implementation-of-squeeth-a0f5e8b95684
- Live reference product (Paragon on Hyperliquid): https://x.com/tradeparagon/status/2117975837337395336
- Blocmates explainer: https://www.blocmates.com/articles/power-perps-the-convexity-of-options-with-the-simplicity-of-perps

Base code (Drift v2)

- Program + TS SDK monorepo: https://github.com/drift-labs/protocol-v2 (now velocity-exchange/protocol-v2, Apache-2.0, archived Sep 2026)
- Drift API docs / examples: https://github.com/velocity-exchange/v2-teacher
- Keeper bots: https://github.com/drift-labs/keeper-bots-v2
- Rust SDK (reference only): https://github.com/velocity-exchange/drift-rs

Solana / Pyth / tooling

- Anchor install (avm): https://www.anchor-lang.com/docs/installation
- Solana CLI install: https://solana.com/docs/intro/installation
- Devnet faucet: https://faucet.solana.com
- Pyth on Solana (pull oracle): https://docs.pyth.network/price-feeds/use-real-time-data/solana
- Pyth price feed IDs: https://www.pyth.network/developers/price-feed-ids
- Pyth Solana receiver SDK: https://github.com/pyth-network/pyth-crosschain/tree/main/target_chains/solana/sdk/js/pyth_solana_receiver
- Solana wallet adapter: https://github.com/anza-xyz/wallet-adapter

Verify every link and every code assumption below against the actual repo. If something I describe doesn't exist, say so and propose the closest equivalent.

## 1. Goal

A working SOL² perp market on devnet:

- Index = (SOL/USD)²
- Trades fill against Drift's AMM (placeAndTake, no filler bot needed)
- Funding = mark TWAP vs SOL² oracle TWAP, using Drift's existing funding logic unchanged
- Minimal UI to deposit, open/close long/short, see PnL and funding

Power perp math to preserve:

- SOL +10% → index +21%. SOL −10% → index −19%.
- Mark trades above index (convexity premium). Longs pay shorts that premium via funding.

## 2. Rules

- Change as little Drift code as possible: oracle, SDK enum/client, market config, scripts, UI.
- Append new enum variants at the end. Never reorder existing variants (account layouts depend on it).
- Devnet only. Own program ID, own mock USDC, own admin keypair.
- Keep CHANGES.md: every modified file, what changed, why.
- Commit after each phase.

## 3. Phase 0: Build the fork

1. Fork protocol-v2, clone it.
2. Read Anchor.toml, Cargo.toml, rust-toolchain(.toml), package.json, sdk/package.json. Report exact Anchor, Solana/Agave, Rust and Node versions.
3. Install those exact versions (`avm install <v>`, `sh -c "$(curl -sSfL https://release.anza.xyz/v<v>/install)"` or the solana-labs equivalent for older versions).
4. `anchor build`, then `cargo test`.
5. New program ID:

   ```
   solana-keygen new -o keys/drift-program.json
   solana address -k keys/drift-program.json
   ```

   Update `declare_id!` in programs/drift/src/lib.rs, Anchor.toml, and the SDK's program ID constant (grep the old ID across sdk/src).
6. Report: build status, .so size, devnet SOL needed to deploy (≈ size in bytes × rent rate × 2 for buffer; compute it with `solana rent <bytes>`).

## 4. Phase 1: Squared oracle (program)

### 4.1 Read first

programs/drift/src/state/oracle.rs: find OracleSource, OraclePriceData, get_oracle_price, and the Pyth pull path (get_pyth_price or similar).

Check whether scaled sources exist (Pyth1K, Pyth1M, PythPull1K, PythPull1M) and how they apply a multiplier. Report findings. Model the new source on the pull variant.

### 4.2 Add the variant

```rust
// append at the END of the enum
pub enum OracleSource {
    // ...existing variants unchanged...
    PythPullSquared,
}
```

### 4.3 Price transform

Adapt to the real signatures. Use i128 intermediates. Drift PRICE_PRECISION = 1e6 (verify).

```rust
OracleSource::PythPullSquared => {
    let base = get_pyth_price(price_oracle, clock_slot, &OracleSource::PythPull)?; // same staleness/delay checks as PythPull
    let p = base.price as i128;
    let c = base.confidence as i128;
    let price_sq = p
        .checked_mul(p).ok_or(ErrorCode::MathError)?
        .checked_div(PRICE_PRECISION_I128).ok_or(ErrorCode::MathError)?;
    let conf_sq = 2i128
        .checked_mul(p).ok_or(ErrorCode::MathError)?
        .checked_mul(c).ok_or(ErrorCode::MathError)?
        .checked_div(PRICE_PRECISION_I128).ok_or(ErrorCode::MathError)?;
    Ok(OraclePriceData {
        price: price_sq.try_into()?,
        confidence: conf_sq.try_into()?,
        ..base
    })
}
```

### 4.4 Update every match

`grep -rn "OracleSource::" programs/` and handle PythPullSquared everywhere (oracle map, validity checks, TWAP updates, oracle account owner checks: owner is the Pyth receiver program, same as PythPull).

### 4.5 Oracle guardrails

Find oracle validity checks (max price divergence, confidence %, TWAP/oracle divergence, OracleGuardRails). A squared price moves ~2x faster. Report thresholds that could reject valid SOL² prices and propose per-market or global adjustments.

### 4.6 Unit tests

- SOL = $100.000000 → 10,000.000000
- SOL = $72.500000 → 5,256.250000
- conf = $0.05 at $100 → 10.000000
- SOL = $10,000 → no overflow
- Staleness rejection behaves exactly like PythPull

## 5. Phase 2: SDK integration

1. sdk/src/types.ts: add to the OracleSource class

   ```ts
   static readonly PYTH_PULL_SQUARED = { pythPullSquared: {} };
   ```

   and update any isVariant / string-mapping helpers.
2. Oracle client: copy the Pyth pull client (likely sdk/src/oracles/pythPullClient.ts) to pythPullSquaredClient.ts. Return price² / PRICE_PRECISION and 2·price·conf / PRICE_PRECISION as BN. Register it in the oracle client factory (likely sdk/src/factory/oracleClient.ts).
3. Regenerate the IDL and copy it into the SDK:

   ```
   anchor build -- --features anchor-test && cp target/idl/drift.json sdk/src/idl/drift.json
   ```

4. Build the SDK (`cd sdk && yarn && yarn build`). Link it locally for scripts and UI (yarn link or a file: dependency). Do not use the published npm SDK; it doesn't know our variant or program ID.

## 6. Phase 3: Local tests

Use Drift's existing test harness (test-scripts/run-anchor-tests.sh, mock oracle helpers in tests/). Write tests/powerPerp.ts:

- Initialize state, mock USDC mint + spot market 0, SOL² perp market 0 with PythPullSquared (use the repo's mock Pyth pull helper; if none exists for pull, add one).
- Two users deposit USDC.
- User A long, user B short via placeAndTakePerpOrder.
- Move mock SOL +10%: assert A's unrealized PnL ≈ +21% of notional move on index. Move −10%: ≈ −19%.
- Push mark above index (more longs), call updateFundingRate, assert longs pay shorts.
- Crash price against B, assert liquidation works. All tests pass before devnet.

## 7. Phase 4: Devnet deployment

### 7.1 Deploy

```
solana config set --url devnet
solana program deploy target/deploy/drift.so --program-id keys/drift-program.json --max-len <2x size>
```

Fund the deployer from https://faucet.solana.com (several requests may be needed). Report the program ID.

### 7.2 Oracle account

- SOL/USD Pyth feed ID: get it from https://www.pyth.network/developers/price-feed-ids and confirm on the page.
- Derive the sponsored devnet price feed account with the Pyth receiver SDK (`getPriceFeedAccountAddress(0, feedId)` or current equivalent). Verify on https://explorer.solana.com/?cluster=devnet that it exists and updates.
- If the sponsored devnet account is stale, add a small script that posts fresh updates from Hermes using the receiver SDK. Report which path you used.

### 7.3 scripts/devnet-setup.ts (idempotent, reproducible)

1. Create mock USDC mint (6 decimals), mint to admin.
2. `adminClient.initialize(usdcMint, ...)`.
3. Initialize USDC spot market 0 (quote asset).
4. Initialize SOL² perp market 0, roughly:

   ```ts
   await adminClient.initializePerpMarket(
     0,                              // marketIndex
     solPythPullAccount,             // oracle
     baseAssetReserve,               // AMM depth, explain choice
     quoteAssetReserve,
     new BN(3600),                   // funding period: 1h
     pegMultiplier,                  // ≈ current SOL² price in PEG_PRECISION
     OracleSource.PYTH_PULL_SQUARED,
     ContractTier.SPECULATIVE,       // or the tier allowing the funding we need, explain
     2000,                           // marginRatioInitial  20% (MARGIN_PRECISION 1e4, verify)
     1000,                           // marginRatioMaintenance 10%
     // ...remaining args per actual signature
   );
   ```

   Check the real initializePerpMarket signature in sdk/src/adminClient.ts and fill every argument deliberately.
5. Explain: sqrt_k / reserves chosen, expected slippage for a $1k and $10k trade, max leverage (~5x), funding clamp for the chosen tier vs expected premium (SOL annual vol ~70% → variance ≈ 0.49/yr → ~0.0056%/hour baseline).
6. Write deployments/devnet.json with program ID, USDC mint, market addresses, oracle account.

### 7.4 Keeper

- Funding: try Drift's keeper-bots (funding rate updater only). If setup is heavy, write scripts/funding-crank.ts that calls `updateFundingRate(0, oracle)` every 60s.
- Liquidations: enable the liquidator bot from keeper-bots, or a minimal script that scans users and calls liquidatePerp.
- AMM repeg/update: confirm whether any AMM crank is needed for the oracle-pegged AMM to track SOL².

## 8. Phase 5: Minimal UI

Next.js (App Router) + local Drift SDK + wallet adapter, devnet only.

Pages / components:

- Header: wallet connect (Phantom, Solflare), network badge "Devnet".
- Market panel: SOL price, SOL² index, mark, 1h funding rate, open interest long/short.
- Faucet button: mints mock USDC to the user (admin-signed API route or a public mint authority on devnet, your choice, explain).
- Deposit / withdraw USDC.
- Trade box: long/short, size in USD, leverage slider (max 5x), shows est. entry, liq price, fee.
- Position panel: size, entry, mark, unrealized PnL, funding paid/received, liq price, close button.
- Chart: SOL² index vs mark (last 24h, poll every 10s is fine).
- Payoff explainer: tiny static chart of SOL vs SOL² return for −50%..+50%.

Integration:

- DriftClient with our program ID and deployments/devnet.json.
- Subscribe with polling account subscriber (websocket optional).
- Orders via placeAndTakePerpOrder with market order params.
- Handle initializeUserAccount on first deposit.

No extra features.

## 9. Phase 6: Verify end to end

1. Two wallets on devnet: A long $1k at 3x, B short $1k at 3x.
2. Record: entry, index, mark.
3. Wait through ≥2 funding periods (or shorten the period on a test market): show funding paid by longs to shorts while mark > index.
4. Show PnL vs SOL move matches SOL² math within fees/slippage.
5. Close both. Logs + screenshots in docs/e2e.md.
6. List anything that deviates from power perp math and why.

## 10. Deliverables

- Forked repo with PythPullSquared oracle, SDK support, tests
- deployments/devnet.json
- scripts/devnet-setup.ts, scripts/funding-crank.ts, liquidator setup
- app/ Next.js UI
- CHANGES.md, docs/e2e.md, short README.md (how to run everything from zero)
