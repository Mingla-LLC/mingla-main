// #4847 M60 (spec 6.4) — the one Previous / Next strip. Drawer draws it (the single render point) when the panel it
// sits in was opened from a published list (lib/listNav.js): from WorkspacePanels (ListNavContext per panel) or from a
// page's own drawer (<ListNavProvider>). J / K and ↑ / ↓ step only while this panel has focus, never in a field, a
// list box, a menu, or with a modifier key.
import { createContext, useContext, useEffect, useRef } from "react";
import { listNav, position, rowKey, step, useListNav, useListNavFor } from "../../lib/listNav";

/** { panelKey, go(row) } for the panel this content sits in. */
export const ListNavContext = createContext(null);

/** A page's own drawer: { listId, current (row key), go(row) }. */
export function ListNavProvider({ listId, current, go, children }) {
  return <ListNavContext.Provider value={{ listId, current, go }}>{children}</ListNavContext.Provider>;
}

// The panel a person last worked in. When an action in it removes the focused button (Link, Not their card), focus
// falls back to the page; J / K still belong to that panel until focus moves somewhere else.
let lastPanel = null;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    const t = e.target;
    if (t && t !== document.body && t.closest) lastPanel = t.closest("[data-workspace-panel], [role='dialog']");
  });
}
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--a-acc)] focus-visible:ring-offset-2";
const IGNORE = "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='listbox'], [role='menu'], [role='combobox'], [data-popover-button][aria-expanded='true']";

/** The strip, or nothing when the panel was not opened from a list. */
export function ListNavStrip() {
  const ctx = useContext(ListNavContext);
  const bound = useListNavFor(ctx?.panelKey || "");
  const own = useListNav(ctx?.listId || "");
  const list = ctx?.listId ? own : bound;
  const current = ctx?.current || (ctx?.panelKey || "");
  if (!ctx || !list || !list.rows.length) return null;
  return <Strip list={list} current={current} go={ctx.go} />;
}

function Strip({ list, current, go }) {
  const ref = useRef(null);
  const { at, total } = position(list.rows, current);
  const prev = at >= 0 ? step(list.rows, current, -1) : null;
  const next = at >= 0 ? step(list.rows, current, 1) : null;
  const atEnd = at >= 0 && !next;
  const move = (row) => { if (!row) return; listNav.viewed(list.id, rowKey(row)); go?.(row); };
  const nextPage = () => list.nextPage?.(current);

  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (!["j", "k", "J", "K", "ArrowDown", "ArrowUp"].includes(e.key)) return;
      const root = ref.current?.closest("[data-workspace-panel], [role='dialog']");
      const active = document.activeElement;
      const fellBack = !active || active === document.body;
      if (!root || !(root === active || root.contains(active) || (fellBack && lastPanel === root && root.isConnected))) return;
      if (active && active !== root && active.closest(IGNORE)) return;
      if (document.querySelector('[aria-modal="true"]') && !root.matches('[aria-modal="true"]')) return;
      const down = e.key === "j" || e.key === "J" || e.key === "ArrowDown";
      const row = down ? next : prev;
      if (!row && !(down && atEnd && list.nextPage)) return;
      e.preventDefault();
      if (row) move(row); else nextPage();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  return (
    <div ref={ref} data-list-nav={list.id} className="flex min-h-11 shrink-0 items-center gap-2 bg-[var(--a-ink)] px-2 text-[13px] text-[var(--a-panel)]">
      <button type="button" data-list-nav-prev="" disabled={!prev} onClick={() => move(prev)} aria-keyshortcuts="K ArrowUp"
        className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-panel)] px-2.5 font-semibold disabled:opacity-40 ${FOCUS}`}>‹ Previous</button>
      <span data-list-nav-position="" className="min-w-0 flex-1 truncate text-center font-semibold tabular-nums">
        {at >= 0 ? `${at + 1} of ${total}` : `${total} in this list`}{list.label ? ` · ${list.label}` : ""}
      </span>
      {atEnd && list.nextPage ? (
        <button type="button" data-list-nav-next-page="" onClick={nextPage} aria-keyshortcuts="J ArrowDown"
          className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-panel)] px-2.5 font-semibold ${FOCUS}`}>Next page ›</button>
      ) : (
        <button type="button" data-list-nav-next="" disabled={!next} onClick={() => move(next)} aria-keyshortcuts="J ArrowDown"
          className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-panel)] px-2.5 font-semibold disabled:opacity-40 ${FOCUS}`}>Next ›</button>
      )}
    </div>
  );
}
