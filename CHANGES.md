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

## Landing page and hosting

| File | Change | Why |
|---|---|---|
| `app/src/app/(marketing)/` (new), `app/src/components/landing/` (new), `app/public/landing/` (new) | Landing page at `/`: live SOL² index panel, payoff chart, how it works, market specs, devnet guide | Explains the product before the trading screen |
| `app/src/app/(trade)/` (new) | The trading app moves to `/trade`, with its own dark layout. `APP_PATH` in the e2e scripts | Two root layouts: light landing page, dark app |
| `app/src/app/api/history/route.ts`, `app/src/lib/server/history.ts`, `app/src/components/price-chart.tsx` | `?points=N` downsampling. Sampling happens on request where no timer runs. The chart states its real span | Serverless functions don't keep timers; the landing page and chart need small payloads |
| `app/src/lib/server/env.ts`, `app/next.config.ts`, `app/vercel.json` (new), `.vercelignore` (new), `app/package.json` | Configuration from environment variables (`DEPLOYMENT_JSON`, `FAUCET_SECRET_KEY`). Vercel build (SDK first, tracing root, Node 24). Upload whitelist | Hosting on Vercel at https://sol2-perp.vercel.app |
| `app/src/app/api/{faucet,price,rpc}/route.ts`, `app/src/lib/server/rate-limit.ts` (new) | With `PUBLIC_DEPLOYMENT=1`: per-visitor limits on the faucet and on price posts, a faucet balance cap, and price posts only for wallets that have an account. The RPC proxy answers only where browsers use it | The public site spends the faucet's devnet SOL and the server's API quotas |
| `scripts/fund-fee-pool.ts` (new) | Admin deposit into the market's AMM fee pool | See Phase 6: the pool ran dry and stopped re-pegs and funding |

Fixes from a code review of `app/src`:

| File | Change | Why |
|---|---|---|
| `app/src/app/api/price/route.ts`, `app/src/lib/server/pyth-atomic.ts` | Posted price accounts close 90 s after the response, inside a 300 s budget that always leaves time for the close. A post that fails partway is closed too | 30 s was shorter than a slow wallet approval; a cut-off close or a partial post stranded the account's rent |
| `app/src/lib/tx.ts` | An order whose price update was already closed retries once with a fresh price and says what happened | It failed with no retry and was reported as a program error |
| `app/src/lib/drift/provider.tsx`, `app/src/components/{trade-box,position-panel,account-panel}.tsx` | One transaction at a time; amounts above 2^53 base units are rejected with a message | A shared pending flag allowed double submits; huge amounts threw silently |
| `app/src/app/api/rpc/route.ts` | Every batch entry is checked; 502 when the upstream is unreachable | A `[null]` batch slipped past the allowlist |
| `app/src/components/price-chart.tsx`, `app/src/app/api/faucet/route.ts`, `app/src/lib/server/{rate-limit,history}.ts` | The chart requests a downsampled history. Failed faucet calls don't count against the limit. The cooldown map is pruned. One history refresh runs at a time | Bandwidth, fairness and memory |

Verified on production (Vercel):
- **Pages and APIs:** the landing page, `/trade` and the APIs load, with no browser errors.
- **RPC proxy:** off, as intended (404).
- **Price posts:** a posted price account was still open at 60 s and refunded by 115 s.
- **Logs:** no errors or 5xx responses in Vercel's logs.
- **Browser test:** before deploying, the fixed build passed the two-wallet browser test (faucet, deposit, long, short, close).

## Phase 6: end-to-end run on devnet

Status (Dec 6, 2026): done. Report, screenshots and deviations: [docs/e2e.md](docs/e2e.md).

The run:
- A went long and B went short $1,000 at 3x through the UI.
- A third wallet went long $10,000, so that longs outnumbered shorts.
- All three held through two funding updates, then closed.

| File | Change | Why |
|---|---|---|
| `scripts/e2e-record.ts`, `scripts/package.json` | `yarn e2e:record`: market and wallet snapshots (`--label`, `--watch-funding N`) and the program's own records from the transaction logs (`--events`) | Evidence that doesn't depend on the UI |
| `app/e2e/phase6.mjs` | Browser steps: `open`, `imbalance`, `shots LABEL`, `close` | The run goes through the real UI, with screenshots |
| `docs/e2e/analyze.py` | Rebuilds the report's tables from the raw records. A fill that reduces a position is recognized by its recorded entry amount, because the base amount is only recorded on flips | Every number is reproducible |
| `docs/e2e.md` (new), `docs/e2e/{events,snapshots}.jsonl` (new), `docs/img/e2e/*.png` (new) | Report, raw records (18 program records, 15 snapshots) and screenshots | Plan §9 deliverable |

Verified:
- **Index:** SOL moved +0.768% between A's open and close, and the index moved +1.543%, exactly 2r + r².
- **Funding:** two updates while open, at 13:08:58 (+0.11411% per hour) and 14:00:41 (+0.01890% per hour). Longs paid and shorts received, and what the rates say is owed equals what was settled: A −$1.35, B +$1.35, C −$13.37.
- **PnL:** A +$10.17 and B −$15.88, each the SOL² move minus spread, fees and funding, equal to the cent to what the program settled into collateral.

Failed on the way:
- **13:00 funding update:** it failed 7 times with error 6251 (`FundingWasNotUpdated`). The AMM had stopped re-pegging, because moving its peg cost more than the fee pool held (about $30). It recovered at 13:08:58 after a $2,000 deposit into the pool with `scripts/fund-fee-pool.ts`.

Open items from the run (details in docs/e2e.md):
- **Mark TWAP sampling:** the crank doesn't sample the mark TWAP, because `update_perp_bid_ask_twap` needs a keeper with 1,000 USDC staked in the insurance fund. So funding is driven by the mark at the moment of each update.
- **Re-peg pinning:** curve update intensity 100 pins the mark to the index, so funding barely reflects demand for the long side. A lower intensity is untested.
- **Fee pool:** it needs a buffer on a new market.
- **Keepers:** they run on one machine.

## Funding upgrade: the convexity carry, keeper sampling, 5x risk settings

Design, derivations and test results: [docs/funding-design.md](docs/funding-design.md).

| File | Change | Why |
|---|---|---|
| `programs/drift/src/math/carry.rs` (new), `math/carry/tests.rs` (new), `math/mod.rs`, `math/constants.rs` | The underlying's variance, measured from the oracle at each funding update: log return of S from two prices of S², time-scaled samples, a 20σ cap, weights halving every 7 days, divided by the weight sum. Integer math | Longs on S² earn σ² a year from convexity; funding charges it. The old fixed 7.3% paid shorts back 6% of the convexity cost over 2021–26 |
| `programs/drift/src/state/perp_market.rs`, `state/perp_market/tests.rs`, `instructions/admin.rs` | Three fields in 16 of the market account's 22 spare bytes (size unchanged); `get_funding_offset` / `get_funding_offset_rate`, which return the carry for `PythPullSquared` markets and the fixed offset otherwise; `update_underlying_variance`; the trigger-price basis takes out the carry | No migration: zero spare bytes mean "no estimate yet". Other markets, and upstream's tests, are unchanged |
| `programs/drift/src/controller/funding.rs` | Samples the variance at each funding update, then adds the carry in place of the fixed offset, inside the tier clamp | |
| `sdk/src/math/carry.ts` (new), `math/funding.ts`, `math/market.ts`, `types.ts`, `constants/numericConstants.ts`, `index.ts`, `idl/drift.json`, `tests/math/carry.ts` (new) | Mirrors the program integer for integer; the "Next funding" estimate includes the sample the next update will take; IDL regenerated (identical to the build's apart from metadata) | The UI and keepers show what the program will charge |
| `tests/powerPerpCarry.ts` (new) | 14 bankrun tests on the real program | |
| `scripts/funding-crank.ts` | Every 45 s: post a price, then `update_perp_bid_ask_twap` (samples the mark's average, re-pegs, settles funding on the hour); logs the measured volatility | Funding reflects the hour, not the moment of settlement. Needs the keeper's 1,000 USDC insurance stake |
| `scripts/liquidator.ts` | Every 15 s: take the position over, take the deposit for negative PnL, resolve bankruptcy, then close what it took over; posts a fresh price first; loads the admin key only to mint | Bad debt was never recognized before; tier C lets the insurance fund pay it |
| `scripts/risk-settings.ts` (new), `scripts/package.json` | `yarn risk-settings` (`DRY_RUN=1` to preview): tier C, insurance fund to $5,000 (keeper 1,000 + seed), max insurance claim, open-interest cap = (fee pool + fund) / 16.7%, liquidator fee 1%, imf 0.02. Idempotent | Derived limits for 5x |
| `scripts/pyth-atomic.ts`, `scripts/smoke-trade.ts` | `placeAndTakeWithPrice` moved into the shared module | The liquidator closes positions the same way |
| `app/src/lib/server/env.ts`, `app/src/lib/types.ts`, `app/src/app/api/rpc/route.ts`, `app/src/lib/rpc.ts`, `app/src/lib/drift/provider.tsx`, `app/src/lib/tx.ts`, `app/README.md` | On the hosted site, transactions (blockhash, send, confirm) go through `/api/rpc` (same-site only, 60 calls a minute per IP, transaction methods only) while reads stay on the public RPC; polling pauses in hidden tabs; rate-limited calls retry and the toast says "Network busy"; optional `WS_URL` | Two tabs or a shared IP made trades fail with a raw 429 |
| `app/src/components/market-panel.tsx` | "Static test price" only on localnet; the convexity carry (measured volatility, what longs pay a year and a day) | |
| `app/src/components/position-panel.tsx`, `app/src/lib/drift/views.ts` | The position's carry per day | |
| `app/src/app/api/candles/route.ts`, `app/src/components/price-chart.tsx` | Fresh Coinbase candles on every call; the chart's refresh redraws every bar and keeps the view | A hole could stay in the 1-minute chart |
| `app/src/components/landing/sections.tsx`, `README.md`, `docs/funding-design.md` (new) | Describe the carry | |
| `scripts/deploy-program.ts`, `scripts/risk-settings.ts` | Exit when done | web3.js keeps the WebSocket it opened for confirmations alive, so both runs on devnet finished their work and then never exited |

## Trades and closes that the AMM couldn't fill

On devnet the shared Pyth SOL/USD feed is now updated about once a second by many posters. The price update inside a trader's order transaction was usually older than one posted while they approved it in their wallet, so the feed skipped it, the oracle wasn't posted in the order's slot, and the AMM refused the order (`AMM cannot fill order`): human-signed trades and closes failed most of the time. The order transaction is unchanged, except that it no longer reverts when the AMM can't take it; the order stays open and the server fills it.

| File | Change | Why |
|---|---|---|
| `app/src/lib/drift/provider.tsx` | Trades and closes drop the FullFill condition on devnet; if an order is still open afterwards, the app calls `/api/fill` | Instant approvals still fill in the trader's own transaction |
| `app/src/app/api/fill/route.ts` (new), `app/README.md` | Fills the wallet's newest recent open order: a fresh price, the fill (the faucet key's trading account as filler, created on first use) and, for closes, settling PnL, in one transaction | Any price posted after the order makes it low risk for the AMM, so the fill doesn't race other posters. Only the newest order, so a retry can't double a position |
| `tests/powerPerpFill.ts` (new) | Bankrun: an order placed without a fresh price rests; a keeper's fill a slot later fills it at the AMM's price; reduce-only close and PnL settle; an unfilled order expires after 60 s | |

Verified on the rehearsal validator with the feed updated about every second: the two-tab browser test with a 6-second approval delay on every signature passed (3 of 4 orders were filled by the server), and with instant approvals all 4 filled in the trader's own transaction.

## Trade box: amount × leverage

The leverage slider used to rewrite the size box with leverage × the account's whole collateral, so typing 100 and choosing 2x gave a $15,840 order on a $7,920 account. The box is now **Amount (USDC)**, the collateral behind the trade, and the slider picks a leverage from 1x to 5x without touching it; the position size (amount × leverage) is shown, and the order is sent the same way as before.

| File | Change | Why |
|---|---|---|
| `app/src/components/trade-box.tsx` | Amount input, leverage state (default 1x), "Position size" row; an amount above free collateral is refused with a message; the liquidation price is labeled for the account, and a note says margin is shared across the account | 100 USDC at 2x is a $200 position, as a trader expects |
| `app/e2e/ui-smoke.mjs`, `app/e2e/phase6.mjs` | Enter positions as amount + leverage (`enterPosition`); the deposit field is found by its exact label | The same $1,000-on-$333 trades as before |
| `app/eslint.config.mjs` | Ignore `.next-preview/` | `yarn lint` failed on that build output |

Verified on devnet with the local build: 100 USDC at 2x showed "Position size $200.00 (0.0535 contracts)" with the amount still 100, opened a $200 long, closed and withdrew; the two-tab flow with 6-second approvals passed all 12 steps (2 of 4 orders filled by the server).

## Fixes from the code review

A review of `main` found three high-priority bugs and several smaller ones. Each fix keeps the existing design: same transactions and instructions, same keepers, no program change.

| Finding | File | Fix |
|---|---|---|
| The open-interest cap could trap positions: the program checks open interest < cap after every fill, closes included, and `risk-settings` could set the cap below today's open interest (the cap in contracts falls as the price rises) | `scripts/risk-settings.ts` | The cap is never set at or below today's open interest: if the pools cover less, it's held one step above it (with a warning), so closes pass and new exposure waits. Empty pools give one step, never 0 (0 means no cap to the program) |
| The fill fallback could report "filled" for an order that wasn't: `/api/fill` filled the wallet's newest open order and called "no longer open" filled, but an expired order is canceled by the fill attempt | `app/src/app/api/fill/route.ts`, `app/src/lib/drift/provider.tsx` | The browser sends the id of the order it just placed (found by the account's next order id and the order's direction and size); the route fills only that order and reports what it filled, measured on the account before and after (`status`: filled, partial, unfilled, expired, canceled). The browser checks its position moved by the whole order before saying "filled", reading the account at the fill's slot or later |
| (found while testing) A resting market order fills only once its auction reaches the AMM's price; above $100k of 24 h volume the program starts auctions on the near side, so one fill attempt could come too early. Right at the crossing, a fill can also fail with InvalidOrderFillPrice (its average price a hair past the order's limit) | `app/src/app/api/fill/route.ts` | While the order is still open, the route tries again every 2 s, for at least 25 s and until the order's auction ends (at most 50 s, inside the route's 60 s); an InvalidOrderFillPrice attempt counts as not yet. A second request for an order being filled gets 409 instead of a fill of its own |
| The liquidator could hold positions indefinitely: it closed its whole position with one FullFill order, which reverted every round once the position was more than the AMM fills at once | `scripts/liquidator.ts`, `scripts/pyth-atomic.ts` | It closes in pieces of at most one AMM fill: each a reduce-only market order with PartialFill, the rest of the order canceled in the same transaction (the program allows immediate-or-cancel only on limit orders). It re-reads the position after each piece, up to 5 pieces a round (`LIQ_MAX_CLOSE_PIECES`), and stops if a piece fills nothing |
| The insurance claim limit was set to the fund's balance, but the program's limit is lifetime (it pays at most the limit minus past payouts): after a payout coverage counted twice, and once payouts exceeded the fund the update was rejected and the script stopped before the cap | `scripts/risk-settings.ts` | Limit = past payouts + the fund (at most tier C's $100,000). Each setting is applied on its own: a failure is reported, the rest still run, exit code 1 |
| The crank slept 45 s after each round, so a slow round stretched the gap between mark samples past 60 s | `scripts/funding-crank.ts` | Rounds start every 45 s, counted from the previous start; a round longer than that is logged and the next starts at once |
| A wallet's cooldown rejection still used up the visitor's faucet quota (3 per 10 minutes) | `app/src/app/api/faucet/route.ts` | The wallet cooldown is checked before the visitor's quota is counted; 10 sends per visitor per 10 minutes, for a room of judges on one network |
| `yarn test` in `sdk/` failed type checking: three mock markets lacked the variance fields | `sdk/tests/dlob/helpers.ts` | The fields added |
| After switching the chart's interval, a live-price reply still in flight was bucketed with the old interval and added a bar to the new chart | `app/src/components/price-chart.tsx` | Replies that land after a switch are dropped |
| A failed landing-page refresh left the last price labeled live | `app/src/components/landing/*` | The price stays, labeled "as of HH:MM, updating…" when a refresh fails or the newest sample is over 2 minutes old |

Left as they are: trade-preview details for reversals and size-based margin (the program enforces the real limits; such orders fail cleanly), rent stranded if the CLI's multi-transaction Pyth post fails partway, the stop-order trigger basis at the funding cap (needs a program upgrade; the app has no stop orders), SDK presets (every caller passes its own markets), `deploy-program --dry-run` writing the buffer (used as prep) and `keeper.json` not created by setup (documented).

Verified:
- Unit tests (21): cap floor (including a 2,000-market property test: cap > open interest, on the step grid), insurance limit, close piece size against the program's formula, crank schedule.
- SDK: `NODE_OPTIONS=--no-experimental-strip-types yarn test --exit` type-checks and runs: 98 passing, the same 17 upstream failures as before the funding change.
- Rehearsal validator (the deployed program on a copy of today's devnet state, live Pyth prices). Each bug reproduced with the old code first:
  - risk settings with a past payout of 6,000 and a fund of 5,000: the old script was rejected (`quote_max_insurance must be above … quote_settled_insurance`) and never refreshed the cap; the new one set 11,000 and the cap, and a re-run changed nothing. With the admin key unable to sign, both failing settings were reported, the cap still attempted, exit code 1.
  - open interest 13.10 against a cap of 11.10 (what the old script computes): a whale's reduce-only close reverted with MaxOpenInterest; the new script held the cap at 13.1037, the close went through, a new long that would pass the cap was still refused, and once open interest fell the cap went back to the pools' level.
  - the liquidator holding 9 contracts: the old code failed "no full fill" every round; the new one closed 7.24 (what the AMM filled at once, the rest canceled) and then the rest; a full liquidation of two accounts in one scan took over 3.54 contracts and closed them.
  - old and new cranks side by side: the new one started rounds exactly 45 s apart, the old one 47–48 s.
  - `/api/fill`, 10 cases: nine malformed bodies 400, an unknown wallet 404, an id that isn't open 409; a resting order filled, the response matching the position change, a repeat call refused; with two open orders only the one asked for filled (the old route took the newest); two calls at once filled it once (the other got 409); an order past its 60 s answered "expired" with nothing filled (the old route answered `filled: true`); a reduce-only close filled and settled its PnL; a reduce-only order bigger than the position answered "partial"; an order bigger than what the AMM fills in 50 s answered "partial" call after call, the reported fills adding up to the position change, until it expired.
  - faucet with `PUBLIC_DEPLOYMENT=1`: five cooldown rejections didn't count, 10 sends per visitor then "limit reached", another visitor unaffected; a wallet already holding 10,000 refused twelve times without using the quota.
- Browser: the chart test fails on the old code (a 5-minute bar in the hourly chart) and passes on the new; the landing test (refresh failing, then good, then an old sample) passes. With the feed updated every few seconds by another poster and 6-second approvals: the two-tab flow passed all 12 steps (3 of 4 orders filled by the server; an earlier run failed on InvalidOrderFillPrice, which is now retried), 100 USDC at 2x opened a $200 position, and with `/api/fill` answering "filled" without filling, the page said "Order placed, but not filled".

## Expired orders release their margin

An order that expired unfilled, or the unfilled rest of a partly filled one, kept its initial margin held (20% of its size) until the trader placed another order: in the live fake-fill test above, a withdrawal right after showed $313.32 of $333.33. The program cancels an expired order only when something touches it: the owner's next order, or a fill call, which it turns into a cancel, paying the caller the flat filler fee ($0.01) from the owner. Upstream keepers clear expired market orders that way; nothing here did.

| File | Change | Why |
|---|---|---|
| `scripts/liquidator.ts` | After liquidations each round, a fill call for each open perp order, other than limit orders, whose max_ts is more than 5 s behind the chain's clock; at most 20 a round, a failed one tried again after 60 s; accounts it just liquidated are skipped (liquidation cancels their orders) | The liquidator already reads every account every 15 s. Timing by the chain's clock (the Clock sysvar), not the server's, means the call can only cancel: the program checks expiry before it fills |

Verified:
- Unit tests (7): which orders are picked (market, oracle and partly filled orders; not limit, trigger or spot orders, nor unexpired or closed ones), never before the chain's clock is past max_ts by the buffer (5,000 random times), and reading the Clock sysvar.
- Rehearsal validator (the deployed program on a copy of today's devnet state), 28 checks: while orders were live the keeper sent nothing; once they expired, with the oracle 149 slots old (stale for the AMM and for margin), it cleared a market order and the rest of a partly filled one (the filled 0.02 kept), left a limit order to its owner, filled nothing, charged each owner $0.01 and credited itself $0.02. The wallet's withdrawable amount went from $962.92 back to its whole $1,000; a reduce-only withdrawal (what the app sends) left $0.01 for the fee, so the account ends at zero, not in debt. An owner's own next order cleared their expired order first, and the keeper didn't call for it; an account liquidated in the same round got no expiry call; in a 5-second loop the keeper cleared an order once, 6 s after it expired.
- Devnet, keeper updated on AWS: on its first round it cleared the order left by that live test (expired 6,901 s before); a test order placed to rest was cleared 19 s past its max_ts with nothing filled and $0.01 charged, and the wallet withdrew all of its $70.01.

## Account panel: balances, positions, orders and history

The Position card under the chart became a tabbed panel of dense tables: Balances, Positions, Open Orders, Trade History, Funding History and Order History. Every tab shows real data. The app has no TWAP, stop or take-profit orders, so the panel has no tabs or columns for them.

| File | Change | Why |
|---|---|---|
| `app/src/components/account-tables.tsx` (new, replaces `position-panel.tsx`) | The panel: tabs with counts; headers with explanations (dotted underline); the row action pinned to the right edge when the table scrolls sideways. Positions: size, value, entry, index, PnL (ROE %), liquidation price, margin (cross), funding, carry per day, close at market. Open Orders: type, direction, sizes, value, price, reduce-only, expiry, cancel one or all. In the history tabs, each row's time links to its transaction | Everything about the account in one place, in the dense style of perp exchanges |
| `app/src/app/api/account-history/route.ts`, `app/src/lib/server/account-history.ts` (new) | Reads the trading account's latest 100 transactions and decodes the program's OrderRecord, OrderActionRecord and FundingPaymentRecord events into trades (closed PnL from the fill's entry fields), funding payments, and orders with their final status (filled; canceled, with the program's reason; expired) | The program emits these events, but nothing read them back |
| `app/src/lib/drift/views.ts` | Position margin (the market's size-adjusted initial margin) and ROE; the open-orders view | The new columns |
| `app/src/lib/drift/provider.tsx` | `cancelOrders` action (one order, or several by id) | Cancel in Open Orders |
| `app/e2e/ui-smoke.mjs`, `app/e2e/phase6.mjs` | Positions are read from the panel's table; the close button is "Close position at market"; the chart is found by its candle chart's label | The new panel. The candlestick chart had already broken the smoke test's hover step |

Verified:
- The type check, lint and production build pass.
- Devnet, production build: the smoke test passed in full. Two wallets opened a $1,000 long and a $1,000 short in the UI, the Positions table showed both, and its button closed them.
- Three resting limit orders placed by script: Open Orders listed them, one row's Cancel and then Cancel All cleared them, and Order History showed all three as canceled.
- History against chain data: a wallet's 21 fills give closed PnL that matches entry and exit (e.g. $999.39 in and $1,001.15 out give +$1.75), and the two orders the keeper cleared show as expired. On the three devnet accounts with settled funding, the payments add up exactly to each account's on-chain total (−$13.365843, −$1.348648, +$1.348648).

## Payoff explainer: the cost of holding, and the order being entered

The trade page's "Why SOL²" section showed SOL² against SOL before funding, which made SOL² look strictly better. It now compares a SOL² position after a holding period's funding with a 2x SOL position, which has the same exposure at first, and follows the order in the trade box.

| File | Change | Why |
|---|---|---|
| `app/src/components/payoff-explainer.tsx` (new, the trade page's section) | A holding period (1 day, 1 week, 1 month). Two lines: SOL² after that period's carry, and 2x SOL, long or short as the trade box is set, in dollars once an amount is entered. A strip of SOL² minus 2x SOL (green ahead, red behind). The band where the carry outweighs the convexity, one standard deviation of SOL over the period. The order's liquidation point. A sentence with today's numbers | On a SOL move r, SOL² gains r² more than 2x SOL and pays σ²·t in carry, so it comes out ahead only on moves beyond σ·√t |
| `app/src/lib/trade-form.tsx` (new), `app/src/components/trade-box.tsx`, `app/src/components/dashboard.tsx` | The trade box's side, amount and leverage live in a shared context | The explainer shows the order being entered |

The landing page keeps its original chart (`payoff-chart.tsx`).

Verified: the type check, lint and production build pass. In the browser, the three periods, long and short, dollars, the liquidation point, the hover readout and the table agree with the formulas (e.g. SOL +19.5% on a $1,000 long held a week: SOL² +$415.11, 2x SOL +$390.00). The devnet smoke test passed with the trade box on the shared state.

## Landing page: a dark, data-first redesign

The landing page moved from a light editorial layout to a dark one built around the payoff, modeled on the structure of data-led product pages: a headline beside a live chart, a two-tone statement, then a four-chapter scroll story with a sticky index.

| File | Change | Why |
|---|---|---|
| `app/src/components/landing/hero.tsx` (new) | The headline beside a panel with the live SOL² index and a glowing payoff curve: SOL² against a 2x SOL position for SOL moves of −40% to +50%, labelled points, a crosshair readout by pointer or arrow keys, and a table for screen readers | The curve is the product, so it leads |
| `app/src/components/landing/story.tsx` (new) | "SOL² bends the line", then four chapters. The payoff: move-by-move bars of SOL² and 2x SOL with the r² edge. The carry: the funding longs pay, and the break-even move (σ·√t) for a day, a week and a month. The engine: what happens to every order. The market: the spec list | Each chapter answers one question a trader has before trading |
| `app/src/components/landing/use-scroll-spy.ts` (new) | Which chapter is being read, for the sticky index; adapted from the Scroll Spy component on 21st.dev | The index follows the reader and its links jump to a chapter |
| `app/src/components/landing/sections.tsx`, `site-header.tsx`, `brand.tsx` | The devnet section (a framed screenshot of the trading screen beside three features), the footer, a sticky header, and the shared buttons, eyebrow and display style | The rest of the page in the new style |
| `app/public/landing/trade-screen.png` (replaces `app-devnet.png`) | A fresh screenshot of the trading screen with an open long, taken on devnet | The old one showed the previous trade page |
| `app/src/app/globals.css`, `app/src/app/(marketing)/layout.tsx` | The landing page's palette: night, chalk, iris and mint, with contrast ratios measured on the background. Smooth in-page scrolling below the sticky header, and a one-time draw-in of the curve, both only when reduced motion is off | The light palette and its gradient panels were retired |
| Removed: `live-panel.tsx`, `market-card.tsx`, `app/src/components/payoff-chart.tsx` | Only the old landing page used them | |

Verified: the type check, lint and production build pass. In the browser at 1440 and 390 px wide: the live index loads, the curve's readout matches the formulas by pointer and by keyboard (SOL +15%: SOL² +32.2%, 2x SOL +30.0%, edge 2.3%), the index's links jump to their chapters and it follows the scroll, and the page logs no errors.


## Renamed to Quadro

The product is now called Quadro; the logo, the x² mark, is unchanged. The market keeps its name, SOL²-PERP.

| File | Change |
|---|---|
| `app/src/components/landing/brand.tsx`, `site-header.tsx`, `sections.tsx` | The landing page's wordmark, home links and footer say Quadro |
| `app/src/components/header.tsx`, `app/src/app/(trade)/layout.tsx`, `app/src/app/(marketing)/layout.tsx` | The trading app's header and both page titles |
| `README.md`, `app/README.md`, `app/brand.md` | The project's name in the docs |
| `app/public/landing/quadro-trade.png` (replaces `trade-screen.png`), `docs/img/ui-devnet.png` | Screenshots of the trading screen with the new name |

Kept as they were, because changing them would break saved browser state without anyone seeing the difference: the Vercel project's name (sol2-perp), the app's package name, and the dev wallet's storage key. The site's address moved to https://quadro-perp.vercel.app.

## Phantom only

The connect button offers one wallet, Phantom. Solflare is gone, and so are the other Solana wallets the wallet library used to list on its own when a browser had them installed (Backpack and others).

| File | Change | Why |
|---|---|---|
| `app/src/components/providers.tsx` | Only the Phantom adapter, plus the test-only dev wallet when the server enables it (`DEV_WALLET=1`). A wrapper narrows the wallet context, which the connect popup and the app read, to those wallets, and drops a remembered connection to any other wallet | The wallet library adds every installed Wallet Standard wallet and has no option to turn that off |
| `app/package.json`, `app/yarn.lock` | `@solana/wallet-adapter-solflare` removed | No longer used |

Verified: with two other wallets present in the browser (registered the way installed extensions register), the connect popup lists only Phantom, and Phantom plus the dev wallet with `DEV_WALLET=1`; the live site's old setup listed all three under the same test. The devnet smoke test passed: two dev wallets connected, deposited, opened a $1,000 long and a $1,000 short, and closed them.

## Market stats bar: less crowded

The stats above the chart went from seven to six, each with one short line of detail, and nothing was dropped.

| File | Change |
|---|---|
| `app/src/components/market-panel.tsx` | The SOL price joins the SOL² index as "= ($60.205)²", next to the oracle's freshness. Shorter labels (Funding, 1 h; Carry; Open interest), one-line details, dividers between stats on wide screens and three columns below 1280 px. Each label explains its number on hover and keyboard focus, as the account panel's headers do |

Verified: the type check, lint and production build pass; the bar checked at 1920, 1440, 1280, 1024 and 390 px wide, with its tooltips.

## A docs page, and a quieter trading screen

The trading screen lost its explanations: the chart's caption and table view, the note under the trade button, and the "Why SOL²" section. They moved, with the rest of how the product works, to a docs page at `/docs`.

| File | Change |
|---|---|
| `app/src/app/(marketing)/docs/page.tsx` (new), `app/src/components/landing/docs-nav.tsx` (new) | Nine sections (overview, getting started, the index, payoff, funding, orders and fills, margin and liquidation, the trading screen, network and contracts) beside a sticky table of contents that follows the reader |
| `app/src/components/price-chart.tsx`, `trade-box.tsx` | The chart's caption and table view, and the note under the trade button, are gone |
| `app/src/components/dashboard.tsx`; removed `payoff-explainer.tsx` | No payoff section on the trading screen; the footer is one line with a link to the docs |
| `app/src/components/account-tables.tsx` | Open Orders, when empty, says why: market orders fill right away, and one waits there only for the few seconds before its fill |
| `app/src/components/landing/site-header.tsx`, `sections.tsx` | The header's Docs link opens `/docs` (the source code has its own link); section links work from any page; the docs use a compact footer |

Verified: the type check, lint and production build pass. In the browser: the docs at desktop width with the table of contents following the scroll, and the trading screen with a dev wallet connected (Open Orders' message, no explainer, the new footer). The devnet smoke test passed.

## Docs: architecture diagrams

The docs page has an Architecture section with two Mermaid diagrams, drawn in the docs' colors.

| File | Change |
|---|---|
| `app/src/app/(marketing)/docs/page.tsx` | The components: the browser (the app, the protocol SDK, Phantom), the Next.js server routes on Vercel, the data providers (Pyth Hermes, Coinbase, Helius), the program and its accounts on Solana devnet, and the keepers on AWS. The life of an order: the price request, one signed transaction, and the server's late fill when a newer price landed first |
| `app/src/components/landing/mermaid.tsx` (new), `app/package.json`, `app/yarn.lock` | Draws a diagram in the browser with Mermaid 12, loaded only on pages that use it; until it is drawn, or if drawing fails, the diagram's source shows instead |

Verified: the type check, lint and production build pass; both diagrams draw on the docs page with no errors.

