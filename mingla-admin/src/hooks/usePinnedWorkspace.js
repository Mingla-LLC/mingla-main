import { useEffect, useRef } from "react";

/**
 * #4847 Part A (S14.1 with the conductor's rule): with a panel open only the
 * board and the panels move sideways. Whatever a wide view marks `ws-pin`
 * (the page title, the view tabs, the filters) stays where it is: the row
 * tells it how far the row has scrolled (--ws-x) and how wide the part of the
 * view still on screen is (--ws-w), so it moves with the scroll, never under a
 * panel, and its filters wrap inside that width.
 */
export function usePinnedWorkspace() {
  const rowRef = useRef(null);
  const viewRef = useRef(null);
  useEffect(() => {
    const row = rowRef.current;
    const view = viewRef.current;
    if (!row || !view) return undefined;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const x = row.scrollLeft;
      const viewW = view.offsetWidth;
      const panelsOnScreen = Math.max(0, x + row.clientWidth - viewW);
      row.style.setProperty("--ws-x", `${x}px`);
      row.style.setProperty("--ws-w", `${Math.max(280, row.clientWidth - panelsOnScreen)}px`);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
    apply();
    row.addEventListener("scroll", schedule, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    ro?.observe(row); ro?.observe(view);
    const mo = new MutationObserver(schedule);
    mo.observe(row, { childList: true });
    return () => { row.removeEventListener("scroll", schedule); ro?.disconnect(); mo.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, []);
  return { rowRef, viewRef };
}
