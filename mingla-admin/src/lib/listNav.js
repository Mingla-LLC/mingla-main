// #4847 M60 (spec 6.4) — one shared Previous / Next for every list that opens a panel.
//
// A list publishes the rows it shows, in its order (publish), and binds the panel it opened to itself (bind). The
// panel's strip (components/ui/ListNavStrip.jsx, drawn by Drawer) reads the list and steps through it in place:
// Previous / Next, J / K, ↑ / ↓. The order only resets when the list's key changes: a refresh keeps a row that left
// the list in its place, marked gone, so Previous still reaches it; new rows are added at the end. After an action
// takes the current row out of the list (markDone), Next goes to the row below it.
//
// Pure store plus two hooks; no Supabase. It replaces Work › Review's reviewQueueNav (#4847, 16 Dec).
import { useEffect, useSyncExternalStore } from "react";

const EMPTY_LIST = Object.freeze({ id: "", key: "", rows: [], label: "", page: 0, pages: 1, open: null, nextPage: null });
let lists = {};
let bindings = {};
let viewedRows = {};
let version = 0;
const listeners = new Set();
function emit() { version += 1; for (const l of listeners) l(); }

/** A row's key: "<kind>:<id>". */
export function rowKey(row) {
  return row ? `${row.kind}:${row.id}` : "";
}

/** Merge a fresh page of rows into the order already shown (same key), or start again (new key). */
export function mergeRows(prev, key, fresh) {
  const incoming = (Array.isArray(fresh) ? fresh : []).filter((r) => r && r.kind && r.id)
    .map((r) => ({ kind: r.kind, id: String(r.id), label: r.label || "", gone: !!r.gone }));
  if (!prev || prev.key !== key) return incoming;
  const byKey = new Map(incoming.map((r) => [rowKey(r), r]));
  const kept = prev.rows.map((r) => {
    const n = byKey.get(rowKey(r));
    return n ? { ...n, gone: n.gone || r.gone } : { ...r, gone: true };
  });
  const seen = new Set(kept.map(rowKey));
  return [...kept, ...incoming.filter((r) => !seen.has(rowKey(r)))];
}

/** The row a step away from `key` (delta -1 or +1), skipping gone rows; null at either end or when `key` is not in the list. */
export function step(rows, key, delta) {
  const at = (rows || []).findIndex((r) => rowKey(r) === key);
  if (at < 0) return null;
  for (let i = at + delta; i >= 0 && i < rows.length; i += delta) if (!rows[i].gone) return rows[i];
  return null;
}

/** After `key` left the list: the row below it, else the first one above it, else null (I-4847-LISTNAV-NEXT-BELOW). */
export function nextAfterGone(rows, key) {
  return step(rows, key, 1) || step(rows, key, -1);
}

/** Where `key` sits: { at (0-based, -1 when absent), total }. */
export function position(rows, key) {
  return { at: (rows || []).findIndex((r) => rowKey(r) === key), total: (rows || []).length };
}

export const listNav = {
  /** A list's rows in its order. `open(row, fromPanelKey)` shows a row in place; `nextPage(fromPanelKey)` loads the next page. */
  publish(id, { key = "", rows = [], label = "", page = 0, pages = 1, open = null, nextPage = null } = {}) {
    if (!id) return;
    const prev = lists[id];
    lists = { ...lists, [id]: { id, key, rows: mergeRows(prev, key, rows), label, page, pages, open, nextPage } };
    emit();
  },
  /** The panel `panelKey` was opened from list `id`. */
  bind(panelKey, id) {
    if (!panelKey || bindings[panelKey] === id) return;
    bindings = { ...bindings, [panelKey]: id };
    emit();
  },
  unbind(panelKey) {
    if (!panelKey || !(panelKey in bindings)) return;
    const { [panelKey]: _gone, ...rest } = bindings;
    bindings = rest;
    emit();
  },
  /** The row last opened from list `id` (its list row shows a 3px accent edge). */
  viewed(id, key) {
    if (!id || viewedRows[id] === key) return;
    viewedRows = { ...viewedRows, [id]: key };
    emit();
  },
  /** An action took `key` out of list `id` (it stays in place, marked gone). */
  markDone(id, key) {
    const list = lists[id];
    if (!list || !list.rows.some((r) => rowKey(r) === key)) return;
    lists = { ...lists, [id]: { ...list, rows: list.rows.map((r) => (rowKey(r) === key ? { ...r, gone: true } : r)) } };
    emit();
  },
  clear(id) {
    if (!(id in lists)) return;
    const { [id]: _gone, ...rest } = lists;
    lists = rest;
    emit();
  },
  list(id) { return lists[id] || EMPTY_LIST; },
  listFor(panelKey) { return bindings[panelKey] ? (lists[bindings[panelKey]] || null) : null; },
  lastViewed(id) { return viewedRows[id] || ""; },
};

const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
const snap = () => version;

/** A list's current state (re-renders on any change). */
export function useListNav(id) {
  useSyncExternalStore(subscribe, snap, snap);
  return listNav.list(id);
}
/** The list a panel was opened from, or null. */
export function useListNavFor(panelKey) {
  useSyncExternalStore(subscribe, snap, snap);
  return panelKey ? listNav.listFor(panelKey) : null;
}
/** The key of the row last opened from list `id`. */
export function useLastViewed(id) {
  useSyncExternalStore(subscribe, snap, snap);
  return listNav.lastViewed(id);
}

/**
 * Publish a page's list (rows of { kind, id, label }) whenever its rows or key change. A page with its own drawer
 * then wraps the drawer in <ListNavProvider listId current go>; a page that opens workspace panels opens rows with
 * openListRow. The dependency is the rows' own keys and labels, so a fresh array of the same rows publishes nothing.
 */
export function usePublishList(id, { key = "", rows = [], label = "" } = {}) {
  const sig = (Array.isArray(rows) ? rows : []).map((r) => `${rowKey(r)}\u0001${r?.label || ""}`).join("\u0002");
  useEffect(() => {
    listNav.publish(id, { key, rows, label });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sig` stands for `rows`
  }, [id, key, label, sig]);
}

/** Test hook: forget everything. */
export function resetListNav() {
  lists = {}; bindings = {}; viewedRows = {};
  emit();
}

/** Open a row from list `id` with `open` (the workspace's ws.open, or a page's own setter), bound to that list. */
export function openListRow(id, row, open) {
  if (!row) return;
  const key = rowKey(row);
  listNav.bind(key, id);
  listNav.viewed(id, key);
  open?.({ kind: row.kind, id: row.id });
}

/** The 3px accent edge and data attribute of the row last opened from a list. */
export function lastViewedProps(lastKey, row) {
  return lastKey && rowKey(row) === lastKey ? { "data-last-viewed": "", style: { boxShadow: "inset 3px 0 0 var(--a-acc)" } } : {};
}
