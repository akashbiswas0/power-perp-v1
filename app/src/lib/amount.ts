import { BN } from "@drift-labs/sdk";

/** "1,000.5" → 1000500000 (for decimals = 6). null if it isn't a plain positive decimal. */
export function parseUnits(text: string, decimals: number): BN | null {
  const t = text.replace(/[,\s$]/g, "");
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [whole, fraction = ""] = t.split(".");
  if (fraction.length > decimals) return null;
  return new BN((whole || "0") + fraction.padEnd(decimals, "0"));
}

/** Parse a USD amount for previews; NaN when invalid. */
export function parseUsd(text: string): number {
  const t = text.replace(/[,\s$]/g, "");
  return /^\d*\.?\d*$/.test(t) && t !== "" && t !== "." ? Number(t) : NaN;
}
