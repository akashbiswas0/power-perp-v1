import { cn } from "@/lib/utils";
import { formatNumber, type FormatOptions } from "@/lib/format";

type NumProps = FormatOptions & {
  value: number | null | undefined;
  className?: string;
};

/** A formatted number: tabular mono digits, raw value on hover, expanded text for screen readers. */
export function Num({ value, className, ...options }: NumProps) {
  const r = formatNumber(value, options);
  return (
    <span className={cn("font-mono tabular-nums", className)} title={r.raw || undefined}>
      {r.isSubscript ? (
        <>
          <span aria-hidden="true">{r.display}</span>
          <span className="sr-only">{r.ariaLabel}</span>
        </>
      ) : (
        r.display
      )}
    </span>
  );
}
