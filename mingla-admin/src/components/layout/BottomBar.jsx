// Issue #4847 S32.12 — the phone bottom bar (under 600px): Work, Messages,
// Search, More. 56px, the same badges as the menu, above the home indicator.
// More opens the full menu (every other page).
import { Menu, MessageSquareText, Search, SquareKanban } from "lucide-react";
import { useNextUpBadge } from "../../hooks/useNextUp";
import { useMessages } from "../../hooks/useMessages";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { carryPanels } from "../../lib/workspacePanels";

const ITEM = "relative flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 text-[11.5px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--a-acc)]";

function Badge({ n }) {
  if (!n) return null;
  return <span aria-hidden="true" className="absolute right-[calc(50%-22px)] top-1 min-w-[18px] rounded-full bg-[var(--a-acc)] px-1 text-center text-[10.5px] font-bold leading-[18px] tabular-nums text-[var(--a-ink)]">{n > 99 ? "99+" : n}</span>;
}

export function BottomBar({ activeTab, onOpenSearch, onOpenMore }) {
  const work = useNextUpBadge();
  const messages = useMessages();
  const ws = useWorkspacePanels();
  const unread = messages.enabled ? messages.count || 0 : 0;
  // A full-screen panel has its own Back; the bar steps aside for it.
  if (ws.panels.length) return null;
  return (
    <nav aria-label="Phone menu" data-bottom-bar=""
      className="fixed inset-x-0 bottom-0 hidden h-[calc(56px+env(safe-area-inset-bottom))] items-start border-t-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] pb-[env(safe-area-inset-bottom)] text-[var(--a-ink)] max-[599.98px]:flex"
      style={{ zIndex: "var(--z-sticky)" }}>
      <button type="button" className={`${ITEM} h-14`} aria-current={activeTab === "work-board" ? "page" : undefined}
        aria-label={work.count ? `Work, ${work.count} due` : "Work"} onClick={() => { window.location.hash = carryPanels("#/work-board", window.location.hash); }}>
        <SquareKanban aria-hidden="true" className={`h-5 w-5 ${activeTab === "work-board" ? "text-[var(--a-acc)]" : ""}`} />Work<Badge n={work.count} />
      </button>
      {messages.enabled && (
        <button type="button" className={`${ITEM} h-14`} aria-label={unread ? `Messages, ${unread} unread` : "Messages"} onClick={() => ws.open({ kind: "inbox", id: "all" })}>
          <MessageSquareText aria-hidden="true" className="h-5 w-5" />Messages<Badge n={unread} />
        </button>
      )}
      <button type="button" className={`${ITEM} h-14`} aria-label="Search" onClick={onOpenSearch}>
        <Search aria-hidden="true" className="h-5 w-5" />Search
      </button>
      <button type="button" className={`${ITEM} h-14`} aria-label="More pages" onClick={onOpenMore}>
        <Menu aria-hidden="true" className="h-5 w-5" />More
      </button>
    </nav>
  );
}
