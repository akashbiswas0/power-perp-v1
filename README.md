# Quadro

Quadro lets you trade SOL², the square of SOL's price, as a perpetual future on Solana. When SOL rises 10%, SOL² rises 21%; when SOL falls 10%, SOL² falls 19%. You get option-like convexity in one market, with no strikes and no expiry, and up to 5× leverage. Longs pay for the curve through funding.

It runs on devnet with test USDC, so you can try it without risking anything.

[App](https://quadro-perp.vercel.app/trade) · [Docs](https://quadro-perp.vercel.app/docs) · [Program on Explorer](https://explorer.solana.com/address/7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX?cluster=devnet)

![Quadro's trading screen on devnet](docs/img/ui-devnet.png)

## The problem

Leverage on a perp is a straight line. A 2× SOL position gains 20% when SOL rises 10%, and loses exactly 20% when it falls 10%. Getting more on the way up and less on the way down takes options, which bring strikes, expiries, liquidity split across many contracts, and positions that have to be rolled.

A perpetual with a curved payoff is the simple version, but it has to be priced right. If funding doesn't charge for the convexity, longs get a free option and shorts pay for it. The index also has to be one the chain can compute, without an off-chain service anyone has to trust.

## Why use it

- **Convexity without strikes or expiry.** One market, SOL²-PERP, held for as long as you like.
- **A fair price for the curve.** Funding charges SOL's variance, measured on-chain: about 0.1% a day at 60% volatility. Over a holding time t, SOL² beats a 2× SOL position when SOL moves more than σ√t either way.
- **One signature per trade.** Each order brings its own fresh Pyth price in the same transaction, so it fills against the AMM at once.
- **No off-chain index.** The program squares Pyth's SOL/USD price on-chain, confidence included.
- **Free to try.** Connect Phantom with a little devnet SOL, take 10,000 test USDC from the faucet in the app, and trade.

## How it works

You deposit test USDC as collateral, then pick long or short, an amount and a leverage up to 5×. The app asks the server for a fresh Pyth price update, and one transaction posts that price and places the order. The program fills it against the AMM at its mark, for a 0.10% taker fee. If a newer price lands on-chain first, the server fills the order a few seconds later.

From there, two keepers run around the clock:

- Funding settles every hour, in two parts. The convexity carry is SOL's variance, measured on-chain from the oracle: σ²/365 of the position a day, paid by longs. The premium, between the AMM's mark and the index, pulls the mark back to the index. A crank posts prices and samples the mark every 45 s, so the hour's funding reflects the whole hour.
- Margin is cross margin: 20% initial (up to 5×) and 10% maintenance, more for large positions. A liquidator checks every account every 15 s and closes positions that fall below maintenance. Open interest is capped by the fee pool and the insurance fund, which covers bad debt.

Here's a real one from devnet: a [$1,000 long at 2×](https://explorer.solana.com/tx/3iNKxBDScricqswgqegLsbDXaKvRHqjN7kyuimiNJpHoat5XjWEHTJFYSSBpvxHUeXERY8xhBdZBtP1Abk11MRk8?cluster=devnet), opened with one signature: the Pyth price update and the order in the same transaction. It was [closed](https://explorer.solana.com/tx/38zauhejz8XmTLQ5QSvamyTK7ppouEpRFu8U3pwqvPxmn32djgfsMBjjkaKXviMwmKEoF4WJunMi3MxKzFtQLCvk?cluster=devnet) at market about 20 seconds later.

The full rules, including the payoff, funding and margin math, are in the [docs](https://quadro-perp.vercel.app/docs). The design notes are in [docs/](docs/): the [funding design](docs/funding-design.md), the [oracle guard rails](docs/oracle-guardrails.md) and the [end-to-end devnet run](docs/e2e.md).

## Architecture

```mermaid
flowchart LR
    Pyth["Pyth Hermes<br/>SOL/USD prices"]
    User["Trader<br/>(Phantom)"]
    App["Web app<br/>Next.js"]

    subgraph Server["Server routes (Vercel)"]
        Price["/api/price<br/>a fresh Pyth update"]
        Rpc["/api/rpc<br/>sends transactions"]
        Fill["/api/fill<br/>late fills"]
        Faucet["/api/faucet<br/>test USDC"]
        Reads["/api/live, candles, history<br/>chart data"]
    end

    subgraph Keepers
        Crank["Funding crank<br/>prices, mark, funding"]
        Liq["Liquidator"]
    end

    subgraph Devnet["Solana devnet"]
        Feed["Pyth SOL/USD feed"]
        Program["Quadro program<br/>SOL²-PERP, USDC vault, accounts"]
    end

    User --> App
    App -- "a price for this order" --> Price
    Price --> Pyth
    App -- "one signed transaction:<br/>post price + place order" --> Rpc
    Rpc -- "via Helius" --> Program
    App -- "test USDC" --> Faucet
    App -- "chart data" --> Reads
    Fill -- "fresh price + fill" --> Program
    Crank -- "post prices" --> Feed
    Crank -- "sample mark, settle funding" --> Program
    Liq -- "liquidate" --> Program
    Feed -- "read squared" --> Program
```

Each order carries its own price. The app gets a fresh Pyth update from `/api/price`, and the one transaction the trader signs posts it and places the order, so the program prices the order against the newest on-chain SOL/USD, squared. The server only steps in when a newer price lands first: `/api/fill` posts a fresh price and fills that one order.

The program is built on the open-source Drift Protocol v2, with two additions: the `PythPullSquared` oracle source, which squares Pyth's price and confidence on-chain, and a funding model with the measured-variance carry. The AMM, cross margin, liquidations and insurance fund come from the base protocol.

## Tech stack

- **On-chain:** Rust, Anchor 0.29, built for SBPF v3; tested with Rust unit tests and bankrun
- **Client SDK:** TypeScript, `@solana/web3.js`, the protocol SDK with `PythPullSquaredClient`
- **Backend:** Next.js server routes on Vercel; the keepers are TypeScript services on a server
- **Frontend:** Next.js 16, React 19, Tailwind CSS, Phantom
- **Data:** Pyth (Hermes and the Solana receiver), Coinbase SOL-USD candles, Helius devnet RPC

## Running locally

You need Node 24 and Yarn. `scripts/toolchain-env.sh` sets up the pinned toolchain for the current shell only (Solana 1.16.27, Rust 1.70.0, Anchor 0.29.0), so your global Solana, Anchor and Rust defaults stay untouched. Devnet only accepts SBPF v3 programs, which `scripts/build-program.sh` builds.

```sh
source scripts/toolchain-env.sh
cd sdk && yarn install --frozen-lockfile && yarn build && cd ..   # the scripts and the app use this SDK
scripts/build-program.sh --local-test
PROGRAM_SO=target/sbpf-v3/deploy/drift.so scripts/start-localnet.sh --static-price   # in another terminal
cd scripts && yarn install && CLUSTER=localnet yarn setup && cd ..
cd app && yarn install && cp .env.example .env.local && yarn build && yarn start -p 3417
```

Open http://localhost:3417 for the landing page and http://localhost:3417/trade for the app. To run against devnet, set `CLUSTER=devnet` in `app/.env.local`, along with `PYTH_API_KEY` and `SERVER_RPC_URL` (see [app/README.md](app/README.md)). Deploying the program and running the keepers is covered in [docs/devnet.md](docs/devnet.md).

Tests:

```sh
scripts/cargo-test.sh                  # program unit tests
test-scripts/run-power-perp-tests.sh   # SOL² bankrun tests
```

## License

Apache-2.0, see [LICENSE](LICENSE). Built on the open-source Drift Protocol v2.
