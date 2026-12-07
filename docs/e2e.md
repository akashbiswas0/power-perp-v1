# End-to-end run on devnet (Phase 6)

> This run used the funding before the funding upgrade: the premium plus a fixed 7.3% a year, with the
> mark's average sampled only at fills and settlements. The upgrade replaced the fixed part with the
> measured-volatility carry and samples the mark every 45 s; see [funding-design.md](funding-design.md).

On December 6, 2026, from 12:17 to 14:02 UTC, three wallets traded the SOL² market on devnet through the trading UI:
- A went long $1,000 at 3x, and B went short $1,000 at 3x.
- C went long $10,000, so that longs outnumbered shorts.

All three held their positions through two funding updates and then closed.

The numbers come from two sources: the program's own records (the fill, funding and settlement events in the transaction logs) and on-chain snapshots. `python3 docs/e2e/analyze.py` rebuilds every table from the raw files in [`docs/e2e/`](e2e/).

**Result:**
- **Index:** it tracked SOL² exactly.
- **Funding:** longs paid shorts at both updates.
- **PnL:** each wallet's PnL equals the SOL² move minus spread, fees and funding, to the cent.

Funding also deviated from how a power perp should charge it, for reasons in the AMM rather than the oracle:
- the AMM keeps the mark pinned to the index
- the mark TWAP is only sampled when something trades or settles
- a thin fee pool froze the AMM for about 37 minutes and delayed one funding update by 9 minutes

See [What deviates from power-perp math, and why](#what-deviates-from-power-perp-math-and-why).

## Setup

| | |
|---|---|
| Market | SOL²-PERP (`FS4QfWLqW4GN9YgMfLGNUUUq15bG7kpbhUBk4XTu2v98`); index = (Pyth SOL/USD)² |
| Funding | Hourly. The rate per hour is (mark TWAP − oracle TWAP) / 24, plus a fixed offset of 7.3% a year paid by longs |
| Margin | 20% initial (5x max), 10% maintenance |
| AMM | Curve update intensity 100: every crank run re-pegs it toward the index |
| Wallets | A `14i8…mAww`, B `DfA1…Yy1j`, C `PQXP…aW3h`: throwaway keypairs holding a little devnet SOL for fees |
| Keepers | Funding crank every ~60 s (posts a Pyth price, runs `update_amms`, and calls `updateFundingRate` when an hour is due); liquidator every 30 s |

**How the wallets traded:** each one used the UI's faucet, deposited, then placed a market order from the trade panel. `app/e2e/phase6.mjs` drove the browser using the UI's dev wallet.

**Snapshots:** the recorder, `scripts/e2e-record.ts`, captured the market and the wallets after each step, every 10 minutes, and at each funding update.

## Timeline (UTC)

The chart in the screenshots shows IST (UTC+5:30).

| Time | What happened |
|---|---|
| 12:17:19–12:17:44 | A and B each took 10,000 test USDC from the faucet and deposited $333.33. Then A went long and B went short $1,000 (0.275 contracts each) |
| 12:20:17–12:20:26 | C took the faucet USDC, deposited $3,400 and went long $10,000 (2.7254 contracts). Open interest became 3.28 contracts long vs 0.55 short |
| 12:20:37 | Mark 0.57% above the index |
| 12:20:59 | The crank re-pegged the AMM: mark back at the index (−0.04%) |
| from about 12:31 to 13:08 | SOL rose 1.8% in ten minutes. The AMM stopped re-pegging, and the mark stayed at $3,662.94 while the index rose to $3,803.55 (mark −3.70%) |
| 13:00–13:08 | The hourly funding update failed 7 times with error 6251 (`FundingWasNotUpdated`) |
| about 13:08 | $2,000 of mock USDC was deposited into the market's fee pool (`scripts/fund-fee-pool.ts`) |
| 13:08:58 | Funding update 1: +0.11411% per hour, paid by longs |
| 14:00:41 | Funding update 2, on time: +0.01890% per hour, paid by longs |
| 14:02:06–14:02:20 | C closed, then A, then B. Each wallet's realized PnL settled into its collateral |

## Fills

These come from the program's fill records. Each market order filled against the AMM in the transaction that placed it, using the trader's own fresh Pyth price.

| Wallet | Time (UTC) | Action | Contracts | Fill price | Index at fill | Fill vs index | Taker fee |
|---|---|---|---|---|---|---|---|
| A | 12:17:27 | open long | 0.2750 | $3,640.63 | $3,636.14 | +0.124% | $1.00 |
| B | 12:17:42 | open short | 0.2750 | $3,639.18 | $3,640.32 | -0.031% | $1.00 |
| C | 12:20:24 | open long | 2.7254 | $3,649.29 | $3,638.27 | +0.303% | $9.95 |
| C | 14:02:06 | close short | 2.7254 | $3,676.37 | $3,687.10 | -0.291% | $10.02 |
| A | 14:02:14 | close short | 0.2750 | $3,689.86 | $3,692.24 | -0.064% | $1.01 |
| B | 14:02:20 | close long | 0.2750 | $3,694.49 | $3,693.33 | +0.032% | $1.02 |

A's and B's fills were within 0.13% of the index. C's $10,000 order moved the price 0.30% on the way in and 0.29% on the way out.

## Funding

These are the funding updates while A and B were open, from the program's funding rate records:

| Update (UTC) | Mark TWAP | Oracle TWAP | Premium | Rate per contract | Rate per hour | A (long) | B (short) |
|---|---|---|---|---|---|---|---|
| 13:08:58 | $3,786.60 | $3,686.38 | +2.719% | $4.21 | +0.11411% | −$1.16 | +$1.16 |
| 14:00:41 | $3,706.93 | $3,690.93 | +0.434% | $0.70 | +0.01890% | −$0.19 | +$0.19 |

At both updates, longs paid and shorts received. The amounts due under those rates equal what the program settled into the accounts, according to its funding payment records:

| | Owed under the rates | Settled |
|---|---|---|
| A (long) | −$1.35 | −$1.35 |
| B (short) | +$1.35 | +$1.35 |
| C (long) | −$13.37 | −$13.37 |

**The formula checks out:** at 13:08:58, the premium of 2.719% / 24 = 0.1133% per hour. The 7.3% yearly offset adds 0.0008%, for 0.1141% per hour. However, the premium came almost entirely from when each TWAP was sampled, not from the imbalance between longs and shorts (see deviations [1 and 2](#what-deviates-from-power-perp-math-and-why)).

## PnL vs SOL² math

| | A (long) | B (short) |
|---|---|---|
| SOL at open → close | $60.3004 → $60.7638 | $60.3351 → $60.7728 |
| SOL² index at open → close | $3,636.14 → $3,692.24 | $3,640.32 → $3,693.33 |
| Moves | SOL +0.768% → SOL² +1.543% (2r + r² = +1.543%) | SOL +0.725% → SOL² +1.456% (2r + r² = +1.456%) |
| Pure SOL² PnL: contracts × index change | +$15.43 | −$14.58 |
| Entry and exit vs the index (AMM spread and slippage) | −$1.89 | −$0.63 |
| Taker fees (0.10% in and out) | −$2.02 | −$2.02 |
| Funding | −$1.35 | +$1.35 |
| **Total** | **+$10.17** | **−$15.88** |
| Settled into collateral (SettlePnlRecord) | +$10.17 | −$15.88 |

**What a SOL² position should do:** when SOL moves by r, the index moves by 2r + r². Here SOL rose 0.768% between A's open and close, and the index rose exactly 2r + r² = 1.543%.

**A's long:** it gained $15.43 from that move (0.275 contracts × $56.10). After the spread against the index, the taker fees and funding, the total was +$10.17, exactly what the program settled. A's collateral went from $333.33 to $343.50.

**B's short:** it mirrors A's long, settling at −$15.88. B's collateral went from $333.33 to $317.45.

## Screenshots

**Opened** (A and B at 12:17, C at 12:20):

| A, long $1,000 at 3x | B, short $1,000 at 3x |
|---|---|
| ![A after opening](img/e2e/e2e-a-open.png) | ![B after opening](img/e2e/e2e-b-open.png) |

![C after opening its $10,000 long](img/e2e/e2e-c-open.png)

**After both funding updates** (14:01): A had paid $1.35 of funding and B had received $1.35.

The chart shows the fee-pool stall:
- from about 18:00 to 18:38 IST, the mark (orange) stays flat while the index (blue) rises
- the premium pane below it dips to −3.7%

| A | B |
|---|---|
| ![A after the funding updates](img/e2e/e2e-a-after-funding.png) | ![B after the funding updates](img/e2e/e2e-b-after-funding.png) |

**Closed** (14:02): A's collateral is $343.50 and B's is $317.45.

| A | B |
|---|---|
| ![A after closing](img/e2e/e2e-a-closed.png) | ![B after closing](img/e2e/e2e-b-closed.png) |

## What deviates from power-perp math, and why

**These parts match the math:**
- The index is the square of the Pyth SOL/USD price at every snapshot, and its moves are exactly 2r + r².
- PnL is contracts × index change, adjusted for spread, fees and funding, and it settled to the cent.
- Funding settled exactly as the program's rate records say it should.

**These deviate, all in how funding is set:**

1. **The AMM pins the mark to the index, so funding barely reflects demand.**
   - **What happened:** curve update intensity 100 makes every crank run re-peg the AMM to the oracle. C's $10,000 long pushed the mark 0.57% above the index, and the crank brought it back within 22 seconds. Longs outnumbered shorts about six to one. Yet in the 11 snapshots taken while positions were open, leaving out the stall in deviation 3, the mark averaged 0.02% *below* the index (ranging from −0.42% to +0.57%).
   - **What a power perp should do:** demand for the convex long side should show up as a premium that longs pay through funding. Here the re-peg erases that premium within a minute.
   - **What to try:** a lower curve update intensity, so the AMM follows the oracle less tightly. This hasn't been tested yet.
2. **The mark TWAP is only sampled at fills and funding updates.**
   - **Why:** the minute crank refreshes the oracle TWAP but not the mark TWAP. The instruction that samples the mark, `update_perp_bid_ask_twap`, requires the keeper to have at least 1,000 USDC staked in the insurance fund, and this crank's keeper has none. So the hourly mark TWAP is dominated by the mark at the moment of the funding update.
   - **The worst case, at 13:08:58:** C's fill at 12:20 was the last time the mark TWAP had been sampled. The AMM had just re-pegged up to $3,805.71, and that price counted for the whole 48 minutes in between. The mark TWAP read 2.72% above the oracle TWAP, although the sampled mark had been at or below the index for most of that hour.
   - **Fix:** stake 1,000 mock USDC for the keeper and have the crank sample the mark every minute.
3. **A thin fee pool froze the AMM and delayed funding.**
   - **What happened:** re-pegs are paid from the market's fee pool. After C's long, the AMM was net short 2.73 contracts, so moving its peg up with SOL cost the AMM money: several hundred dollars for the 3.7% move by 12:41. The pool held about $30. So the AMM stopped re-pegging, the mark froze for about 37 minutes (−3.70% at worst), and the 13:00 funding update failed with error 6251 until $2,000 was added to the pool.
   - **Why:** this is the AMM's normal safety behaviour, since it won't spend money it doesn't have. But a new market with little fee income needs a funded pool. `scripts/fund-fee-pool.ts` lets the admin top it up.
4. **Longs aren't charged for convexity.**
   - **Fair funding:** for a power perp it is about the variance of the underlying. For SOL² that's about σ² a year, roughly 49% at 70% volatility ([research notes](research-notes.md)).
   - **What this market charges instead:** the mark − index premium, plus the program's fixed 7.3% a year.
   - **Result:** with the mark pinned (1) and sampled late (2), longs pay for convexity only when the premium happens to be positive at the update.
5. **Funding isn't prorated by holding time.**
   - **What happened:** each update charges every open position the full period's rate. C opened at 12:20 and paid $11.46 at the 13:08 update, the same as a position held for the whole hour.
   - **Why:** this is the program's cumulative funding model, and many exchanges charge funding the same way.
6. **The index is as fresh as the last price post.**
   - **What happened:** between posts, the snapshots saw a Pyth price 17–151 slots old (about 7–60 seconds).
   - **Why it doesn't affect fills:** each order posts its own fresh price, so every fill is checked against a current index.

## Raw data and how to rerun

- [`docs/e2e/events.jsonl`](e2e/events.jsonl): the program's 18 records from the run (3 deposits, 6 fills, 3 funding payments, 3 PnL settlements, 3 funding rate updates), with transaction signatures.
- [`docs/e2e/snapshots.jsonl`](e2e/snapshots.jsonl): 15 snapshots of the market (index, mark, TWAPs, funding, open interest) and the wallets (position, PnL, funding, collateral).
- [`docs/e2e/analyze.py`](e2e/analyze.py): rebuilds the tables above. Standard library only.

**To rerun:** start the UI on devnet with the dev wallet (`DEV_WALLET=1`). Then, from the repo root, with three throwaway keypairs in `keys/` holding a little devnet SOL (the folder is gitignored):

```sh
cd app
E2E_KEYPAIRS=../keys/e2e-a.json,../keys/e2e-b.json node e2e/phase6.mjs open
E2E_KEYPAIRS=../keys/e2e-a.json,../keys/e2e-b.json,../keys/e2e-c.json node e2e/phase6.mjs imbalance
cd ../scripts
CLUSTER=devnet yarn e2e:record --label open
CLUSTER=devnet yarn e2e:record --watch-funding 2    # snapshots until two funding updates have landed
cd ../app
E2E_KEYPAIRS=../keys/e2e-a.json,../keys/e2e-b.json,../keys/e2e-c.json node e2e/phase6.mjs shots after-funding
E2E_KEYPAIRS=../keys/e2e-a.json,../keys/e2e-b.json,../keys/e2e-c.json node e2e/phase6.mjs close
cd ../scripts
CLUSTER=devnet yarn e2e:record --label closed
CLUSTER=devnet yarn e2e:record --events             # the program's records -> docs/e2e/events.jsonl
cd .. && python3 docs/e2e/analyze.py
```

This run used `APP_PATH=/`, because its UI server was built before the landing page moved the app to `/trade`.
