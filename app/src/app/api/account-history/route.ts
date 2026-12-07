import { PublicKey } from "@solana/web3.js";
import { connection } from "next/server";
import { accountHistory } from "@/lib/server/account-history";
import { publicDeployment } from "@/lib/server/env";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";

/**
 * GET /api/account-history?authority=<wallet> → { trades, funding, orders, transactions, limited }:
 * the SOL² trades, funding payments and orders of that wallet's trading account, newest first,
 * read from the program's events in the account's latest transactions (see accountHistory).
 */
export const maxDuration = 30;

export async function GET(request: Request) {
  await connection();
  let authority: PublicKey;
  try {
    authority = new PublicKey(new URL(request.url).searchParams.get("authority") ?? "");
  } catch {
    return Response.json({ error: "authority must be a wallet address" }, { status: 400 });
  }
  // The trade page polls this every 20 s while a history tab is open.
  if (publicDeployment()) {
    const waitMs = rateLimit(`account-history:${clientIp(request)}`, 30, 60_000);
    if (waitMs > 0) {
      return Response.json(
        { error: "Too many requests. Try again in a moment." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(waitMs / 1000)) } },
      );
    }
  }
  try {
    return Response.json(await accountHistory(authority), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    // RPC errors can carry the provider URL, and with it the API key: keep them in the server log.
    const message = e instanceof Error ? e.message : String(e);
    console.error(`account-history: ${message.replace(/(api[-_]?key=)[^&\s"']+/gi, "$1***")}`);
    return Response.json({ error: "Couldn't read the account's history from the RPC. Try again." }, { status: 503 });
  }
}
