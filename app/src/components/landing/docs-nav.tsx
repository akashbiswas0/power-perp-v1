"use client";

import { focusRing } from "@/components/landing/brand";
import { useScrollSpy } from "@/components/landing/use-scroll-spy";
import { cn } from "@/lib/utils";

/** The docs' table of contents: sticky on desktop, highlighting the section being read. */
export function DocsNav({ sections }: { sections: { id: string; title: string }[] }) {
  const { activeId, follow } = useScrollSpy(sections.map((s) => s.id));
  return (
    <nav aria-label="On this page" className="sticky top-28">
      <p className="mb-4 font-mono text-xs tracking-wide text-chalk/60 uppercase">On this page</p>
      <ol className="space-y-0.5 border-l border-chalk/10">
        {sections.map((s, i) => {
          const active = s.id === activeId;
          return (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                onClick={() => follow(s.id)}
                aria-current={active ? "location" : undefined}
                className={cn(
                  "-ml-px flex items-baseline gap-3 border-l py-1.5 pl-4 text-sm transition-colors duration-150",
                  active ? "border-iris-300 text-chalk" : "border-transparent text-chalk/60 hover:text-chalk/90",
                  focusRing,
                )}
              >
                <span className="font-mono text-xs text-chalk/40" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                {s.title}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
