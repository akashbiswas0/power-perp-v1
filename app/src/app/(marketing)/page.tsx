import { SiteHeader } from "@/components/landing/site-header";
import { DevnetSection, Hero, HowItWorks, MarketSpecs, PayoffSection, SiteFooter } from "@/components/landing/sections";

export default function LandingPage() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:bg-ink focus:px-4 focus:py-2 focus:text-paper"
      >
        Skip to content
      </a>
      <SiteHeader />
      <main id="main">
        <Hero />
        <PayoffSection />
        <HowItWorks />
        <MarketSpecs />
        <DevnetSection />
      </main>
      <SiteFooter />
    </>
  );
}
