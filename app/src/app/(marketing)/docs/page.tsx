import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { display, Eyebrow, focusRing, PrimaryLink, REPO_URL } from "@/components/landing/brand";
import { DocsNav } from "@/components/landing/docs-nav";
import { Mermaid } from "@/components/landing/mermaid";
import { SiteFooter } from "@/components/landing/sections";
import { SiteHeader } from "@/components/landing/site-header";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Docs · Quadro",
  description: "How Quadro works: the SOL² index, the payoff, funding, orders, margin and the trading screen.",
};

const SECTIONS = [
  { id: "overview", title: "Overview" },
  { id: "getting-started", title: "Getting started" },
  { id: "index", title: "The SOL² index" },
  { id: "payoff", title: "Payoff" },
  { id: "funding", title: "Funding" },
  { id: "orders", title: "Orders and fills" },
  { id: "margin", title: "Margin and liquidation" },
  { id: "screen", title: "The trading screen" },
  { id: "architecture", title: "Architecture" },
  { id: "contracts", title: "Network and contracts" },
];

const PROGRAM_ID = "7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX";

const COMPONENTS = `flowchart TB
  accTitle: Quadro's components
  accDescr: The trading app in the browser builds transactions with the protocol SDK and signs them in Phantom. Next.js server routes on Vercel fetch Pyth prices, fill late orders, run the faucet and serve chart data, using Pyth Hermes, Coinbase and Helius. On Solana devnet the Quadro program holds the SOL² market, the USDC market and user accounts, and reads Pyth's SOL/USD feed squared. Keepers on AWS post prices, settle funding and liquidate.

  subgraph browser["Browser"]
    direction LR
    app["Quadro app<br/>/ · /docs · /trade"]
    sdk["Protocol SDK<br/>builds transactions"]
    phantom["Phantom<br/>signs"]
  end

  subgraph vercel["Vercel · Next.js server routes"]
    direction LR
    price["/api/price<br/>a fresh Pyth update"]
    fill["/api/fill<br/>late fills"]
    faucet["/api/faucet<br/>test USDC"]
    rpc["/api/rpc<br/>sends transactions"]
    reads["/api/live · history<br/>candles · account-history"]
  end

  subgraph providers["Data providers"]
    direction LR
    hermes["Pyth Hermes<br/>SOL/USD prices"]
    coinbase["Coinbase<br/>SOL-USD candles"]
    helius["Helius<br/>devnet RPC"]
  end

  subgraph devnet["Solana devnet"]
    direction LR
    program["Quadro program<br/>Drift v2 fork"]
    perp["SOL²-PERP<br/>AMM · funding"]
    spot["USDC market<br/>collateral vault"]
    users["User accounts"]
    oracle["Pyth SOL/USD feed<br/>read squared"]
  end

  subgraph aws["AWS EC2 · keepers"]
    direction LR
    crank["Funding crank<br/>every 45 s"]
    liq["Liquidator<br/>every 15 s"]
  end

  app --> sdk --> phantom
  browser -- API calls --> vercel
  browser -. reads the chain .-> helius
  vercel -- prices --> hermes
  vercel -- candles --> coinbase
  vercel -- transactions --> helius
  helius --> program
  program --- perp & spot & users
  oracle -. read squared .-> program
  crank -- posts prices --> oracle
  crank -- funding --> program
  liq -- liquidations --> program`;

const ORDER = `sequenceDiagram
  accTitle: The life of an order
  accDescr: The app asks the server for a fresh Pyth price, Phantom signs one transaction that posts the price and places the order, and the program fills it against the AMM. If a newer price landed first, the server fills the order a few seconds later.

  actor T as Trader
  participant A as Quadro app
  participant W as Phantom
  participant P as /api/price
  participant H as Pyth Hermes
  participant Q as Quadro program
  participant F as /api/fill

  T->>A: Long $1,000 at 2×
  A->>P: a price for this order
  P->>H: latest SOL/USD
  P-->>A: Pyth update instruction
  A->>W: sign: post price + place order
  W-->>A: signed
  A->>Q: one transaction
  alt its price is the newest on-chain
    Q-->>A: filled against the AMM at once
  else a newer price landed first
    A->>F: fill this order
    loop every 2 s, up to 25 s
      F->>Q: fresh price + fill
    end
    Q-->>F: filled
    F-->>A: what the fill did
  end`;

const pct = (v: number, decimals = 0) => {
  const r = Number((v * 100).toFixed(decimals));
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(decimals)}%`;
};
const squared = (r: number) => (1 + r) ** 2 - 1;

export default function DocsPage() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:bg-chalk focus:px-4 focus:py-2 focus:text-night"
      >
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" className="mx-auto max-w-7xl px-4 md:px-8">
        <header className="border-b border-chalk/10 pt-16 pb-12 md:pt-24 md:pb-16">
          <Eyebrow>Docs</Eyebrow>
          <h1 className={cn(display, "mt-6 text-5xl md:text-6xl")}>How Quadro works</h1>
          <p className="mt-6 max-w-2xl text-lg/relaxed text-chalk/70">
            Everything behind the trading screen: the index, the payoff, funding, how orders fill and how margin works.
          </p>
        </header>

        <div className="grid gap-12 py-12 md:py-16 lg:grid-cols-12 lg:gap-10">
          <aside className="hidden lg:col-span-3 lg:block">
            <DocsNav sections={SECTIONS} />
          </aside>

          <div className="min-w-0 space-y-20 lg:col-span-8 lg:col-start-5">
            <Section id="overview" n={1}>
              <P>
                Quadro is a perpetual future on <strong>SOL²</strong>, the square of SOL&apos;s price in US dollars. It has
                one market, SOL²-PERP, settled in USDC on Solana devnet with test funds.
              </P>
              <P>
                Squaring makes the payoff curve upward: when SOL rises 10%, SOL² rises 21%; when SOL falls 10%, SOL² falls
                19%. You get option-like convexity with no strikes and no expiry. Longs pay for it through funding.
              </P>
            </Section>

            <Section id="getting-started" n={2}>
              <ol className="space-y-4">
                {[
                  <>
                    Install <ExternalLink href="https://phantom.com">Phantom</ExternalLink> and open the{" "}
                    <InlineLink href="/trade">trading app</InlineLink>. Quadro works with Phantom only.
                  </>,
                  <>
                    Get a little devnet SOL for transaction fees, for example from the{" "}
                    <ExternalLink href="https://faucet.solana.com">Solana faucet</ExternalLink>. The app sends every
                    transaction to devnet, whatever network Phantom shows.
                  </>,
                  <>Click <Ui>Get 10,000 test USDC</Ui> in the Account panel. You can ask again after 30 seconds.</>,
                  <>Deposit some of it. Deposited USDC is your collateral.</>,
                  <>
                    Choose <Ui>Long</Ui> or <Ui>Short</Ui>, enter an amount of collateral and pick a leverage. Your position
                    is the amount times the leverage. The estimate shows the entry price, fee, margin and liquidation price
                    before you sign.
                  </>,
                  <>Close it from the Positions tab with <Ui>Market</Ui>.</>,
                ].map((step, i) => (
                  <li key={i} className="flex gap-4 text-base/relaxed text-chalk/80">
                    <span className="flex size-7 shrink-0 items-center justify-center border border-chalk/20 font-mono text-xs text-chalk">
                      {i + 1}
                    </span>
                    <span className="pt-0.5">{step}</span>
                  </li>
                ))}
              </ol>
            </Section>

            <Section id="index" n={3}>
              <P>
                The index is <Code>(SOL / USD)²</Code>. The program reads Pyth&apos;s SOL/USD price and squares it on-chain,
                confidence included, so there is no second oracle and no off-chain index. Every position marks to it.
              </P>
              <P>
                Keepers post a fresh on-chain price about once a minute. The stats bar shows its age as{" "}
                <Ui>Fresh · N slots</Ui> and turns to <Ui>Stale</Ui> after 300 slots, about two minutes. Orders don&apos;t
                depend on it: each one brings its own fresh price.
              </P>
            </Section>

            <Section id="payoff" n={4}>
              <P>
                A SOL move of <Code>r</Code> moves SOL² by <Code>(1 + r)² − 1 = 2r + r²</Code>. Compared with a 2× SOL
                position, SOL² gains a little more on the way up and loses a little less on the way down: the difference is
                always <Code>r²</Code>.
              </P>
              <Table
                caption="SOL² and 2× SOL returns for SOL moves, before funding and fees"
                head={["SOL move", "SOL²", "2× SOL", "Edge (r²)"]}
                rows={[0.5, 0.25, 0.1, -0.1, -0.25, -0.5].map((r) => [pct(r), pct(squared(r), 1), pct(2 * r, 1), pct(r * r, 1)])}
              />
            </Section>

            <Section id="funding" n={5}>
              <P>Funding is paid every hour, between longs and shorts. A positive rate means longs pay shorts. It has two parts:</P>
              <ul className="space-y-3">
                <Bullet title="Convexity carry">
                  SOL&apos;s variance, measured on-chain from the oracle: σ²/365 of the position a day. At 60% volatility that
                  is about 0.1% a day. Longs pay it; shorts receive it in full while long and short open interest balance.
                </Bullet>
                <Bullet title="Premium">
                  When the AMM&apos;s mark trades above the index, longs pay shorts; below it, shorts pay longs. This keeps the
                  mark close to the index.
                </Bullet>
              </ul>
              <P>
                The stats bar shows the last hour&apos;s rate, the time to the next payment and its estimated rate. Over a
                holding time <Code>t</Code>, a SOL² long beats a 2× SOL long only if SOL moves more than{" "}
                <Code>σ√t</Code> either way; inside that range the carry costs more than the extra gain.
              </P>
              <Table
                caption="Carry and break-even move by holding time, at 60% annual volatility"
                head={["Held for", "Carry", "Break-even move"]}
                rows={[
                  ["1 day", 1],
                  ["1 week", 7],
                  ["1 month", 30],
                ].map(([label, days]) => {
                  const t = (days as number) / 365;
                  return [label as string, pct(0.36 * t, 2).replace("+", ""), `±${pct(0.6 * Math.sqrt(t), 1).replace("+", "")}`];
                })}
              />
            </Section>

            <Section id="orders" n={6}>
              <P>
                Orders are market orders against the AMM, filled at its price, the mark. Each order carries its own fresh
                Pyth price update in the same transaction, so it fills at once with one signature. The taker fee is 0.10%.
              </P>
              <P>
                If a newer price lands on-chain first, the server fills the order a few seconds later. Only then does it show
                in <Ui>Open Orders</Ui>, which is why that tab is usually empty. An order that can&apos;t fill expires and
                releases its margin.
              </P>
            </Section>

            <Section id="margin" n={7}>
              <P>
                Margin is cross margin: your collateral backs all your positions, so a losing position can draw on all of it,
                not just the amount you entered.
              </P>
              <dl className="grid gap-px bg-chalk/10 sm:grid-cols-3">
                {[
                  ["Initial margin", "20%", "up to 5× leverage"],
                  ["Maintenance", "10%", "more for large positions"],
                  ["Taker fee", "0.10%", "of the position's size"],
                ].map(([term, value, note]) => (
                  <div key={term} className="bg-night px-5 py-4">
                    <dt className="text-xs text-chalk/60">{term}</dt>
                    <dd className="mt-1 font-mono text-2xl tracking-tight">{value}</dd>
                    <dd className="text-sm text-chalk/60">{note}</dd>
                  </div>
                ))}
              </dl>
              <P>
                When an account&apos;s collateral falls below its maintenance margin, a liquidator keeper closes positions to
                bring it back. The trade box and the Positions tab show the SOL² price at which that would happen, or N/A
                when no price would.
              </P>
            </Section>

            <Section id="screen" n={8}>
              <ul className="space-y-3">
                <Bullet title="Stats bar">
                  The index, mark, funding, carry and open interest. Hover a label, or tab to it, for what it means.
                </Bullet>
                <Bullet title="Chart">
                  Candles are Coinbase&apos;s SOL-USD, squared, because Pyth publishes no candle history. The latest candle
                  moves every 2 seconds with Pyth&apos;s SOL/USD, the oracle&apos;s feed. The blue line is the AMM&apos;s
                  mark, read on-chain.
                </Bullet>
                <Bullet title="Trade box">Side, amount and leverage, with the order&apos;s estimate before you sign.</Bullet>
                <Bullet title="Account panel">
                  Balances, positions, open orders, and trade, funding and order history. History comes from your
                  account&apos;s latest 100 transactions.
                </Bullet>
              </ul>
            </Section>

            <Section id="architecture" n={9}>
              <P>
                Three places run code: the browser, Next.js server routes on Vercel, and two keepers on AWS. All three talk
                to one program on Solana devnet.
              </P>
              <Mermaid chart={COMPONENTS} label="Quadro's components and how they connect" />
              <P>
                An order is one transaction with its own price. When the chain already has a newer price, the server
                finishes the fill.
              </P>
              <Mermaid chart={ORDER} label="The life of an order, from the trade box to the fill" />
            </Section>

            <Section id="contracts" n={10}>
              <dl className="divide-y divide-chalk/10 border-y border-chalk/10">
                {[
                  ["Network", "Solana devnet, with test USDC"],
                  ["Market", "SOL²-PERP, one unit of the SOL² index per contract"],
                  ["Oracle", "Pyth SOL/USD, squared on-chain"],
                  ["Program", <span key="p" className="font-mono text-sm break-all">{PROGRAM_ID}</span>],
                  [
                    "Source",
                    <span key="s">
                      <ExternalLink href={REPO_URL}>On GitHub</ExternalLink>, built on the open-source Drift Protocol v2
                      (Apache-2.0)
                    </span>,
                  ],
                ].map(([term, detail]) => (
                  <div key={term as string} className="grid gap-1 py-3.5 sm:grid-cols-[8rem_1fr] sm:gap-6">
                    <dt className="text-sm text-chalk/60">{term}</dt>
                    <dd className="text-chalk">{detail}</dd>
                  </div>
                ))}
              </dl>
              <div className="pt-4">
                <PrimaryLink href="/trade">Launch app</PrimaryLink>
              </div>
            </Section>
          </div>
        </div>
      </main>
      <SiteFooter cta={false} />
    </>
  );
}

function Section({ id, n, children }: { id: string; n: number; children: ReactNode }) {
  const title = SECTIONS.find((s) => s.id === id)?.title;
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-28">
      <p className="font-mono text-xs text-chalk/60">{String(n).padStart(2, "0")}</p>
      <h2 id={`${id}-title`} className={cn(display, "mt-3 text-3xl md:text-4xl")}>
        {title}
      </h2>
      <div className="mt-6 space-y-5">{children}</div>
    </section>
  );
}

function P({ children }: { children: ReactNode }) {
  return <p className="max-w-2xl text-base/relaxed text-chalk/75 [&_strong]:font-medium [&_strong]:text-chalk">{children}</p>;
}

function Code({ children }: { children: ReactNode }) {
  return <code className="bg-chalk/[0.06] px-1.5 py-0.5 font-mono text-[0.9em] text-chalk">{children}</code>;
}

/** The name of something on screen, such as a button. */
function Ui({ children }: { children: ReactNode }) {
  return <span className="font-medium text-chalk">{children}</span>;
}

function Bullet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="flex max-w-2xl gap-4 text-base/relaxed text-chalk/75">
      <span aria-hidden="true" className="mt-2 h-4 w-px shrink-0 bg-iris-300" />
      <span>
        <span className="font-medium text-chalk">{title}.</span> {children}
      </span>
    </li>
  );
}

function Table({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return (
    <figure className="max-w-2xl">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-left text-xs text-chalk/60">
            {head.map((h, i) => (
              <th key={h} scope="col" className={cn("pb-2.5 font-normal", i > 0 && "text-right")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono tabular-nums">
          {rows.map((row) => (
            <tr key={row[0]} className="border-t border-chalk/[0.08]">
              {row.map((cell, i) =>
                i === 0 ? (
                  <th key={i} scope="row" className="py-2 text-left font-normal text-chalk/70">
                    {cell}
                  </th>
                ) : (
                  <td key={i} className={cn("py-2 text-right", i === 1 ? "text-chalk" : "text-chalk/70")}>
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <figcaption className="mt-3 text-xs text-chalk/60">{caption}.</figcaption>
    </figure>
  );
}

function InlineLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={cn("text-chalk underline decoration-chalk/30 underline-offset-4 hover:decoration-chalk", focusRing)}>
      {children}
    </Link>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn("text-chalk underline decoration-chalk/30 underline-offset-4 hover:decoration-chalk", focusRing)}
    >
      {children}
    </a>
  );
}
