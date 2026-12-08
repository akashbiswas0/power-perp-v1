import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const REPO_URL = "https://github.com/akashbiswas0/power-perp-v1";

/** The mark: a square with a small "superscript" square, i.e. x². */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" className={className} aria-hidden="true">
      <rect x="1" y="9" width="18" height="18" fill="currentColor" />
      <rect x="21" y="2" width="6" height="6" fill="var(--color-iris-300)" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <BrandMark className="size-6" />
      <span className="text-lg font-medium tracking-tight">SOL² Perp</span>
    </span>
  );
}

export const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-iris-300 focus-visible:ring-offset-2 focus-visible:ring-offset-night";

/** The one filled button: chalk on night. */
export function PrimaryLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex h-11 items-center gap-2 bg-chalk px-5 text-sm font-medium text-night transition-colors duration-150 hover:bg-white",
        focusRing,
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** The quiet button: a hairline outline with a small notch in its top-left corner. */
export function SecondaryLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={href}
      className={cn(
        "relative inline-flex h-11 items-center gap-2 border border-chalk/25 px-5 text-sm text-chalk transition-colors duration-150 hover:border-chalk/50 hover:bg-chalk/5",
        "before:absolute before:-top-px before:-left-px before:size-2.5 before:bg-chalk/70 before:[clip-path:polygon(0_0,100%_0,0_100%)]",
        focusRing,
        className,
      )}
    >
      {children}
    </a>
  );
}

/** A small mono eyebrow above a heading, led by an iris square. */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("flex items-center gap-2.5 font-mono text-xs tracking-wide text-chalk/60 uppercase", className)}>
      <span aria-hidden="true" className="size-1.5 bg-iris-300" />
      {children}
    </p>
  );
}

/** The display style shared by every section heading: tight, medium-weight grotesque. */
export const display = "font-medium tracking-[-0.045em] leading-[0.98] text-balance";
