"use client";

import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { display, Eyebrow, focusRing, PrimaryLink } from "@/components/landing/brand";
import { useScrollSpy } from "@/components/landing/use-scroll-spy";
import { squaredReturn } from "@/lib/funding";
import { cn } from "@/lib/utils";

const CHAPTERS = [
  { id: "payoff", title: "The payoff", note: "Gains compound, losses taper" },
  { id: "carry", title: "The carry", note: "What longs pay for the curve" },
  { id: "engine", title: "The engine", note: "One price, squared on-chain" },
  { id: "market", title: "The market", note: "SOL²-PERP, spec by spec" },
] as const;

const pct = (v: number, decimals = 0) => {
  const rounded = Number((v * 100).toFixed(decimals));
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded).toFixed(decimals)}%`;
};

/** The big two-tone statement, then the four chapters beside a sticky index. */
export function Story() {
  const { activeId, follow } = useScrollSpy(CHAPTERS.map((c) => c.id));
  return (
    <section aria-labelledby="story-title" className="mx-auto max-w-7xl px-4 md:px-8">
      <div className="border-t border-chalk/10 pt-24 md:pt-32">
        <h2 id="story-title" className={cn(display, "max-w-5xl text-4xl md:text-6xl")}>
          <span className="text-chalk/45">A 2× position doubles SOL both ways: the drop costs exactly what the rally pays.</span>{" "}
          <span className="mt-4 block">SOL² bends the line.</span>
        </h2>
      </div>

      <div className="grid gap-16 pt-20 pb-24 md:pt-28 lg:grid-cols-12 lg:gap-10">
        <div className="space-y-28 md:space-y-36 lg:col-span-8">
          <Payoff />
          <Carry />
          <Engine />
          <Market />
        </div>

        <nav aria-label="On this page" className="hidden lg:col-span-3 lg:col-start-10 lg:block">
          <div className="sticky top-28">
            <ol className="space-y-5">
              {CHAPTERS.map((c) => {
                const active = c.id === activeId;
                return (
                  <li key={c.id}>
                    <a
                      href={`#${c.id}`}
                      onClick={() => follow(c.id)}
                      aria-current={active ? "location" : undefined}
                      className={cn("group relative block py-1 pl-5", focusRing)}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "absolute inset-y-1 left-0 w-px transition-all duration-300",
                          active ? "bg-iris-300 shadow-[0_0_10px_2px_rgba(168,179,255,0.55)]" : "bg-chalk/15",
                        )}
                      />
                      <span
                        className={cn(
                          "block text-[15px] font-medium tracking-tight transition-colors duration-300",
                          active ? "text-chalk" : "text-chalk/60 group-hover:text-chalk/80",
                        )}
                      >
                        {c.title}
                      </span>
                      <span className={cn("block text-sm transition-colors duration-300", active ? "text-chalk/70" : "text-chalk/60")}>
                        {c.note}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ol>
            <PrimaryLink href="/trade" className="mt-8 h-10 px-4">
              Launch app <ArrowRight aria-hidden="true" className="size-4" />
            </PrimaryLink>
          </div>
        </nav>
      </div>
    </section>
  );
}

function Chapter({ id, n, title, children }: { id: string; n: string; title: string; children: ReactNode }) {
  // A followed link lands the chapter at 80 px (the page's scroll padding, under the header) + 32 px =
  // 112 px from the top: level with the sticky index (top-28).
  return (
    <article id={id} aria-labelledby={`${id}-title`} className="scroll-mt-8">
      <Eyebrow>
        {n} · {CHAPTERS.find((c) => c.id === id)?.title}
      </Eyebrow>
      <h3 id={`${id}-title`} className={cn(display, "mt-6 text-4xl md:text-5xl")}>
        {title}
      </h3>
      <div className="mt-8 max-w-2xl space-y-5 text-lg/relaxed text-chalk/60">{children}</div>
    </article>
  );
}

/** A lead sentence in full chalk, the rest of the paragraph softer, as in a printed report. */
function Lead({ children, rest }: { children: ReactNode; rest?: ReactNode }) {
  return (
    <p>
      <span className="text-chalk">{children}</span> {rest}
    </p>
  );
}

/** A row of swatches above a figure. */
function Legend({ items, className }: { items: [string, string][]; className?: string }) {
  return (
    <ul className={cn("mb-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-chalk/70", className)} aria-hidden="true">
      {items.map(([swatch, label]) => (
        <li key={label} className="flex items-center gap-2">
          <span className={cn("h-2.5 w-5 shrink-0", swatch)} />
          {label}
        </li>
      ))}
    </ul>
  );
}

const MOVES = [0.5, 0.4, 0.3, 0.2, 0.1, -0.1, -0.2, -0.3, -0.4];
const LO = -0.8;
const HI = 1.25;
const at = (v: number) => ((v - LO) / (HI - LO)) * 100; // % across the bar track

function Payoff() {
  return (
    <Chapter id="payoff" n="01" title="Gains compound. Losses taper.">
      <Lead rest="The r² term is never negative, so a long gains a little more than twice SOL's move on the way up and loses a little less on the way down. The bigger the move, the bigger the edge.">
        SOL² follows (1 + r)² − 1 = 2r + r².
      </Lead>
      <figure className="!mt-12 text-base">
        <Legend
          items={[
            ["bg-iris-300", "SOL²"],
            ["bg-chalk/35", "2× SOL"],
          ]}
        />
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">SOL² and 2× SOL returns, move by move</caption>
          <thead>
            <tr className="text-left text-xs text-chalk/60">
              <th scope="col" className="w-20 pb-3 font-normal">
                SOL move
              </th>
              <th scope="col" className="pb-3 font-normal">
                <span className="sr-only">Returns, drawn</span>
              </th>
              <th scope="col" className="w-20 pb-3 text-right font-normal">
                SOL²
              </th>
              <th scope="col" className="w-20 pb-3 text-right font-normal">
                2× SOL
              </th>
              <th scope="col" className="hidden w-20 pb-3 text-right font-normal sm:table-cell">
                Edge
              </th>
            </tr>
          </thead>
          <tbody className="font-mono tabular-nums">
            {MOVES.map((m) => {
              const sq = squaredReturn(m);
              return (
                <tr key={m} className="border-t border-chalk/[0.07]">
                  <th scope="row" className="py-2 text-left font-normal text-chalk/70">
                    {pct(m)}
                  </th>
                  <td className="py-2 pr-4">
                    <div className="relative h-5" aria-hidden="true">
                      <span className="absolute inset-y-0 w-px bg-chalk/25" style={{ left: `${at(0)}%` }} />
                      <span
                        className="hatch absolute top-0.5 h-2 text-iris-300"
                        style={{ left: `${at(Math.min(0, sq))}%`, width: `${at(Math.abs(sq)) - at(0)}%` }}
                      />
                      <span
                        className="hatch absolute bottom-0.5 h-2 text-chalk/35"
                        style={{ left: `${at(Math.min(0, 2 * m))}%`, width: `${at(Math.abs(2 * m)) - at(0)}%` }}
                      />
                    </div>
                  </td>
                  <td className="py-2 text-right text-chalk">{pct(sq, 1)}</td>
                  <td className="py-2 text-right text-chalk/60">{pct(2 * m, 1)}</td>
                  <td className="hidden py-2 text-right text-iris-300 sm:table-cell">{pct(m * m, 1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <figcaption className="mt-4 text-xs text-chalk/60">SOL² minus 2× SOL is always r², the edge. Before funding and fees.</figcaption>
      </figure>
    </Chapter>
  );
}

const VOL = 0.7; // annual SOL volatility used for the illustration
const HORIZONS = [
  { label: "1 day", days: 1 },
  { label: "1 week", days: 7 },
  { label: "1 month", days: 30 },
];
const BAND = 0.25; // the band track spans SOL −25%…+25%

function Carry() {
  return (
    <Chapter id="carry" n="02" title="Convexity costs a carry.">
      <Lead rest="Every hour, longs pay shorts SOL's variance, measured on-chain from the same Pyth feed: about σ² a year. At 70% volatility that is about 49% a year, or 0.13% a day.">
        Longs pay for the curve through funding.
      </Lead>
      <ul className="!mt-8 space-y-4 text-base text-chalk">
        {[
          ["bg-iris-300", "SOL² beats 2× SOL when SOL moves more than σ√t over the time you hold it."],
          ["bg-mint", "Quiet markets favor shorts: they collect the carry while SOL stays put."],
          ["bg-ember", "On top, a premium pulls the mark to the index: above it, longs pay shorts; below it, shorts pay longs."],
        ].map(([color, text]) => (
          <li key={text} className="flex gap-4">
            <span aria-hidden="true" className={cn("mt-1.5 h-4 w-0.5 shrink-0", color)} />
            {text}
          </li>
        ))}
      </ul>
      <figure className="!mt-12">
        <Legend
          className="hidden sm:flex"
          items={[
            ["border border-dashed border-chalk/50 bg-night", "Inside the band: 2× SOL is ahead"],
            ["hatch text-iris-300/60", "Outside it: SOL² is ahead"],
          ]}
        />
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">Carry and break-even move by holding time, at 70% volatility</caption>
          <thead>
            <tr className="text-left text-xs text-chalk/60">
              <th scope="col" className="w-24 pb-3 font-normal">
                Held for
              </th>
              <th scope="col" className="hidden pb-3 font-normal sm:table-cell">
                SOL move, −25% to +25%
              </th>
              <th scope="col" className="w-24 pb-3 text-right font-normal">
                Carry
              </th>
              <th scope="col" className="w-28 pb-3 text-right font-normal">
                Break-even
              </th>
            </tr>
          </thead>
          <tbody className="font-mono tabular-nums">
            {HORIZONS.map((h) => {
              const t = h.days / 365;
              const breakEven = VOL * Math.sqrt(t);
              const carry = VOL * VOL * t;
              const half = Math.min(1, breakEven / BAND) * 50;
              return (
                <tr key={h.label} className="border-t border-chalk/[0.07]">
                  <th scope="row" className="py-3 text-left font-sans font-normal text-chalk/70">
                    {h.label}
                  </th>
                  <td className="hidden py-3 pr-4 sm:table-cell">
                    <div className="relative h-6" aria-hidden="true">
                      <span className="hatch absolute inset-y-1.5 left-0 right-0 text-iris-300/35" />
                      <span
                        className="absolute inset-y-0 border-x border-dashed border-chalk/50 bg-night"
                        style={{ left: `${50 - half}%`, right: `${50 - half}%` }}
                      />
                      <span className="absolute inset-y-0 left-1/2 w-px bg-chalk/25" />
                    </div>
                  </td>
                  <td className="py-3 text-right text-chalk/70">{pct(carry, 2).replace("+", "")}</td>
                  <td className="py-3 text-right text-chalk">±{pct(breakEven, 1).replace("+", "")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <figcaption className="mt-4 text-xs text-chalk/60">
          Break-even: the SOL move, either way, past which SOL² beats 2× SOL after the carry. At 70% annual volatility;
          the live rate follows SOL&apos;s measured variance.
        </figcaption>
      </figure>
    </Chapter>
  );
}

const RULES = [
  ["read", "Pyth SOL/USD, with its confidence"],
  ["square", "index = price², confidence carried through"],
  ["fill", "against the AMM, in the order's own transaction"],
  ["fund", "every hour: variance carry + mark–index premium"],
  ["settle", "in USDC, up to 5× leverage"],
];

function Engine() {
  return (
    <Chapter id="engine" n="03" title="One price, squared on-chain.">
      <Lead rest="The program reads Pyth's SOL/USD price and squares it. Every order brings its own fresh price update in the same transaction, so it fills against the AMM at once, with one signature.">
        No second oracle, no off-chain index.
      </Lead>
      <figure className="!mt-12 border border-chalk/10 bg-night-2">
        <div className="flex items-center justify-between border-b border-chalk/10 px-4 py-2.5 text-xs text-chalk/60">
          <span>Every order, in one transaction</span>
          <span className="font-mono">SOL²-PERP</span>
        </div>
        <dl className="divide-y divide-chalk/[0.07] font-mono text-sm">
          {RULES.map(([term, detail]) => (
            <div key={term} className="grid grid-cols-[5.5rem_1fr] gap-4 px-4 py-3">
              <dt className="text-chalk/60">{term}</dt>
              <dd className="text-chalk">{detail}</dd>
            </div>
          ))}
        </dl>
      </figure>
    </Chapter>
  );
}

const PROGRAM_ID = "7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX";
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

function Market() {
  return (
    <Chapter id="market" n="04" title="SOL²-PERP, spec by spec.">
      <dl className="!mt-10 border-t border-chalk/10 text-base">
        {SPECS.map((s) => (
          <div
            key={s.term}
            className="grid gap-1 border-b border-chalk/10 py-4 transition-colors duration-150 hover:bg-chalk/[0.03] sm:grid-cols-[9rem_1fr] sm:gap-6 sm:px-2"
          >
            <dt className="text-sm text-chalk/60">{s.term}</dt>
            <dd className="text-chalk">{s.detail}</dd>
          </div>
        ))}
      </dl>
    </Chapter>
  );
}
