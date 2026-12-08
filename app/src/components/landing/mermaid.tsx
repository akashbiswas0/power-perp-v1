"use client";

import { useEffect, useId, useState } from "react";

/** Mermaid in the docs' palette: night panels, chalk text, iris lines, square corners. */
const THEME = {
  darkMode: true,
  background: "#07080a",
  fontFamily: "var(--font-sans), ui-sans-serif, system-ui, sans-serif",
  fontSize: "14px",
  primaryColor: "#111318",
  primaryBorderColor: "#3a3d45",
  primaryTextColor: "#f4f1ea",
  secondaryColor: "#15171c",
  tertiaryColor: "#0d0e12",
  lineColor: "#7d8bfa",
  textColor: "#f4f1ea",
  clusterBkg: "#0b0c10",
  clusterBorder: "#23252b",
  titleColor: "#c9c7c1",
  edgeLabelBackground: "#07080a",
  // sequence diagrams
  actorBkg: "#111318",
  actorBorder: "#3a3d45",
  actorTextColor: "#f4f1ea",
  actorLineColor: "#3a3d45",
  signalColor: "#a8b3ff",
  signalTextColor: "#f4f1ea",
  labelBoxBkgColor: "#15171c",
  labelBoxBorderColor: "#3a3d45",
  labelTextColor: "#f4f1ea",
  loopTextColor: "#c9c7c1",
  noteBkgColor: "#15171c",
  noteBorderColor: "#3a3d45",
  noteTextColor: "#f4f1ea",
  activationBkgColor: "#1b1e26",
  activationBorderColor: "#5d6cf2",
};

let ready: Promise<typeof import("mermaid").default> | null = null;
function loadMermaid() {
  ready ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      theme: "base",
      look: "classic", // flat boxes, no drop shadows
      themeVariables: THEME,
      securityLevel: "strict",
      flowchart: { curve: "basis", padding: 14, nodeSpacing: 36, rankSpacing: 48 },
      sequence: { mirrorActors: false, actorMargin: 40, messageMargin: 32, boxMargin: 8 },
    });
    return mermaid;
  });
  return ready;
}

/**
 * A Mermaid diagram, drawn in the browser (the library loads only on pages that use it). Until it is
 * drawn, and if drawing fails, the diagram's source is shown instead. `label` names the figure for
 * screen readers; the source also carries accTitle and accDescr.
 */
export function Mermaid({ chart, label }: { chart: string; label: string }) {
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    loadMermaid()
      .then((mermaid) => mermaid.render(id, chart))
      .then(({ svg }) => live && setSvg(svg))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [chart, id]);

  return (
    <div role="img" aria-label={label} className="overflow-x-auto border border-chalk/10 bg-night-2/60 p-4 md:p-6">
      {svg ? (
        <div className="mermaid-figure mx-auto min-w-[36rem] [&_svg]:mx-auto [&_svg]:h-auto" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <pre className={failed ? "text-xs text-chalk/70" : "min-h-64 animate-pulse text-xs text-transparent motion-reduce:animate-none"}>
          {chart}
        </pre>
      )}
    </div>
  );
}
