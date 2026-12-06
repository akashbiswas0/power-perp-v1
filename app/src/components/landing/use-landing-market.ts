"use client";

import { useSyncExternalStore } from "react";
import type { HistoryPoint } from "@/lib/types";

/** Live SOL² market data for the landing page, from the app's own price history (GET /api/history). */
export type LandingMarket =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      /** SOL² index, USD */
      index: number;
      /** SOL/USD (the index is its square) */
      sol: number;
      /** AMM mark, USD (null until the app has sampled the on-chain market) */
      mark: number | null;
      /** index samples, oldest first (downsampled) */
      points: HistoryPoint[];
      /** index change over the sampled window, as a fraction */
      change: number | null;
      /** length of that window, hours */
      windowHours: number;
    };

const POINTS = 96;
const REFRESH_MS = 30_000;
const LOADING: LandingMarket = { status: "loading" };

let state: LandingMarket = LOADING;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function set(next: LandingMarket) {
  state = next;
  for (const l of listeners) l();
}

async function load() {
  try {
    const res = await fetch(`/api/history?points=${POINTS}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`history ${res.status}`);
    const body = (await res.json()) as { points?: HistoryPoint[] };
    const points = (body.points ?? []).filter((p) => p.index > 0);
    const last = points.at(-1);
    if (!last) {
      // the server just started sampling: no price yet
      if (state.status !== "ready") set({ status: "error" });
      return;
    }
    const first = points[0];
    const windowHours = (last.t - first.t) / 3_600_000;
    set({
      status: "ready",
      index: last.index,
      sol: Math.sqrt(last.index),
      mark: last.mark,
      points,
      change: windowHours >= 0.5 ? last.index / first.index - 1 : null,
      windowHours,
    });
  } catch {
    // keep showing the last good data if we have it
    if (state.status !== "ready") set({ status: "error" });
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void load();
    timer = setInterval(load, REFRESH_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function retryLandingMarket() {
  set(LOADING);
  void load();
}

export function useLandingMarket(): LandingMarket {
  return useSyncExternalStore(subscribe, () => state, () => LOADING);
}
