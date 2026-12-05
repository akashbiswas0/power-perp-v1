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
| `.gitignore` | Ignores `/keys` (program and admin keypairs) |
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
