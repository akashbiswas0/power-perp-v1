import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { PayoffChart } from "@/components/payoff-chart";
import { focusRing, PrimaryLink, REPO_URL, SectionLabel, Wordmark } from "@/components/landing/brand";
import { LivePanel } from "@/components/landing/live-panel";
import { MarketCard } from "@/components/landing/market-card";
import { cn } from "@/lib/utils";

const PROGRAM_ID = "7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX";

export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="mx-auto max-w-7xl px-4 md:px-8">
      <div className="pt-16 pb-12 md:pt-24 md:pb-16">
        <p className="text-sm text-ink-soft">
          <span aria-hidden="true">/ </span>Power perpetual on Solana
        </p>
        <h1 id="hero-title" className="mt-6 text-6xl leading-none font-light tracking-tighter text-ink md:text-8xl lg:text-9xl">
          Trade SOL,
          <br />
          squared.
        </h1>
        <p className="mt-8 max-w-xl text-lg text-ink-soft">
          A perpetual future on SOL², the square of SOL&apos;s price. Exposure grows as SOL rallies and shrinks as it
          falls: SOL +10% is SOL² +21%, SOL −10% is SOL² −19%.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <PrimaryLink href="/trade">
            Launch app <ArrowRight aria-hidden="true" className="size-4" />
          </PrimaryLink>
          <span className="inline-flex h-11 items-center gap-2.5 bg-mist px-4 text-sm text-ink-soft">
            <span aria-hidden="true" className="live-square size-2 bg-mint" />
            Live on Solana devnet · mock USDC
          </span>
        </div>
      </div>
      <LivePanel />
    </section>
  );
}

const MOVES = [
  { sol: "+10%", squared: "+21%" },
  { sol: "−10%", squared: "−19%" },
  { sol: "+50%", squared: "+125%" },
];

export function PayoffSection() {
  return (
    <section id="payoff" aria-labelledby="payoff-title" className="scroll-mt-8">
      <div className="mx-auto grid max-w-7xl gap-12 px-4 py-24 md:px-8 md:py-32 lg:grid-cols-12 lg:gap-16">
        <div className="lg:col-span-5">
          <SectionLabel n="001">Payoff</SectionLabel>
          <h2 id="payoff-title" className="mt-6 text-5xl leading-none font-light tracking-tighter text-ink md:text-6xl">
            Gains compound.
            <br />
            <span className="text-ink-soft">Losses taper.</span>
          </h2>
          <p className="mt-6 max-w-md text-ink-soft">
            SOL² follows (1 + r)² − 1 = 2r + r². The r² term is never negative, so a long gains a little more than
            twice SOL&apos;s move on the way up and loses a little less on the way down. Longs pay for that convexity
            through funding: SOL&apos;s variance, measured on-chain, about 49% a year at 70% volatility.
          </p>
          <dl className="mt-10 grid grid-cols-3 border-t border-dashed border-rule">
            {MOVES.map((m) => (
              <div key={m.sol} className="border-r border-dashed border-rule py-5 pr-3 pl-4 first:pl-0 last:border-r-0">
                <dt className="text-xs text-ink-soft">SOL {m.sol}</dt>
                <dd className="mt-2 font-mono text-2xl tracking-tight text-ink tabular-nums">{m.squared}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="self-center lg:col-span-7">
          <PayoffChart showHeader={false} />
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  {
    title: "Squared on-chain",
    text: "The program reads Pyth's SOL/USD price and squares it, confidence included. That is the index every position marks to.",
  },
  {
    title: "Filled at once",
    text: "Each order carries its own fresh Pyth price update in the same transaction, so it fills against the AMM immediately, with one signature.",
  },
  {
    title: "Funding every hour",
    text: "Longs pay the convexity carry, SOL's variance measured on-chain from the same oracle. On top, when the mark trades above the index, longs pay shorts, which pulls the mark back.",
  },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" aria-labelledby="how-title" className="scroll-mt-8 bg-mist">
      <div className="mx-auto max-w-7xl px-4 py-24 md:px-8 md:py-32">
        <SectionLabel n="002">How it works</SectionLabel>
        <h2 id="how-title" className="mt-6 max-w-3xl text-5xl leading-none font-light tracking-tighter text-ink md:text-6xl">
          One index. One price update per order. Funding on the hour.
        </h2>
        <ol className="mt-16 grid border-t border-dashed border-rule md:grid-cols-3">
          {STEPS.map((step, i) => (
            <li
              key={step.title}
              className="border-b border-dashed border-rule py-8 md:border-b-0 md:border-l md:px-8 md:first:border-l-0 md:first:pl-0"
            >
              <span className="flex size-10 items-center justify-center bg-ink font-mono text-sm text-paper" aria-hidden="true">
                0{i + 1}
              </span>
              <h3 className="mt-6 text-xl font-medium tracking-tight text-ink">{step.title}</h3>
              <p className="mt-3 text-ink-soft">{step.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const SPECS: { term: string; detail: ReactNode }[] = [
  { term: "Index", detail: "(SOL / USD)², from Pyth's SOL/USD feed" },
  { term: "Contract", detail: "One unit of the SOL² index, settled in USDC" },
  { term: "Leverage", detail: "Up to 5×: 20% initial margin, 10% maintenance, more for large positions" },
  { term: "Funding", detail: "Hourly: SOL's measured variance (σ²/365 a day) plus the mark–index premium" },
  { term: "Fees", detail: "0.10% taker" },
  { term: "Network", detail: "Solana devnet, with mock USDC from the in-app faucet" },
  {
    term: "Program",
    detail: (
      <span className="font-mono text-sm break-all" title={PROGRAM_ID}>
        {PROGRAM_ID}
      </span>
    ),
  },
];

export function MarketSpecs() {
  return (
    <section id="market" aria-labelledby="market-title" className="scroll-mt-8">
      <div className="mx-auto max-w-7xl px-4 py-24 md:px-8 md:py-32">
        <div className="flex flex-wrap items-end justify-between gap-12">
          <div>
            <SectionLabel n="003">Market</SectionLabel>
            <h2 id="market-title" className="mt-6 text-5xl leading-none font-light tracking-tighter text-ink md:text-6xl">
              SOL²-PERP,
              <br />
              <span className="text-iris-700">spec by spec.</span>
            </h2>
          </div>
          <div className="hidden pr-8 lg:block">
            <MarketCard />
          </div>
        </div>
        <dl className="mt-16 border-t border-dashed border-rule">
          {SPECS.map((s) => (
            <div
              key={s.term}
              className="grid gap-1 border-b border-dashed border-rule py-5 transition-colors duration-100 hover:bg-mist sm:grid-cols-[12rem_1fr] sm:gap-8 sm:px-4"
            >
              <dt className="text-sm text-ink-soft">
                <span aria-hidden="true" className="mr-3 text-rule">
                  |
                </span>
                {s.term}
              </dt>
              <dd className="text-ink">{s.detail}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export function DevnetSection() {
  return (
    <section aria-labelledby="devnet-title" className="bg-ink text-paper">
      <div className="mx-auto grid max-w-7xl items-center gap-16 px-4 py-24 md:px-8 md:py-32 lg:grid-cols-2">
        <div>
          <p className="font-mono text-xs text-paper/70">
            <span aria-hidden="true">/ </span>004
          </p>
          <h2 id="devnet-title" className="mt-6 text-5xl leading-none font-light tracking-tighter md:text-6xl">
            Live on
            <br />
            <span className="text-iris-gradient">Solana devnet.</span>
          </h2>
          <p className="mt-6 max-w-md text-paper/75">
            Get 10,000 test USDC from the faucet, deposit, and go long or short with up to 5× leverage. Nothing here is
            real money.
          </p>
          <Link
            href="/trade"
            className={cn(
              "mt-8 inline-flex h-11 items-center gap-2 bg-paper px-5 text-sm font-medium text-ink transition-colors duration-100 hover:bg-iris-100",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-iris-300 focus-visible:ring-offset-2 focus-visible:ring-offset-ink",
            )}
          >
            Open the app <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </div>
        <div className="corner-cut bg-white/5 p-3 ring-1 ring-white/10">
          <Image
            src="/landing/app-devnet.png"
            width={1280}
            height={1369}
            sizes="(min-width: 1024px) 600px, 100vw"
            alt="The SOL² Perp trading screen on devnet: market stats, the index and mark chart, the trade box, an open position and the account panel."
            className="h-auto w-full"
          />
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
      { label: "Payoff", href: "#payoff" },
      { label: "How it works", href: "#how-it-works" },
      { label: "Market", href: "#market" },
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

export function SiteFooter() {
  return (
    <footer className="grain bg-iris-gradient p-3 md:p-6">
      <div className="corner-cut bg-paper px-6 pt-14 pb-8 md:px-12">
        <div className="flex flex-wrap items-start justify-between gap-12">
          <Link href="/" aria-label="SOL² Perp home" className={cn("inline-flex h-10 items-center text-ink", focusRing)}>
            <Wordmark />
          </Link>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-12 sm:gap-20">
            {FOOTER_LINKS.map((col) => (
              <div key={col.heading}>
                <h2 className="text-xs text-ink-soft">{col.heading}</h2>
                <ul className="mt-3 space-y-1">
                  {col.links.map((l) => (
                    <li key={l.label}>
                      <a
                        href={l.href}
                        {...("external" in l && l.external ? { target: "_blank", rel: "noreferrer" } : {})}
                        className={cn("inline-flex h-10 items-center gap-1 text-sm text-ink hover:text-iris-700", focusRing)}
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
        <div className="mt-12 flex flex-wrap justify-between gap-4 border-t border-dashed border-rule pt-6 text-xs text-ink-soft">
          <p>Devnet test market. Mock USDC, no real funds.</p>
          <p>© 2026 SOL² Perp</p>
        </div>
      </div>
    </footer>
  );
}
