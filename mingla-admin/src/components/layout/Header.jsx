import { Bot, CircleHelp, Menu, Moon, PanelLeft, Search, Sun } from "lucide-react";
import { useTheme } from "../../context/ThemeContext";
import { Breadcrumbs } from "../ui/Breadcrumbs";
import { useAuth } from "../../context/AuthContext";
import { AREA, canOpenPage } from "../../lib/access";
import { Dropdown, DropdownItem, DropdownLabel } from "../ui/Dropdown";
import { NAV_GROUPS } from "../../lib/constants";
import { breadcrumbFor } from "../../lib/shellNav";
// #4255 W4: Messages (notifications, team chats, settings) at the top of every page.
import { MessagesButton } from "../messages/MessagesButton";

const ICON_BUTTON =
  "grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[var(--color-text-secondary)] " +
  "hover:bg-[var(--gray-100)] hover:text-[var(--color-text-primary)] transition-colors duration-150 cursor-pointer";

// The shortcut that opens search, as this person's keyboard names it.
function searchShortcut() {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform || "";
  return /Mac|iPhone|iPad/.test(platform) ? "⌘K" : "Ctrl K";
}

// Issue #3802 (admin shell). The header is as tall as the menu's logo row
// (--header-height) and its content starts on the page gutter, the same edge
// every page starts on. `title` is the page's own title, already resolved for
// this person (a role home reads "My day" or "Company view").
//
// #4130 (Wave 0): My agent and Guide left the menu. Guide opens from the ?
// help button, My agent from the profile menu; both keep their routes.
export function Header({ activeTab, title, collapsed, onToggleCollapsed, onMobileMenuOpen, onOpenSearch }) {
  const { theme, toggleTheme } = useTheme();
  const { access, session } = useAuth();
  const canOpenGuide = canOpenPage(access, "guide");
  const canOpenAgent = canOpenPage(access, "agent");
  // An address change, like every menu click: App picks the page from it.
  const openPage = (id) => {
    window.location.hash = `#/${id}`;
  };
  // The same words the search box itself uses (components/CommandPalette.jsx).
  const searchesEverything = !!access && access.status === "active" && access.areas.includes(AREA.ADMIN_CONSOLE);
  const searchLabel = searchesEverything ? "Search pages, users, places" : "Search pages";

  return (
    <header
      /* #4452 §7.1: frosted panel (82% panel over the page, 12 px blur). */
      data-admin-header=""
      className="sticky top-0 flex shrink-0 items-center gap-3 border-b border-[var(--header-border)] bg-[var(--header-bg)] backdrop-blur-[12px] px-[var(--page-gutter)]"
      style={{ zIndex: "var(--z-sticky)", height: "var(--header-height)" }}
    >
      {/* The first control's icon, not its box, sits on the gutter. */}
      <button
        type="button"
        onClick={onMobileMenuOpen}
        className={`${ICON_BUTTON} -ml-2 lg:hidden max-[599.98px]:hidden`}
        aria-label="Open menu"
      >
        <Menu aria-hidden="true" className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={onToggleCollapsed}
        className={`${ICON_BUTTON} -ml-2 hidden lg:grid`}
        aria-label={collapsed ? "Expand menu" : "Collapse menu"}
        aria-expanded={!collapsed}
        title={collapsed ? "Expand menu" : "Collapse menu"}
      >
        <PanelLeft aria-hidden="true" className="h-4 w-4" />
      </button>

      <Breadcrumbs oneLine items={breadcrumbFor(activeTab, title, NAV_GROUPS)} />

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {/* Opens the search the app already has (also on the keyboard shortcut). */}
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label={searchLabel}
          className={[
            // #4452 §7.1: search is radius 10 on --a-soft.
            "flex h-8 items-center gap-2 rounded-[10px] border border-transparent bg-[var(--a-soft)]",
            "text-[13px] text-[var(--color-text-tertiary)] hover:border-[var(--a-line)] hover:text-[var(--color-text-secondary)]",
            "transition-colors duration-150 cursor-pointer w-8 justify-center px-0 md:w-auto md:min-w-60 md:justify-start md:px-2.5 max-[599.98px]:hidden",
          ].join(" ")}
        >
          <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden whitespace-nowrap md:inline">{searchLabel}</span>
          <kbd className="ml-auto hidden rounded border border-[var(--gray-300)] px-1.5 font-mono text-[10.5px] md:inline">
            {searchShortcut()}
          </kbd>
        </button>

        {/* #4255 W4 (D11): Messages, between Search and Live. */}
        {/* #4847 S32.12: under 600px the bottom bar carries Messages and Search. */}
        <span className="contents max-[599.98px]:hidden"><MessagesButton active={activeTab === "messages"} /></span>

        {/* Live indicator */}
        <div className="flex items-center gap-1.5 rounded-full bg-[var(--color-success-50)] max-[359.98px]:hidden px-3 py-1 text-xs font-medium text-[var(--color-success-700)]">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full rounded-full bg-[var(--color-success-500)] opacity-75 animate-[ping_1s_cubic-bezier(0,0,0.2,1)_infinite]" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--color-success-500)]" />
          </span>
          Live
        </div>

        {canOpenGuide && (
          <button
            type="button"
            onClick={() => openPage("guide")}
            className={ICON_BUTTON}
            aria-label="Help: open the Guide"
            title="Guide"
          >
            <CircleHelp aria-hidden="true" className="h-4 w-4" />
          </button>
        )}

        {canOpenAgent && (
          <Dropdown
            ariaLabel="Profile menu"
            trigger={
              <span className={ICON_BUTTON} title="Profile">
                <Bot aria-hidden="true" className="h-4 w-4" />
              </span>
            }
          >
            {(close) => (
              <>
                {session?.user?.email && <DropdownLabel>{session.user.email}</DropdownLabel>}
                <DropdownItem onClick={() => openPage("agent")} onClose={close}>
                  My agent
                </DropdownItem>
              </>
            )}
          </Dropdown>
        )}

        <button
          type="button"
          onClick={toggleTheme}
          className={`${ICON_BUTTON} -mr-2`}
          aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
        >
          {theme === "light" ? <Moon aria-hidden="true" className="h-4 w-4" /> : <Sun aria-hidden="true" className="h-4 w-4" />}
        </button>
      </div>
    </header>
  );
}
