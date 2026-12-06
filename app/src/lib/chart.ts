"use client";

import { useEffect, useRef, useState } from "react";

/** Width of an element, tracked with ResizeObserver (charts draw in CSS pixels, not a viewBox). */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function linear(d0: number, d1: number, r0: number, r1: number) {
  const span = d1 - d0 || 1;
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

/** Round ticks covering [min, max] with about `count` steps (1-2-5 steps). */
export function niceTicks(min: number, max: number, count = 4) {
  if (!(max > min)) {
    const pad = Math.abs(min) * 0.001 || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  const step = (n >= 7.5 ? 10 : n >= 3.5 ? 5 : n >= 1.5 ? 2 : 1) * pow;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toPrecision(12)));
  return { ticks, lo, hi, step, decimals: Math.max(0, -Math.floor(Math.log10(step))) };
}

const TIME_STEPS_MIN = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360];

/** Clock-aligned time ticks (local time) for a span, about 4-6 of them. */
export function timeTicks(t0: number, t1: number, maxTicks = 6): number[] {
  const spanMin = (t1 - t0) / 60_000;
  const stepMin = TIME_STEPS_MIN.find((s) => spanMin / s <= maxTicks) ?? 360;
  const stepMs = stepMin * 60_000;
  const offset = new Date(t0).getTimezoneOffset() * 60_000;
  const first = Math.ceil((t0 - offset) / stepMs) * stepMs + offset;
  const ticks: number[] = [];
  for (let t = first; t <= t1; t += stepMs) ticks.push(t);
  return ticks;
}

export function linePath(points: Array<[number, number]>): string {
  return points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
}

export const clock = (t: number) =>
  new Date(t).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
