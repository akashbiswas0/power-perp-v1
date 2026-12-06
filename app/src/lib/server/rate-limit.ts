import "server-only";

/**
 * In-memory sliding-window limits, per server instance. On serverless hosts several instances can
 * run at once, so this is a soft guard against casual abuse, not a hard quota.
 */
const hits = new Map<string, number[]>();

/** Records a hit for `key`; returns 0 if allowed, else the milliseconds until the next allowed hit. */
export function rateLimit(key: string, limit: number, windowMs: number): number {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return windowMs - (now - recent[0]);
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (!times.some((t) => now - t < windowMs)) hits.delete(k);
  }
  return 0;
}

/** Gives back the latest hit for `key` (e.g. the request failed, so it shouldn't count). */
export function undoRateLimit(key: string): void {
  hits.get(key)?.pop();
}

/** The visitor's address as the host's proxy reports it (Vercel sets x-forwarded-for). */
export function clientIp(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown"
  );
}
