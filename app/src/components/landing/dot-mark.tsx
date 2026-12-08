import type { CSSProperties } from "react";

/**
 * The brand mark (a square with a small superscript square: x²) drawn as a dot matrix on a faint dot field,
 * after the dotted logo on paragon.trade/power. Deterministic (a hash, not Math.random), so the server and
 * the browser draw the same dots. With motion allowed, the dots assemble along the diagonal and then a slow
 * shimmer runs through them (.dot-in in globals.css).
 */
const CELL = 18;
const COLS = 26;
const ROWS = 24;
const BIG = { c0: 2, r0: 8, n: 15 }; // the x
const SMALL = { c0: 19, r0: 1, n: 6 }; // the ²
const IRIS = ["#3b45b4", "#4c5ad8", "#5d6cf2", "#7d8bfa", "#a8b3ff"];

/** A stable pseudo-random number in [0, 1) for a grid cell. */
function hash(c: number, r: number, salt = 0) {
  let h = (c * 374761393 + r * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

type Dot = { c: number; r: number; fill: string; size: number; shade: number };

function squareDots(sq: { c0: number; r0: number; n: number }, small: boolean): Dot[] {
  const dots: Dot[] = [];
  for (let i = 0; i < sq.n; i++) {
    for (let j = 0; j < sq.n; j++) {
      const c = sq.c0 + i;
      const r = sq.r0 + j;
      const edge = i === 0 || j === 0 || i === sq.n - 1 || j === sq.n - 1;
      const n = hash(c, r);
      // light from the top right: lighter toward it, deeper toward the bottom left, with some grain
      const t = Math.min(0.999, Math.max(0, (i + (sq.n - 1 - j)) / (2 * (sq.n - 1)) + (n - 0.5) * 0.35));
      const frayed = edge && n < 0.22; // a few half-lit dots on the outline, like a halftone edge
      dots.push({
        c,
        r,
        fill: small ? (n < 0.25 ? "#d4d9ff" : "var(--color-chalk)") : IRIS[Math.floor(t * IRIS.length)],
        size: frayed ? 3 : small ? 6 : 5.4 + n * 0.8,
        shade: frayed ? 0.5 : small ? 1 : 0.78 + t * 0.22,
      });
    }
  }
  return dots;
}

const MARK = [...squareDots(BIG, false), ...squareDots(SMALL, true)];
const TAKEN = new Set(MARK.map((d) => `${d.c},${d.r}`));
const CENTER = { c: 12, r: 13 };

const FIELD = Array.from({ length: COLS * ROWS }, (_, k) => ({ c: k % COLS, r: Math.floor(k / COLS) }))
  .filter((d) => !TAKEN.has(`${d.c},${d.r}`))
  .map((d) => {
    const dist = Math.hypot(d.c - CENTER.c, d.r - CENTER.r) / 18;
    return { ...d, shade: Math.max(0, 0.2 - dist * 0.18) };
  })
  .filter((d) => d.shade > 0.015);

export function DotMark({ className }: { className?: string }) {
  return (
    <svg viewBox={`0 0 ${COLS * CELL} ${ROWS * CELL}`} className={className} aria-hidden="true">
      {FIELD.map((d) => (
        <circle
          key={`f${d.c},${d.r}`}
          cx={d.c * CELL + CELL / 2}
          cy={d.r * CELL + CELL / 2}
          r={1.3}
          fill="var(--color-chalk)"
          fillOpacity={d.shade}
        />
      ))}
      {MARK.map((d) => (
        <circle
          key={`m${d.c},${d.r}`}
          cx={d.c * CELL + CELL / 2}
          cy={d.r * CELL + CELL / 2}
          r={d.size}
          fill={d.fill}
          fillOpacity={d.shade}
          className="dot-in"
          style={{ "--d": `${(d.c + (ROWS - d.r)) * 28}ms` } as CSSProperties}
        />
      ))}
    </svg>
  );
}
