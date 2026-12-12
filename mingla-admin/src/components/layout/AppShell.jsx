import { useState, useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { Sidebar } from "./Sidebar";
import { Header } from "./Header";
import { HEADER_PAGE_ITEMS, NAV_ITEMS } from "../../lib/constants";
import { useAuth } from "../../context/AuthContext";
import { pageTitle } from "../../lib/access";
import { AlertCard } from "../ui/Card";
import { tabCeiling } from "../../lib/requestCeiling";
import { PanelBar, WorkspacePanels } from "../ui/WorkspacePanels";
import { BottomBar } from "./BottomBar";
import { WaCallBar } from "../messages/WaCallBar";
import { HelpTips } from "../ui/HelpTips";

export const CEILING_BANNER_TEXT = "Admin paused refreshing for a minute because this tab sent too many requests. Your work is safe.";

// #4423 (W1.4): the request ceiling tripped (lib/requestCeiling). Shown, not
// dismissible, until the pause ends; it hides itself when the minute is up.
function useCeilingTripped() {
  const tripped = useSyncExternalStore(tabCeiling.subscribe, () => tabCeiling.state().tripped, () => false);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!tripped) return undefined;
    const wait = Math.max(250, tabCeiling.state().resumeInMs + 50);
    const t = setTimeout(() => setTick((n) => n + 1), wait);
    return () => clearTimeout(t);
  }, [tripped]);
  return tripped;
}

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

export function RequestCeilingBanner() {
  const tripped = useCeilingTripped();
  if (!tripped) return null;
  return (
    <div role="alert" aria-live="assertive" className="px-[var(--page-gutter)] pt-3">
      <AlertCard variant="warning" title="Refreshing paused">{CEILING_BANNER_TEXT}</AlertCard>
    </div>
  );
}

// Issue #3802 (admin shell): the one frame every page sits in. The shell, and
// only the shell, sets the space around a page: the gutter on all four sides,
// left-aligned, one maximum width. A page starts with <PageHeader> and adds no
// outer padding, width or centring of its own.
// Invariant: I-3802-ADMIN-SHELL-ONE-FRAME (docs/INVARIANT_REGISTRY.md).
export function AppShell({ activeTab, onTabChange, onOpenSearch, children }) {
  const { access } = useAuth();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleToggleCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, []);

  const handleMobileClose = useCallback(() => {
    setMobileMenuOpen(false);
  }, []);

  const handleMobileOpen = useCallback(() => {
    setMobileMenuOpen(true);
  }, []);

  // #4130 Wave 6: every page lights its own menu entry (Support and
  // Community are real pages now, so no page stands in for another).
  const pinned = usePinnedWorkspace();
  const currentTitle = pageTitle(activeTab, access, [...NAV_ITEMS, ...HEADER_PAGE_ITEMS]);

  // #4847 S0.9 (INVARIANT admin-one-screen): one fixed screen. The window never
  // scrolls; only <main> and the menu scroll inside themselves. Both are
  // positioned (relative) so an sr-only label (position: absolute) stays inside
  // its own scroll box instead of stretching the window. data-admin-shell turns
  // on the html/body lock in globals.css. Test:
  // src/__tests__/issue4847_fixed_screen.implementor.test.js.
  return (
    <div className="flex h-screen overflow-hidden bg-[var(--color-background-secondary)]" data-admin-shell="">
      <Sidebar
        activeTab={activeTab}
        onTabChange={onTabChange}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={handleMobileClose}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Header
          activeTab={activeTab}
          title={currentTitle}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={handleToggleCollapsed}
          onMobileMenuOpen={handleMobileOpen}
          onOpenSearch={onOpenSearch}
        />

        <RequestCeilingBanner />
        {/* #4847 S40.1: an incoming WhatsApp call rings on top of every page (calls on only). */}
        <WaCallBar />
        <HelpTips />
        {/* #4847 S14.1: the view and every open panel sit in ONE row, with one
            sideways scroll (the row). The view keeps its full width
            (min-w-full, and wider when its content is: data-wide-view); each
            panel scrolls inside itself. Below 600px the bottom bar takes the
            menu's place (S32.12), so the page leaves room for it.
            #4847 P9 (S0.9, Seth 11 Dec): a page marked data-fit-view (Work,
            Messages) is one fixed screen: the view takes the width the open
            panels leave, never scrolls, and the page scrolls inside its own
            boxes; the panels stay on screen at the right (globals.css). */}
        <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div data-workspace-row="" className="flex min-h-0 flex-1 overflow-x-auto overflow-y-hidden" ref={pinned.rowRef}>
            <div data-workspace-view="" className="relative h-full min-w-full w-full shrink-0 overflow-y-auto [&:has([data-wide-view])]:w-fit max-[599.98px]:pb-[calc(56px+env(safe-area-inset-bottom))]" ref={pinned.viewRef}>
              <div data-workspace-frame="" className="w-full min-w-0 max-w-[var(--content-max-width)] p-[var(--page-gutter)] [[data-workspace-view]:has([data-wide-view])_&]:max-w-none">
                {children}
              </div>
            </div>
            <WorkspacePanels />
          </div>
          <div className="hidden min-[900px]:block"><PanelBar /></div>
        </main>
      </div>
      <BottomBar activeTab={activeTab} onOpenSearch={onOpenSearch} onOpenMore={handleMobileOpen} />
    </div>
  );
}
