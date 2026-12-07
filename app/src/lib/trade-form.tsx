"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

export type Side = "long" | "short";

/** The trade box's inputs, shared so the payoff explainer can show the order being entered. */
type TradeForm = {
  side: Side;
  setSide: (side: Side) => void;
  /** The amount box's text: the USDC collateral behind the trade. */
  amountText: string;
  setAmountText: (text: string) => void;
  leverage: number;
  setLeverage: (leverage: number) => void;
};

const TradeFormContext = createContext<TradeForm | null>(null);

export function TradeFormProvider({ children }: { children: ReactNode }) {
  const [side, setSide] = useState<Side>("long");
  const [amountText, setAmountText] = useState("");
  const [leverage, setLeverage] = useState(1);
  return (
    <TradeFormContext.Provider value={{ side, setSide, amountText, setAmountText, leverage, setLeverage }}>
      {children}
    </TradeFormContext.Provider>
  );
}

export function useTradeForm(): TradeForm {
  const value = useContext(TradeFormContext);
  if (!value) throw new Error("useTradeForm must be used inside <TradeFormProvider>");
  return value;
}
