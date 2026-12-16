// Issue #4847 S14 — the workspace panels' one store, shared by the shell and
// every page. The address is the truth (lib/workspacePanels.js): `panels=` on
// whatever page is open, so a reload, a pasted link or Back restores the row,
// and switching views or pages keeps it (S14.9: carryPanels, and
// useHashQuery keeps `panels` when a page rewrites its own query).
//
//   panels      the open panels, in order
//   focus       the focused panel's index (-1: none)
//   flash       { key, n }: the panel that should flash (already open)
//   open(p, { from })   open p after panel `from` (or at the end); a new
//                       history entry, so the browser's Back closes it
//   close(i), toggle(i), closeAll(), setFocus(i), step(+1|-1)
//   replace(i, p)       show p in place of panel i (Work › Review's Previous/Next); a new history entry
import { useCallback, useSyncExternalStore } from "react";
import { closePanel, focusAfterClose, openPanel, panelKey, parsePanels, toPanelsFromLegacy, toggleCollapsed, withPanels } from "../lib/workspacePanels";

function hashParts() {
  if (typeof window === "undefined") return { base: "#/", search: "" };
  const hash = window.location.hash || "#/";
  const at = hash.indexOf("?");
  return { base: at >= 0 ? hash.slice(0, at) : hash, search: at >= 0 ? hash.slice(at + 1) : "" };
}

let state = { panels: [], focus: -1, flash: { key: "", n: 0 }, sig: "" };
const listeners = new Set();
function emit(next) {
  state = next;
  for (const l of listeners) l();
}

function readFromHash() {
  const { base, search } = hashParts();
  // Old #4255/#4677 side= / third= links: read once into panels=.
  const converted = toPanelsFromLegacy(search);
  if (converted !== null && typeof window !== "undefined" && base === "#/work-board") {
    window.history.replaceState(null, "", `${base}${converted ? `?${converted}` : ""}`);
    return parsePanels(converted);
  }
  return parsePanels(search);
}

function sync() {
  const panels = readFromHash();
  const sig = panels.map((p) => `${panelKey(p)}${p.collapsed ? "!c" : ""}`).join(",");
  if (sig === state.sig) return;
  const focus = panels.length === 0 ? -1 : state.focus >= 0 && state.focus < panels.length ? state.focus : panels.length - 1;
  emit({ ...state, panels, focus, sig });
}

if (typeof window !== "undefined" && !window.__minglaWorkspacePanels) {
  window.__minglaWorkspacePanels = true;
  window.addEventListener("hashchange", sync);
  window.addEventListener("popstate", sync);
  sync();
}

function write(panels, { push = false, focus = state.focus, flash = state.flash } = {}) {
  const { base, search } = hashParts();
  const next = withPanels(search, panels);
  const hash = `${base}${next ? `?${next}` : ""}`;
  const sig = panels.map((p) => `${panelKey(p)}${p.collapsed ? "!c" : ""}`).join(",");
  emit({ ...state, panels, focus, flash, sig });
  if (window.location.hash === hash) return;
  if (push) window.history.pushState(null, "", hash);
  else window.history.replaceState(null, "", hash);
}

export const workspace = {
  get state() { return state; },
  open(panel, { from = -1 } = {}) {
    const { panels, index, existed } = openPanel(state.panels, panel, from);
    if (index < 0) return -1;
    write(panels, { push: !existed, focus: index, flash: existed ? { key: panelKey(panels[index]), n: state.flash.n + 1 } : state.flash });
    return index;
  },
  replace(index, panel) {
    if (!Number.isInteger(index) || index < 0 || index >= state.panels.length) return workspace.open(panel);
    const { panels: opened } = openPanel([], panel);
    if (!opened[0]) return -1;
    const others = state.panels.filter((p, i) => i !== index && panelKey(p) !== panelKey(opened[0]));
    const at = Math.min(index, others.length);
    const panels = [...others.slice(0, at), opened[0], ...others.slice(at)];
    write(panels, { push: true, focus: at });
    return at;
  },
  close(index) {
    const panels = closePanel(state.panels, index);
    write(panels, { focus: focusAfterClose(panels.length, index) });
  },
  toggle(index) {
    write(toggleCollapsed(state.panels, index), { focus: index });
  },
  closeAll() {
    write([], { focus: -1 });
  },
  setFocus(index) {
    if (index === state.focus || index < -1 || index >= state.panels.length) return;
    emit({ ...state, focus: index });
  },
  step(delta) {
    const n = state.panels.length;
    if (!n) return;
    const next = Math.min(Math.max((state.focus < 0 ? 0 : state.focus) + delta, 0), n - 1);
    emit({ ...state, focus: next });
  },
};

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWorkspacePanels() {
  const snap = useSyncExternalStore(subscribe, () => state, () => state);
  const open = useCallback((panel, opts) => workspace.open(panel, opts), []);
  return { ...snap, open, replace: workspace.replace, close: workspace.close, toggle: workspace.toggle, closeAll: workspace.closeAll, setFocus: workspace.setFocus, step: workspace.step };
}
