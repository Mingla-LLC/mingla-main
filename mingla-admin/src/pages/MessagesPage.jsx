// Issue #4255 (W4, D11) — Messages, full page (#/messages). It replaces the
// Notifications page: #/notifications redirects here (lib/adminRoutes.js),
// so old links in emails keep working, and a team chat mention's link
// (#/messages?thread=<id>) opens that chat.
//
// #4847 P9 (S13, Seth 11 Dec): the v21 inbox. No page header: Messages fills
// the screen under the top bar, edge to edge, and never scrolls (S13.1). On
// the left the inboxes with their unread counts and Settings behind the gear
// (S13.2, S13.10); beside them the open inbox's list and its open
// conversation, each scrolling inside itself. Under 600px the inboxes are one
// row across the top. The quick panel (WorkspacePanels' InboxPanel) keeps the
// compact tabs (MessagesBody).
import { useId } from "react";
import { Settings } from "lucide-react";
import { AlertsInbox } from "../components/messages/AlertsInbox";
import { MessagesActivity } from "../components/messages/MessagesActivity";
import { TeamChats } from "../components/messages/TeamChats";
import { WhatsAppInbox } from "../components/messages/WhatsAppInbox";
import { EmailInbox } from "../components/messages/EmailInbox";
import { TextsInbox } from "../components/messages/TextsInbox";
import { DesktopAlertsRow } from "../components/messages/DesktopAlertsRow";
import { MessagesSettings } from "../components/messages/MessagesSettings";
import { AlertCard } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { useMessages } from "../hooks/useMessages";
import { useActivity } from "../hooks/useActivity";
import { useTextReplies } from "../hooks/useStaffMoments";
import { useHashQuery } from "../hooks/useHashQuery";
import { MESSAGES_TABS, threadFromSearch } from "../lib/messagesModel";
import { STALE_PAUSED_WORDS } from "../lib/requestCeiling";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--a-acc)] focus-visible:ring-offset-1";
// S13.2: the inboxes, in the design's order; Settings sits apart, behind the gear.
const INBOX_WORDS = { notifications: "Alerts", whatsapp: "WhatsApp", email: "Email", texts: "Texts", chats: "Team", activity: "Mingla activity" };
const INBOXES = ["notifications", "whatsapp", "email", "texts", "chats", "activity"].filter((id) => MESSAGES_TABS.some((t) => t.id === id));

function tabFromSearch(search, thread) {
  let tab = "";
  try { tab = new URLSearchParams(search).get("tab") || ""; } catch { tab = ""; }
  if (thread) return "chats";
  return MESSAGES_TABS.some((t) => t.id === tab) ? tab : "notifications";
}

export function MessagesPage() {
  const base = useId();
  const messages = useMessages();
  const texts = useTextReplies(messages.userId); // #4931
  const activity = useActivity(); // #4398: Mingla activity, Admin-only unread
  const [search, setSearch] = useHashQuery("messages");
  // The address is the one truth for the open inbox and chat.
  const threadId = threadFromSearch(search);
  const tab = tabFromSearch(search, threadId);
  const write = (nextTab, nextThread) => {
    const q = new URLSearchParams();
    if (nextTab !== "notifications") q.set("tab", nextTab);
    if (nextTab === "chats" && nextThread) q.set("thread", nextThread);
    setSearch(q.toString(), { replace: true });
  };
  const counts = {
    notifications: Math.max(0, (messages.count ?? 0) - Number(messages.badge?.chats || 0)),
    activity: Number(activity.data?.unread?.mingla || 0),
    chats: Number(messages.badge?.chats || 0),
    whatsapp: 0,
    email: 0,
    texts: texts.unread,
  };
  const item = (id, words, extra = "") => (
    <button key={id} type="button" role="tab" id={`${base}-tab-${id}`} aria-selected={tab === id ? "true" : "false"} aria-controls={`${base}-panel`}
      data-messages-tab={id} onClick={() => write(id, null)}
      className={`flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-left text-[14px] font-semibold ${tab === id ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-ink)] hover:bg-[var(--a-well)]"} ${extra} ${FOCUS}`}>
      {id === "settings" && <Settings aria-hidden="true" className="h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1">{words}</span>
      {counts[id] > 0 && <span className="min-w-[20px] rounded-full bg-[var(--a-acc)] px-1.5 text-center text-[11px] font-bold tabular-nums text-[var(--a-ink)]">{counts[id]}</span>}
    </button>
  );
  return (
    <div data-fit-view="" data-bleed="" data-messages-fill="" aria-label="Messages" role="region"
      className="flex min-h-0 min-w-0 flex-1 bg-[var(--a-panel)] max-[599.98px]:flex-col">
      <nav role="tablist" aria-label="Inboxes" aria-orientation="vertical" data-messages-rail=""
        className="flex w-[208px] shrink-0 flex-col gap-0.5 border-r-[1.5px] border-[var(--a-rule)] p-2 max-[599.98px]:w-full max-[599.98px]:flex-row max-[599.98px]:overflow-x-auto max-[599.98px]:border-b-[1.5px] max-[599.98px]:border-r-0">
        {INBOXES.filter((id) => id !== "texts" || texts.live).map((id) => item(id, INBOX_WORDS[id]))}
        {item("settings", "Settings", "min-[600px]:mt-auto")}
      </nav>
      <div data-messages-page="" className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* #4423 rework 1 (P2-1): the numbers and alerts are kept on a failed or held-back read; say so. */}
        {messages.stale && (
          <div data-messages-stale="" className="shrink-0 p-2">
            <AlertCard variant="warning" title="Messages may be out of date"
              action={<Button type="button" variant="secondary" className="min-h-11" onClick={() => messages.refetch()}>Try again</Button>}>
              {messages.paused ? STALE_PAUSED_WORDS : null}
            </AlertCard>
          </div>
        )}
        <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${tab}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {tab === "notifications" && <DesktopAlertsRow userId={messages.userId} prompt />}
          {tab === "notifications" && <AlertsInbox messages={messages} onOpenChat={(id) => write("chats", id)} onOpenInbox={(id) => write(id, null)} />}
          {tab === "activity" && <MessagesActivity activity={activity} />}
          {tab === "chats" && <TeamChats threadId={threadId} onThreadChange={(id) => write("chats", id)} />}
          {tab === "whatsapp" && <WhatsAppInbox />}
          {tab === "email" && <EmailInbox />}
          {tab === "texts" && <TextsInbox texts={texts} />}
          {tab === "settings" && <div className="relative min-h-0 flex-1 overflow-y-auto"><MessagesSettings /></div>}
        </div>
      </div>
    </div>
  );
}
