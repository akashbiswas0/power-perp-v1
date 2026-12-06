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

/**
 * Smooth line through the points (monotone cubic, the same as d3's curveMonotoneX): it never
 * overshoots between two samples, so the curve never shows a price that wasn't there.
 */
export function smoothPath(points: Array<[number, number]>): string {
  const n = points.length;
  if (n < 3) return linePath(points);
  const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const tangent = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const h0 = points[i][0] - points[i - 1][0];
    const h1 = points[i + 1][0] - points[i][0];
    const s0 = h0 ? (points[i][1] - points[i - 1][1]) / h0 : 0;
    const s1 = h1 ? (points[i + 1][1] - points[i][1]) / h1 : 0;
    const p = h0 + h1 ? (s0 * h1 + s1 * h0) / (h0 + h1) : 0;
    tangent[i] = (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
  }
  const end = (a: number, b: number, t: number) => {
    const h = points[b][0] - points[a][0];
    return h ? ((3 * (points[b][1] - points[a][1])) / h - t) / 2 : t;
  };
  tangent[0] = end(0, 1, tangent[1]);
  tangent[n - 1] = end(n - 2, n - 1, tangent[n - 2]);
  const f = (v: number) => v.toFixed(1);
  let d = `M${f(points[0][0])},${f(points[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const dx = (x1 - x0) / 3;
    d += `C${f(x0 + dx)},${f(y0 + dx * tangent[i])} ${f(x1 - dx)},${f(y1 - dx * tangent[i + 1])} ${f(x1)},${f(y1)}`;
  }
  return d;
}

export const clock = (t: number) =>
  new Date(t).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
