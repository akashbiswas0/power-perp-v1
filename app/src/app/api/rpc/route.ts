import { connection } from "next/server";
import { getCluster, getServerRpcUrl, loadDeployment, rpcProxyEnabled } from "@/lib/server/env";

/**
 * POST /api/rpc → JSON-RPC proxy to SERVER_RPC_URL (e.g. Helius), so browsers get the provider's
 * rate limits while its API key stays on the server. The public devnet endpoint throttles per IP
 * ("Connection rate limits exceeded"), which two test wallets on one machine hit at once.
 * Only the methods the UI uses are forwarded. Subscriptions use the public WebSocket.
 */
const ALLOWED = new Set([
  "getAccountInfo",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getBalance",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getLatestBlockhash",
  "isBlockhashValid",
  "getFeeForMessage",
  "getMinimumBalanceForRentExemption",
  "getRecentPrioritizationFees",
  "sendTransaction",
  "simulateTransaction",
  "getSignatureStatuses",
  "getSlot",
  "getBlockHeight",
  "getBlockTime",
  "getEpochInfo",
  "getVersion",
  "getGenesisHash",
  "getHealth",
]);

export async function POST(request: Request) {
  await connection();
  // Only when browsers are actually pointed here (devnet, SERVER_RPC_URL set, no RPC_URL). Public
  // hosts set RPC_URL, so the provider key's quota isn't open to anyone who finds this route.
  if (!rpcProxyEnabled()) return Response.json({ error: "not found" }, { status: 404 });
  const body = await request.text();
  let calls: { method?: unknown }[];
  try {
    const parsed = JSON.parse(body) as { method?: unknown } | { method?: unknown }[];
    calls = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return Response.json({ error: "invalid JSON-RPC body" }, { status: 400 });
  }
  // findIndex, not find: find() returns the offending entry itself, and a null entry is falsy
  const blockedAt = calls.findIndex((c) => typeof c?.method !== "string" || !ALLOWED.has(c.method));
  if (calls.length === 0 || calls.length > 100 || blockedAt !== -1) {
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
