# SOL² power perp on devnet: deployment guide and market parameters

Status: scripts done and tested on a local validator. The devnet deploy is waiting on SOL; fresh price posting is waiting on a Pyth API key.

## Addresses

| | |
|---|---|
| Program ID | `7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX` |
| Admin / upgrade authority / USDC mint authority | `CX2w5FyZrVRsVL6cMs9qZ8Qv5MS3Px7RgEQq3pfA4AgG` (`keys/admin.json`) |
| Mock USDC mint | `CA7kGeJwHV3hUy7zAVUGWG4gkT8LKBhN5ZXDpNUfvvF6` (`keys/usdc-mint.json`, 6 decimals) |
| Oracle (market 0) | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`: Pyth sponsored SOL/USD feed account, shard 0, owned by Pyth's receiver `rec5EKMG…` |
| Pyth feed ID | `0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d` (Crypto.SOL/USD, confirmed via Hermes) |

`deployments/devnet.json` is written by `scripts/devnet-setup.ts` after the deploy.

## Deploy cost (devnet rent, Dec 2026)

The devnet build (`deploy-scripts/build-devnet.sh`) is 6,510,072 bytes.

| Item | SOL |
|---|---|
| Program data, `--max-len` 7,161,079 (1.1× for upgrades) | 18.44 (locked) |
| Upload buffer | 16.76 (refunded after deploy) |
| Peak needed | ≈ 35.3 |

The plan's 2× `--max-len` exceeds the 10 MiB account limit.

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
| Oracle slot delay override | 30 slots (~12 s) | Immediate AMM fills tolerate the gap between a price post and the trade |
| Min perp auction duration | 0 | Market orders fill against the AMM at once (no filler bot) |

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

## Oracle freshness

`placeAndTake` fills against the AMM need an oracle posted within `oracle_slot_delay_override` slots. Pyth's own scheduler updates the devnet feed only every ~20 s–3.5 min. Since Aug 26, 2026, Hermes requires a Pyth API key (`Authorization: Bearer`).

`scripts/post-pyth-price.ts` posts a fresh Hermes update into the feed through Pyth's receiver and push-oracle programs, using `PYTH_API_KEY` from `scripts/.env`. Run it before trades and in the crank. The UI must fetch updates through a server route so the key stays off the client.

## Keepers

- `scripts/funding-crank.ts`, every 60 s:
  - posts a fresh price (if a key is set)
  - runs `update_amms`, which keeps the AMM pegged and the TWAPs accruing; funding is refused if the AMM wasn't updated within `funding_period` slots
  - calls `updateFundingRate` when Drift's on-the-hour window opens
- `scripts/liquidator.ts`: scans all users every 30 s and calls `liquidatePerp` from its own funded Drift account.

Drift's `keeper-bots-v2` wasn't used: it's archived and pinned to the npm SDK, which doesn't know this program ID or `PythPullSquared`.

## Run it

```sh
# local validator mirroring devnet (no SOL needed)
bash deploy-scripts/build-devnet.sh && mkdir -p target/devnet && cp target/deploy/drift.so target/devnet/
scripts/start-localnet.sh --static-price      # or without the flag once PYTH_API_KEY is set
cd scripts && CLUSTER=localnet yarn setup && CLUSTER=localnet yarn smoke:trade
CLUSTER=localnet yarn crank --once && CLUSTER=localnet yarn liquidator --once

# devnet (after funding keys/admin.json with ~36 SOL)
solana program deploy target/devnet/drift.so --program-id keys/drift-program.json \
  --keypair keys/admin.json --upgrade-authority keys/admin.json --max-len 7161079 --url devnet
cd scripts && CLUSTER=devnet yarn setup && CLUSTER=devnet yarn smoke:trade
CLUSTER=devnet yarn crank          # keep running
CLUSTER=devnet yarn liquidator     # keep running
```

## UI (Phase 5)

`app/` is the Next.js front end. See `app/README.md` for details and `docs/img/ui-localnet.png` for a screenshot.

```sh
cd app && yarn install && cp .env.example .env.local     # set CLUSTER (and PYTH_API_KEY on devnet)
yarn build && yarn start -p 3417                            # http://localhost:3417
UI_URL=http://127.0.0.1:3417 node e2e/ui-smoke.mjs          # two-wallet browser test (localnet)
```

- **Faucet:** `scripts/devnet-setup.ts` funds a dedicated `keys/faucet.json` with 100M mock USDC and a little SOL. The UI's server route transfers from it, so the web server never holds the admin key (upgrade authority, Drift admin, mint authority). A public mint authority isn't possible for an SPL mint: anyone could mint, and a faucet program would be new on-chain code.
- **Price freshness:** with `PYTH_API_KEY` set, the UI posts a fresh Hermes price, paid by the faucet key, before each trade and close.
- **On devnet:** set `DEV_WALLET=1` to also offer the in-browser test wallet there, for example for the Phase 6 two-wallet run.
