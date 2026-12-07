import type { AppConfig } from "@/lib/types";

/** Absolute JSON-RPC and WebSocket endpoints for the browser (rpcUrl and txRpcUrl may be "/api/rpc"). */
export function browserEndpoints(config: AppConfig): { http: string; tx: string; ws?: string } {
  const absolute = (url: string) => (url.startsWith("/") ? new URL(url, window.location.origin).toString() : url);
  return { http: absolute(config.rpcUrl), tx: absolute(config.txRpcUrl ?? config.rpcUrl), ws: config.wsUrl };
}

/** Waits before each retry of a rate-limited (HTTP 429) call. */
const RETRY_MS = [500, 1_000, 2_000];

/**
 * fetch for the transaction connection: retries rate-limited (HTTP 429) calls a few times, sooner
 * than web3.js would (pair it with disableRetryOnRateLimit). onBusy(true) before each wait and
 * onBusy(false) once it's over, so the UI can say it's retrying.
 */
export function retryingFetch(onBusy: (busy: boolean) => void): typeof fetch {
  return async (input, init) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(input, init);
      if (res.status !== 429 || attempt === RETRY_MS.length) {
        if (attempt > 0) onBusy(false);
        return res;
      }
      onBusy(true);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS[attempt]));
    }
  };
}
