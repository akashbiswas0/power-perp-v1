import type { Cluster } from "@/lib/types";

export function explorerTxUrl(signature: string, cluster: Cluster, rpcUrl: string): string {
  const base = `https://explorer.solana.com/tx/${signature}`;
  return cluster === "devnet"
    ? `${base}?cluster=devnet`
    : `${base}?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
}

const DRIFT_ERRORS: Record<string, string> = {
  InsufficientCollateral: "Not enough free collateral. Deposit more USDC or trade a smaller size.",
  OracleStaleForAMM:
    "The SOL² oracle price is too old for the AMM to fill. Post a fresh Pyth price and try again.",
  InvalidOracle: "The SOL² oracle price is invalid or stale right now. Try again in a few seconds.",
  OracleStaleForMargin: "The oracle price is too old to check margin. Try again in a few seconds.",
  PlaceAndTakeOrderSuccessConditionFailed:
    "The AMM didn't fill the whole order. The oracle may be stale, or the size is above one AMM fill (1% of its depth).",
  MaxOpenInterest: "This trade would push open interest above the market's limit.",
  InvalidOrderSizeTooSmall: "The order is below the minimum size (0.0001 contracts).",
  OrderAmountTooSmall: "The order is below the minimum size (0.0001 contracts).",
  InsufficientDeposit: "Withdrawal is larger than your deposit.",
  UserHasNoPositionInMarket: "There's no open position to close.",
};

export type TxFailure = { cancelled: boolean; title: string; detail: string };

/** Turn wallet / RPC / Drift program errors into something a person can act on. */
export function describeTxError(error: unknown): TxFailure {
  const message = error instanceof Error ? error.message : String(error);
  const logs: string[] =
    (error as { logs?: string[] })?.logs ??
    (error as { transactionLogs?: string[] })?.transactionLogs ??
    [];
  const text = `${message}\n${logs.join("\n")}`;

  if (/user rejected|rejected the request|request rejected|cancelled|canceled/i.test(text)) {
    return { cancelled: true, title: "Cancelled in wallet", detail: "" };
  }
  if (/caused by account: encoded_vaa/i.test(text)) {
    return {
      cancelled: false,
      title: "The price update expired",
      detail: "The wallet approval took a while and the price update was closed first. Try again: each order gets a fresh price.",
    };
  }
  const code = text.match(/Error Code: (\w+)/)?.[1];
  if (code) {
    return {
      cancelled: false,
      title: "Transaction failed",
      detail: DRIFT_ERRORS[code] ?? `Program error: ${code}.`,
    };
  }
  if (/insufficient (funds|lamports)|debit an account but found no record of a prior credit/i.test(text)) {
    return {
      cancelled: false,
      title: "Not enough SOL for fees",
      detail: "Your wallet needs a little SOL to pay transaction fees.",
    };
  }
  // Rate limited: web3.js reports HTTP 429 as "429 <status text>: <body>", sometimes wrapped
  // ("failed to get recent blockhash: Error: 429 …"). Not tested on the logs, where 429 can be a number.
  if (/(?:^|Error: )429\b|too many (rpc )?requests|rate limit/i.test(message)) {
    return { cancelled: false, title: "Network busy", detail: "Try again in a few seconds." };
  }
  if (/blockhash not found|block height exceeded|timed out|timeout/i.test(text)) {
    return {
      cancelled: false,
      title: "Transaction expired",
      detail: "It wasn't confirmed in time. Check the explorer, then try again.",
    };
  }
  if (/failed to fetch|network|ECONNREFUSED/i.test(text)) {
    return {
      cancelled: false,
      title: "Can't reach the RPC node",
      detail: "Check that the validator or RPC endpoint is running, then try again.",
    };
  }
  return { cancelled: false, title: "Transaction failed", detail: message.slice(0, 240) };
}

/** A failure that a fresh price update fixes: a newer price landed first, so the AMM didn't fill. */
export function isStalePriceFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const logs: string[] = (error as { logs?: string[] })?.logs ?? [];
  // ...or the server already closed the price update's VAA account (a slow wallet approval)
  return /UpdatesNotMonotonic|PlaceAndTakeOrderSuccessConditionFailed|AMM cannot fill|caused by account: encoded_vaa/i.test(
    `${message}\n${logs.join("\n")}`,
  );
}
