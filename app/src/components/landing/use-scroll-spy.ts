"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Which of a page's sections is being read, for a sticky "on this page" index.
 * Adapted from the Scroll Spy component on 21st.dev (@ddoemonn/scroll-spy): the reading line slides
 * from `offset` px below the top toward the bottom as the page scrolls, so a short last section still
 * becomes active; a clicked link stays active until its smooth scroll settles.
 */
export function useScrollSpy(ids: string[], offset = 120) {
  const [activeId, setActiveId] = useState(ids[0] ?? "");
  const frame = useRef(0);
  const lock = useRef<string | null>(null);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const key = ids.join("|");

  const measure = useCallback(() => {
    const list = key.split("|");
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 1;
    const line = offset + ratio * Math.max(0, window.innerHeight - offset - 1);
    let current = "";
    for (const id of list) {
      const node = document.getElementById(id);
      if (!node) continue;
      if (!current) current = id;
      if (node.getBoundingClientRect().top <= line + 1) current = id;
    }
    return current;
  }, [key, offset]);

  const sync = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const next = measure();
      if (!next) return;
      if (lock.current) {
        if (lock.current === next) lock.current = null;
        return;
      }
      setActiveId(next);
    });
  }, [measure]);

  useEffect(() => {
    const abandon = () => {
      lock.current = null;
    };
    window.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync);
    window.addEventListener("wheel", abandon, { passive: true });
    window.addEventListener("touchstart", abandon, { passive: true });
    sync();
    return () => {
      window.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener("wheel", abandon);
      window.removeEventListener("touchstart", abandon);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      if (lockTimer.current) clearTimeout(lockTimer.current);
    };
  }, [sync]);

  /** Mark a section active right away when its link is followed; the browser does the scrolling. */
  const follow = useCallback(
    (id: string) => {
      lock.current = id;
      setActiveId(id);
      if (lockTimer.current) clearTimeout(lockTimer.current);
      lockTimer.current = setTimeout(() => {
        lock.current = null;
        sync();
      }, 900);
    },
    [sync],
  );

  return { activeId, follow };
}
