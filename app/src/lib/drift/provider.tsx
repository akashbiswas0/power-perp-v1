"use client";

import {
  BN,
  BulkAccountLoader,
  DriftClient,
  OracleSource,
  PlaceAndTakeOrderSuccessCondition,
  PositionDirection,
  RetryTxSender,
  SettlePnlMode,
  TxHandler,
  Wallet,
  getMarketOrderParams,
  getUserAccountPublicKeySync,
  isVariant,
  type IWallet,
  type TxSigAndSlot,
  type User,
  type UserAccount,
} from "@drift-labs/sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  type ConfirmOptions,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import type { FillResponse } from "@/app/api/fill/route";
import type { PriceUpdateInstructionJson } from "@/app/api/price/route";
import { browserEndpoints, retryingFetch } from "@/lib/rpc";
import { describeTxError, explorerTxUrl, isStalePriceFailure } from "@/lib/tx";
import type { AppConfig } from "@/lib/types";

export type ActionKind = "faucet" | "deposit" | "withdraw" | "trade" | "close" | "cancel";

type Balances = { sol: number | null; usdc: number | null };

type DriftContextValue = {
  config: AppConfig;
  status: "connecting" | "ready" | "error";
  error: string | null;
  retry: () => void;
  /** Subscribed client (read-only while no wallet is connected). Read its state during render. */
  client: DriftClient | null;
  /** Bumps every second and after each action so components re-read client state. */
  tick: number;
  slot: number | null;
  /** Chain unix time (s): wall clock + the measured cluster offset. */
  nowSec: number;
  wallet: PublicKey | null;
  /** null while checking; false until the first deposit creates the Drift account. */
  hasAccount: boolean | null;
  user: User | null;
  balances: Balances;
  pending: ActionKind | null;
  faucet: () => Promise<boolean>;
  deposit: (amount: BN) => Promise<boolean>;
  withdraw: (amount: BN) => Promise<boolean>;
  trade: (direction: "long" | "short", baseAssetAmount: BN, label: string) => Promise<boolean>;
  close: () => Promise<boolean>;
  /** Cancels these open orders (and releases the margin they hold). */
  cancelOrders: (orderIds: number[]) => Promise<boolean>;
};

/** An error whose title and message are already written for the person using the app. */
export class UserFacingError extends Error {
  constructor(
    readonly title: string,
    message: string,
  ) {
    super(message);
  }
}

const DriftContext = createContext<DriftContextValue | null>(null);

export function useDrift(): DriftContextValue {
  const value = useContext(DriftContext);
  if (!value) throw new Error("useDrift must be used inside <DriftProvider>");
  return value;
}

const SUBSCRIBE_TIMEOUT_MS = 20_000;

/** An order about to be sent, and the account as it was just before, to measure what filled. */
type OrderIntent = {
  direction: PositionDirection;
  baseAssetAmount: BN;
  reduceOnly: boolean;
  /** The account's next order id before sending: the placed order's id is at least this. */
  nextOrderId: number;
  /** The SOL² position before the order (base, precision 1e9). */
  baseBefore: BN;
};

/** The position's base in `marketIndex`; empty position slots hold 0. */
function perpBase(account: UserAccount, marketIndex: number): BN {
  return account.perpPositions
    .filter((p) => p.marketIndex === marketIndex)
    .reduce((sum, p) => sum.add(p.baseAssetAmount), new BN(0));
}

/**
 * The wallet's account as read at `minSlot` or later. Reads go to a different RPC than the one
 * that confirmed the transaction, and it can be a slot or two behind.
 */
async function readUserAtSlot(user: User, minSlot: number): Promise<UserAccount> {
  for (let attempt = 0; attempt < 20; attempt++) {
    await user.fetchAccounts();
    if ((user.getUserAccountAndSlot()?.slot ?? 0) >= minSlot) return user.getUserAccount();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new UserFacingError(
    "Couldn't confirm the fill yet",
    "The network is slow to show the result. Check your position in a moment.",
  );
}

const contracts = (base: BN) => (base.toNumber() / 1e9).toFixed(4); // the market's step is 0.0001

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);
}

export function DriftProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  const anchorWallet = useAnchorWallet();
  const walletKey = anchorWallet?.publicKey.toBase58() ?? null;
  const walletRef = useRef(anchorWallet);
  useEffect(() => {
    walletRef.current = anchorWallet;
  }, [anchorWallet]);

  // State is keyed by the wallet (and retry attempt) it belongs to, and status / hasAccount /
  // balances are derived during render: switching wallets never shows the previous wallet's
  // values, and actions never run on a client built for another wallet.
  const [attempt, setAttempt] = useState(0);
  const key = `${walletKey ?? "-"}:${attempt}`;
  const [current, setCurrent] = useState<{
    client: DriftClient;
    key: string;
    hasAccount: boolean | null;
  } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [balanceState, setBalanceState] = useState<({ wallet: string } & Balances) | null>(null);
  const [pending, setPending] = useState<ActionKind | null>(null);
  // One action at a time: buttons only disable their own kind, and every action's finally clears
  // `pending`, so without this a second action could re-enable the first and allow double submits.
  const pendingRef = useRef<ActionKind | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const loaderRef = useRef<BulkAccountLoader | null>(null);
  const currentRef = useRef<DriftClient | null>(null);
  /** The running action's toast, told while its transaction calls wait out a rate limit. */
  const busyRef = useRef<((busy: boolean) => void) | null>(null);

  const connection = useMemo(() => {
    const { http, ws } = browserEndpoints(config);
    return new Connection(http, { commitment: "confirmed", wsEndpoint: ws });
  }, [config]);
  const txEndpoint = useMemo(() => browserEndpoints(config).tx, [config]);
  const programId = useMemo(() => new PublicKey(config.programId), [config.programId]);
  const usdcMint = useMemo(() => new PublicKey(config.usdcMint), [config.usdcMint]);

  // One DriftClient per connected wallet: polling subscription to state, the USDC spot market,
  // the SOL² perp market, its oracle and (once it exists) the wallet's user account.
  useEffect(() => {
    let disposed = false;
    const owner = walletKey ? new PublicKey(walletKey) : null;
    const signer: IWallet = owner
      ? {
          publicKey: owner,
          signTransaction: (tx) => walletRef.current!.signTransaction(tx),
          signAllTransactions: (txs) => walletRef.current!.signAllTransactions(txs),
        }
      : new Wallet(Keypair.generate());
    const loader = new BulkAccountLoader(
      connection,
      "confirmed",
      config.cluster === "devnet" ? 2_000 : 1_000,
    );
    loaderRef.current = loader;
    // Hidden tabs don't poll (two open tabs were enough for the public RPC's rate limit). Shown
    // again, the tab loads at once and polls again, unless its client was unsubscribed meanwhile.
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        loader.stopPolling();
      } else if (loader.accountsToLoad.size > 0) {
        loader.startPolling();
        void loader.load();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Transactions (blockhash, send, confirm) get their own connection: the server's RPC proxy on
    // public hosts, while reads and the polling stay on the public RPC. Rate-limited calls are
    // retried sooner than web3.js would, and the action's toast says so.
    const txConnection = new Connection(txEndpoint, {
      commitment: "confirmed",
      wsEndpoint: config.wsUrl,
      disableRetryOnRateLimit: true,
      fetch: retryingFetch((busy) => busyRef.current?.(busy)),
    });
    const opts: ConfirmOptions = { commitment: "confirmed", preflightCommitment: "confirmed" };
    // The SDK's default handler and sender, on that connection.
    const txHandler = new TxHandler({ connection: txConnection, wallet: signer, confirmationOptions: opts });
    const next = new DriftClient({
      connection,
      wallet: signer,
      programID: programId,
      // no lookup tables: the SDK's default is upstream Drift's devnet table, which isn't ours
      marketLookupTables: [],
      opts,
      txHandler,
      txSender: new RetryTxSender({ connection: txConnection, wallet: signer, opts, txHandler }),
      activeSubAccountId: 0,
      subAccountIds: [],
      perpMarketIndexes: [config.marketIndex],
      spotMarketIndexes: [0],
      oracleInfos: [
        { publicKey: new PublicKey(config.oracle), source: OracleSource.PYTH_PULL_SQUARED },
      ],
      accountSubscription: { type: "polling", accountLoader: loader },
      txVersion: "legacy",
      skipLoadUsers: true,
    });

    const clientKey = `${walletKey ?? "-"}:${attempt}`;
    let adopted = false;
    (async () => {
      try {
        const ok = await withTimeout(
          next.subscribe(),
          SUBSCRIBE_TIMEOUT_MS,
          `Timed out loading Drift accounts from ${config.rpcUrl}.`,
        );
        if (!ok) throw new Error("Couldn't load the Drift state, market and oracle accounts.");
        let exists = false;
        if (owner) {
          const userPk = getUserAccountPublicKeySync(programId, owner, 0);
          exists = (await connection.getAccountInfo(userPk)) !== null;
          if (exists) await next.addUser(0, owner);
        }
        if (disposed) {
          // Replaced while subscribing (e.g. the wallet connected): the cleanup's unsubscribe ran
          // before subscribe() added its accounts, which would otherwise poll on forever.
          void next.unsubscribe();
          return;
        }
        // Swap in the new client and only then unsubscribe the old one: components keep reading
        // the old, still-subscribed client until this point (the SDK throws on unsubscribed ones).
        adopted = true;
        const previous = currentRef.current;
        currentRef.current = next;
        setCurrent({ client: next, key: clientKey, hasAccount: owner ? exists : null });
        if (previous && previous !== next) void previous.unsubscribe();
        // loaded in a background tab: poll once it's shown
        if (document.visibilityState === "hidden") loader.stopPolling();
      } catch (e) {
        void next.unsubscribe();
        if (disposed) return;
        setFailure({ key: clientKey, message: e instanceof Error ? e.message : String(e) });
      }
    })();

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (!adopted) void next.unsubscribe(); // never became current
    };
  }, [connection, txEndpoint, programId, config.cluster, config.marketIndex, config.oracle, config.rpcUrl, config.wsUrl, walletKey, attempt]);

  // Unsubscribe whichever client is current when the provider unmounts.
  useEffect(() => () => void currentRef.current?.unsubscribe(), []);

  const client = current?.client ?? null;
  const ready = current !== null && current.key === key;
  const status: DriftContextValue["status"] = ready ? "ready" : failure?.key === key ? "error" : "connecting";
  const error = failure?.key === key ? failure.message : null;
  const hasAccount = ready ? current.hasAccount : null;
  const balances: Balances =
    balanceState && balanceState.wallet === walletKey
      ? { sol: balanceState.sol, usdc: balanceState.usdc }
      : { sol: null, usdc: null };

  useEffect(() => {
    if (!client) return;
    const id = setInterval(() => {
      setSlot(loaderRef.current?.mostRecentSlot ?? null);
      setNowSec(Math.floor(Date.now() / 1000 + clockOffset));
      setTick((t) => t + 1);
    }, 1_000);
    return () => clearInterval(id);
  }, [client, clockOffset]);

  // Funding windows run on chain time; measure its offset from the wall clock every 30 s.
  useEffect(() => {
    let stopped = false;
    const sync = async () => {
      try {
        const chainTime = await connection.getBlockTime(await connection.getSlot());
        if (chainTime && !stopped) setClockOffset(chainTime - Date.now() / 1000);
      } catch {
        // keep the last offset
      }
    };
    void sync();
    const id = setInterval(() => void sync(), 30_000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [connection]);

  const refreshBalances = useCallback(async () => {
    if (!walletKey) return;
    const owner = new PublicKey(walletKey);
    const ata = getAssociatedTokenAddressSync(usdcMint, owner);
    const [lamports, usdc] = await Promise.all([
      connection.getBalance(owner).catch(() => null),
      connection
        .getTokenAccountBalance(ata)
        .then((r) => Number(r.value.uiAmountString ?? 0))
        .catch((e: Error) => (/could not find account|invalid param/i.test(e.message) ? 0 : null)),
    ]);
    setBalanceState({ wallet: walletKey, sol: lamports === null ? null : lamports / LAMPORTS_PER_SOL, usdc });
  }, [connection, usdcMint, walletKey]);

  // Every 5 s while the tab is visible, like the account polling, and at once when it's shown again.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshBalances();
    };
    const first = setTimeout(refresh, 0);
    const id = setInterval(refresh, 5_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshBalances]);

  /** Re-read accounts and wallet balances, so the UI shows an action's effects. */
  const refreshState = useCallback(async () => {
    if (client) {
      await client.fetchAccounts().catch(() => undefined);
      if (client.hasUser()) await client.getUser().fetchAccounts().catch(() => undefined);
    }
    await refreshBalances().catch(() => undefined);
    setTick((t) => t + 1);
  }, [client, refreshBalances]);

  const run = useCallback(
    async (
      kind: ActionKind,
      text: { pending: string; success: string },
      action: () => Promise<string>,
    ): Promise<boolean> => {
      if (pendingRef.current) {
        toast.info("One transaction at a time", {
          description: "Finish or cancel the one in your wallet first.",
          duration: 4_000,
        });
        return false;
      }
      pendingRef.current = kind;
      setPending(kind);
      const id = toast.loading(text.pending);
      busyRef.current = (busy) =>
        toast.loading(text.pending, { id, description: busy ? "Network busy, retrying…" : undefined });
      try {
        const signature = await action();
        // Report success only once balances and accounts show the result: acting on stale
        // numbers right after a toast (e.g. depositing right after the faucet) would fail checks.
        await refreshState();
        toast.success(text.success, {
          id,
          duration: 8_000,
          description: (
            <a
              href={explorerTxUrl(signature, config.cluster, config.rpcUrl)}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              View transaction
            </a>
          ),
        });
        return true;
      } catch (e) {
        console.error(e);
        if (e instanceof UserFacingError) {
          toast.error(e.title, { id, description: e.message, duration: 10_000 });
        } else {
          const failure = describeTxError(e);
          if (failure.cancelled) toast.info(failure.title, { id, duration: 3_000 });
          else toast.error(failure.title, { id, description: failure.detail, duration: 12_000 });
        }
        void refreshState();
        return false;
      } finally {
        busyRef.current = null;
        pendingRef.current = null;
        setPending(null);
      }
    },
    [config.cluster, config.rpcUrl, refreshState],
  );

  const requireClient = useCallback((): DriftClient => {
    if (!walletKey) throw new UserFacingError("Connect a wallet", "Connect a wallet to continue.");
    if (!current || current.key !== key) {
      throw new UserFacingError("Still loading", "Your Drift account is still loading. Try again in a moment.");
    }
    return current.client;
  }, [current, key, walletKey]);

  /**
   * With PYTH_API_KEY on the server: a Pyth updatePriceFeed instruction (payer = this wallet) for
   * the front of the order transaction. Drift's AMM fills at once only if the oracle was posted
   * in the order's slot or later (Order::is_low_risk_for_amm). null when the server can't post
   * prices (the local static-price validator, whose oracle is always ahead of the order).
   */
  const fetchPriceUpdateIx = useCallback(async (): Promise<TransactionInstruction | null> => {
    if (!config.pricePosting || !walletKey) return null;
    const res = await fetch("/api/price", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payer: walletKey }),
    });
    const body = (await res.json().catch(() => ({}))) as Partial<PriceUpdateInstructionJson> & {
      error?: string;
    };
    if (!res.ok || !body.programId || !body.keys || !body.data) {
      throw new UserFacingError(
        "Couldn't get a fresh SOL price",
        `${body.error ?? `HTTP ${res.status}`}. The AMM only fills with a current price; try again.`,
      );
    }
    return new TransactionInstruction({
      programId: new PublicKey(body.programId),
      keys: body.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })),
      data: Buffer.from(body.data, "base64"),
    });
  }, [config.pricePosting, walletKey]);

  /**
   * Sends [price update, ...order instructions] as one transaction. If a newer price landed
   * between fetching ours and the order (Pyth's sponsor posts every ~40 s), the order can't fill
   * and reverts; one retry with a fresh price fixes that.
   */
  const sendWithFreshPrice = useCallback(
    async (c: DriftClient, buildIxs: () => Promise<TransactionInstruction[]>): Promise<TxSigAndSlot> => {
      for (let attempt = 1; ; attempt++) {
        const priceIx = await fetchPriceUpdateIx();
        try {
          const ixs = await buildIxs();
          const tx = await c.buildTransaction(priceIx ? [priceIx, ...ixs] : ixs);
          return await c.sendTransaction(tx, [], c.opts);
        } catch (e) {
          if (attempt >= 2 || !priceIx || !isStalePriceFailure(e)) throw e;
          toast.info("A newer SOL price landed first", {
            description: "Retrying with the latest price. Approve once more if your wallet asks.",
          });
        }
      }
    },
    [fetchPriceUpdateIx],
  );

  /** The order to send, with the account read fresh: its next order id and current position. */
  const orderIntent = useCallback(
    async (c: DriftClient, direction: PositionDirection, baseAssetAmount: BN, reduceOnly: boolean): Promise<OrderIntent> => {
      const user = c.getUser();
      await user.fetchAccounts();
      const account = user.getUserAccount();
      return {
        direction,
        baseAssetAmount,
        reduceOnly,
        nextOrderId: account.nextOrderId,
        baseBefore: perpBase(account, config.marketIndex),
      };
    },
    [config.marketIndex],
  );

  /**
   * After a trade or close transaction: if the AMM didn't take the order, it stays open, and the
   * server fills that order (/api/fill: a fresh price, then the fill, in its own transaction). On
   * devnet the shared Pyth feed is updated about every second, so the price inside the trader's
   * own transaction is often older than one posted while they approved it; the feed skips it and
   * the AMM won't fill in that slot. Any price posted after the order makes it fillable.
   * Success is judged by the position: it must have moved by the whole order.
   */
  const confirmFill = useCallback(
    async (c: DriftClient, placed: TxSigAndSlot, intent: OrderIntent): Promise<string> => {
      const user = c.getUser();
      let account = await readUserAtSlot(user, placed.slot);
      const long = isVariant(intent.direction, "long");
      // the order this transaction placed, if the AMM left it open
      const order = account.orders.find(
        (o) =>
          isVariant(o.status, "open") &&
          isVariant(o.marketType, "perp") &&
          o.marketIndex === config.marketIndex &&
          o.orderId >= intent.nextOrderId &&
          isVariant(o.direction, long ? "long" : "short") &&
          o.reduceOnly === intent.reduceOnly &&
          o.baseAssetAmount.eq(intent.baseAssetAmount),
      );
      let signature = placed.txSig;
      let reason = "The AMM didn't take the order.";
      if (order) {
        const res = await fetch("/api/fill", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ owner: walletKey, orderId: order.orderId }),
        });
        const body = (await res.json().catch(() => ({}))) as Partial<FillResponse>;
        if (body.error || !res.ok) reason = body.error ?? `The server couldn't fill it (HTTP ${res.status}).`;
        if (body.signature) signature = body.signature;
        // what the account shows after the server's fill (or now, if the server didn't send one)
        account = await readUserAtSlot(user, body.slot ?? placed.slot);
      }
      const moved = perpBase(account, config.marketIndex).sub(intent.baseBefore);
      const filled = long ? moved : moved.neg();
      if (filled.gte(intent.baseAssetAmount)) return signature;
      if (filled.gtn(0)) {
        throw new UserFacingError(
          "Order partly filled",
          `${contracts(filled)} of ${contracts(intent.baseAssetAmount)} contracts filled. ${reason} The rest expires within a minute.`,
        );
      }
      throw new UserFacingError("Order placed, but not filled", `${reason} Unfilled orders expire within a minute.`);
    },
    [walletKey, config.marketIndex],
  );

  const faucet = useCallback(
    () =>
      run(
        "faucet",
        {
          pending: `Sending ${config.faucetUsdc.toLocaleString("en-US")} test USDC…`,
          success: `Received ${config.faucetUsdc.toLocaleString("en-US")} test USDC`,
        },
        async () => {
          requireClient();
          const res = await fetch("/api/faucet", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ owner: walletKey }),
          });
          const body = (await res.json().catch(() => ({}))) as { signature?: string; error?: string };
          if (!res.ok || !body.signature) {
            throw new UserFacingError("Faucet unavailable", body.error ?? `HTTP ${res.status}`);
          }
          return body.signature;
        },
      ),
    [run, requireClient, walletKey, config.faucetUsdc],
  );

  const deposit = useCallback(
    (amount: BN) => {
      const usd = (amount.toNumber() / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
      return run(
        "deposit",
        { pending: `Depositing ${usd} USDC…`, success: `Deposited ${usd} USDC` },
        async () => {
          const c = requireClient();
          const ata = getAssociatedTokenAddressSync(usdcMint, new PublicKey(walletKey!));
          if (c.hasUser()) return c.deposit(amount, 0, ata);
          // First deposit: create the Drift user (and user stats) account in the same transaction.
          const [signature] = await c.initializeUserAccountAndDepositCollateral(amount, ata, 0, 0);
          setCurrent((cur) => (cur && cur.client === c ? { ...cur, hasAccount: true } : cur));
          return signature;
        },
      );
    },
    [run, requireClient, usdcMint, walletKey],
  );

  const withdraw = useCallback(
    (amount: BN) => {
      const usd = (amount.toNumber() / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
      return run(
        "withdraw",
        { pending: `Withdrawing ${usd} USDC…`, success: `Withdrew ${usd} USDC` },
        async () => {
          const c = requireClient();
          const ata = getAssociatedTokenAddressSync(usdcMint, new PublicKey(walletKey!));
          // reduceOnly: never turn a withdrawal into a USDC borrow.
          return c.withdraw(amount, 0, ata, true);
        },
      );
    },
    [run, requireClient, usdcMint, walletKey],
  );

  const trade = useCallback(
    (direction: "long" | "short", baseAssetAmount: BN, label: string) =>
      run("trade", { pending: `${label}…`, success: `${label}: filled` }, async () => {
        const c = requireClient();
        const orderDirection = direction === "long" ? PositionDirection.LONG : PositionDirection.SHORT;
        const intent = config.pricePosting ? await orderIntent(c, orderDirection, baseAssetAmount, false) : null;
        const placed = await sendWithFreshPrice(c, async () => [
          await c.getPlaceAndTakePerpOrderIx(
            getMarketOrderParams({
              marketIndex: config.marketIndex,
              direction: orderDirection,
              baseAssetAmount,
            }),
            undefined,
            undefined,
            // With the server filling (devnet), an order the AMM can't take stays open for it;
            // otherwise revert instead of leaving an order nobody fills.
            config.pricePosting ? undefined : PlaceAndTakeOrderSuccessCondition.FullFill,
          ),
        ]);
        return intent ? confirmFill(c, placed, intent) : placed.txSig;
      }),
    [run, requireClient, sendWithFreshPrice, orderIntent, confirmFill, config.marketIndex, config.pricePosting],
  );

  const close = useCallback(
    () =>
      run("close", { pending: "Closing position…", success: "Position closed" }, async () => {
        const c = requireClient();
        const user = c.getUser();
        // with the server filling, the close is sized from a fresh read, which also sets what
        // the fill is measured against
        if (config.pricePosting) await user.fetchAccounts();
        const position = user.getPerpPosition(config.marketIndex);
        if (!position || position.baseAssetAmount.isZero()) {
          throw new UserFacingError("Nothing to close", "There's no open SOL² position.");
        }
        const direction = position.baseAssetAmount.isNeg() ? PositionDirection.LONG : PositionDirection.SHORT;
        const size = position.baseAssetAmount.abs();
        const intent: OrderIntent | null = config.pricePosting
          ? {
              direction,
              baseAssetAmount: size,
              reduceOnly: true,
              nextOrderId: user.getUserAccount().nextOrderId,
              baseBefore: perpBase(user.getUserAccount(), config.marketIndex),
            }
          : null;
        const placed = await sendWithFreshPrice(c, async () => {
        const closeIx = await c.getPlaceAndTakePerpOrderIx(
          getMarketOrderParams({
            marketIndex: config.marketIndex,
            direction,
            baseAssetAmount: size,
            reduceOnly: true,
          }),
          undefined,
          undefined,
          // as for trades: with the server filling, an order the AMM can't take stays open for it
          config.pricePosting ? undefined : PlaceAndTakeOrderSuccessCondition.FullFill,
        );
        // Settle realized PnL into USDC collateral in the same transaction. TrySettle is a no-op
        // (not an error) when there is nothing to settle or the PnL pool can't pay yet.
        const settleIx = await c.settleMultiplePNLsIx(
          user.getUserAccountPublicKey(),
          user.getUserAccount(),
          [config.marketIndex],
          SettlePnlMode.TRY_SETTLE,
        );
        return [closeIx, settleIx];
        });
        // the server's fill transaction also settles the realized PnL for reduce-only orders
        return intent ? confirmFill(c, placed, intent) : placed.txSig;
      }),
    [run, requireClient, sendWithFreshPrice, confirmFill, config.marketIndex, config.pricePosting],
  );

  const cancelOrders = useCallback(
    (orderIds: number[]) =>
      run(
        "cancel",
        orderIds.length === 1
          ? { pending: `Canceling order #${orderIds[0]}…`, success: `Order #${orderIds[0]} canceled` }
          : { pending: `Canceling ${orderIds.length} orders…`, success: `${orderIds.length} orders canceled` },
        async () => {
          const c = requireClient();
          return orderIds.length === 1 ? c.cancelOrder(orderIds[0]) : c.cancelOrdersByIds(orderIds);
        },
      ),
    [run, requireClient],
  );

  const user = client && hasAccount && client.hasUser() ? client.getUser() : null;
  const value: DriftContextValue = {
    config,
    status,
    error,
    retry: () => setAttempt((n) => n + 1),
    client,
    tick,
    slot,
    nowSec,
    wallet: walletKey ? new PublicKey(walletKey) : null,
    hasAccount,
    user,
    balances,
    pending,
    faucet,
    deposit,
    withdraw,
    trade,
    close,
    cancelOrders,
  };

  return <DriftContext.Provider value={value}>{children}</DriftContext.Provider>;
}
