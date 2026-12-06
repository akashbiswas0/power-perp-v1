import {
  BN,
  MarketType,
  PositionDirection,
  calculateBidAskPrice,
  calculateEntryPrice,
  calculateFormattedLiveFundingRate,
  calculateReservePrice,
  calculateTradeSlippage,
  type DriftClient,
  type User,
} from "@drift-labs/sdk";
import { secondsUntilFunding } from "@/lib/funding";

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
  oiLong: number;
  oiShort: number;
  oracleSlot: number;
  stepSize: number;
  minOrderSize: number;
  /** One AMM fill is capped at base reserve / max_fill_reserve_fraction (1% here). */
  maxFillBase: number;
  takerFee: number;
};

export function marketView(client: DriftClient, marketIndex: number): MarketView | null {
  const market = client.getPerpMarketAccount(marketIndex);
  const oracle = client.getOracleDataForPerpMarket(marketIndex);
  if (!market || !oracle || oracle.price.lten(0)) return null;
  const mm = client.getMMOracleDataForPerpMarket(marketIndex);
  const index = oracle.price.toNumber() / PRICE;
  const [bidBN, askBN] = calculateBidAskPrice(market.amm, mm);
  const bid = bidBN.toNumber() / PRICE;
  const ask = askBN.toNumber() / PRICE;
  const mark = (bid + ask) / 2;
  const lastTwap = market.amm.lastFundingOracleTwap.toNumber() / PRICE;
  const live = calculateFormattedLiveFundingRate(market, mm, oracle, "hour");
  return {
    sol: Math.sqrt(index),
    index,
    bid,
    ask,
    mark,
    premiumPct: (mark / index - 1) * 100,
    fundingLastPctHour:
      lastTwap > 0 ? (market.amm.lastFundingRate.toNumber() / 1e9 / lastTwap) * 100 : 0,
    fundingNextPctHour: live.longRate,
    nextFundingSec: secondsUntilFunding(
      Math.floor(Date.now() / 1000),
      market.amm.lastFundingRateTs.toNumber(),
      market.amm.fundingPeriod.toNumber(),
    ),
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
};

export function positionView(user: User, marketIndex: number, index: number): PositionView | null {
  const position = user.getPerpPosition(marketIndex);
  if (!position || position.baseAssetAmount.isZero()) return null;
  const base = position.baseAssetAmount.toNumber() / BASE;
  const entry = calculateEntryPrice(position).toNumber() / PRICE;
  const pnl = user.getUnrealizedPNL(false, marketIndex).toNumber() / QUOTE;
  const liq = user.liquidationPrice(marketIndex).toNumber() / PRICE;
  return {
    side: base > 0 ? "long" : "short",
    base,
    notional: Math.abs(base) * index,
    entry,
    pnl,
    pnlPct: (pnl / (Math.abs(base) * entry)) * 100,
    funding:
      (user.getUserAccount().cumulativePerpFunding.toNumber() +
        user.getUnrealizedFundingPNL(marketIndex).toNumber()) /
      QUOTE,
    liqPrice: liq > 0 ? liq : null,
  };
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
 * Preview a market order of `sizeUsd` notional. Entry = the SDK's constant-product impact
 * (spread off) applied to the live ask/bid: this market has base_spread 0, and the SDK only
 * models spread reserves when base_spread > 0, but the program still adds a dynamic spread.
 */
export function previewTrade(
  client: DriftClient,
  user: User | null,
  marketIndex: number,
  view: MarketView,
  direction: "long" | "short",
  sizeUsd: number,
  marginRatioInitial: number,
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
  const [, , curveEntryBN] = calculateTradeSlippage(dir, base, market, "base", mm, false);
  const reserve = calculateReservePrice(market, mm).toNumber() / PRICE;
  const entry = (direction === "long" ? view.ask : view.bid) * (curveEntryBN.toNumber() / PRICE / reserve);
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
