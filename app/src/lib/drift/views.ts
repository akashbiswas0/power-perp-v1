import {
  BN,
  MarketType,
  PositionDirection,
  calculateBidAskPrice,
  calculateEntryPrice,
  calculateLongShortFundingRateAndLiveTwaps,
  calculateMarketMarginRatio,
  calculateSpreadReserves,
  getSquaredIndexCarryInfo,
  isVariant,
  type DriftClient,
  type User,
} from "@drift-labs/sdk";
import { secondsUntilFunding } from "@/lib/funding";
import type { OrderKind } from "@/lib/types";

// Drift fixed-point scales: PRICE / QUOTE 1e6, BASE 1e9, FUNDING_RATE 1e9, leverage 1e4.
const PRICE = 1e6;
const QUOTE = 1e6;
const BASE = 1e9;

export type MarketView = {
  /** SOL/USD = √index (index = SOL² exactly, up to 1e-6 rounding). */
  sol: number;
  index: number;
  bid: number;
  ask: number;
  mark: number;
  premiumPct: number;
  /** Last settled hourly funding, % of the oracle TWAP; positive = longs pay shorts. */
  fundingLastPctHour: number;
  /** Live estimate for the next update (longs' rate). */
  fundingNextPctHour: number;
  nextFundingSec: number;
  /** The convexity carry in funding: SOL's variance measured on-chain at each funding update. */
  carry: {
    /** false until the program has its first estimate (two funding updates after the upgrade). */
    ready: boolean;
    volatilityPct: number;
    /** What longs pay a year (σ²) and a day (σ²/365), % of notional, before the premium. */
    annualPct: number;
    dailyPct: number;
  };
  oiLong: number;
  oiShort: number;
  oracleSlot: number;
  stepSize: number;
  minOrderSize: number;
  /** One AMM fill is capped at base reserve / max_fill_reserve_fraction (1% here). */
  maxFillBase: number;
  takerFee: number;
};

function carryView(market: Parameters<typeof getSquaredIndexCarryInfo>[0]): MarketView["carry"] {
  const info = getSquaredIndexCarryInfo(market);
  return {
    ready: info.annualRate > 0,
    volatilityPct: info.volatility * 100,
    annualPct: info.annualRate * 100,
    dailyPct: info.dailyRate * 100,
  };
}

/** `nowSec` is chain time: funding windows and TWAPs run on the cluster clock, and a warped local
 * validator can be hours off the wall clock. */
export function marketView(client: DriftClient, marketIndex: number, nowSec: number): MarketView | null {
  const market = client.getPerpMarketAccount(marketIndex);
  const oracle = client.getOracleDataForPerpMarket(marketIndex);
  if (!market || !oracle || oracle.price.lten(0)) return null;
  const mm = client.getMMOracleDataForPerpMarket(marketIndex);
  const index = oracle.price.toNumber() / PRICE;
  // withUpdate = false: quote the on-chain AMM. The SDK's "updated" AMM assumes a full repeg to
  // the oracle that the program hadn't made (fills landed on the raw reserves), which hid the
  // premium that drives funding.
  const [bidBN, askBN] = calculateBidAskPrice(market.amm, mm, false);
  const bid = bidBN.toNumber() / PRICE;
  const ask = askBN.toNumber() / PRICE;
  const mark = (bid + ask) / 2;
  const lastTwap = market.amm.lastFundingOracleTwap.toNumber() / PRICE;
  // Live estimate of the next hourly rate from the live TWAPs at chain time, with the on-chain mark.
  // SDK funding rates are % × 1e6 (its getFundingRatePct: raw × 1e3 / 1e9).
  const [, , longRate] = calculateLongShortFundingRateAndLiveTwaps(
    market,
    mm,
    oracle,
    new BN(Math.round(mark * PRICE)),
    new BN(nowSec),
  );
  return {
    sol: Math.sqrt(index),
    index,
    bid,
    ask,
    mark,
    premiumPct: (mark / index - 1) * 100,
    fundingLastPctHour:
      lastTwap > 0 ? (market.amm.lastFundingRate.toNumber() / 1e9 / lastTwap) * 100 : 0,
    fundingNextPctHour: longRate.toNumber() / 1e6,
    nextFundingSec: secondsUntilFunding(
      nowSec,
      market.amm.lastFundingRateTs.toNumber(),
      market.amm.fundingPeriod.toNumber(),
    ),
    carry: carryView(market),
    oiLong: market.amm.baseAssetAmountLong.toNumber() / BASE,
    oiShort: Math.abs(market.amm.baseAssetAmountShort.toNumber()) / BASE,
    oracleSlot: oracle.slot.toNumber(),
    stepSize: market.amm.orderStepSize.toNumber() / BASE,
    minOrderSize: market.amm.minOrderSize.toNumber() / BASE,
    maxFillBase: market.amm.baseAssetReserve.toNumber() / BASE / market.amm.maxFillReserveFraction,
    // State fee tier 0: per-user tiers need the UserStats account (30-day volume, staking),
    // which this client doesn't subscribe to; every user of this test market is on tier 0.
    takerFee: client.getMarketFees(MarketType.PERP, marketIndex).takerFee,
  };
}

export type AccountView = {
  totalCollateral: number;
  freeCollateral: number;
  /** USDC deposited in Drift (spot balance, excludes unsettled PnL). */
  deposit: number;
  unsettledPnl: number;
  leverage: number;
  maxWithdraw: number;
};

export function accountView(user: User): AccountView {
  return {
    totalCollateral: user.getTotalCollateral().toNumber() / QUOTE,
    freeCollateral: user.getFreeCollateral().toNumber() / QUOTE,
    deposit: user.getTokenAmount(0).toNumber() / QUOTE,
    unsettledPnl: user.getUnrealizedPNL(true).toNumber() / QUOTE,
    leverage: user.getLeverage().toNumber() / 1e4,
    maxWithdraw: user.getWithdrawalLimit(0, true).toNumber() / QUOTE,
  };
}

export type PositionView = {
  side: "long" | "short";
  /** Signed contracts. */
  base: number;
  notional: number;
  entry: number;
  /** Unrealized PnL at the index, excluding funding. */
  pnl: number;
  pnlPct: number;
  /** Net funding, positive = received: settled (account lifetime) + not yet settled. */
  funding: number;
  liqPrice: number | null;
  /** Initial margin the position needs, USD, with the size premium. Cross margin: the whole
   * collateral backs it. */
  margin: number;
  /** Unrealized PnL as a % of that margin (return on equity). */
  roePct: number;
};

export function positionView(user: User, marketIndex: number, index: number): PositionView | null {
  const position = user.getPerpPosition(marketIndex);
  if (!position || position.baseAssetAmount.isZero()) return null;
  const base = position.baseAssetAmount.toNumber() / BASE;
  const entry = calculateEntryPrice(position).toNumber() / PRICE;
  const pnl = user.getUnrealizedPNL(false, marketIndex).toNumber() / QUOTE;
  const liq = user.liquidationPrice(marketIndex).toNumber() / PRICE;
  const market = user.driftClient.getPerpMarketAccount(marketIndex);
  const marginRatio = market
    ? calculateMarketMarginRatio(market, position.baseAssetAmount.abs(), "Initial", user.getUserAccount().maxMarginRatio) / 1e4
    : 0;
  const notional = Math.abs(base) * index;
  const margin = notional * marginRatio;
  return {
    side: base > 0 ? "long" : "short",
    base,
    notional,
    entry,
    pnl,
    pnlPct: (pnl / (Math.abs(base) * entry)) * 100,
    funding:
      (user.getUserAccount().cumulativePerpFunding.toNumber() +
        user.getUnrealizedFundingPNL(marketIndex).toNumber()) /
      QUOTE,
    liqPrice: liq > 0 ? liq : null,
    margin,
    roePct: margin > 0 ? (pnl / margin) * 100 : 0,
  };
}

export type OpenOrderView = {
  orderId: number;
  kind: OrderKind;
  side: "long" | "short";
  reduceOnly: boolean;
  /** Contracts ordered, and filled so far. */
  base: number;
  filled: number;
  /** Limit price, USD; null for orders without one (market orders). */
  price: number | null;
  /** Seconds until the program expires it (negative once it has); null if it never does. */
  expiresInSec: number | null;
};

/** The account's open SOL² orders, newest first. */
export function openOrdersView(user: User, marketIndex: number, nowSec: number): OpenOrderView[] {
  return user
    .getUserAccount()
    .orders.filter((o) => isVariant(o.status, "open") && isVariant(o.marketType, "perp") && o.marketIndex === marketIndex)
    .map((o) => {
      const kind = Object.keys(o.orderType)[0];
      const maxTs = o.maxTs.toNumber();
      return {
        orderId: o.orderId,
        kind: (["limit", "oracle", "triggerMarket", "triggerLimit"].includes(kind) ? kind : "market") as OrderKind,
        side: isVariant(o.direction, "long") ? ("long" as const) : ("short" as const),
        reduceOnly: o.reduceOnly,
        base: o.baseAssetAmount.toNumber() / BASE,
        filled: o.baseAssetAmountFilled.toNumber() / BASE,
        price: o.price.gtn(0) ? o.price.toNumber() / PRICE : null,
        expiresInSec: maxTs > 0 ? maxTs - nowSec : null,
      };
    })
    .sort((a, b) => b.orderId - a.orderId);
}

export type TradePreview = {
  base: BN;
  contracts: number;
  notional: number;
  entry: number | null;
  /** Estimated entry vs index, %. */
  vsIndexPct: number | null;
  fee: number;
  margin: number;
  liqPrice: number | null;
  leverageAfter: number | null;
  maxNotional: number;
  error: string | null;
};

/**
 * Preview a market order of `sizeUsd` notional. The entry is a constant-product swap on the
 * on-chain AMM's spread-adjusted reserves for that side (ask reserves for a long, bid for a
 * short), which is what the program fills against. (The SDK's calculateTradeSlippage mixes a
 * simulated-repeg AMM with raw reserves and asserts once the mark drifts from the oracle.)
 */
export function previewTrade(
  client: DriftClient,
  user: User | null,
  marketIndex: number,
  view: MarketView,
  direction: "long" | "short",
  sizeUsd: number,
  marginRatioInitial: number,
  nowSec: number,
): TradePreview {
  const market = client.getPerpMarketAccount(marketIndex)!;
  const dir = direction === "long" ? PositionDirection.LONG : PositionDirection.SHORT;
  const steps = Number.isFinite(sizeUsd) && sizeUsd > 0 ? Math.floor(sizeUsd / view.index / view.stepSize) : 0;
  const base = market.amm.orderStepSize.muln(steps);
  const contracts = base.toNumber() / BASE;

  let maxNotional = 0;
  if (user) {
    const max = user.getMaxTradeSizeUSDCForPerp(marketIndex, dir);
    maxNotional = max.tradeSize.add(max.oppositeSideTradeSize).toNumber() / QUOTE;
  }
  const empty: TradePreview = {
    base,
    contracts,
    notional: contracts * view.index,
    entry: null,
    vsIndexPct: null,
    fee: 0,
    margin: 0,
    liqPrice: null,
    leverageAfter: null,
    maxNotional,
    error: null,
  };
  if (!user) return { ...empty, error: "Deposit USDC to trade" };
  if (contracts === 0) {
    return sizeUsd > 0
      ? { ...empty, error: `Minimum size is ${view.minOrderSize} contracts (≈ $${(view.minOrderSize * view.index).toFixed(2)})` }
      : empty;
  }

  const mm = client.getMMOracleDataForPerpMarket(marketIndex);
  const [bidReserves, askReserves] = calculateSpreadReserves(market.amm, mm, new BN(nowSec));
  const reserves = direction === "long" ? askReserves : bidReserves;
  const B = reserves.baseAssetReserve.toNumber() / BASE;
  const Q = reserves.quoteAssetReserve.toNumber() / BASE;
  const peg = market.amm.pegMultiplier.toNumber() / 1e6; // PEG_PRECISION
  const entry =
    direction === "long"
      ? (((B * Q) / (B - contracts) - Q) * peg) / contracts
      : ((Q - (B * Q) / (B + contracts)) * peg) / contracts;
  const signedBase = direction === "long" ? base : base.neg();
  const liq = user.liquidationPrice(marketIndex, signedBase, new BN(Math.round(entry * PRICE))).toNumber() / PRICE;
  const existing = (user.getPerpPosition(marketIndex)?.baseAssetAmount.toNumber() ?? 0) / BASE;
  const collateral = user.getTotalCollateral().toNumber() / QUOTE;
  const after = existing + (direction === "long" ? contracts : -contracts);

  let error: string | null = null;
  if (contracts > view.maxFillBase) {
    error = `One AMM fill is capped at ${view.maxFillBase.toFixed(0)} contracts (≈ $${Math.floor(view.maxFillBase * view.index).toLocaleString("en-US")})`;
  } else if (contracts * view.index > maxNotional + 0.01) {
    error = `Not enough free collateral: max ≈ $${Math.floor(maxNotional).toLocaleString("en-US")} at 5x`;
  }

  return {
    ...empty,
    entry,
    vsIndexPct: (entry / view.index - 1) * 100,
    fee: contracts * entry * view.takerFee,
    margin: contracts * view.index * (marginRatioInitial / 1e4),
    liqPrice: liq > 0 ? liq : null,
    leverageAfter: collateral > 0 ? (Math.abs(after) * view.index) / collateral : null,
    error,
  };
}
