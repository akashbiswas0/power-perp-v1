# SOL² power perp on devnet: deployment guide and market parameters

Status (Dec 6, 2026): **live on devnet**. The program is deployed and the SOL² market is set up; live trades fill against the AMM; the funding crank and liquidator are running; the UI works against devnet (two-wallet browser test).

## Addresses

| | |
|---|---|
| Program ID | `7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX` |
| Admin / upgrade authority / USDC mint authority | `CX2w5FyZrVRsVL6cMs9qZ8Qv5MS3Px7RgEQq3pfA4AgG` (`keys/admin.json`) |
| Mock USDC mint | `CA7kGeJwHV3hUy7zAVUGWG4gkT8LKBhN5ZXDpNUfvvF6` (`keys/usdc-mint.json`, 6 decimals) |
| Oracle (market 0) | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`: Pyth sponsored SOL/USD feed account, shard 0, owned by Pyth's receiver `rec5EKMG…` |
| Pyth feed ID | `0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d` (Crypto.SOL/USD, confirmed via Hermes) |
| Program data | `CouQ8u7AsgL9bDLuQ6EMexZ7CQUt9m1iecco1x8f25xQ` (5,555,792 bytes). Deploy tx `4YLTLvgBYvJD1tysfjStxNJEM492ReZLsihXhkKAQznQuaMH482Zw5NH9RzsFgik8Nm8FByKYPYdUSKZVzNA1jrG`. |
| Drift state / SOL²-PERP market | `vUYT7AjSHxSKCaRh5NpExPCt13qqGiqpmiUzGViRJnD` / `FS4QfWLqW4GN9YgMfLGNUUUq15bG7kpbhUBk4XTu2v98` (peg $3,585.02 at init) |
| UI faucet | `JBpubfyo9Kqn1axC9cTb7NDRHjDPmdudvVBGQvt3oa6D` (`keys/faucet.json`: 100M mock USDC treasury, 0.5 SOL for fees) |

`deployments/devnet.json` is written by `scripts/devnet-setup.ts`. It always records the public RPC endpoint, never a keyed `RPC_URL`.

**RPC.** The public devnet endpoint throttles hard: about 0.25 tx/s during the program upload, and per-IP connection limits for two browser wallets on one machine.
- **Scripts** read `RPC_URL` from `scripts/.env` (here Helius). They never print it.
- **UI server** routes use `SERVER_RPC_URL` from `app/.env.local`.
- **Browsers** call the UI server's `/api/rpc` proxy, an allowlist of read and send methods, so the key stays on the server. Subscriptions use the public WebSocket.

**Lookup tables.** The SDK defaults `marketLookupTables` to upstream Drift's devnet table, which isn't ours and no longer decodes. Every client here passes `marketLookupTables: []`.

## Build and deploy: SBPF v3 only

Devnet (Agave 4.5) has **SIMD-0500** active, which disables new deployments of SBPF v0, v1 and v2 programs; programs already deployed keep running. Only **SBPF v3**, in its final ELF layout (SIMD-0189), deploys now. What was tried, each time checked by simulating the deploy against devnet's loader:

| Build | Devnet's loader says |
|---|---|
| v0, pinned Solana 1.16 toolchain (`deploy-scripts/build-devnet.sh`) | `Detected sbpf_version required by the executable which are not enabled` |
| v2, platform-tools v1.51 | same |
| v3, platform-tools v1.51 | `Failed to parse ELF file: invalid file header` |
| **v3, platform-tools v1.57** | **accepted** (`Deployed program …`) |

- **Build:** `scripts/build-program.sh` runs the installed `cargo-build-sbf` (Agave 3.0.13) with `--tools-version v1.57 --arch v3` and the same features as `build-devnet.sh`. The source is unchanged; `Cargo.lock` bumps `ahash` to 0.7.8 / 0.8.11, because the older versions don't compile on rustc 1.95.
- **Deploy:** `scripts/deploy-program.ts` deploys with raw BPF-loader instructions, because the 3.0.13 CLI can't parse the final v3 ELF layout. It:
  1. writes the buffer, paced under the public RPC's ~4 transactions/s;
  2. byte-compares the buffer with the file;
  3. simulates the deploy and sends it only if the simulation succeeds;
  4. byte-compares the on-chain program with the file.

  Every step can resume.
- **Testing limit:** the local validator (3.0.13) can't execute the final v3 layout, so this exact binary is tested on devnet. The v3 build from platform-tools v1.51, built from the same source, passed the full local suite (setup, trades, close and settle, crank, liquidator, browser test).

**Cost** (devnet rent, Dec 2026; binary 5,050,720 bytes):

| Item | SOL |
|---|---|
| Program data, `max-len` 5,555,792 (1.1× for upgrades) | 14.31 (locked) |
| Upload buffer | 13.01 (refunded by the loader during the deploy) |
| Upload fees (~5,050 writes) | ≈ 0.03 |
| Market setup (faucet funding, Drift accounts) | ≈ 0.6 |

My Phase 4 estimate of ~36 SOL wrongly assumed the buffer and the program data are held at the same time. The loader refunds the buffer before it creates the program data, so the peak is just the program-data rent plus fees.

## SOL² market parameters (`scripts/devnet-setup.ts`)

| Parameter | Value | Why |
|---|---|---|
| Oracle source | `PYTH_PULL_SQUARED` | Index = (SOL/USD)² |
| Peg | the live SOL² index at init | AMM starts at the index |
| Reserves / sqrt_k | 1,000 contracts per side | See slippage below |
| Funding period | 3600 s | Hourly funding updates |
| Margin | 20% initial / 10% maintenance | 5× max leverage |
| Contract tier | Speculative | 10% funding clamp, oracle confidence up to 20% |
| Curve update intensity | 100 | AMM re-pegs toward the oracle on fills and `update_amms` |
| Oracle slot delay override | 30 slots (~12 s) | Oracle validity window for AMM fills |
| Min perp auction duration | 0 | No minimum auction (immediate fills also need a same-slot oracle, see below) |

**Slippage.** On a constant-product AMM, a buy of Δ contracts pays about Δ/B over the index, with B = 1,000.

| Trade | At the ~$3,200 index | Curve slippage |
|---|---|---|
| $1k | ~0.31 contracts | ~0.03% (~$0.31) |
| $10k | ~3.1 contracts | ~0.31% (~$31); moves the mark ~0.6% |

Drift adds its dynamic spread and the taker fee on top. The local smoke test paid 0.059% over the index on $1k, plus the fee. Each AMM fill is capped at 1% of the base reserve, so 10 contracts (~$32k).

**Funding and the clamp.** Drift's hourly funding is `(mark TWAP − oracle TWAP) / 24`, per contract.

- **Fair premium.** For SOL² it is about σ²/365 of the index: ≈ 0.134% at 70% SOL vol, i.e. ≈ 0.0056%/h, the plan's baseline.
- **Clamp.** The Speculative clamp is 10% of the oracle TWAP (max ≈ 0.42%/h), about 75× headroom. Tier A/B would clamp at 3%.
- **Offset (deviation from pure power-perp math).** Drift also adds a fixed offset, oracle TWAP / 5000 per day (≈ 7.3% APR), always paid by longs. It can't be turned off per market:
  - `FUNDING_RATE_OFFSET_DENOMINATOR` is a compile-time constant, added unconditionally in `controller/funding.rs`.
  - The one per-market switch, `update_perp_market_config`, accepts only the `DisableFormulaicKUpdate` bit and rejects any other.
  - `funding_period` doesn't help: it scales the premium and the offset together, so the offset stays 7.3% a year.
  - Zeroing it for SOL² alone would take a new `MarketConfigFlag` bit, checked in `controller/funding.rs`, `math/amm_spread.rs` and `state/perp_market.rs`, and mirrored in the SDK's `math/funding.ts`.

## Oracle freshness: the price update travels with the order

On a live cluster, Drift's AMM fills a market order at once only if the order is low-risk: the oracle was posted **in the order's slot or later** (`Order::is_low_risk_for_amm`). Otherwise it falls back to JIT (the AMM must want the other side), which a balanced AMM doesn't, and the order waits in an auction for a filler bot.

The local static-price validator hid this. Its oracle is posted ~200k slots in the future, so every order was low-risk. Drift's own UI posts the oracle update atomically with the order, using instructions that upstream removed from this fork.

What this repo does instead (no program change):

1. **The VAA:** the Wormhole VAA of the latest Hermes SOL/USD update is posted and verified first (a few transactions). The server's faucet key pays in the UI; the trader pays in the scripts.
2. **One transaction:** the trader's transaction is `[Pyth push-oracle updatePriceFeed, placeAndTake (FullFill)]`. `updatePriceFeed`'s only signer is its payer, the trader, so one signature covers both. Locally the transaction was 1,032 bytes, with room to spare for close plus settle.
3. **Retry:** Pyth's sponsor also updates this devnet feed, about every 40 s. If a newer price lands between preparing ours and the order, the order can't fill and the transaction reverts (`FullFill`). The UI and scripts retry once with a fresh price.

Helpers: `scripts/pyth-atomic.ts` and `app/src/lib/server/pyth-atomic.ts`. Since Aug 26, 2026, Hermes requires a Pyth API key (`PYTH_API_KEY` in `scripts/.env` and `app/.env.local`, never in the browser).

## Keepers

- `scripts/funding-crank.ts`, every 60 s:
  - posts a fresh price (if a key is set), so the TWAPs update with a valid oracle
  - runs `update_amms`, which keeps the AMM pegged and the TWAPs accruing; funding is refused if the AMM wasn't updated within `funding_period` slots
  - calls `updateFundingRate` when Drift's on-the-hour window opens
- `scripts/liquidator.ts`: scans all users every 30 s and calls `liquidatePerp` from its own funded Drift account.

Drift's `keeper-bots-v2` wasn't used: it's archived and pinned to the npm SDK, which doesn't know this program ID or `PythPullSquared`.

## Run it

```sh
scripts/build-program.sh                         # SBPF v3 (platform-tools v1.57) → target/devnet/drift.so

# local validator mirroring devnet. Agave 3.0.13 can't run the final v3 layout, so local tests
# use the platform-tools v1.51 v3 build of the same source:
scripts/build-program.sh --local-test
PROGRAM_SO=target/sbpf-v3/deploy/drift.so scripts/start-localnet.sh --static-price   # or without the flag, with PYTH_API_KEY set
cd scripts && CLUSTER=localnet yarn setup && CLUSTER=localnet yarn smoke:trade
CLUSTER=localnet yarn crank --once && CLUSTER=localnet yarn liquidator --once

# devnet (admin needs ~15 SOL)
cd scripts && CLUSTER=devnet npx tsx deploy-program.ts   # buffer keypair keys/deploy-buffer-v3b.json
CLUSTER=devnet yarn setup && CLUSTER=devnet yarn smoke:trade
CLUSTER=devnet yarn crank          # keep running
CLUSTER=devnet yarn liquidator     # keep running
```

## UI (Phase 5)

`app/` is the Next.js front end. See `app/README.md` for details and `docs/img/ui-localnet.png` for a screenshot.

```sh
cd app && yarn install && cp .env.example .env.local     # set CLUSTER (and PYTH_API_KEY on devnet)
yarn build && yarn start -p 3417                            # landing page http://localhost:3417, app at /trade
UI_URL=http://127.0.0.1:3417 node e2e/ui-smoke.mjs          # two-wallet browser test (localnet)
```

- **Faucet:** `scripts/devnet-setup.ts` funds a dedicated `keys/faucet.json` with 100M mock USDC and a little SOL. The UI's server route transfers from it, so the web server never holds the admin key (upgrade authority, Drift admin, mint authority). A public mint authority isn't possible for an SPL mint: anyone could mint, and a faucet program would be new on-chain code.
- **Price freshness:** with `PYTH_API_KEY` set, every trade and close carries its own Pyth price update in the same transaction (see "Oracle freshness" above).
- **On devnet:** set `DEV_WALLET=1` to also offer the in-browser test wallet there, for example for the Phase 6 two-wallet run. Dev wallets need devnet SOL; `E2E_KEYPAIRS=a.json,b.json` makes `e2e/ui-smoke.mjs` use pre-funded keypairs.
- **Readiness:** account actions stay disabled until the wallet's account has loaded, and success is reported only after balances and positions have refreshed. Acting on stale numbers had made a deposit fail its balance check.
