import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { focusRing, PrimaryLink, REPO_URL, Wordmark } from "@/components/landing/brand";
import { cn } from "@/lib/utils";

const NAV = [
  { label: "Payoff", href: "#payoff" },
  { label: "How it works", href: "#how-it-works" },
  { label: "Market", href: "#market" },
  { label: "Docs", href: REPO_URL, external: true },
];

export function SiteHeader() {
  return (
    <header className="border-b border-rule">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-6 px-4 md:px-8">
        <Link href="/" aria-label="SOL² Perp home" className={cn("inline-flex h-10 items-center text-ink", focusRing)}>
          <Wordmark />
        </Link>
        {/* In-page section links; on phones the page is one scroll, so only the app link stays. */}
        <nav aria-label="Sections" className="hidden items-center gap-7 md:flex">
          {NAV.map((item) => (
            <a
              key={item.label}
              href={item.href}
              {...(item.external ? { target: "_blank", rel: "noreferrer" } : {})}
              className={cn(
                "inline-flex h-10 items-center text-sm text-ink-soft transition-colors duration-100 hover:text-ink",
                focusRing,
              )}
            >
              <span aria-hidden="true" className="mr-1 text-rule">
                /
              </span>
              {item.label}
              {item.external && <ArrowUpRight aria-hidden="true" className="ml-0.5 size-3.5" />}
            </a>
          ))}
        </nav>
        <PrimaryLink href="/trade">Launch app</PrimaryLink>
      </div>
    </header>
  );
}
