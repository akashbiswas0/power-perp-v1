# CHANGES

This repo is a fork of [velocity-exchange/protocol-v2](https://github.com/velocity-exchange/protocol-v2), formerly drift-labs/protocol-v2 (Apache-2.0, archived). It branches from upstream `13e8e9b8` (2026-06-23, "sdk: release v2.163.0-beta.1"). This file lists every file changed relative to upstream and why.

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
