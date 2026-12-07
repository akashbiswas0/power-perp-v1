# SOL² Power Perp

A perpetual future on SOL², the square of the SOL/USD price, live on Solana devnet.

**Live:** https://sol2-perp.vercel.app (devnet, mock USDC). The trading app is at `/trade`.

A long position gains about twice SOL's move on small moves, and more on large rallies: SOL +10% means SOL² +21%, and SOL −10% means SOL² −19%. Longs pay for that convexity through funding: SOL's variance, measured on-chain from the oracle, about 49% a year at 70% volatility. Funding also charges the mark–index premium, which keeps the mark anchored to the squared index.

![SOL² Perp trading UI on devnet](docs/img/ui-devnet.png)

## How it works

- **Index.** The program reads Pyth's SOL/USD price and squares it on-chain (the `PythPullSquared` oracle source), with confidence 2·p·c.
- **Fresh prices.** Every trade carries its own Pyth price update in the same transaction, so the order fills against the AMM at once.
- **Mark.** An AMM pegged to the SOL² index quotes long and short prices.
- **Funding.** Settled every hour: the mark–index premium plus the convexity carry, SOL's annualized variance σ², which longs pay (σ²/365 a day). The program measures σ² itself at each funding update: squared hourly returns of SOL, scaled by the time between updates, capped at 20σ per sample, averaged with a 7-day half-life. This replaces the base protocol's fixed 7.3% a year. See [docs/funding-design.md](docs/funding-design.md).
- **Margin and limits.** Collateral is mock USDC. Initial margin is 20% (up to 5x leverage) and maintenance margin is 10%, rising for large positions (size-based margin). Open interest is capped by the fee pool and the insurance fund, which covers bad debt.
- **Keepers.** A crank posts prices and samples the mark's average every 45 s, so funding reflects the whole hour; it settles funding on the hour. A liquidator checks every account every 15 s and runs the full sequence: take the position over, take the deposit for negative PnL, resolve bankruptcy. It then closes what it took over in pieces the AMM can fill at once, and clears expired orders, which otherwise keep their margin held until the trader's next order.

## Repository layout

| Path | What's there |
|---|---|
| `programs/drift` | The on-chain program, with the `PythPullSquared` oracle source and its unit tests |
| `sdk` | TypeScript SDK, including `PythPullSquaredClient` |
| `tests/powerPerp.ts` | Bankrun tests: pricing, trades, PnL on the squared index, funding, liquidation |
| `tests/powerPerpCarry.ts` | Bankrun tests: the measured-volatility carry, keeper sampling, insurance fund, open-interest cap, size-based margin, liquidation through bankruptcy |
| `scripts` | SBPF v3 build and deploy, devnet setup, risk settings, funding crank, liquidator, smoke trades |
| `app` | Next.js trading UI: faucet, deposit and withdraw, leveraged longs and shorts, positions, price and payoff charts |
| `deployments/devnet.json` | Devnet addresses |
| `docs` | Research notes, implementation plan, oracle guard rails, devnet runbook |

## Devnet deployment

| | Address |
|---|---|
| Program | `7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX` |
| SOL²-PERP market | `FS4QfWLqW4GN9YgMfLGNUUUq15bG7kpbhUBk4XTu2v98` |
| State | `vUYT7AjSHxSKCaRh5NpExPCt13qqGiqpmiUzGViRJnD` |
| Mock USDC mint | `CA7kGeJwHV3hUy7zAVUGWG4gkT8LKBhN5ZXDpNUfvvF6` |
| Pyth SOL/USD price account | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |

## Run it

Toolchain for the current shell only (global Solana, Anchor and Rust defaults stay untouched):

```sh
source scripts/toolchain-env.sh            # Solana 1.16.27, Rust 1.70.0, Anchor 0.29.0, Node 24
cd sdk && yarn install --frozen-lockfile && yarn build && cd ..   # scripts and app use this local SDK
```

Tests:

```sh
scripts/cargo-test.sh                      # program unit tests
test-scripts/run-power-perp-tests.sh       # SOL² bankrun tests
```

Devnet. The scripts read `PYTH_API_KEY` and `RPC_URL` from `scripts/.env` (see `scripts/.env.example`):

```sh
scripts/build-program.sh                   # SBPF v3 build → target/devnet/drift.so
cd scripts && yarn install
CLUSTER=devnet npx tsx deploy-program.ts   # deploy the program (see docs/devnet.md)
CLUSTER=devnet yarn setup                  # mock USDC, state, SOL²-PERP market
CLUSTER=devnet yarn risk-settings          # tier C, insurance fund, OI cap, fees (DRY_RUN=1 to preview)
CLUSTER=devnet yarn smoke:trade            # a long and a short against the AMM
CLUSTER=devnet yarn crank                  # keep running: prices, mark sampling, funding
CLUSTER=devnet yarn liquidator             # keep running: liquidations
```

Local validator:

```sh
scripts/build-program.sh --local-test
PROGRAM_SO=target/sbpf-v3/deploy/drift.so scripts/start-localnet.sh --static-price
cd scripts && CLUSTER=localnet yarn setup && CLUSTER=localnet yarn smoke:trade
```

Trading UI (more in [app/README.md](app/README.md)):

```sh
cd app && yarn install && cp .env.example .env.local   # set CLUSTER; on devnet also PYTH_API_KEY and SERVER_RPC_URL
yarn build && yarn start -p 3417                       # landing page http://localhost:3417, app at /trade
```

## Docs

- [Implementation plan](docs/implementation-plan.md): the phases and what each one delivers
- [Research notes](docs/research-notes.md): power perps and fair funding
- [Funding design](docs/funding-design.md): the convexity carry, keeper sampling and the 5x risk settings, with test results
- [Oracle guard rails](docs/oracle-guardrails.md): how the program's oracle checks behave on a squared index
- [Devnet runbook](docs/devnet.md): build, deploy, market parameters, keepers
- [End-to-end run](docs/e2e.md): Phase 6 on devnet: fills, funding, PnL vs SOL² math, screenshots, deviations
- [CHANGES.md](CHANGES.md): every change, phase by phase

## Status

Phases 0–6 are done: squared oracle, SDK, tests, devnet deployment with keepers, the trading UI, and an end-to-end run on devnet through two funding updates ([results](docs/e2e.md)). In that run, the index and PnL matched SOL² math to the cent, and funding barely reflected demand. The funding upgrade addresses that: the measured-volatility carry, keeper sampling of the mark's average, and the 5x risk settings ([design](docs/funding-design.md)). The keepers run on a hosted server.

## License

Apache-2.0, see [LICENSE](LICENSE). Built on the open-source Drift Protocol v2.
