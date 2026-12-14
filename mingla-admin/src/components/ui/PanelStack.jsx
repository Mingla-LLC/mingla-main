// Issue #4255 — two side panels docked on the right, shared by Work, the
// Calendar and Hosts and creators.
//
//   * Not modal: there is no scrim and no focus trap, so the page behind
//     stays usable (scroll the board, open another card).
//   * Panel one is the page's own item. Panel two is a linked item (a host
//     from a work card, a card from an event...). Opening another linked item
//     replaces panel two and keeps a Back trail.
//   * Panel one is never unmounted while panel two opens, closes or changes,
//     so whatever is typed in it stays exactly as it was. Text typed in a
//     panel is also kept per item (lib/panelDrafts.js), so it survives the
//     panel closing; reloading the page with unsaved text asks first.
//   * Esc leaves a field first, then closes the top panel.
//   * D10: below 1024px panel two covers panel one and shows a Back button.
//   * #4677: up to three panels. A link in panel two opens panel three; a
//     link in panel three replaces it and keeps a Back trail; a link in panel
//     one (or the page) replaces panel two and closes three. 1600px and up the
//     three dock side by side; 1024-1599px panel three is drawn over panel two
//     with Back; below 1024px each covers the one before it with Back. Every
//     guarantee above holds for every panel.
//
// Each panel's content is an ordinary <Drawer>: inside a panel it draws
// itself as a docked panel (components/ui/Drawer.jsx reads PanelSlotContext)
// instead of a full-screen modal.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { hasPanelDrafts } from "../../lib/panelDrafts";
import { PANEL_NARROW_PX, PANEL_WIDE_PX, sideHref, visiblePanels } from "../../lib/panelStack";

/** The panel a Drawer is drawn in: { slot, register, back }. */
export const PanelSlotContext = createContext(null);

/**
 * How a link opens its item: { openSide, openFrom(slot, side) }. Inside a
 * PanelStack each panel gets its own copy whose openSide knows the panel it
 * is in (#4677), so a link in panel two opens panel three.
 */
export const PanelLinksContext = createContext(null);

export function usePanelLinks() {
  return useContext(PanelLinksContext);
}

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";

/**
 * A link to a linked item. Inside a page with panels it opens the item in
 * panel two (a button, nothing leaves the page); anywhere else it is the
 * plain link it always was.
 */
export function SideLink({ side, href, className = "", children, ...rest }) {
  const links = usePanelLinks();
  if (links?.openSide && side) {
    return (
      <button type="button" data-side-link={`${side.kind}:${side.id}`} className={`text-left ${className}`} onClick={() => links.openSide(side)} {...rest}>
        {children}
      </button>
    );
  }
  return (
    <a href={href || sideHref(side)} className={className} {...rest}>
      {children}
    </a>
  );
}

/**
 * #4270 W7 rework (D-1): a link to another admin page inside a drawer. A page
 * that must not change (the Brand group side panel) passes the drawer an
 * `onOpenSide(kind, id)` opener; with it, the link opens its item in that
 * panel when it has a side kind (`side`) the opener allows, shows its words as
 * plain text otherwise, or nothing at all with `hide`. Without the opener it
 * is the plain link it always was, so every other page behaves as before.
 */
export function PageLink({ href, side = null, onOpenSide = null, hide = false, className = "", textClassName = "", children, ...rest }) {
  if (typeof onOpenSide !== "function") {
    return (
      <a href={href} className={className} {...rest}>
        {children}
      </a>
    );
  }
  const allowed = side && (typeof onOpenSide.allows !== "function" || onOpenSide.allows(side.kind));
  if (allowed) {
    return (
      <button type="button" data-side-link={`${side.kind}:${side.id}`} className={`text-left ${className}`} onClick={() => onOpenSide(side.kind, side.id)}>
        {children}
      </button>
    );
  }
  if (hide) return null;
  return <span data-page-link-text="" className={textClassName}>{children}</span>;
}

/** "Draft kept · not saved yet", with a Discard that asks first. */
export function DraftKeptNote({ kept, onDiscard, className = "" }) {
  const [asking, setAsking] = useState(false);
  if (!kept) return null;
  return (
    <span data-draft-kept="" role="status" className={`inline-flex min-w-0 flex-wrap items-center gap-1.5 text-[12px] font-semibold text-[var(--color-warning-700)] ${className}`}>
      Draft kept · not saved yet
      {onDiscard && (asking ? (
        <>
          <span className="font-normal text-[var(--color-text-secondary)]">Throw it away?</span>
          <button type="button" onClick={() => { setAsking(false); onDiscard(); }} className={`min-h-8 rounded px-1.5 text-[var(--color-error-700)] underline ${FOCUS}`}>Discard</button>
          <button type="button" onClick={() => setAsking(false)} className={`min-h-8 rounded px-1.5 text-[var(--color-text-secondary)] underline ${FOCUS}`}>Keep</button>
        </>
      ) : (
        <button type="button" onClick={() => setAsking(true)} className={`min-h-8 rounded px-1.5 font-normal text-[var(--color-text-secondary)] underline ${FOCUS}`}>Discard draft</button>
      ))}
    </span>
  );
}

// Reloading or leaving the admin with unsaved panel text asks first. One
// listener for the whole app: the text outlives any one page.
if (typeof window !== "undefined" && !window.__minglaPanelDraftGuard) {
  window.__minglaPanelDraftGuard = true;
  window.addEventListener("beforeunload", (event) => {
    if (!hasPanelDrafts()) return;
    event.preventDefault();
    event.returnValue = "";
  });
}

function useMedia(query) {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [query]);
  return matches;
}

/** #4677: "narrow" (< 1024px), "mid" (1024-1599px) or "wide" (1600px and up). */
function useScreenTier() {
  const narrow = useMedia(`(max-width: ${PANEL_NARROW_PX - 0.02}px)`);
  const belowWide = useMedia(`(max-width: ${PANEL_WIDE_PX - 0.02}px)`);
  return narrow ? "narrow" : belowWide ? "mid" : "wide";
}

const FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/**
 * #4255 W3: panel one's width. `card` is the 720px work card (it gives way to
 * its thread on a narrower screen), `full` fills the page (focus mode, the
 * sprint planner), `default` is the 440px panel every other page uses.
 * #4677: `docked` is how many panels show side by side (1, 2 or 3); the
 * others are 400px each, so panel one gives way by 400px per panel beside it.
 */
function panelWidth(size, docked, fallback) {
  if (size === "full") return docked >= 3 ? "w-[calc(100vw-800px)]" : docked === 2 ? "w-[calc(100vw-400px)]" : "w-screen";
  // #4571 design v5: a host or creator record is 560px, so its header fits on one row.
  if (size === "record") return docked >= 3 ? "w-[min(560px,calc(100vw-800px))]" : docked === 2 ? "w-[min(560px,calc(100vw-400px))]" : "w-screen sm:w-[560px] sm:max-w-[100vw]";
  if (size === "card") return docked >= 3 ? "w-[min(720px,calc(100vw-800px))]" : docked === 2 ? "w-[min(720px,calc(100vw-400px))]" : "w-screen sm:w-[720px] sm:max-w-[100vw]";
  return fallback;
}

/** #4677: a default (440px) panel's width with `docked` panels side by side. */
function defaultWidth(docked) {
  return docked >= 3 ? "w-[min(440px,33.33vw)]" : docked === 2 ? "w-[min(440px,50vw)]" : "w-full sm:w-[440px]";
}

/**
 * `stack` comes from hooks/usePanelStack.js; `first`, `second` and `third`
 * are the panels' contents (each normally a <Drawer>), any may be null.
 * `narrow` forces the narrow layout (tests; false forces wide); `tier`
 * ("narrow" | "mid" | "wide") forces a screen tier; otherwise the screen
 * width decides.
 *
 * #4677 widths: 1600px and up, all three dock side by side; 1024-1599px,
 * panels one and two dock and panel three is drawn over panel two (Back to
 * it); below 1024px each panel covers the one before it (Back). A covered
 * panel stays mounted, hidden, so nothing typed in it is lost.
 *
 * #4571 design v5 (`over`): panel two is drawn OVER panel one at every width
 * (panel one stays mounted, hidden, so nothing typed in it is lost), with
 * "Back to <panel one>" closing panel two. Hosts and creators use it for a
 * Work card opened from a record.
 */
export function PanelStack({ stack = null, first = null, second = null, third = null, narrow: forceNarrow, tier: forceTier, firstSize = "default", over = false, firstTitle = "" }) {
  const screenTier = useScreenTier();
  const tier = forceTier || (forceNarrow === true ? "narrow" : forceNarrow === false ? "wide" : screenTier);
  const rootRef = useRef(null);
  const entries = useRef({ 1: null, 2: null, 3: null });
  const [titles, setTitles] = useState({ 1: "", 2: "", 3: "" });
  const hasFirst = !!first;
  const hasSecond = !!second;
  const hasThird = !!third && hasSecond;
  const pageLinks = useContext(PanelLinksContext);

  const registerFor = useCallback(
    (slot) => (entry) => {
      entries.current[slot] = entry;
      const title = entry?.title || "";
      if (stack?.titles) stack.titles.current[slot] = title;
      setTitles((prev) => (prev[slot] === title ? prev : { ...prev, [slot]: title }));
    },
    [stack]
  );
  const registerFirst = useMemo(() => registerFor(1), [registerFor]);
  const registerSecond = useMemo(() => registerFor(2), [registerFor]);
  const registerThird = useMemo(() => registerFor(3), [registerFor]);

  // #4677: each panel's links know which panel they are in.
  const linksFor = useCallback((slot) => {
    if (!pageLinks) return null;
    return {
      ...pageLinks,
      openSide: (side) => (typeof pageLinks.openFrom === "function" ? pageLinks.openFrom(slot, side) : pageLinks.openSide?.(side)),
    };
  }, [pageLinks]);
  const firstLinks = useMemo(() => linksFor(1), [linksFor]);
  const secondLinks = useMemo(() => linksFor(2), [linksFor]);
  const thirdLinks = useMemo(() => linksFor(3), [linksFor]);

  // Esc: a field lets go first (it saves on blur); then the top panel closes.
  // A dialog opened over a panel has its own Esc, so the panels wait.
  useEffect(() => {
    if (!hasFirst && !hasSecond) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      // An open menu (Popover) takes the Esc first; the panel stays open.
      if (document.querySelector('[data-popover-button][aria-expanded="true"]')) return;
      const root = rootRef.current;
      const active = document.activeElement;
      if (active && (FIELD_TAGS.has(active.tagName) || active.isContentEditable)) {
        if (!root || !root.contains(active)) return;
        active.blur();
        active.closest("[data-panel-focus]")?.focus?.();
        return;
      }
      const top = hasThird ? entries.current[3] : hasSecond ? entries.current[2] : entries.current[1];
      if (top?.onClose) {
        e.preventDefault();
        top.onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [hasFirst, hasSecond, hasThird]);

  const show = visiblePanels({ 1: hasFirst, 2: hasSecond, 3: hasThird }, tier, over);
  const hidden1 = hasFirst && !show[1];
  const hidden2 = hasSecond && !show[2];
  const trailTop = stack?.trail?.length ? stack.trail[stack.trail.length - 1] : null;
  const secondBack = trailTop
    ? { label: `Back to ${trailTop.title || "the last item"}`, onClick: stack.back }
    : hidden1 && stack?.closeSide
      ? { label: `Back to ${titles[1] || firstTitle || "the first panel"}`, onClick: stack.closeSide }
      : null;
  const thirdTrailTop = stack?.thirdTrail?.length ? stack.thirdTrail[stack.thirdTrail.length - 1] : null;
  const thirdBack = thirdTrailTop && stack?.backThird
    ? { label: `Back to ${thirdTrailTop.title || "the last item"}`, onClick: stack.backThird }
    : hidden2 && stack?.closeThird
      ? { label: `Back to ${titles[2] || "the last panel"}`, onClick: stack.closeThird }
      : null;
  const firstSlot = useMemo(() => ({ slot: 1, register: registerFirst, back: null }), [registerFirst]);
  const secondSlot = useMemo(() => ({ slot: 2, register: registerSecond, back: secondBack }), [registerSecond, secondBack?.label, secondBack?.onClick]); // eslint-disable-line react-hooks/exhaustive-deps
  const thirdSlot = useMemo(() => ({ slot: 3, register: registerThird, back: thirdBack }), [registerThird, thirdBack?.label, thirdBack?.onClick]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!hasFirst && !hasSecond) return null;
  const present = [hasFirst, hasSecond, hasThird].filter(Boolean).length;
  const docked = [show[1], show[2], show[3]].filter(Boolean).length;
  const width = defaultWidth(docked);
  // #4255 W3: a work card is 720px wide (its thread beside it at 400px), and
  // focus mode or the sprint planner fills the page.
  const firstWidth = panelWidth(firstSize, show[1] ? docked : 1, width);
  const otherWidth = firstSize === "default" ? width
    : docked >= 2 ? (docked >= 3 ? "w-[400px] max-w-[30vw]" : "w-[400px] max-w-[45vw]")
      : over && hasFirst ? "w-screen sm:w-[560px] sm:max-w-[100vw]" : "w-screen sm:w-[440px]";
  return (
    <div
      ref={rootRef}
      data-panel-stack={present === 1 ? "one" : docked === present ? "side-by-side" : "covered"}
      data-panel-count={present}
      data-panel-tier={tier}
      className="pointer-events-none fixed inset-y-0 right-0 flex max-w-full justify-end"
      style={{ zIndex: "var(--z-overlay)" }}
    >
      {hasFirst && (
        <div data-panel-slot="1" aria-hidden={hidden1 ? "true" : undefined} className={`pointer-events-auto h-full min-w-0 ${firstWidth} ${hidden1 ? "hidden" : ""}`} data-panel-size={firstSize === "default" ? undefined : firstSize}>
          <PanelLinksContext.Provider value={firstLinks}>
            <PanelSlotContext.Provider value={firstSlot}>{first}</PanelSlotContext.Provider>
          </PanelLinksContext.Provider>
        </div>
      )}
      {hasSecond && (
        <div data-panel-slot="2" aria-hidden={hidden2 ? "true" : undefined} className={`pointer-events-auto h-full min-w-0 ${otherWidth} ${hidden2 ? "hidden" : ""}`}>
          <PanelLinksContext.Provider value={secondLinks}>
            <PanelSlotContext.Provider value={secondSlot}>{second}</PanelSlotContext.Provider>
          </PanelLinksContext.Provider>
        </div>
      )}
      {hasThird && (
        <div data-panel-slot="3" className={`pointer-events-auto h-full min-w-0 ${otherWidth}`}>
          <PanelLinksContext.Provider value={thirdLinks}>
            <PanelSlotContext.Provider value={thirdSlot}>{third}</PanelSlotContext.Provider>
          </PanelLinksContext.Provider>
        </div>
      )}
    </div>
  );
}
