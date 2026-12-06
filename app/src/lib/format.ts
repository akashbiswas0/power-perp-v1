// Display formatting per the number-formatting spec v1.0 (superstack): six types, compact /
// detailed contexts, no scientific notation, no signed zero, "--" for missing values,
// zero-subscript for ≥ 3 leading zeros, K/M/B/T only where the type allows it.
// One project-specific addition: `decimals` on percents, used for hourly funding rates
// (~0.0056 %/h would otherwise round to 0.01 %).

export type NumberType =
  | "fiat_value"
  | "stable_value"
  | "token_amount"
  | "token_price"
  | "percent"
  | "ratio";
export type NumberContext = "compact" | "detailed";
export type SignMode = "auto" | "always" | "never";

export interface FormatOptions {
  type: NumberType;
  context?: NumberContext;
  /** token_amount: USD price of one unit, for dynamic decimals. */
  tokenPriceUsd?: number;
  sign?: SignMode;
  /** percent only: fixed number of decimals. */
  decimals?: number;
}

export interface FormatResult {
  display: string;
  /** Full-precision decimal string for copy/export. */
  raw: string;
  /** Expanded value for screen readers (differs from display for zero-subscript). */
  ariaLabel: string;
  isTiny: boolean;
  isSubscript: boolean;
}

const PLACEHOLDER = "--";
const SUBSCRIPT = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"];

function toDecimalString(value: number): string {
  if (value === 0) return "0";
  const s = value.toString();
  if (!/e/i.test(s)) return s;
  return value.toFixed(20).replace(/\.?0+$/, "");
}

/** en-US grouping, half-away-from-zero rounding (Intl's default "halfExpand"). */
function fixed(abs: number, decimals: number, trim = false): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: trim ? 0 : decimals,
    maximumFractionDigits: decimals,
  }).format(abs);
}

function leadingZeros(abs: number): number {
  if (abs >= 1 || abs === 0) return 0;
  const after = abs.toFixed(20).split(".")[1] ?? "";
  let n = 0;
  for (const ch of after) {
    if (ch !== "0") break;
    n++;
  }
  return n;
}

function subscript(abs: number, sigDigits: number): { text: string; aria: string } {
  const zeros = leadingZeros(abs);
  const total = zeros + sigDigits;
  const digits = (abs.toFixed(total).split(".")[1] ?? "").slice(zeros, total);
  const n = String(zeros)
    .split("")
    .map((d) => SUBSCRIPT[Number(d)])
    .join("");
  return { text: `0.0${n}${digits}`, aria: abs.toFixed(total) };
}

function abbreviate(abs: number, context: NumberContext): string | null {
  const steps: [number, string][] = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [threshold, suffix] of steps) {
    if (abs >= threshold) {
      const v = (abs / threshold).toFixed(context === "compact" ? 1 : 2);
      return v.replace(context === "compact" ? /\.0$/ : /\.?0+$/, "") + suffix;
    }
  }
  return null;
}

function signPrefix(negative: boolean, mode: SignMode): string {
  if (mode === "never") return "";
  if (negative) return "-";
  return mode === "always" ? "+" : "";
}

function result(
  display: string,
  raw: string,
  extra: Partial<FormatResult> = {},
): FormatResult {
  return { display, raw, ariaLabel: display, isTiny: false, isSubscript: false, ...extra };
}

export function formatNumber(value: number | null | undefined, options: FormatOptions): FormatResult {
  const { type, context = "compact", sign = "auto" } = options;
  if (value == null || !Number.isFinite(value)) {
    return { display: PLACEHOLDER, raw: "", ariaLabel: "no data", isTiny: false, isSubscript: false };
  }
  if (Object.is(value, -0) || Math.abs(value) < Number.EPSILON * 10) value = 0;
  const raw = toDecimalString(value);
  const abs = Math.abs(value);
  const negative = value < 0;
  const s = signPrefix(negative, sign);

  if (value === 0) {
    const zero: Record<NumberType, string> = {
      fiat_value: "$0.00",
      stable_value: "$0.00",
      token_amount: "0",
      token_price: "$0.00",
      percent: options.decimals != null ? `${(0).toFixed(options.decimals)}%` : "0.00%",
      ratio: "0x",
    };
    return result(zero[type], "0");
  }

  switch (type) {
    case "fiat_value":
    case "stable_value": {
      if (abs < 0.005) return result(`${s}<$0.01`, raw, { isTiny: true });
      const short = context === "compact" ? abbreviate(abs, context) : null;
      return result(`${s}$${short ?? fixed(abs, 2)}`, raw);
    }
    case "token_amount": {
      const price = options.tokenPriceUsd;
      const [threshold, max] = context === "compact" ? [0.01, 6] : [0.0001, 12];
      const decimals =
        price && price > 0
          ? Math.min(max, Math.max(0, Math.ceil(-Math.log10(threshold / price))))
          : 4;
      if (Number(abs.toFixed(decimals)) === 0) {
        const min = context === "compact" ? "0.001" : (1 / 10 ** decimals).toFixed(decimals);
        return result(`${s}<${min}`, raw, { isTiny: true });
      }
      if (leadingZeros(abs) >= 3) {
        const sub = subscript(abs, context === "compact" ? 2 : 4);
        return result(`${s}${sub.text}`, raw, { isSubscript: true, ariaLabel: `${s}${sub.aria}` });
      }
      const short = context === "compact" ? abbreviate(abs, context) : null;
      return result(`${s}${short ?? fixed(abs, decimals, true)}`, raw);
    }
    case "token_price": {
      if (abs < 1 && leadingZeros(abs) >= 3) {
        const sub = subscript(abs, context === "compact" ? 2 : 4);
        return result(`${s}$${sub.text}`, raw, { isSubscript: true, ariaLabel: `${s}$${sub.aria}` });
      }
      let decimals: number;
      if (abs >= 1000) decimals = 2;
      else if (abs >= 100) decimals = context === "compact" ? 0 : 2;
      else if (abs >= 1) decimals = context === "compact" ? 1 : 3;
      else decimals = Math.min(8, leadingZeros(abs) + (context === "compact" ? 3 : 5));
      return result(`${s}$${fixed(abs, decimals)}`, raw);
    }
    case "percent": {
      const decimals =
        options.decimals ??
        (abs >= 1000 ? (context === "compact" ? 0 : 1) : abs >= 100 ? 1 : 2);
      if (Number(abs.toFixed(decimals)) === 0) {
        return result(`${s}<${(1 / 10 ** decimals).toFixed(decimals)}%`, raw, { isTiny: true });
      }
      return result(`${s}${fixed(abs, decimals)}%`, raw);
    }
    case "ratio": {
      if (abs < 0.005) return result(`${s}<0.01x`, raw, { isTiny: true });
      return result(`${s}${fixed(abs, 2, true)}x`, raw);
    }
  }
}
