/**
 * Seconds until Drift will accept the next update_funding_rate. A port of on_the_hour_update in
 * programs/drift/src/math/helpers.rs (the same logic as scripts/funding-crank.ts).
 */
export function secondsUntilFunding(nowSec: number, lastTs: number, period: number): number {
  const sinceLast = nowSec - lastTs;
  let wait = period;
  if (period > 1) {
    const lastDelay = ((lastTs % period) + period) % period;
    if (lastDelay !== 0) {
      const maxDelayForNext = Math.floor(period / 3);
      const twoPeriods = period * 2;
      wait = lastDelay > maxDelayForNext ? twoPeriods - lastDelay : period - lastDelay;
      if (wait > twoPeriods) wait -= period;
    }
  }
  return Math.max(0, wait - sinceLast);
}

/** SOL² return for a SOL return r: (1 + r)² − 1. */
export const squaredReturn = (r: number) => (1 + r) ** 2 - 1;
