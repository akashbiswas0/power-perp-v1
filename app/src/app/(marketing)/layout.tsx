import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import "../globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "SOL² Perp · Trade SOL, squared",
  description:
    "A perpetual future on SOL², the square of the SOL/USD price: SOL +10% is SOL² +21%. Live on Solana devnet.",
};

// The landing page's own root layout: dark, with its own warmer palette (see .landing in globals.css).
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`landing ${sans.variable} ${mono.variable}`}>
      <body className="bg-night font-sans text-chalk antialiased">{children}</body>
    </html>
  );
}
