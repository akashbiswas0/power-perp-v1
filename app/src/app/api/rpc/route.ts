import { connection } from "next/server";
import { getCluster, getServerRpcUrl, loadDeployment, rpcProxyMode } from "@/lib/server/env";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";

/**
 * POST /api/rpc → JSON-RPC proxy to SERVER_RPC_URL (e.g. Helius), so browsers get the provider's
 * rate limits while its API key stays on the server. The public devnet endpoint throttles per IP
 * ("Connection rate limits exceeded"), which two test wallets on one machine hit at once.
 * Only the methods the UI uses are forwarded. Subscriptions use the public WebSocket.
 *
 * Public hosts set RPC_URL (rpcProxyMode "tx"): browsers read from it and send only transactions
 * here. Then the proxy takes only the transaction methods, only from this site's own pages, and at
 * most TX_LIMIT calls a minute per visitor, so the provider's quota isn't open to anyone who finds
 * this route.
 */

/** What the SDK's transaction handler and sender call: blockhash, send (with its preflight
 * simulation), confirmation, and a failed transaction's logs. */
const TX_METHODS = new Set([
  "getLatestBlockhash",
  "simulateTransaction",
  "sendTransaction",
  "getSignatureStatuses",
  "getTransaction",
]);

const ALLOWED = new Set([
  ...TX_METHODS,
  "getAccountInfo",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getBalance",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "isBlockhashValid",
  "getFeeForMessage",
  "getMinimumBalanceForRentExemption",
  "getRecentPrioritizationFees",
  "getSlot",
  "getBlockHeight",
  "getBlockTime",
  "getEpochInfo",
  "getVersion",
  "getGenesisHash",
  "getHealth",
]);

// A trade is about 5 calls (two blockhashes, the send, a re-send or two while it confirms): room
// for about ten trades a minute from one address, or a slow confirmation's re-sends every 2 s.
const TX_LIMIT = 60;
const TX_WINDOW_MS = 60_000;

/** A fetch from this site's own pages: browsers send Sec-Fetch-Site, and Origin (or Referer) with a POST. */
function fromThisSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const source = request.headers.get("origin") ?? request.headers.get("referer");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!source || !host) return false;
  try {
    return new URL(source).host === host;
  } catch {
    return false; // e.g. "Origin: null"
  }
}

export async function POST(request: Request) {
  await connection();
  // Not used on localnet, or without SERVER_RPC_URL: browsers talk to the RPC directly.
  const mode = rpcProxyMode();
  if (!mode) return Response.json({ error: "not found" }, { status: 404 });
  if (mode === "tx") {
    if (!fromThisSite(request)) {
      return Response.json({ error: "only this site's pages can use this proxy" }, { status: 403 });
    }
    const wait = rateLimit(`rpc:${clientIp(request)}`, TX_LIMIT, TX_WINDOW_MS);
    if (wait > 0) {
      return Response.json(
        { error: `Too many RPC requests. Try again in ${Math.ceil(wait / 1000)} s.` },
        { status: 429 },
      );
    }
  }
  const body = await request.text();
  let calls: { method?: unknown }[];
  try {
    const parsed = JSON.parse(body) as { method?: unknown } | { method?: unknown }[];
    calls = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return Response.json({ error: "invalid JSON-RPC body" }, { status: 400 });
  }
  const allowed = mode === "tx" ? TX_METHODS : ALLOWED;
  // findIndex, not find: find() returns the offending entry itself, and a null entry is falsy
  const blockedAt = calls.findIndex((c) => typeof c?.method !== "string" || !allowed.has(c.method));
  // "tx": one call per request, so the rate limit counts calls (web3.js sends these one at a time)
  if (calls.length === 0 || calls.length > (mode === "tx" ? 1 : 100) || blockedAt !== -1) {
    const reason = blockedAt === -1 ? "batch size" : String(calls[blockedAt]?.method ?? "invalid call");
    return Response.json({ error: `method not allowed: ${reason}` }, { status: 403 });
  }
  const cluster = getCluster();
  let upstream: Response;
  try {
    upstream = await fetch(getServerRpcUrl(cluster, loadDeployment(cluster)), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
  } catch {
    return Response.json({ error: "upstream RPC unreachable" }, { status: 502 });
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { "content-type": "application/json" },
  });
}
