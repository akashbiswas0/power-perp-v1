"use client";

import { Tabs } from "@base-ui/react/tabs";
import { ExternalLinkIcon, Loader2Icon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Num } from "@/components/num";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDrift, type ActionKind } from "@/lib/drift/provider";
import {
  accountView,
  marketView,
  openOrdersView,
  positionView,
  type MarketView,
  type OpenOrderView,
  type PositionView,
} from "@/lib/drift/views";
import { explorerTxUrl } from "@/lib/tx";
import type { AccountHistory, FundingRecord, OrderHistoryRecord, OrderKind, TradeRecord } from "@/lib/types";
import { cn } from "@/lib/utils";

/** How often an open history tab reads the account's history again. */
const HISTORY_POLL_MS = 20_000;

const TABS = [
  { value: "balances", label: "Balances" },
  { value: "positions", label: "Positions" },
  { value: "orders", label: "Open Orders" },
  { value: "trades", label: "Trade History" },
  { value: "funding", label: "Funding History" },
  { value: "orderHistory", label: "Order History" },
] as const;
type TabValue = (typeof TABS)[number]["value"];
const HISTORY_TABS: readonly TabValue[] = ["trades", "funding", "orderHistory"];

type Side = "long" | "short";
const sideName = (side: Side) => (side === "long" ? "Long" : "Short");
const otherSide = (side: Side) => (side === "long" ? "Short" : "Long");
const sideTone = (side: Side) => (side === "long" ? "text-emerald-400" : "text-red-400");
const tone = (v: number | null | undefined) => (!v ? undefined : v > 0 ? "text-emerald-400" : "text-red-400");

const KIND_LABELS: Record<OrderKind, string> = {
  market: "Market",
  limit: "Limit",
  oracle: "Oracle",
  triggerMarket: "Stop Market",
  triggerLimit: "Stop Limit",
};

/** A reduce-only order closes the other side: a short reduce-only order is "Close Long". */
const orderDirection = (side: Side, reduceOnly: boolean) => (reduceOnly ? `Close ${otherSide(side)}` : sideName(side));

function tradeDirection(t: TradeRecord): string {
  if (t.closedBase <= 0) return `Open ${sideName(t.side)}`;
  if (t.closedBase < t.base) return `${otherSide(t.side)} > ${sideName(t.side)}`; // closed one side, opened the other
  return `Close ${otherSide(t.side)}`;
}

const timeFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const STATUS_LABELS: Record<OrderHistoryRecord["status"], string> = {
  open: "Open",
  filled: "Filled",
  canceled: "Canceled",
  expired: "Expired",
};

// ---------------------------------------------------------------------------------------------
// Pieces

const focusRing = "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** A column header with an explanation on hover and focus (dotted underline). */
function Hint({ children, tip }: { children: ReactNode; tip: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(focusRing, "cursor-help underline decoration-muted-foreground decoration-dotted underline-offset-4")}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className="text-left leading-snug">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** Contracts of SOL², sized for the price (more decimals at a higher price). */
function Contracts({ value, price, className }: { value: number; price: number; className?: string }) {
  return (
    <span className={className}>
      <Num value={value} type="token_amount" context="detailed" tokenPriceUsd={price} /> SOL²
    </span>
  );
}

/** A transaction's time, linked to the explorer. */
function TxTime({ ts, signature }: { ts: number; signature: string }) {
  const { config } = useDrift();
  return (
    <a
      href={explorerTxUrl(signature, config.cluster, config.rpcUrl)}
      target="_blank"
      rel="noreferrer"
      title="View the transaction"
      className={cn(focusRing, "inline-flex items-center gap-1 hover:text-teal-300 hover:underline")}
    >
      <time dateTime={new Date(ts * 1000).toISOString()} className="font-mono tabular-nums">
        {timeFormat.format(ts * 1000)}
      </time>
      <ExternalLinkIcon className="size-3 text-muted-foreground" aria-hidden="true" />
    </a>
  );
}

/** A text action in a table row (HL-style), with a hit area taller than the row's text. */
function RowAction({
  children,
  label,
  busy,
  disabled,
  onClick,
}: {
  children: ReactNode;
  label: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-busy={busy || undefined}
      className={cn(
        focusRing,
        "relative inline-flex items-center gap-1 font-medium text-teal-300 before:absolute before:-inset-x-2 before:-inset-y-1.5 hover:underline disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline",
      )}
    >
      {busy && <Loader2Icon className="size-3 motion-safe:animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** `pinned`: the row's action column stays at the right edge while the others scroll under it. */
type Column<T> = { key: string; header: ReactNode; cell: (row: T) => ReactNode; pinned?: boolean };

// A pinned cell is opaque (the columns scrolling under it mustn't show through), so its hover
// color is the row's (muted at 50% over the card) mixed in advance; a fade marks the overlap.
const PINNED =
  "sticky right-0 bg-card before:pointer-events-none before:absolute before:inset-y-0 before:-left-4 before:w-4 before:bg-linear-to-l before:from-card before:to-transparent";
const PINNED_HOVER = "group-hover:bg-[color-mix(in_oklab,var(--muted)_50%,var(--card))]";

/**
 * A dense table in the panel's style: muted headers that stay put while the rows scroll, and the
 * table at least as wide as its content (it scrolls sideways on narrow screens).
 * rows = null: loading (skeleton rows).
 */
function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  empty,
}: {
  caption: string;
  columns: Column<T>[];
  rows: T[] | null;
  rowKey: (row: T) => string;
  empty: ReactNode;
}) {
  return (
    <table className="w-full min-w-max border-collapse text-left text-xs">
      <caption className="sr-only">{caption}</caption>
      <thead className="sticky top-0 z-10 bg-card">
        <tr>
          {columns.map((c) => (
            <th
              key={c.key}
              scope="col"
              className={cn("h-8 px-2 font-normal whitespace-nowrap text-muted-foreground first:pl-3 last:pr-3", c.pinned && cn(PINNED, "z-20"))}
            >
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody aria-busy={rows === null || undefined}>
        {rows === null ? (
          [0, 1, 2].map((i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.key} className="h-7 px-3">
                  <Skeleton className="h-3 w-14" />
                </td>
              ))}
            </tr>
          ))
        ) : rows.length === 0 ? (
          <tr>
            <td colSpan={columns.length} className="h-7 px-3 whitespace-nowrap">
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((row) => (
            <tr key={rowKey(row)} className="group hover:bg-muted/50">
              {columns.map((c) => (
                <td key={c.key} className={cn("h-7 px-2 whitespace-nowrap first:pl-3 last:pr-3", c.pinned && cn(PINNED, PINNED_HOVER))}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------------------------
// History, read by the server from the account's transactions

type HistoryState = {
  wallet: string;
  data: AccountHistory | null;
  error: string | null;
  refreshing: boolean;
};

/**
 * The wallet's trade, funding and order history while `active` (a history tab is open): read at
 * once, every HISTORY_POLL_MS while the page is visible, and again shortly after each action.
 */
function useAccountHistory(wallet: string | null, active: boolean, pending: ActionKind | null) {
  const [state, setState] = useState<HistoryState | null>(null);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    if (!active || !wallet) return;
    let stopped = false;
    let controller: AbortController | null = null;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      try {
        const res = await fetch(`/api/account-history?authority=${wallet}`, { signal: current.signal, cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as Partial<AccountHistory> & { error?: string };
        if (!res.ok || !body.trades) throw new Error(body.error ?? `HTTP ${res.status}`);
        if (!stopped) setState({ wallet, data: body as AccountHistory, error: null, refreshing: false });
      } catch (e) {
        if (stopped || current.signal.aborted) return;
        const error = e instanceof Error ? e.message : String(e);
        setState((s) => ({ wallet, data: s?.wallet === wallet ? s.data : null, error, refreshing: false }));
      }
    };
    void load();
    const id = setInterval(() => void load(), HISTORY_POLL_MS);
    const onVisibility = () => void load();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      controller?.abort();
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, wallet, reads]);

  // An action just finished: read again once its transaction shows in the account's list.
  const lastPending = useRef(pending);
  useEffect(() => {
    const finished = lastPending.current !== null && pending === null;
    lastPending.current = pending;
    if (!finished) return;
    const id = setTimeout(() => setReads((n) => n + 1), 2_000);
    return () => clearTimeout(id);
  }, [pending]);

  const mine = state?.wallet === wallet ? state : null;
  return {
    data: mine?.data ?? null,
    error: mine?.error ?? null,
    refreshing: mine?.refreshing ?? false,
    refresh: () => {
      if (wallet) setState((s) => (s?.wallet === wallet ? { ...s, refreshing: true } : s));
      setReads((n) => n + 1);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Tabs

function positionColumns(
  coin: string,
  view: MarketView | null,
  leverage: number | null,
  close: { busy: boolean; disabled: boolean; run: () => void },
): Column<PositionView>[] {
  return [
    {
      key: "market",
      header: "Market",
      cell: (p) => (
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("font-medium", sideTone(p.side))}>{coin}</span>
          {leverage !== null && (
            <span
              className={cn(
                "rounded-sm px-1 font-mono tabular-nums",
                p.side === "long" ? "bg-emerald-400/15 text-emerald-300" : "bg-red-400/15 text-red-300",
              )}
            >
              <Num value={leverage} type="ratio" />
            </span>
          )}
        </span>
      ),
    },
    {
      key: "size",
      header: "Size",
      cell: (p) => <Contracts value={p.base} price={view?.index ?? p.entry} className={sideTone(p.side)} />,
    },
    {
      key: "value",
      header: "Position Value",
      cell: (p) => <Num value={p.notional} type="fiat_value" context="detailed" />,
    },
    { key: "entry", header: "Entry Price", cell: (p) => <Num value={p.entry} type="token_price" context="detailed" /> },
    {
      key: "index",
      header: (
        <Hint tip="The SOL² oracle price, (SOL / USD)². Position value, PnL and liquidations use it. The AMM's mark is in the market bar.">
          Index Price
        </Hint>
      ),
      cell: () => <Num value={view?.index} type="token_price" context="detailed" />,
    },
    {
      key: "pnl",
      header: (
        <Hint tip="Unrealized PnL at the index, before funding, and as a % of the position's margin (ROE).">
          PNL (ROE %)
        </Hint>
      ),
      cell: (p) => (
        <span className={tone(p.pnl)}>
          <Num value={p.pnl} type="fiat_value" context="detailed" sign="always" /> (
          <Num value={p.roePct} type="percent" sign="always" />)
        </span>
      ),
    },
    {
      key: "liq",
      header: (
        <Hint tip="The SOL² index at which the liquidator takes the position over.">Liq. Price</Hint>
      ),
      cell: (p) =>
        p.liqPrice ? (
          <span title={`SOL at $${Math.sqrt(p.liqPrice).toFixed(2)}`}>
            <Num value={p.liqPrice} type="token_price" context="detailed" />
          </span>
        ) : (
          <span className="text-muted-foreground">N/A</span>
        ),
    },
    {
      key: "margin",
      header: (
        <Hint tip="Initial margin the position needs (20% of its value, more for large sizes). Margin is cross: all your collateral backs the position.">
          Margin
        </Hint>
      ),
      cell: (p) => (
        <span>
          <Num value={p.margin} type="fiat_value" context="detailed" /> <span className="text-muted-foreground">(Cross)</span>
        </span>
      ),
    },
    {
      key: "funding",
      header: (
        <Hint tip="Funding this account has received (+) or paid (−): the settled payments plus what has accrued since the last settlement.">
          Funding
        </Hint>
      ),
      cell: (p) => <Num value={p.funding} type="fiat_value" context="detailed" sign="always" className={tone(p.funding)} />,
    },
    {
      key: "carry",
      header: (
        <Hint
          tip={
            view?.carry.ready
              ? `The convexity carry in funding, per day: at SOL's measured volatility (${view.carry.volatilityPct.toFixed(1)}% a year) longs pay ${view.carry.dailyPct.toFixed(3)}% of their position value a day, and shorts receive it while the sides balance.`
              : "The convexity carry in funding, per day. It starts once the program has measured SOL's volatility."
          }
        >
          Carry / Day
        </Hint>
      ),
      cell: (p) => {
        if (!view?.carry.ready) return <Num value={null} type="fiat_value" />;
        const perDay = (p.side === "long" ? -1 : 1) * p.notional * (view.carry.dailyPct / 100);
        return <Num value={perDay} type="fiat_value" context="detailed" sign="always" className={tone(perDay)} />;
      },
    },
    {
      key: "close",
      pinned: true,
      header: (
        <Hint tip="Closes at market against the AMM and settles the realized PnL into your USDC collateral.">Close</Hint>
      ),
      cell: () => (
        <RowAction label="Close position at market" busy={close.busy} disabled={close.disabled} onClick={close.run}>
          {close.busy ? "Closing…" : "Market"}
        </RowAction>
      ),
    },
  ];
}

const countdown = (sec: number) => (sec < 60 ? `${Math.ceil(sec)} s` : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`);

function openOrderColumns(
  coin: string,
  index: number,
  cancel: { busy: boolean; disabled: boolean; run: (ids: number[]) => void },
  all: number[],
): Column<OpenOrderView>[] {
  return [
    { key: "type", header: "Type", cell: (o) => KIND_LABELS[o.kind] },
    { key: "market", header: "Market", cell: () => coin },
    {
      key: "direction",
      header: "Direction",
      cell: (o) => <span className={sideTone(o.side)}>{orderDirection(o.side, o.reduceOnly)}</span>,
    },
    { key: "size", header: "Size", cell: (o) => <Contracts value={o.base - o.filled} price={index} /> },
    { key: "original", header: "Original Size", cell: (o) => <Contracts value={o.base} price={index} /> },
    {
      key: "value",
      header: "Order Value",
      cell: (o) => <Num value={(o.base - o.filled) * (o.price ?? index)} type="fiat_value" context="detailed" />,
    },
    {
      key: "price",
      header: "Price",
      cell: (o) => (o.price ? <Num value={o.price} type="token_price" context="detailed" /> : "Market"),
    },
    { key: "reduce", header: "Reduce Only", cell: (o) => (o.reduceOnly ? "Yes" : "No") },
    {
      key: "expires",
      header: (
        <Hint tip="Unfilled market orders expire after about a minute. The keepers then cancel them, which releases their margin.">
          Expires
        </Hint>
      ),
      cell: (o) =>
        o.expiresInSec === null ? (
          "Never"
        ) : o.expiresInSec > 0 ? (
          <span className="font-mono tabular-nums">in {countdown(o.expiresInSec)}</span>
        ) : (
          <span className="text-muted-foreground">Expired</span>
        ),
    },
    {
      key: "cancel",
      pinned: true,
      header:
        all.length > 1 ? (
          <RowAction label={`Cancel all ${all.length} orders`} busy={false} disabled={cancel.disabled} onClick={() => cancel.run(all)}>
            Cancel All
          </RowAction>
        ) : (
          "Cancel"
        ),
      cell: (o) => (
        <RowAction label={`Cancel order #${o.orderId}`} busy={cancel.busy} disabled={cancel.disabled} onClick={() => cancel.run([o.orderId])}>
          Cancel
        </RowAction>
      ),
    },
  ];
}

function tradeColumns(coin: string): Column<TradeRecord>[] {
  return [
    { key: "time", header: "Time", cell: (t) => <TxTime ts={t.ts} signature={t.signature} /> },
    { key: "market", header: "Market", cell: () => coin },
    {
      key: "direction",
      header: "Direction",
      cell: (t) => (
        <span className="inline-flex items-center gap-1.5">
          <span className={sideTone(t.side)}>{tradeDirection(t)}</span>
          {t.liquidation && <span className="rounded-sm bg-amber-400/15 px-1 text-amber-300">Liquidated</span>}
        </span>
      ),
    },
    { key: "price", header: "Price", cell: (t) => <Num value={t.price} type="token_price" context="detailed" /> },
    { key: "size", header: "Size", cell: (t) => <Contracts value={t.base} price={t.price} /> },
    { key: "value", header: "Trade Value", cell: (t) => <Num value={t.quote} type="fiat_value" context="detailed" /> },
    {
      key: "fee",
      header: <Hint tip="The fee paid on this fill (negative: a rebate). Liquidations include the liquidation fee.">Fee</Hint>,
      cell: (t) => <Num value={t.fee} type="fiat_value" context="detailed" />,
    },
    {
      key: "pnl",
      header: (
        <Hint tip="Price PnL realized on the part of a position this fill closed, before the fee.">Closed PNL</Hint>
      ),
      cell: (t) =>
        t.closedPnl === null ? (
          <span className="text-muted-foreground">--</span>
        ) : (
          <Num value={t.closedPnl} type="fiat_value" context="detailed" sign="always" className={tone(t.closedPnl)} />
        ),
    },
  ];
}

function fundingColumns(coin: string, index: number): Column<FundingRecord>[] {
  return [
    { key: "time", header: "Time", cell: (f) => <TxTime ts={f.ts} signature={f.signature} /> },
    { key: "market", header: "Market", cell: () => coin },
    { key: "size", header: "Size", cell: (f) => <Contracts value={Math.abs(f.base)} price={index} /> },
    {
      key: "side",
      header: "Position Side",
      cell: (f) => {
        const side: Side = f.base >= 0 ? "long" : "short";
        return <span className={sideTone(side)}>{sideName(side)}</span>;
      },
    },
    {
      key: "payment",
      header: (
        <Hint tip="Funding settles into the account when the position changes, so each payment covers the hours since the previous one. Positive: received.">
          Payment
        </Hint>
      ),
      cell: (f) => <Num value={f.payment} type="fiat_value" context="detailed" sign="always" className={tone(f.payment)} />,
    },
  ];
}

function orderHistoryColumns(coin: string): Column<OrderHistoryRecord>[] {
  return [
    { key: "time", header: "Time", cell: (o) => <TxTime ts={o.ts} signature={o.signature} /> },
    { key: "type", header: "Type", cell: (o) => KIND_LABELS[o.kind] },
    { key: "market", header: "Market", cell: () => coin },
    {
      key: "direction",
      header: "Direction",
      cell: (o) => <span className={sideTone(o.side)}>{orderDirection(o.side, o.reduceOnly)}</span>,
    },
    { key: "size", header: "Size", cell: (o) => <Contracts value={o.base} price={o.price ?? 1} /> },
    {
      key: "filled",
      header: "Filled Size",
      cell: (o) => <Contracts value={o.filledBase} price={o.filledBase > 0 ? o.filledQuote / o.filledBase : (o.price ?? 1)} />,
    },
    {
      key: "value",
      header: <Hint tip="What filled, in USD.">Filled Value</Hint>,
      cell: (o) => <Num value={o.filledQuote} type="fiat_value" context="detailed" />,
    },
    {
      key: "price",
      header: <Hint tip="The limit price, or the average fill price of a market order.">Price</Hint>,
      cell: (o) =>
        o.price ? (
          <Num value={o.price} type="token_price" context="detailed" />
        ) : o.filledBase > 0 ? (
          <Num value={o.filledQuote / o.filledBase} type="token_price" context="detailed" />
        ) : (
          "Market"
        ),
    },
    { key: "reduce", header: "Reduce Only", cell: (o) => (o.reduceOnly ? "Yes" : "No") },
    {
      key: "status",
      header: "Status",
      cell: (o) =>
        o.reason ? (
          <Hint tip={o.reason}>{STATUS_LABELS[o.status]}</Hint>
        ) : (
          <span className={o.status === "open" ? "text-teal-300" : undefined}>
            {o.status !== "filled" && o.filledBase > 0 ? `Partly filled, ${STATUS_LABELS[o.status].toLowerCase()}` : STATUS_LABELS[o.status]}
          </span>
        ),
    },
    { key: "id", header: "Order ID", cell: (o) => <span className="font-mono tabular-nums">{o.orderId}</span> },
  ];
}

// ---------------------------------------------------------------------------------------------

/**
 * The account panel under the chart: balances, the SOL² position, open orders, and the trade,
 * funding and order history, as tabbed tables.
 */
export function AccountTables() {
  const { client, user, config, wallet, hasAccount, balances, pending, close, cancelOrders, nowSec } = useDrift();
  const [tab, setTab] = useState<TabValue>("positions");
  const walletKey = wallet?.toBase58() ?? null;
  const history = useAccountHistory(walletKey, HISTORY_TABS.includes(tab), pending);

  const coin = config.marketName.replace(/-PERP$/i, "");
  const view = client ? marketView(client, config.marketIndex, nowSec) : null;
  const pos = user && view ? positionView(user, config.marketIndex, view.index) : null;
  const account = user ? accountView(user) : null;
  const orders = user ? openOrdersView(user, config.marketIndex, nowSec) : [];
  const counts: Partial<Record<TabValue, number>> = { positions: pos ? 1 : 0, orders: orders.length };

  // Before the wallet connects every table says so; while its account loads, rows show skeletons.
  const connect = (what: string) => `Connect a wallet to see your ${what}.`;
  const loading = Boolean(wallet) && hasAccount === null;

  let content: ReactNode;
  if (tab === "balances") {
    type Row = { key: string; coin: string; place: string; total: number | null; available: number | null; usd: number | null };
    const rows: Row[] = [];
    if (account) {
      rows.push({ key: "usdc-account", coin: "USDC", place: "Account", total: account.deposit, available: account.maxWithdraw, usd: account.deposit });
    }
    if (wallet) {
      rows.push({ key: "usdc-wallet", coin: "USDC", place: "Wallet", total: balances.usdc, available: balances.usdc, usd: balances.usdc });
      rows.push({
        key: "sol-wallet",
        coin: "SOL",
        place: "Wallet",
        total: balances.sol,
        available: balances.sol,
        usd: balances.sol !== null && view ? balances.sol * view.sol : null,
      });
    }
    content = (
      <DataTable<Row>
        caption="Balances"
        rows={loading ? null : rows}
        rowKey={(r) => r.key}
        empty={wallet ? "No balances yet" : connect("balances")}
        columns={[
          {
            key: "coin",
            header: "Coin",
            cell: (r) => (
              <span>
                {r.coin} <span className="text-muted-foreground">({r.place})</span>
              </span>
            ),
          },
          {
            key: "total",
            header: (
              <Hint tip="Account: the USDC deposited for trading, before unsettled PnL. Wallet: what your wallet holds.">
                Total Balance
              </Hint>
            ),
            cell: (r) =>
              r.coin === "SOL" ? (
                <Num value={r.total} type="token_amount" context="detailed" tokenPriceUsd={view?.sol ?? 100} />
              ) : (
                <Num value={r.total} type="stable_value" context="detailed" />
              ),
          },
          {
            key: "available",
            header: (
              <Hint tip="Account: what you can withdraw now; open positions keep their margin. Wallet SOL pays transaction fees.">
                Available Balance
              </Hint>
            ),
            cell: (r) =>
              r.coin === "SOL" ? (
                <Num value={r.available} type="token_amount" context="detailed" tokenPriceUsd={view?.sol ?? 100} />
              ) : (
                <Num value={r.available} type="stable_value" context="detailed" />
              ),
          },
          { key: "usd", header: "USD Value", cell: (r) => <Num value={r.usd} type="fiat_value" context="detailed" /> },
        ]}
      />
    );
  } else if (tab === "positions") {
    const busy = pending === "close";
    content = (
      <DataTable<PositionView>
        caption="Positions"
        rows={loading || (wallet && !view) ? null : pos ? [pos] : []}
        rowKey={() => "position"}
        empty={wallet ? "No open positions yet" : connect("positions")}
        columns={positionColumns(coin, view, account?.leverage ?? null, {
          busy,
          disabled: pending !== null,
          run: () => void close(),
        })}
      />
    );
  } else if (tab === "orders") {
    const ids = orders.map((o) => o.orderId);
    content = (
      <DataTable<OpenOrderView>
        caption="Open orders"
        rows={loading ? null : orders}
        rowKey={(o) => String(o.orderId)}
        empty={wallet ? "No open orders. Market orders fill right away; one waits here only for the few seconds before its fill." : connect("open orders")}
        columns={openOrderColumns(
          coin,
          view?.index ?? 0,
          { busy: pending === "cancel", disabled: pending !== null, run: (orderIds) => void cancelOrders(orderIds) },
          ids,
        )}
      />
    );
  } else {
    const pick = <T,>(of: (h: AccountHistory) => T[]): T[] | null => (!wallet ? [] : history.data ? of(history.data) : null);
    const failed = history.error !== null && history.data === null;
    const empty = !wallet
      ? connect(tab === "trades" ? "trades" : tab === "funding" ? "funding payments" : "orders")
      : tab === "trades"
        ? "No trades yet"
        : tab === "funding"
          ? "No funding payments yet"
          : "No historical orders yet";
    content = failed ? (
      <div role="alert" className="flex items-center gap-3 px-3 py-3 text-xs">
        <TriangleAlertIcon className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
        <span>Couldn&apos;t load your history: {history.error}</span>
        <button type="button" onClick={history.refresh} className={cn(focusRing, "font-medium text-teal-300 hover:underline")}>
          Try again
        </button>
      </div>
    ) : tab === "trades" ? (
      <DataTable<TradeRecord>
        caption="Trade history"
        rows={pick((h) => h.trades)}
        rowKey={(t) => `${t.signature}:${t.orderId}:${t.base}:${t.ts}`}
        empty={empty}
        columns={tradeColumns(coin)}
      />
    ) : tab === "funding" ? (
      <DataTable<FundingRecord>
        caption="Funding history"
        rows={pick((h) => h.funding)}
        rowKey={(f) => `${f.signature}:${f.ts}:${f.payment}`}
        empty={empty}
        columns={fundingColumns(coin, view?.index ?? 1)}
      />
    ) : (
      <DataTable<OrderHistoryRecord>
        caption="Order history"
        rows={pick((h) => h.orders)}
        rowKey={(o) => String(o.orderId)}
        empty={empty}
        columns={orderHistoryColumns(coin)}
      />
    );
  }

  const showingHistory = HISTORY_TABS.includes(tab) && Boolean(wallet);
  return (
    <section aria-label="Positions, orders and history" className="overflow-hidden rounded-xl border border-border bg-card">
      <Tabs.Root value={tab} onValueChange={(value) => setTab(value as TabValue)}>
        <div className="flex items-center justify-between gap-2 border-b border-border">
          <Tabs.List className="flex min-w-0 overflow-x-auto">
            {TABS.map((t) => (
              <Tabs.Tab
                key={t.value}
                value={t.value}
                className="relative h-9 shrink-0 px-3 text-xs whitespace-nowrap text-muted-foreground outline-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-teal-400 after:opacity-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-active:text-foreground data-active:after:opacity-100"
              >
                {t.label}
                {counts[t.value] ? ` (${counts[t.value]})` : ""}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {showingHistory && (
            <div className="flex shrink-0 items-center gap-2 pr-2 text-xs text-muted-foreground">
              {history.error && history.data && (
                <span className="flex items-center gap-1" title={history.error}>
                  <TriangleAlertIcon className="size-3.5 text-amber-400" aria-hidden="true" />
                  Couldn&apos;t refresh
                </span>
              )}
              <button
                type="button"
                onClick={history.refresh}
                aria-label="Refresh history"
                className={cn(focusRing, "inline-flex size-8 items-center justify-center hover:text-foreground")}
              >
                <RefreshCwIcon className={cn("size-3.5", history.refreshing && "motion-safe:animate-spin")} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
        {TABS.map((t) => (
          <Tabs.Panel
            key={t.value}
            value={t.value}
            className="max-h-80 min-h-44 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {t.value === tab && content}
            {t.value === tab && showingHistory && history.data?.limited && (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                From your latest {history.data.transactions} transactions.
              </p>
            )}
          </Tabs.Panel>
        ))}
      </Tabs.Root>
    </section>
  );
}
