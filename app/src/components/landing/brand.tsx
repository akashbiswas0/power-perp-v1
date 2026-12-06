import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const REPO_URL = "https://github.com/akashbiswas0/power-perp-v1";

/** The mark: a square with a small "superscript" square, i.e. x². */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" className={className} aria-hidden="true">
      <rect x="1" y="9" width="18" height="18" fill="currentColor" />
      <rect x="21" y="2" width="6" height="6" fill="var(--color-iris-500)" />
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

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-iris-500 focus-visible:ring-offset-2 focus-visible:ring-offset-paper";

export function PrimaryLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex h-11 items-center gap-2 bg-ink px-5 text-sm font-medium text-paper transition-colors duration-100 hover:bg-iris-700",
        focusRing,
        className,
      )}
    >
      {children}
    </Link>
  );
}

export function SectionLabel({ n, children }: { n: string; children: ReactNode }) {
  return (
    <p className="font-mono text-xs text-ink-soft">
      <span aria-hidden="true">/ </span>
      {n}
      <span className="sr-only">: </span>
      <span className="ml-3 font-sans">{children}</span>
    </p>
  );
}

export { focusRing };
