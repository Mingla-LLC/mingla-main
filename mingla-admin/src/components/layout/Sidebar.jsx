import { useEffect, useState } from "react";
import {
  LayoutDashboard,
  MessageSquare,
  MessageSquareText,
  Home,
  BarChart3,
  Users,
  Building2,
  CalendarDays,
  CalendarClock,
  Wallet,
  CreditCard,
  Receipt,
  Landmark,
  RotateCcw,
  Repeat,
  Percent,
  Map as MapIcon,
  Megaphone,
  Shield,
  HeartPulse,
  Flag,
  Settings,
  LogOut,
  ChevronDown,
  X,
  // #4255 W4: Bell left with the Notifications menu item (Messages is in the top bar).
  FolderLock,
  SquareKanban,
  Briefcase,
  // #4130 + #3872: Gigs and Disputes (Creators and Mingla Locals moved into Work › Pipeline, #4847).
  Clapperboard,
  Scale,
  // #4847 S1.9: Grading and Automations.
  Workflow,
  BrainCircuit,
  KeyRound,
  // #4383: the Communications group.
  RadioTower,
  Send,
  BellRing,
  BookOpen,
  Mail,
  Newspaper,
  Link,
  // #4452 §7.2: Brand groups.
  Hand,
  // #4452 §7.0: Forms and Website pages.
  FileText,
  LayoutTemplate,
  // #4711: Venue claims.
  MapPinCheck,
  // #4928 S6: Checkout recovery.
  ShoppingCart,
  // #4962: Email health.
  ShieldCheck,
  // #4912: City and event report.
  ChartColumn,
  BellPlus, // #4912: New explorer nudge
  ScanSearch, // #5023: Host city report
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useToast } from "../../context/ToastContext";
import { NAV_GROUPS, NAV_NEW_UNTIL } from "../../lib/constants";
import { ROLE_LABELS, canOpenPage, homePageFor, visibleNavGroups } from "../../lib/access";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { fetchAutomations } from "../../services/crmService";
import {
  browserStorage,
  canFoldGroup,
  isGroupOpen,
  readFoldedGroups,
  toggleFoldedGroup,
  writeFoldedGroups,
} from "../../lib/shellNav";
// The canonical wordmark from the brand package (ISSUE-1001): never a copy,
// and never a typed "Mingla" beside it.
import minglaLogo from "../../../../packages/brand-assets/mingla-wordmark.png";
import { useNextUpBadge } from "../../hooks/useNextUp";
import { useMessages } from "../../hooks/useMessages";
import { messagesButtonLabel } from "../../lib/messagesModel";
import { BRAND_GROUP_WAITING_EVENT, brandGroupWaiting } from "../../lib/brandGroupWaiting";
import { useVenueClaimsWaiting } from "../../hooks/useVenueClaimsWaiting";

// The one registry of menu icons. Every `icon` named in NAV_GROUPS
// (lib/constants.js) and in the role Home group (lib/access.js) must be a key
// here, and every key here must be used by exactly one menu item:
// src/__tests__/admin_shell_issue3802.implementor.happy.test.js fails
// otherwise. There is no fallback icon, so a wrong name cannot ship looking
// like the Dashboard.
// #4452 §7.0: when this Admin tab opened (the New tags compare against it).
const NAV_OPENED_AT = Date.now();

const ICON_MAP = {
  Home,
  LayoutDashboard,
  SquareKanban,
  // #4130 + #3872: Gigs, Disputes. #4847: Automations (Grading and Booking are Flows tabs now).
  Clapperboard,
  Scale,
  Workflow,
  CalendarClock,
  BarChart3,
  MessageSquare,
  MessageSquareText,
  Users,
  Building2,
  CalendarDays,
  Wallet,
  CreditCard,
  Receipt,
  Landmark,
  RotateCcw,
  // #4928 S6: Checkout recovery.
  ShoppingCart,
  Repeat,
  Percent,
  Map: MapIcon,
  // #4912: City and event report.
  ChartColumn,
  BellPlus,
  Megaphone,
  Shield,
  Briefcase,
  FolderLock,
  HeartPulse,
  Flag,
  BrainCircuit,
  Settings,
  // Issue #4294: Company tools.
  KeyRound,
  // #4383: the Communications group.
  RadioTower,
  Send,
  BellRing,
  BookOpen,
  Mail,
  Newspaper,
  Link,
  Hand,
  FileText,
  LayoutTemplate,
  ShieldCheck, // #4962: Email health
  ScanSearch, // #5023: Host city report
  MapPinCheck,
};

// Two letters for the footer avatar, from the sign-in email: "seth.ogieva@…"
// reads SO, "seth@…" reads SE.
function initialsFor(email) {
  const name = String(email || "").split("@")[0];
  const parts = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2);
  return letters.toUpperCase();
}

// Issue #3802 (admin shell). Geometry, from the approved frame:
//   - the logo row is as tall as the header (--header-height)
//   - logo, menu icons and the footer avatar share one left edge, 24px in
//     (12px of menu padding + 12px inside each row). The icon rail keeps that
//     same edge: the wordmark's M and every icon start 24px in, so nothing
//     moves sideways when the menu collapses.
//   - rows are 34px tall with 16px icons; the page you are on has a soft fill
//     and a 3px marker on the menu's edge
//   - every colour is a --sidebar-* token, so the menu follows the theme
// `rail` is the collapsed desktop menu: icons only, each named by its tooltip.
export function Sidebar({ activeTab, onTabChange, collapsed, mobileOpen, onMobileClose }) {
  const { session, access, signOut } = useAuth();
  const { addToast } = useToast();
  // Issue #3802 — the menu holds only what this person may open.
  const groups = visibleNavGroups(NAV_GROUPS, access);
  // Where the wordmark takes this person: their own home, or nowhere if they
  // have none (then it is a picture, not a button).
  const homeId = homePageFor(access);
  const [foldedGroups, setFoldedGroups] = useState(() => readFoldedGroups(browserStorage()));
  const [signingOut, setSigningOut] = useState(false);
  // #4847 S1.1: the Work entry counts my Next up items due today or overdue.
  const nextUp = useNextUpBadge();
  // #4847 S23.1: the Automations entry counts the automations failing now.
  const automations = useOpsPoll(() => fetchAutomations(), { key: "automations", intervalMs: 300_000, enabled: canOpenPage(access, "automations") });
  const automationsFailing = (automations.data?.automations || []).filter((a) => a.failing_since).length;
  // #4517: the Messages row shows the same unread count as the top-bar button.
  // useMessages is one shared store (one poll, one realtime channel for every
  // caller), so this adds no second query.
  const messages = useMessages();
  // #4452 §7.2: the Brand groups item shows how many groups wait on Mingla.
  const [groupsWaiting, setGroupsWaiting] = useState(brandGroupWaiting);
  useEffect(() => {
    const onWaiting = (e) => setGroupsWaiting(Number(e.detail) || 0);
    window.addEventListener(BRAND_GROUP_WAITING_EVENT, onWaiting);
    return () => window.removeEventListener(BRAND_GROUP_WAITING_EVENT, onWaiting);
  }, []);
  // #4711: the Venue claims item shows the claims waiting for review.
  const claimsWaiting = useVenueClaimsWaiting();

  // Remember the folded groups in this browser. A browser that refuses is fine:
  // the fold still works until the page is reloaded (lib/shellNav.js).
  useEffect(() => {
    writeFoldedGroups(browserStorage(), foldedGroups);
  }, [foldedGroups]);

  // Escape closes the phone menu.
  useEffect(() => {
    if (!mobileOpen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") onMobileClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen, onMobileClose]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } catch (err) {
      console.error("Sign out failed:", err?.message || err);
      addToast({
        variant: "error",
        title: "Couldn't sign you out",
        description: "Check your connection and try again.",
      });
      setSigningOut(false);
    }
  };

  const toggleGroup = (label) => {
    setFoldedGroups((prev) => toggleFoldedGroup(prev, label));
  };

  const openPage = (id) => {
    onTabChange(id);
    onMobileClose();
  };

  const renderNavItem = (item, rail) => {
    const Icon = ICON_MAP[item.icon];
    const isActive = activeTab === item.id;
    // #4847 S1.1: the Work entry counts my Next up items due today or
    // overdue (work_next_up count, capped at 99 on the server).
    // #4711: Venue claims counts the claims waiting for review.
    const waiting = item.id === "claims" ? claimsWaiting.count || 0 : item.id === "automations" ? automationsFailing : item.id === "work-board" ? nextUp.count || 0 : item.id === "brand-groups" ? groupsWaiting : item.id === "messages" ? messages.count || 0 : 0;
    const spokenLabel = item.id === "messages"
      ? messagesButtonLabel(waiting)
      : item.id === "claims" && waiting > 0 ? `${item.label}, ${waiting} waiting`
      : waiting > 0 ? `${item.label}, ${waiting} ${item.id === "brand-groups" ? "waiting" : item.id === "automations" ? "failing" : "due"}` : item.label;

    return (
      <li key={item.id}>
        <button
          type="button"
          onClick={() => openPage(item.id)}
          aria-current={isActive ? "page" : undefined}
          aria-label={spokenLabel}
          title={rail ? spokenLabel : undefined}
          className={[
            // #4452 §7.1: items are 36 px, radius 10; the active item is an ink pill with an orange icon.
            "relative flex h-9 w-full items-center gap-2.5 rounded-[10px] text-left text-[13.5px] font-medium",
            "transition-colors duration-150 cursor-pointer",
            rail ? "pl-3 pr-0" : "px-3",
            isActive
              ? "bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-text)]"
              : "text-[var(--sidebar-text)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-text-active)]",
          ].join(" ")}
        >
          {Icon ? (
            <Icon
              aria-hidden="true"
              className={["h-4 w-4 shrink-0", isActive ? "text-[var(--sidebar-accent)]" : "opacity-85"].join(" ")}
            />
          ) : (
            <span aria-hidden="true" className="h-4 w-4 shrink-0" />
          )}
          <span className={rail ? "sr-only" : "min-w-0 truncate"}>{item.label}</span>
          {/* #4452 §7.0: a New tag while the page is new (its newUntil date). */}
          {!rail && NAV_NEW_UNTIL[item.id] && NAV_OPENED_AT < Date.parse(NAV_NEW_UNTIL[item.id]) && waiting === 0 && (
            <span data-nav-new="" className="ml-auto rounded-full bg-[var(--sidebar-count-bg)] px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--sidebar-count-text)]">New</span>
          )}
          {waiting > 0 && <span aria-hidden="true" className={`${rail ? "absolute right-0.5" : "ml-auto"} inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--sidebar-count-bg)] px-1.5 text-[10.5px] font-semibold tabular-nums text-[var(--sidebar-count-text)]`}>{waiting > 99 ? "99+" : waiting}</span>}
        </button>
      </li>
    );
  };

  // The wordmark. The rail shows its own M: the same image, clipped.
  const renderLogo = (rail) => (
    <span className={["block h-[26px] shrink-0 overflow-hidden", rail ? "w-[21px]" : ""].join(" ")}>
      <img src={minglaLogo} alt="Mingla" className="block h-[26px] w-auto max-w-none" />
    </span>
  );

  // `idPrefix` keeps the two copies of the menu (phone, desktop) from sharing ids.
  const renderContent = (rail, idPrefix) => (
    <div className="flex h-full flex-col">
      {/* Logo row: same height as the header, so both bottom rules are one line. */}
      <div
        className={[
          "flex h-[var(--header-height)] shrink-0 items-center gap-2.5 border-b border-[var(--sidebar-border)]",
          rail ? "pl-6 pr-0" : "px-6",
        ].join(" ")}
      >
        {homeId ? (
          <button
            type="button"
            onClick={() => openPage(homeId)}
            aria-label="Mingla Admin home"
            title="Home"
            className="block shrink-0 rounded-md cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--sidebar-accent)]"
          >
            {renderLogo(rail)}
          </button>
        ) : (
          renderLogo(rail)
        )}
        {!rail && (
          <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--sidebar-text-dim)]">
            Admin
          </span>
        )}
      </div>

      <nav className="relative flex-1 overflow-y-auto px-3 pb-4 pt-2.5" aria-label="Main">
        <ul className="flex flex-col gap-0.5">
          {groups.map((group, gi) => {
            const hasLabel = typeof group.label === "string" && group.label !== "";
            // The rail has no group headings to click, so it never hides a page.
            const open = rail || isGroupOpen(group, foldedGroups, activeTab);
            const listId = `${idPrefix}-group-${gi}`;
            // The group you are in cannot fold, so its heading is words, not a
            // switch: no button, no arrow, nothing to remember.
            const foldable = canFoldGroup(group, activeTab);

            return (
              <li key={group.label || `group-${gi}`}>
                {hasLabel && !rail && !foldable && (
                  <div className="px-3 pb-1.5 pt-3.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--sidebar-text-dim)]">
                    {group.label}
                  </div>
                )}
                {hasLabel && !rail && foldable && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.label)}
                    aria-expanded={open}
                    aria-controls={listId}
                    className={[
                      "flex w-full items-center justify-between rounded-md px-3 pb-1.5 pt-3.5",
                      "font-mono text-[10px] font-medium uppercase tracking-[0.14em]",
                      "text-[var(--sidebar-text-dim)] hover:text-[var(--sidebar-text-active)]",
                      "transition-colors duration-150 cursor-pointer",
                    ].join(" ")}
                  >
                    <span>{group.label}</span>
                    <ChevronDown
                      aria-hidden="true"
                      className={["h-3 w-3 transition-transform duration-150", open ? "" : "-rotate-90"].join(" ")}
                    />
                  </button>
                )}
                {hasLabel && rail && (
                  <div aria-hidden="true" className="mx-2 my-2 border-t border-[var(--sidebar-border)]" />
                )}
                {open && (
                  <ul id={listId} aria-label={hasLabel ? group.label : undefined} className="flex flex-col gap-0.5">
                    {group.items.map((item) => renderNavItem(item, rail))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Footer: one row. Who you are, your role, and Sign out. */}
      <div
        className={[
          "flex h-[60px] shrink-0 items-center gap-2.5 border-t border-[var(--sidebar-border)]",
          rail ? "pl-4 pr-0" : "px-6",
        ].join(" ")}
      >
        {!rail && session?.user && (
          <>
            <span
              aria-hidden="true"
              className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--sidebar-active-bg)] text-[11.5px] font-semibold text-[var(--sidebar-text-active)]"
            >
              {initialsFor(session.user.email)}
            </span>
            <span className="min-w-0 leading-tight">
              <span
                className="block truncate text-[12.5px] font-semibold text-[var(--sidebar-text-active)]"
                title={session.user.email}
              >
                {session.user.email}
              </span>
              {access && (
                <span className="block truncate text-[11.5px] text-[var(--sidebar-text-dim)]">
                  {ROLE_LABELS[access.role]}
                </span>
              )}
            </span>
          </>
        )}
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          aria-label="Sign out"
          title="Sign out"
          className={[
            "grid h-8 w-8 shrink-0 place-items-center rounded-md text-[var(--sidebar-text-dim)]",
            "hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-text-active)]",
            "transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50",
            rail ? "" : "ml-auto -mr-2",
          ].join(" ")}
        >
          <LogOut aria-hidden="true" className="h-[15px] w-[15px]" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-[color-mix(in srgb, var(--a-black) 50%, transparent)] backdrop-blur-sm lg:hidden animate-[overlay-fade-in_200ms_ease-out]"
          style={{ zIndex: "var(--z-overlay)" }}
          onClick={onMobileClose}
        />
      )}

      {/* Phone and tablet: the full menu slides over the page. */}
      <aside
        className={[
          "fixed left-0 top-0 h-full w-[var(--sidebar-width)] max-w-[85vw] bg-[var(--sidebar-bg)]",
          "border-r border-[var(--sidebar-border)]",
          "transform transition-transform duration-300 ease-in-out lg:hidden",
          mobileOpen ? "translate-x-0" : "-translate-x-full",
        ].join(" ")}
        style={{ zIndex: "calc(var(--z-overlay) + 1)" }}
        aria-hidden={mobileOpen ? undefined : true}
        inert={mobileOpen ? undefined : true}
      >
        <button
          type="button"
          onClick={onMobileClose}
          className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-md text-[var(--sidebar-text-dim)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-text-active)] cursor-pointer"
          aria-label="Close menu"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
        {renderContent(false, "nav-phone")}
      </aside>

      {/* Desktop: full menu, or the icon rail. */}
      <aside
        className={[
          "hidden h-screen shrink-0 flex-col bg-[var(--sidebar-bg)] lg:flex",
          // #4847 S1.6: a 1.5px ink edge, so the menu reads as its own section.
          "border-r-[1.5px] border-[var(--a-rule)] transition-[width] duration-200 ease-out",
        ].join(" ")}
        style={{
          width: collapsed ? "var(--sidebar-collapsed-width)" : "var(--sidebar-width)",
        }}
      >
        {renderContent(collapsed, "nav-desktop")}
      </aside>
    </>
  );
}
