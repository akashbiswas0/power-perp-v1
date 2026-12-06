#!/usr/bin/env python3
"""Rebuild the tables in docs/e2e.md from the raw records of the Phase 6 run.

    python3 docs/e2e/analyze.py

Reads docs/e2e/events.jsonl (the program's own records: fills, funding payments, PnL settlements,
funding rate updates; written by `yarn e2e:record --events`) and docs/e2e/snapshots.jsonl (market and
wallet snapshots; `yarn e2e:record`). Standard library only.
"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).parent
BASE, QUOTE, PRICE, RATE = 1e9, 1e6, 1e6, 1e9


def load(name):
    path = HERE / name
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.exists() else []


def utc(ts):
    return datetime.fromtimestamp(int(ts), timezone.utc).strftime("%H:%M:%S")


def usd(x, signed=False):
    s = f"{abs(x):,.2f}"
    return ("+" if x >= 0 else "−") + "$" + s if signed else ("−$" if x < 0 else "$") + s


def pct(x, digits=3):
    return f"{x:+.{digits}f}%"


events = load("events.jsonl")
snaps = load("snapshots.jsonl")

fills = [e for e in events if e["name"] == "OrderActionRecord"]
payments = [e for e in events if e["name"] == "FundingPaymentRecord"]
settles = [e for e in events if e["name"] == "SettlePnlRecord"]
deposits = [e for e in events if e["name"] == "DepositRecord"]
fill_rows = []
for f in fills:
    d = f["data"]
    base = int(d["baseAssetAmountFilled"]) / BASE
    quote = int(d["quoteAssetAmountFilled"]) / QUOTE
    # A fill that reduces or closes a position records the closed part's entry amount; the base
    # amount is only recorded when the fill flips the position.
    opening = all(d.get(k) in (None, "0") for k in ("takerExistingBaseAssetAmount", "takerExistingQuoteEntryAmount"))
    fill_rows.append({
        "wallet": f["wallet"], "ts": int(d["ts"]), "side": d["takerOrderDirection"], "base": base, "quote": quote,
        "price": quote / base, "index": int(d["oraclePrice"]) / PRICE, "fee": int(d["takerFee"]) / QUOTE, "opening": opening,
    })
fill_rows.sort(key=lambda r: r["ts"])

print("## Fills (the program's fill records)\n")
print("| Wallet | Time (UTC) | Action | Contracts | Fill price | Index at fill | Fill vs index | Taker fee |")
print("|---|---|---|---|---|---|---|---|")
for r in fill_rows:
    action = ("open " if r["opening"] else "close ") + r["side"]
    print(f"| {r['wallet']} | {utc(r['ts'])} | {action} | {r['base']:.4f} | {usd(r['price'])} | {usd(r['index'])} | "
          f"{pct((r['price'] / r['index'] - 1) * 100)} | {usd(r['fee'])} |")

opens = {r["wallet"]: r for r in fill_rows if r["opening"]}
closes = {r["wallet"]: r for r in fill_rows if not r["opening"]}
t_open = min((r["ts"] for r in opens.values()), default=None)
t_close = max((r["ts"] for r in closes.values()), default=None)

rate_records = sorted((e for e in events if e["name"] == "FundingRateRecord"), key=lambda e: int(e["data"]["ts"]))
held = [e for e in rate_records if t_open and int(e["data"]["ts"]) > t_open and (t_close is None or int(e["data"]["ts"]) < t_close)]
print("\n## Funding updates while A and B were open\n")
print("| Update (UTC) | Mark TWAP | Oracle TWAP | Premium | Rate per contract | Rate per hour | A (long) | B (short) |")
print("|---|---|---|---|---|---|---|---|")
funding_due = {"A": 0.0, "B": 0.0, "C": 0.0}
for e in held:
    d = e["data"]
    mark, oracle = int(d["markPriceTwap"]) / PRICE, int(d["oraclePriceTwap"]) / PRICE
    rate_long, rate_short = int(d["fundingRateLong"]) / RATE, int(d["fundingRateShort"]) / RATE
    a = -opens["A"]["base"] * rate_long if "A" in opens else 0.0
    b = opens["B"]["base"] * rate_short if "B" in opens else 0.0  # short: base is negative, so −(−base)·rate
    if "C" in opens and (t_close is None or "C" not in closes or int(d["ts"]) < closes["C"]["ts"]):
        funding_due["C"] += -opens["C"]["base"] * rate_long
    funding_due["A"] += a
    funding_due["B"] += b
    print(f"| {utc(d['ts'])} | {usd(mark)} | {usd(oracle)} | {pct((mark / oracle - 1) * 100)} | {usd(int(d['fundingRate']) / RATE)} | "
          f"{pct(int(d['fundingRate']) / RATE / oracle * 100, 5)} | {usd(a, True)} | {usd(b, True)} |")
print(f"\nFunding due from the updates: A {usd(funding_due['A'], True)}, B {usd(funding_due['B'], True)}"
      + (f", C {usd(funding_due['C'], True)}" if "C" in opens else "") + ".")
if payments:
    paid = {}
    for p in payments:
        paid[p["wallet"]] = paid.get(p["wallet"], 0.0) + int(p["data"]["fundingPayment"]) / QUOTE
    print("Funding settled into the accounts (FundingPaymentRecord): "
          + ", ".join(f"{w} {usd(v, True)}" for w, v in sorted(paid.items())) + ".")

ticks = [s for s in snaps if t_open and s.get("chainTime") and t_open <= s["chainTime"] and (t_close is None or s["chainTime"] <= t_close)]
if ticks:
    prem = [(s["mark"] / s["index"] - 1) * 100 for s in ticks]
    print(f"\nMark vs index in the {len(ticks)} snapshots while open: min {pct(min(prem))}, mean {pct(sum(prem) / len(prem))}, max {pct(max(prem))}.")

if "A" in opens and "A" in closes:
    print("\n## PnL vs SOL² math\n")
    print("| | A (long) | B (short) |")
    print("|---|---|---|")
    rows = {}
    for w in ("A", "B"):
        o, c = opens[w], closes[w]
        sign = 1 if o["side"] == "long" else -1
        sol_open, sol_close = math.sqrt(o["index"]), math.sqrt(c["index"])
        pure = sign * o["base"] * (c["index"] - o["index"])
        actual_price = sign * o["base"] * (c["price"] - o["price"])
        slippage = actual_price - pure
        fees = o["fee"] + c["fee"]
        funding = sum(int(p["data"]["fundingPayment"]) / QUOTE for p in payments if p["wallet"] == w)
        settled = sum(int(s["data"]["pnl"]) / QUOTE for s in settles if s["wallet"] == w)
        rows[w] = dict(sol_open=sol_open, sol_close=sol_close, index_open=o["index"], index_close=c["index"], pure=pure,
                       slippage=slippage, fees=fees, funding=funding, total=actual_price - fees + funding, settled=settled)
    def line(label, key, fmt):
        print(f"| {label} | {fmt(rows['A'][key])} | {fmt(rows['B'][key])} |")
    print(f"| SOL at open → close | ${rows['A']['sol_open']:.4f} → ${rows['A']['sol_close']:.4f} | ${rows['B']['sol_open']:.4f} → ${rows['B']['sol_close']:.4f} |")
    print(f"| SOL² index at open → close | {usd(rows['A']['index_open'])} → {usd(rows['A']['index_close'])} | {usd(rows['B']['index_open'])} → {usd(rows['B']['index_close'])} |")
    for w in ("A", "B"):
        r_sol = rows[w]["sol_close"] / rows[w]["sol_open"] - 1
        r_idx = rows[w]["index_close"] / rows[w]["index_open"] - 1
        rows[w]["moves"] = f"SOL {pct(r_sol * 100)} → SOL² {pct(r_idx * 100)} (2r + r² = {pct((2 * r_sol + r_sol ** 2) * 100)})"
    print(f"| Moves | {rows['A']['moves']} | {rows['B']['moves']} |")
    line("Pure SOL² PnL: contracts × index change", "pure", lambda v: usd(v, True))
    line("Entry and exit vs the index (AMM spread and slippage)", "slippage", lambda v: usd(v, True))
    line("Taker fees (0.10% in and out)", "fees", lambda v: usd(-v, True))
    line("Funding", "funding", lambda v: usd(v, True))
    line("**Total**", "total", lambda v: f"**{usd(v, True)}**")
    line("Settled into collateral (SettlePnlRecord)", "settled", lambda v: usd(v, True))
