# Quadro UI

Minimal Next.js 16 (App Router) front end for the SOL² power perp: market stats, deposit and
withdraw, long/short against Drift's AMM, an account panel (balances, positions, open orders, and
trade, funding and order history) and a candle chart of the index with the mark. Phase 5 of
`docs/implementation-plan.md`.

Routes: `/` is the landing page and `/docs` the documentation (`src/app/(marketing)`, dark with its own warmer palette), `/trade` is the trading
app (`src/app/(trade)`, the shadcn dark theme). Each route group has its own root layout, so the two themes never mix.

![Quadro UI on localnet](../docs/img/ui-localnet.png)

## Run it

```sh
# 1. a market to talk to (see docs/devnet.md): local validator + setup, or the devnet deployment
scripts/start-localnet.sh --static-price          # in another terminal
cd scripts && CLUSTER=localnet yarn setup && cd ..

# 2. the UI
cd app
yarn install
cp .env.example .env.local                        # CLUSTER, optional PYTH_API_KEY
yarn build && yarn start -p 3417                  # or: yarn dev -p 3417; app at http://localhost:3417/trade
```

`CLUSTER` (`localnet` or `devnet`) picks `../deployments/<cluster>.json` at request time.

## Hosting on Vercel

The app runs on Vercel as the project `sol2-perp`, live at https://quadro-perp.vercel.app: the landing page at `/`, the docs at `/docs` and the trading app at `/trade`, on devnet.

- **Project settings:** root directory `app`, Node.js 24.x, and files outside the root directory included, since the app links `../sdk`.
- **Build:** `app/vercel.json` builds the SDK before installing the app. On Vercel, `next.config.ts` traces files from the repo root, so the linked SDK ships with the server functions.
- **Deploy:** run `vercel deploy --prod` from the repo root. The CLI ignores `.gitignore`, so `.vercelignore` is a whitelist (`app/`, `sdk/`, `deployments/`): nothing from `keys/` and no `.env` file is ever uploaded.
- **Price history:** on serverless, the history starts when a function instance starts. The chart says "Since …" until it holds 24 hours.

Production environment variables:

| Name | Value |
|---|---|
| `CLUSTER` | `devnet` |
| `DEPLOYMENT_JSON` | The contents of `deployments/devnet.json` (public addresses) |
| `RPC_URL` | `https://api.devnet.solana.com`. Browsers read from it directly; only their transactions go through `/api/rpc`. |
| `SERVER_RPC_URL` | The provider RPC for the server routes (sensitive) |
| `WS_URL` | Optional: the WebSocket for transaction confirmations, default `wss://api.devnet.solana.com/` |
| `PYTH_API_KEY` | The Hermes key (sensitive) |
| `FAUCET_SECRET_KEY` | The faucet keypair's JSON array (sensitive) |
| `PUBLIC_DEPLOYMENT` | `1`. It turns on rate limits for `/api/faucet` and `/api/price`, a faucet balance cap, and price posts only for wallets with an account. |
| `APP_DATA_DIR` | `/tmp/sol2`, the history sampler's scratch file |

## How it works

- **Browser:** the local Drift SDK (`link:../sdk`) with a polling `DriftClient` per connected wallet.
  - Orders are `placeAndTakePerpOrder` market orders with `FullFill`, so an order the AMM can't fill reverts instead of succeeding empty.
  - Close sends the reduce-only order plus `settle_multiple_pnls(TrySettle)` in one transaction.
  - The account panel under the chart is a set of tabbed tables. Balances, Positions and Open Orders come from the polled account; an open order can be canceled (one, or all). Trade, Funding and Order History come from `/api/account-history` while one of those tabs is open, every 20 s and after each action.
  - The first deposit runs `initializeUserAccountAndDepositCollateral`.
- **Wallets:** Phantom and Solflare through the wallet adapter. On localnet (or with `DEV_WALLET=1`) there is also a test-only *Dev wallet*: a keypair kept in localStorage.
- **Server routes** (Node; only `keys/faucet.json`, `PYTH_API_KEY` and `SERVER_RPC_URL` live here):
  - `POST /api/faucet` sends 10,000 mock USDC from the faucet treasury that `scripts/devnet-setup.ts` funds, plus 2 SOL on localnet. One request per wallet every 30 s.
  - `POST /api/price { payer }` posts and verifies the latest Hermes SOL/USD VAA (paid by the faucet key) and returns a Pyth `updatePriceFeed` instruction with the trader as its only signer. The browser puts it in front of the order in **one transaction**. Drift's AMM fills at once only if the oracle was posted in the order's slot (`Order::is_low_risk_for_amm`). If a newer price lands first, the order reverts and the UI retries once. It needs `PYTH_API_KEY`.
  - `POST /api/fill { owner, orderId }` fills that open SOL² order (the one the browser just placed) when the AMM didn't take it in the trader's own transaction. On devnet the shared Pyth feed is updated about every second, so the price an order carries is often older than one posted while the trader approved it; the feed skips it and the AMM won't fill in that slot. The order then stays open, and the server posts a fresh price and fills it in its own transaction (faucet key as the filler, settling PnL for closes). While the order's auction hasn't reached the AMM's price yet it tries again every 2 s, for at least 25 s and until the auction ends (at most 50 s), and reports what it filled (`status`: filled, partial, unfilled, expired or canceled), measured on the account before and after; the browser checks the position itself before saying "filled". Unfilled orders expire after 60 s, and the liquidator then clears them, which releases their margin.
  - `GET /api/history` returns index and mark samples taken every 10 s and kept for 24 h in `.data/`.
  - `GET /api/account-history?authority=<wallet>` returns that wallet's SOL² trades, funding payments and orders, newest first, from the program's events (OrderRecord, OrderActionRecord, FundingPaymentRecord) in its trading account's latest 100 transactions. These include the keepers' fills, expiries and liquidations. Parsed transactions are cached per server instance, so a repeat read fetches only new ones. With `PUBLIC_DEPLOYMENT`, 30 requests a minute per IP.
  - `POST /api/rpc` is a JSON-RPC proxy to `SERVER_RPC_URL` with a method allowlist. On devnet with `SERVER_RPC_URL` set, browsers use it instead of the throttled public endpoint, and the provider key never reaches the browser. With `RPC_URL` also set (the hosted site), browsers read from `RPC_URL`, including the 2 s polling, and send only transactions here (blockhash, send, confirm). The proxy then takes only those methods, only from the site's own pages, and at most 60 calls a minute per IP.

## Check it

```sh
yarn lint
UI_URL=http://127.0.0.1:3417 node e2e/ui-smoke.mjs   # two dev wallets: long and short $1k at 3x, then close
# devnet: start the app with DEV_WALLET=1, fund two keypairs with ~0.1 devnet SOL each, then
E2E_KEYPAIRS=/path/a.json,/path/b.json UI_URL=http://127.0.0.1:3417 node e2e/ui-smoke.mjs
```

The smoke test drives your installed Chrome via `playwright-core` (no browser download) and
writes screenshots to `e2e/screenshots/`.
