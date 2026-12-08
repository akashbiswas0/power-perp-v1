import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Terminal } from "lucide-react";
import { display, focusRing, PrimaryLink, REPO_URL, Wordmark } from "@/components/landing/brand";
import { cn } from "@/lib/utils";

const FEATURES = [
  { title: "Faucet", text: "10,000 test USDC, one click away" },
  { title: "One signature", text: "Every order carries its own price update" },
  { title: "One panel", text: "Positions, orders and history together" },
];

/** The app itself, framed: a dotted field between hairline rails, the screen bleeding off the edge. */
export function DevnetSection() {
  return (
    <section aria-labelledby="devnet-title" className="border-y border-chalk/10">
      <div className="relative mx-auto flex max-w-7xl flex-col justify-between overflow-hidden border-chalk/10 md:border-x lg:min-h-[calc(100svh-4rem)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 [background-image:radial-gradient(rgba(244,241,234,0.09)_1px,transparent_1px)] [background-size:18px_18px] [mask-image:linear-gradient(to_bottom,transparent,black_30%,black_70%,transparent)]"
        />
        <div className="relative px-4 pt-24 text-center md:px-8 md:pt-32 lg:pt-20">
          <p className="inline-flex items-center gap-2 text-sm text-chalk/60">
            <Terminal aria-hidden="true" className="size-3.5" />
            On Solana devnet
          </p>
          <h2 id="devnet-title" className={cn(display, "mx-auto mt-5 max-w-3xl text-4xl md:text-6xl")}>
            Live, free, and safe to try.
          </h2>
          <p className="mx-auto mt-6 max-w-xl text-lg/relaxed text-chalk/70">
            Grab test USDC from the faucet and trade with up to 5× leverage.
          </p>
        </div>

        <div className="relative mt-16 grid items-end gap-12 md:mt-20 lg:mt-12 lg:grid-cols-12">
          <div className="px-4 pb-12 md:px-8 lg:col-span-4 lg:pb-16">
            <ul className="space-y-6">
              {FEATURES.map((f, i) => (
                <li key={f.title} className="relative pl-5">
                  <span
                    aria-hidden="true"
                    className={cn("absolute inset-y-0.5 left-0 w-px", i === 0 ? "bg-iris-300" : "bg-chalk/15")}
                  />
                  <p className="font-medium tracking-tight">{f.title}</p>
                  <p className="text-sm text-chalk/60">{f.text}</p>
                </li>
              ))}
            </ul>
            <PrimaryLink href="/trade" className="mt-10">
              Open the app <ArrowRight aria-hidden="true" className="size-4" />
            </PrimaryLink>
          </div>
          <div className="pl-4 md:pl-8 lg:col-span-8 lg:pl-0">
            <div className="border-t border-l border-chalk/15 bg-night-2 p-2 pr-0 pb-0">
              <Image
                src="/landing/quadro-trade.png"
                width={2528}
                height={2000}
                sizes="(min-width: 1024px) 840px, 100vw"
                alt="The Quadro trading screen on devnet: market stats, the SOL² index candles with the AMM mark, the trade box, and an open long in the positions panel."
                className="h-auto w-full"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

const FOOTER_LINKS = [
  {
    heading: "Product",
    links: [
      { label: "Launch app", href: "/trade" },
      { label: "Docs", href: "/docs" },
      { label: "Payoff", href: "/#payoff" },
      { label: "Carry", href: "/#carry" },
      { label: "Market", href: "/#market" },
    ],
  },
  {
    heading: "Developers",
    links: [
      { label: "Source code", href: REPO_URL, external: true },
      { label: "Devnet runbook", href: `${REPO_URL}/blob/main/docs/devnet.md`, external: true },
      { label: "Changelog", href: `${REPO_URL}/blob/main/CHANGES.md`, external: true },
    ],
  },
];

/** The footer. On the landing page it opens with a closing call to action and fills the last screen. */
export function SiteFooter({ cta = true }: { cta?: boolean }) {
  return (
    <footer
      className={cn(
        "mx-auto flex max-w-7xl flex-col justify-between px-4 pb-10 md:px-8",
        cta ? "pt-20 lg:min-h-[calc(100svh-4rem)]" : "pt-16",
      )}
    >
      {cta && (
        <div className="py-12 lg:flex lg:flex-1 lg:flex-col lg:justify-center">
          <p className={cn(display, "text-5xl md:text-7xl")}>Trade SOL, squared.</p>
          <PrimaryLink href="/trade" className="mt-8 self-start">
            Launch app <ArrowRight aria-hidden="true" className="size-4" />
          </PrimaryLink>
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-12 border-t border-chalk/10 pt-12">
        <div className="max-w-xs">
          <Link href="/" aria-label="Quadro home" className={cn("inline-flex h-10 items-center text-chalk", focusRing)}>
            <Wordmark />
          </Link>
          <p className="mt-3 text-sm text-chalk/60">A perpetual future on the square of SOL&apos;s price.</p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-12 sm:gap-20">
          {FOOTER_LINKS.map((col) => (
            <div key={col.heading}>
              <h2 className="text-xs text-chalk/60">{col.heading}</h2>
              <ul className="mt-3 space-y-1">
                {col.links.map((l) => (
                  <li key={l.label}>
                    <a
                      href={l.href}
                      {...("external" in l && l.external ? { target: "_blank", rel: "noreferrer" } : {})}
                      className={cn(
                        "inline-flex h-10 items-center gap-1 text-sm text-chalk/80 transition-colors duration-150 hover:text-chalk",
                        focusRing,
                      )}
                    >
                      {l.label}
                      {"external" in l && l.external && <ArrowUpRight aria-hidden="true" className="size-3.5" />}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <div className="mt-16 flex flex-wrap justify-between gap-4 border-t border-chalk/10 pt-6 text-xs text-chalk/60">
        <p>Devnet test market. Mock USDC, no real funds.</p>
        <p>© 2026 Quadro</p>
      </div>
    </footer>
  );
}
