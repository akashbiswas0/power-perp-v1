import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { focusRing, PrimaryLink, REPO_URL, Wordmark } from "@/components/landing/brand";
import { cn } from "@/lib/utils";

// Absolute paths, so the links also work from /docs.
const NAV = [
  { label: "Payoff", href: "/#payoff" },
  { label: "Carry", href: "/#carry" },
  { label: "How it works", href: "/#engine" },
  { label: "Market", href: "/#market" },
  { label: "Docs", href: "/docs" },
  { label: "Source", href: REPO_URL, external: true },
];

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-chalk/10 bg-night/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-6 px-4 md:px-8">
        <div className="flex items-center gap-8">
          <Link href="/" aria-label="Quadro home" className={cn("inline-flex h-10 items-center text-chalk", focusRing)}>
            <Wordmark />
          </Link>
          {/* In-page section links; on phones the page is one scroll, so only the app link stays. */}
          <nav aria-label="Sections" className="hidden items-center gap-6 border-l border-chalk/10 pl-8 md:flex">
            {NAV.map((item) => (
              <a
                key={item.label}
                href={item.href}
                {...(item.external ? { target: "_blank", rel: "noreferrer" } : {})}
                className={cn(
                  "inline-flex h-10 items-center text-sm text-chalk/70 transition-colors duration-150 hover:text-chalk",
                  focusRing,
                )}
              >
                {item.label}
                {item.external && <ArrowUpRight aria-hidden="true" className="ml-0.5 size-3.5" />}
              </a>
            ))}
          </nav>
        </div>
        <PrimaryLink href="/trade" className="h-9 px-4">
          Launch app
        </PrimaryLink>
      </div>
    </header>
  );
}
