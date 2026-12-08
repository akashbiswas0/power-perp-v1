"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Num } from "@/components/num";
import { PrimaryLink, SecondaryLink } from "@/components/landing/brand";
import { DotMark } from "@/components/landing/dot-mark";
import { useLandingMarket } from "@/components/landing/use-landing-market";

/** The hero, after paragon.trade/power: a big headline, a typed payoff line, the promise, and the dotted mark. */
export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden">
      {/* a faint dot field behind the whole hero, strongest on the right where the mark sits */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 [background-image:radial-gradient(rgba(244,241,234,0.09)_1.2px,transparent_1.2px)] [background-size:18px_18px] [mask-image:radial-gradient(ellipse_70%_75%_at_75%_50%,black,transparent)]"
      />
      <div className="relative mx-auto grid max-w-7xl items-center gap-12 px-4 pt-16 pb-20 md:px-8 md:pt-24 lg:min-h-[calc(100svh-4rem)] lg:grid-cols-12 lg:gap-8 lg:py-16">
        <div className="lg:col-span-6">
          <h1 id="hero-title" className="text-6xl leading-[0.95] font-normal tracking-[-0.05em] text-balance md:text-7xl xl:text-8xl">
            Trade SOL, squared.
          </h1>
          <div className="mt-8 space-y-1 text-3xl tracking-[-0.03em] md:text-4xl">
            <TypedMove />
            <p>No strikes. No expiry.</p>
          </div>
          <p className="mt-6 max-w-md text-lg/relaxed text-chalk/60">The convexity of options. The simplicity of a perp.</p>
          <div className="mt-9 flex flex-wrap items-center gap-3">
            <PrimaryLink href="/trade" className="h-12 px-6 text-base">
              Launch app <ArrowRight aria-hidden="true" className="size-4" />
            </PrimaryLink>
            <SecondaryLink href="#payoff" className="h-12 px-6 text-base">
              See the payoff
            </SecondaryLink>
          </div>
          <LiveLine />
        </div>
        <div className="mx-auto w-full max-w-sm sm:max-w-md lg:col-span-6 lg:max-w-none">
          <DotMark className="h-auto w-full" />
        </div>
      </div>
    </section>
  );
}

const MOVES: [string, string][] = [
  ["+10%", "+21%"],
  ["+25%", "+56%"],
  ["−10%", "−19%"],
  ["+50%", "+125%"],
];
const phrase = ([sol, squared]: [string, string]) => `SOL ${sol} → SOL² ${squared}`;

/**
 * "SOL +10% → SOL² +21%", typed out and erased, cycling through moves. The server renders the first move in
 * full; with reduced motion it stays. Screen readers get the first move as plain text.
 */
function TypedMove() {
  const [text, setText] = useState(phrase(MOVES[0]));
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let i = 0;
    let shown = phrase(MOVES[0]);
    let timer: ReturnType<typeof setTimeout>;
    const erase = () => {
      shown = shown.slice(0, -1);
      setText(shown);
      timer = shown.length ? setTimeout(erase, 28) : setTimeout(type, 250);
    };
    const type = () => {
      const target = phrase(MOVES[(i + 1) % MOVES.length]);
      shown = target.slice(0, shown.length + 1);
      setText(shown);
      if (shown === target) {
        i = (i + 1) % MOVES.length;
        timer = setTimeout(erase, 2400);
      } else timer = setTimeout(type, 55);
    };
    timer = setTimeout(erase, 2400);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p>
      <span className="sr-only">SOL +10% is SOL² +21%.</span>
      <span aria-hidden="true" className="text-iris-300">
        {text}
        <span className="caret ml-0.5 inline-block h-[0.85em] w-[2px] translate-y-[0.1em] bg-chalk" />
      </span>
    </p>
  );
}

/** "Live on Solana devnet", with the index when it has loaded. */
function LiveLine() {
  const m = useLandingMarket();
  return (
    <p className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-base text-chalk/70">
      <span className="flex items-center gap-2">
        <span aria-hidden="true" className="live-square size-2 bg-mint" />
        Live on Solana devnet
      </span>
      {m.status === "ready" && (
        <span className="font-mono text-sm text-chalk/60">
          SOL² <Num value={m.index} type="token_price" context="detailed" className="text-chalk" />
        </span>
      )}
    </p>
  );
}
