import type { AppConfig } from "@/lib/types";

/** Absolute JSON-RPC and WebSocket endpoints for the browser (rpcUrl may be "/api/rpc"). */
export function browserEndpoints(config: AppConfig): { http: string; ws?: string } {
  const http = config.rpcUrl.startsWith("/")
    ? new URL(config.rpcUrl, window.location.origin).toString()
    : config.rpcUrl;
  return { http, ws: config.wsUrl };
}
