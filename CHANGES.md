# CHANGES

This repo builds on Drift Protocol v2 (velocity-exchange/protocol-v2, formerly drift-labs/protocol-v2; Apache-2.0, archived). It branches from upstream `13e8e9b8` (2026-06-23, "sdk: release v2.163.0-beta.1"). This file lists every file changed relative to upstream and why.

## How this repository's history was built

The first commit holds the research notes, written before any code. The second imports the Drift Protocol v2 code this project builds on, unchanged (upstream commit `13e8e9b8`, Apache-2.0). Every commit after that is one saved file state from building the SOL² perp, reconstructed on Dec 6, 2026 from the development session log and the files' timestamps, and dated when that file was saved. Where an intermediate save couldn't be reproduced exactly, only the file's final state appears. At each phase tag (`phase-0` to `phase-5`, with Phase 4 in two parts) the files are identical to the original per-phase commits.

## Phase 0: build the fork

### Changes to upstream code

| Commit / file | Change | Why |
|---|---|---|
| `2e56b11a`, revert of upstream `e32903be` | Uncomments all 245 instructions in `programs/drift/src/lib.rs`, and restores the one-line tweaks e32903be made in `instructions/{if_staker,keeper,lp_admin,user}.rs` | When archiving (2026-04-01, "comment out all ixs (#2174)"), upstream commented out every instruction. HEAD built a 255 KB stub with an empty IDL that can't deposit or trade. |
| `programs/drift/src/lib.rs` | Both `declare_id!` (mainnet-beta and devnet cfg) → `7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX` | Own program ID |
| `Anchor.toml` | `[programs.localnet] drift` → new ID. Added `[toolchain] anchor_version = "0.29.0"` | Own program ID. With the toolchain entry, `anchor build` in this repo re-execs `~/.avm/bin/anchor-0.29.0`, the version upstream CI uses. |
| `programs/drift/src/{controller/liquidation,controller/position,controller/spot_balance,math/orders,math/repeg,state/order_params}/tests.rs` | Hard-coded owner pubkey in test fixtures → new ID (36 occurrences) | The fixtures build accounts owned by the program ID. With the old string they fail Anchor's owner check. |
| `sdk/src/config.ts` | `DRIFT_PROGRAM_ID` → new ID | SDK default program ID |
| `sdk/src/events/parse.ts` | `driftProgramId` → new ID | Default program ID for log and event parsing. With the old ID, our program's events would be ignored. |
| `sdk/src/events/eventsServerLogProvider.ts` | Synthesized `Program <id> invoke/success` log lines → new ID | Same parsing path |
| `sdk/tests/events/parseLogsForCuUsage.ts` | Fixture log lines → new ID | Keeps the SDK test consistent with `parse.ts` |

`deploy-scripts/deploy-devnet.sh` and `.verified-build.json` still reference `dRiftyHA39…`. They are upstream's own deployment metadata and aren't used here.

### Added files

| File | Purpose |
|---|---|
| `rust-toolchain.toml` | Pins host Rust to 1.70.0, as upstream CI does. Upstream has no toolchain file. |
| `scripts/toolchain-env.sh` | Run `source scripts/toolchain-env.sh` in each shell. It puts Solana 1.16.27 first on PATH and selects Node 24 via nvm. On macOS it also points host C builds at Apple clang, which fixes blake3's `'assert.h' file not found` during `cargo build-sbf`. Global defaults (Solana active release, avm, rustup, nvm) are not changed. |
| `scripts/cargo-test.sh` | Runs CI's `cargo test --lib`. On Apple Silicon it uses the x86_64 Rust 1.70.0 toolchain under Rosetta, because upstream's zero-copy test fixtures hit bytemuck alignment panics on arm64 (u128 is 16-byte aligned there, 8-byte on x86_64/Rust 1.70). |
| `.gitignore` | Ignores keypairs (`/keys`, `*keypair*.json`) and env files (`.env`, `.env.*`, but not `.env.example`) |
| `docs/research-notes.md` | Power perp research digest |
| `docs/implementation-plan.md` | The phased implementation plan |
| `CHANGES.md` | This file |

### Build commands

```sh
source scripts/toolchain-env.sh
bash deploy-scripts/build-devnet.sh   # upstream's devnet build: anchor build -- --no-default-features --features no-entrypoint
scripts/cargo-test.sh                 # cargo test --lib (x86_64 toolchain on Apple Silicon)
```

The devnet build drops the `mainnet-beta` feature and keeps `no-entrypoint`. `no-entrypoint` only removes Anchor's generated entrypoint, because Drift defines its own (`program_entry` in `lib.rs`). Don't use `--no-default-features` alone: that would define two entrypoints.

## Phase 1: squared oracle (program)

| File | Change | Why |
|---|---|---|
| `programs/drift/src/state/oracle.rs` | `OracleSource::PythPullSquared` appended as the last variant (Borsh tag 16). `TryFrom<u8>` and `From<OracleSource> for u8` map it to 16. `get_oracle_price` routes it to the new `get_pyth_pull_squared_price`. New helpers `square_oracle_price_data` and `square_price`. | The SOL² index. It reads the Pyth pull account exactly like `PythPull` (format, delay, sequence id), then reports price = p²/1e6 and confidence = 2·p·c/1e6. A non-positive underlying price passes through unchanged, so oracle validity still rejects it instead of turning it into a positive index. |
| `programs/drift/src/state/perp_market.rs` | `AMM::get_oracle_twap`: arm returning the square of Pyth's EMA price | Exhaustive match. Used by `update_amm_oracle_twap`. |
| `programs/drift/src/instructions/admin.rs` | `initialize_perp_market`: arm using the squared price, with the squared EMA as the initial oracle TWAP | Exhaustive match. Market init reads the oracle. |
| `programs/drift/src/ids.rs` | New `pyth_receiver_program` id (`rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`) | Pyth's own receiver program. The vendored `pyth_solana_receiver_sdk::ID` is Drift's receiver deployment (`G6EoTTTg…`), so it can't be used. |
| `programs/drift/src/state/oracle_map.rs` | `EXTERNAL_ORACLE_PROGRAM_IDS` goes from 4 to 5 entries; adds `pyth_receiver_program` | Lets Pyth's sponsored price feeds (owned by `rec5EKMG…`) load as oracles. Upstream only accepted Drift's receiver. Approved by the user. |
| `programs/drift/src/state/oracle/tests.rs` | New `pyth_pull_squared` test module (9 tests) | Plan §4.6 cases, staleness equivalence with `PythPull`, squared TWAP, a real devnet SOL/USD account owned by Pyth's receiver, unknown owners still rejected, and enum tags |
| `docs/oracle-guardrails.md` (new) | Guard-rail thresholds against a squared index, with proposals | Plan §4.5 |

Deliberately unchanged: `OracleSource::is_pyth_pull_oracle()` and `get_pyth_multiple()`. The squared source always reads through `PythPull`, so these helpers never receive it.

## Phase 2: SDK integration

| File | Change | Why |
|---|---|---|
| `sdk/src/types.ts` | `OracleSource.PYTH_PULL_SQUARED = { pythPullSquared: {} }` and `OracleSourceNum.PYTH_PULL_SQUARED = 16` | New source. `OracleSourceNum` is the SDK's own numbering for oracle ids, not the on-chain tag. |
| `sdk/src/oracles/oracleId.ts` | Map `pythPullSquared` ↔ 16 in both directions | Oracle cache ids are `<pubkey>-<num>`, so SOL and SOL² on the same account stay separate entries |
| `sdk/src/oracles/pythPullSquaredClient.ts` (new) | `PythPullSquaredClient` (wraps `PythPullClient`), plus `squarePrice` and `squareOraclePriceData` | Mirrors the program: price²/1e6, confidence 2·p·c/1e6, non-positive prices passed through. Upstream's pull client reports the spot price as `twap`, so the squared client squares that too. |
| `sdk/src/factory/oracleClient.ts` | `pythPullSquared` → `PythPullSquaredClient` | `DriftClient` picks oracle clients through this factory |
| `sdk/src/index.ts` | Exports the new client | |
| `sdk/src/idl/drift.json` | Regenerated from the program (`anchor build -- --features anchor-test`) | Adds `PythPullSquared` (tag 16). Upstream's committed IDL was stale: it still listed four Pyth pull instructions that upstream de32add5 removed from the program (`updatePythPullOracle`, `postPythPullOracleUpdateAtomic`, `postMultiPythPullOracleUpdatesAtomic`, `initializePythPullOracle`), and it lacked one event and one error added since. |
| `sdk/tests/oracles/pythPullSquared.ts` (new) | 5 tests | Same devnet fixture and expected values as the Rust test, the plan's reference values, factory and id wiring, and tag 16 through the regenerated IDL |
| `scripts/package.json`, `scripts/yarn.lock` (new) | Scripts workspace depending on `"@drift-labs/sdk": "link:../sdk"` | Scripts (and later the UI) use the locally built SDK, never the npm package |
| `scripts/smoke-sdk.ts` (new) | Reads the live devnet SOL/USD feed with both clients through the linked SDK | End-to-end check of the build and link |

Known limitations, left as upstream has them:
- `DriftClient.postPythPullOracleUpdateAtomic`, `postMultiPythPullOracleUpdatesAtomic` and `updatePythPullOracle` call instructions upstream removed, so they fail at runtime (upstream HEAD has the same problem). Fresh Pyth prices have to be posted through Pyth's own receiver, which Phase 1 allows.
- `getMultipleBetweenOracleSources` (used by `User` liquidation-price helpers when a spot market and a perp market share one oracle account) assumes the two sources differ by a constant factor. SOL² doesn't. Don't list a SOL spot market on the same SOL/USD account.

### SDK commands (Node 24)

```sh
cd sdk && yarn install --frozen-lockfile && yarn build
cd scripts && yarn install && yarn smoke:sdk
cd sdk && NODE_OPTIONS=--no-experimental-strip-types yarn test --exit
```

Node 24 strips TypeScript types itself, so mocha loads some test files as ES modules and upstream's JSON imports fail. `--no-experimental-strip-types` makes mocha fall back to ts-node. `--exit` is needed because an upstream account-loader test leaves a timer open. Result: 91 passing, 17 failing. The same 17 tests fail on an untouched checkout of upstream (`tests/amm`, `tests/user`, `tests/decode`, `tests/accounts`), and upstream CI never runs these suites.

## Phase 3: local tests

| File | Change | Why |
|---|---|---|
| `tests/powerPerp.ts` (new) | 5 bankrun tests on a SOL² market (`PYTH_PULL_SQUARED`): price read, long/short via `placeAndTakePerpOrder`, PnL vs the squared index, funding direction, liquidation | Plan §6 |
| `tests/powerPerpHelpers.ts` (new) | `mockPythPullOracle` / `setPythPullPrice`: a `PriceUpdateV2` account owned by Pyth's receiver, created by a real System Program transaction and then updated in place | Upstream's helpers only mock the legacy Pyth program |
| `test-scripts/run-power-perp-tests.sh` (new) | One-command runner. It does the `anchor-test` build, writes IDL `metadata.address` from `Anchor.toml`, runs the SDK's mocha with ts-node in transpile-only mode under Node 24 (`--no-experimental-strip-types`), and uses a throwaway `ANCHOR_WALLET` (`keys/test-wallet.json`) | Upstream's harness expects a global `ts-mocha`, Linux, and `anchor test` to fill in IDL metadata |
| `test-scripts/run-anchor-tests.sh` | `powerPerp.ts` added to the harness list | Plan §6: use Drift's harness |
| `programs/drift/src/state/oracle/tests.rs` | rustfmt line wrapping only | CI's `cargo fmt -- --check` |

What the tests showed about Drift (all relevant on devnet too):
- **Oracle freshness:** immediate AMM fills need the oracle posted in the same slot (`oracle_slot_delay_override = -1`). Bankrun advances one slot per transaction, so the tests repost SOL/USD right before each trade, as a devnet client would post a fresh Pyth price in the same transaction.
- **Fill size cap:** each AMM fill is capped at 1% of the base reserve (`max_fill_reserve_fraction = 100`). AMM depth limits trade size.
- **Funding updates:** fills update funding opportunistically. An explicit `updateFundingRate` also needs the AMM updated within `funding_period` slots and a valid oracle for the whole period, otherwise Drift "corrects" the mark TWAP. The test runs a keeper loop (fresh oracle plus `update_amms` every 10 minutes of simulated time) and then calls `updateFundingRate`.

Repo setup notes:
- **Root lockfile:** the root `yarn.lock` is in Yarn Berry format, so yarn 1 rewrites it on install (as upstream CI does). The rewrite isn't committed. Install with `HUSKY=0 yarn install`.
- **Husky hooks:** the root `prepare` script installs husky pre-commit hooks (SDK tests plus native `cargo test`) that fail on this machine. The repo-local `core.hooksPath` was unset again; `HUSKY=0` prevents it.

```sh
test-scripts/run-power-perp-tests.sh                    # build (anchor-test) + tests/powerPerp.ts
test-scripts/run-power-perp-tests.sh --skip-build tests/pyth.ts tests/liquidatePerp.ts
```

Results: `tests/powerPerp.ts` 5/5. Upstream regression run (all 73 active harness files against this program, one process per file): 334 passing, 0 failing; every file ran at least one test (about 8 minutes).

## Phase 4: devnet deployment (in progress)

Status: all scripts are written and tested on a local validator that mirrors devnet. Two things are still blocked:
- **Devnet deploy:** needs about 36 SOL in `keys/admin.json`; it has 15.43.
- **Fresh price posting:** Hermes has required a Pyth API key since Aug 26, 2026.

See `docs/devnet.md`.

| File | Change | Why |
|---|---|---|
| `scripts/devnet-setup.ts` (new) | Idempotent setup on any cluster: mock USDC (6 decimals), Drift state, USDC quote spot market 0, SOL² perp market 0 (`PYTH_PULL_SQUARED`, peg = live index, sqrt_k 1,000, 20%/10% margin, Speculative tier, curve intensity 100), min auction duration 0, 30-slot oracle delay override. Writes `deployments/<cluster>.json`. | Plan §7.3 |
| `scripts/post-pyth-price.ts` (new) | Posts a Hermes SOL/USD update into Pyth's sponsored feed account via Pyth's receiver SDK (`addUpdatePriceFeed`, shard 0). Needs `PYTH_API_KEY`. | Plan §7.2. Drift's own Pyth posting instructions were removed upstream. |
| `scripts/funding-crank.ts` (new) | Keeper loop: optional price post, then `update_amms`, then `updateFundingRate` when Drift's on-the-hour window opens (ported `on_the_hour_update`) | Plan §7.4. `update_amms` is the AMM crank. |
| `scripts/liquidator.ts` (new) | Scans all users and calls `liquidatePerp` from its own funded Drift account | Plan §7.4 |
| `scripts/smoke-trade.ts` (new) | Two traders fund Drift accounts and go long/short via `placeAndTakePerpOrder` | Verifies a deployed market |
| `scripts/start-localnet.sh` (new) | Local validator: our program plus Pyth's devnet programs, configs, guardian sets and feed account. `--static-price` gives a fresh constant price without an API key. | Local testing while devnet is blocked |
| `scripts/package.json`, `scripts/yarn.lock` | Adds `@pythnetwork/pyth-solana-receiver` 0.17.0, `@pythnetwork/hermes-client` 3.1.0, `@pythnetwork/solana-utils` 0.8.0, `@coral-xyz/anchor` 0.29.0 and `@solana/spl-token` 0.4.13. Adds the resolution `@solana/web3.js` 1.98.0. | `jito-ts` (via solana-utils) pulled in an old web3.js that imports a path `rpc-websockets` 9 no longer exports |
| `scripts/.env.example` (new) | Documents `PYTH_API_KEY` and the optional settings | |
| `docs/devnet.md` (new) | Deploy cost, addresses, parameter reasoning (slippage, leverage, funding clamp vs premium), oracle freshness, keepers, run commands | Plan §7.3 explanations |
| `.gitignore` | `deployments/localnet.json` | Per-machine (its mint keypair is in `keys/`) |

Verified on the local validator (static-price mode):
- **Setup:** runs and is idempotent (a second run changes nothing).
- **Smoke trade:** two $1k trades fill via `placeAndTake`.
- **Crank:** `update_amms` succeeds, and it reports premium, oracle age and the next funding window.
- **Liquidator:** opens its account and scans users.
- **On devnet:** the feed ID was confirmed through Hermes, and the sponsored account was derived with Pyth's SDK (`7UVimffx…`).

## Phase 5: minimal UI (built and tested on the local validator)

Status: done on localnet. Devnet use waits on the Phase 4 blockers (deploy SOL, Pyth API key). No program or SDK code changed in this phase.

| File | Change | Why |
|---|---|---|
| `app/` (new) | Next.js 16 App Router UI (TypeScript, Tailwind 4, shadcn/ui on Base UI). Panels: header with wallet connect and network badge; market strip (SOL, SOL² index, mark, last/next funding, open interest); trade box (long/short, USD size, 0–5x leverage slider, est. entry, fee, margin, liq. price); account (faucet, deposit, withdraw); position (size, entry, mark, PnL, net funding, liq. price, close); 24 h index-vs-mark chart with a premium panel; payoff explainer. | Plan §8 |
| `app/src/lib/drift/provider.tsx` | One polling `DriftClient` per connected wallet (local SDK via `link:../sdk`). Trades: `placeAndTakePerpOrder` with `FullFill`. Close: reduce-only order plus `settle_multiple_pnls(TrySettle)` in one transaction. First deposit: `initializeUserAccountAndDepositCollateral`. | Plan §8 integration. `FullFill` reverts instead of "succeeding" with no fill; `TrySettle` never blocks a close. |
| `app/src/app/api/faucet/route.ts` | Sends 10,000 mock USDC from the faucet treasury, plus 2 SOL on localnet; 30 s cooldown per wallet | Plan's "admin-signed API route", signed by a dedicated faucet key instead of the admin key (which is also the upgrade authority) |
| `app/src/app/api/price/route.ts` | Posts the latest Hermes SOL/USD update before each trade, deduplicating concurrent requests. Needs `PYTH_API_KEY` (server only). | AMM fills need an oracle at most 30 slots old (Phase 4) |
| `app/src/app/api/history/route.ts`, `app/src/lib/server/history.ts` | The server samples index and mark every 10 s and keeps 24 h in `app/.data/` | Plan §8 chart |
| `app/src/lib/dev-wallet.ts` | Test-only wallet (keypair in localStorage), offered on localnet or with `DEV_WALLET=1` | Phantom/Solflare can't be pointed at a local validator reliably; the e2e test uses it |
| `app/e2e/ui-smoke.mjs` | Browser run with two dev wallets through the system Chrome (`playwright-core`): long and short $1k at 3x, then both close | Verification |
| `app/next.config.ts` | Turbopack root pinned to `app/`; additional root `../sdk`; `fs` stubbed in the browser; Drift SDK kept external on the server | Bundling the linked SDK. Auto-detection had picked the repo root, which would watch `target/` and the ledger. |
| `scripts/devnet-setup.ts` | New idempotent step: create `keys/faucet.json`, mint it 100M mock USDC, fund it with SOL (10 localnet / 0.5 devnet). Writes `faucet` to `deployments/<cluster>.json`. | The UI server never holds the admin key |
| `scripts/start-localnet.sh` | Default ledger limit (10,000 shreds) and warn-level logs | The 50M-shred limit filled the disk: 6.7 GB ledger plus a 464 MB log in about 1 h |
| `docs/devnet.md` | Funding-offset finding; UI section | |
| `docs/img/ui-localnet.png` (new) | Screenshot of the UI with an open position | `app/README.md` |

SDK behaviour found, worked around in the app (SDK unchanged):
- **`calculateBidAskPrice`:** with its default `withUpdate = true` it simulates a repeg to the oracle that the program hadn't made, so the shown mark equalled the index while fills landed 0.1% higher. The UI quotes the on-chain AMM (`withUpdate = false`).
- **`calculateTradeSlippage`:** mixes that simulated AMM with raw reserves and throws an assertion on shorts once the mark drifts. The UI estimates entries with a constant-product swap on `calculateSpreadReserves` of the on-chain AMM. Estimates landed within 0.1% of fills; the program refreshes spreads and may repeg at fill time.
- **`calculateFormattedLiveFundingRate`:** uses `Date.now()`, but the warped local validator's clock runs 13 h ahead. The UI measures chain time and passes it in.
- **`getMarketFees(…, user)`:** needs a UserStats subscription. The UI uses state fee tier 0, which every user of this market is on.
- **`DriftClient.updateWallet`:** adds users in an unawaited `forEach(async …)`. The UI builds one client per wallet instead.

Verified on the local validator:
- **Checks:** `next build` (TypeScript) and `eslint` are clean.
- **Faucet route:** 200 for a fresh wallet (10,000 USDC and 2 SOL arrived), 400 for a bad body, 429 on cooldown.
- **Other routes:** `/api/price` returns 501 without a key; `/api/history` samples every 10 s.
- **Browser run:** both wallets connect, get USDC and deposit (each first deposit creates the Drift account). A goes long and B short $1,000 at 3x through `placeAndTake`. The position panels show entry, mark, PnL and liq. price. Both close with PnL settled: A's collateral went from $333.33 to $329.76 after fees and spread. No server errors.
- **Screenshots:** reviewed at 390, 768 and 1280 px.

## Phase 4 completed: live on devnet (plus Phase 5 on devnet)

Status (Dec 6, 2026): the program is deployed and the SOL² market set up on devnet; live trades fill; the funding crank and liquidator are running; the UI passes the two-wallet browser test against devnet. No Drift program source changed.

| File | Change | Why |
|---|---|---|
| `Cargo.lock` | `ahash` 0.7.6 → 0.7.8 and 0.8.6 → 0.8.11 (no other package changes) | The old versions enable the removed `stdsimd` feature and don't compile on the newer compiler needed for SBPF v3 |
| `scripts/build-program.sh` (new) | Builds SBPF v3 with platform-tools v1.57 (installed `cargo-build-sbf` 3.0.13, `--tools-version v1.57 --arch v3`, same features as `build-devnet.sh`); checks the output is the final v3 layout. `--local-test` builds the v1.51 v3 variant that the local validator can run. | Devnet has SIMD-0500 active: only SBPF v3 deploys. A v1.51 v3 build is rejected with "invalid file header"; v1.57's final layout is accepted. Each build was checked by simulating the deploy on devnet. |
| `scripts/deploy-program.ts` (new) | Deploys with raw BPF-loader instructions: create and initialize the buffer, write chunks (paced, resumable), byte-compare the buffer, simulate, deploy, byte-compare the program data | The 3.0.13 CLI can't parse the final v3 ELF; the loader verifies it on-chain. Tested end to end on localnet before devnet. |
| `scripts/pyth-atomic.ts` (new), `scripts/smoke-trade.ts` | Orders carry their own Pyth update: `[push-oracle updatePriceFeed, placeAndTake(FullFill)]`, signed once by the trader, retried once if a newer price landed first | On a live cluster the AMM fills at once only if the oracle was posted in the order's slot (`Order::is_low_risk_for_amm`); otherwise the order sits in an auction for a filler bot |
| `scripts/devnet-setup.ts` | Writes the public RPC URL to `deployments/*.json` and masks API keys in logs | A keyed `RPC_URL` (Helius) must never reach the committed file or the console |
| `scripts/{devnet-setup,funding-crank,liquidator,smoke-trade}.ts`, `app/src/lib/drift/provider.tsx`, `app/src/lib/server/history.ts` | `marketLookupTables: []` | The SDK defaults to upstream Drift's devnet lookup table, which no longer decodes; setup failed on it |
| `scripts/start-localnet.sh` | `PROGRAM_SO` selects the program file | Local tests run the v1.51 v3 build |
| `scripts/.env.example`, `app/.env.example` | Document `RPC_URL` (scripts) and `SERVER_RPC_URL` (UI server only) | The public devnet RPC throttled the upload to ~0.25 tx/s and rate-limited two browser wallets on one machine |
| `app/src/app/api/price/route.ts`, `app/src/lib/server/pyth-atomic.ts` (new) | `/api/price { payer }` posts and verifies the VAA (faucet key pays) and returns an `updatePriceFeed` instruction whose only signer is the trader | Same-slot oracle for UI orders; the Pyth key stays on the server |
| `app/src/lib/drift/provider.tsx`, `app/src/lib/tx.ts` | Trade and close send `[price update, …order]` in one transaction, with one retry on a stale-price failure. Success is reported only after balances and positions refresh. | Atomic fills; acting on a stale balance had made a deposit fail its check |
| `app/src/app/api/rpc/route.ts` (new), `app/src/lib/rpc.ts` (new), `app/src/lib/server/env.ts`, `app/src/components/providers.tsx`, `app/src/lib/types.ts` | `SERVER_RPC_URL` for server routes; on devnet, browsers use the `/api/rpc` proxy (method allowlist) and the public WebSocket | Provider rate limits without exposing the provider key to the browser |
| `app/src/components/{account-panel,trade-box}.tsx` | Actions are disabled until the wallet's account has loaded | A click during loading was rejected with "Still loading" |
| `app/e2e/ui-smoke.mjs` | `E2E_KEYPAIRS` injects pre-funded dev-wallet keypairs | Dev wallets on devnet need SOL |
| `deployments/devnet.json` (new) | Program, state, market, mint and faucet addresses; public RPC | Plan §10 deliverable |
| `docs/devnet.md`, `app/README.md`, `docs/img/ui-devnet.png` (new) | SBPF v3 build and deploy, costs, atomic oracle updates, RPC setup, live addresses | |

Verified:
- **SBPF v3 code on localnet** (the v1.51 build, same source): setup, static-oracle trades, close and settle, crank, liquidator, and the two-wallet browser test. With a realistic oracle (live Hermes prices posted through the cloned Pyth programs), atomic trades filled from both the script and the UI.
- **Deploy (devnet):** buffer and program data both byte-compared with the file (sha256 `a23c0f385541d423…`). Cost 14.33 SOL; the 13.0 SOL buffer was refunded.
- **Setup (devnet):** state, USDC spot market and SOL²-PERP market initialized (peg $3,585.02).
- **Smoke trade (devnet):** trader A long 0.2779 at $3,602.57 and trader B short 0.2777 at $3,600.26, each in a 1,032-byte transaction carrying its own price update, first attempt.
- **Keepers (devnet):** the crank posts a price and runs `update_amms` every ~68 s with no errors; the liquidator scans every 30 s with no errors.
- **UI (devnet), browser test with two pre-funded wallets:** faucet, deposit, long and short $1k at 3x, close and settle. No errors, no 429s.

Failed attempts on the way, with what they cost:
- **Two CLI deploys (v0, v2)** were rejected at the final step. Their buffers were closed and refunded; fees were ≈ 0.067 SOL.
- **The v3 attempt through the 3.0.13 CLI** was refused before uploading, at no cost.
- **Upload on the public RPC:** about 2 h 20 min at ~0.25 tx/s before switching to Helius, which finished in ~8 min with no throttling.

## Repository cleanup

Removed files that only served the upstream project's own repository. Nothing in the program, SDK, tests, scripts or app uses them.

| Removed | What it was |
|---|---|
| `bug-bounty/`, `SECURITY.md`, `AUDIT.md` | Upstream's bug bounty, security policy and audit list |
| `CHANGELOG.md` | Upstream's release changelog |
| `.github/`, `codecov.yml`, `.coderabbit.yaml`, `.cargo/audit.toml` | Upstream's CI workflows, coverage, code-review bot and dependency-audit settings |
| `.devcontainer/`, `.husky/` | Dev container and commit hooks |
| `.verified-build.json`, `deploy-scripts/` | Verified-build metadata and the old deploy scripts. This project builds with `scripts/build-program.sh` and deploys with `scripts/deploy-program.ts` |
| `cli/` | Upstream's admin CLI |
| `.gitmodules` | A submodule entry for a folder that isn't in the repo (`serum_dex` comes from Cargo) |
| `bun.lock`, `sdk/bun.lock` | Lockfiles for bun; this project uses yarn |
| `typedoc.json`, `sdk/get_events.ts` | Docs-site config and an unused SDK script |

`package.json`: removed the `prepare` (commit hooks) and `generate-docs` scripts, and the `cli` paths from `prettify`.

Kept:
- `programs/*`: the program depends on five of them, and the SDK uses `token_faucet`.
- `deps/configs`: test accounts loaded through `Anchor.toml`.
- The protocol's own test suite in `tests/` and its runners in `test-scripts/`.
- The lint and format configs, and `LICENSE`.

`test-scripts/run-power-perp-tests.sh` also gets a fix for a Phase 4 regression. The SBPF v3 build needs `ahash` 0.8.11, which the pinned Solana 1.16 toolchain this runner builds with can't compile: it uses `BuildHasher::hash_one`. The runner now builds its test binary with `ahash` 0.8.6, then restores `Cargo.lock` exactly, even if the build fails.

Verified after the cleanup: `test-scripts/run-power-perp-tests.sh` in full: a fresh build of every program in the workspace, then the 5 SOL² bankrun tests, all passing, with `Cargo.lock` byte-identical afterwards. The Rust workspace still resolves (7 members) and the app lints clean.
