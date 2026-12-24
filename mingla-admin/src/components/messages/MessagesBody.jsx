// Issue #4255 (W4, D11) — Messages' three tabs (Notifications, Team chats,
// Settings), on the full page at #/messages (the top-bar button and the menu
// entry both open it; #4517 removed the old panel). The numbers come from
// the one Messages poll (useMessages).
import { useId } from "react";
import { visibleTabs } from "../../lib/messagesModel";
import { MessagesNotifications } from "./MessagesNotifications";
import { TeamChats } from "./TeamChats";
import { MessagesSettings } from "./MessagesSettings";
import { MessagesActivity } from "./MessagesActivity";
import { WhatsAppInbox } from "./WhatsAppInbox";
import { EmailInbox } from "./EmailInbox";
import { TextsInbox } from "./TextsInbox";
import { useActivity } from "../../hooks/useActivity";
import { useStaffMoments, useTextReplies } from "../../hooks/useStaffMoments";
import { AlertCard } from "../ui/Card";
import { Button } from "../ui/Button";
import { STALE_PAUSED_WORDS } from "../../lib/requestCeiling";
import { useOpsPoll } from "../../hooks/useOpsWork";
import * as crm from "../../services/crmService";

// #4847 P9 (S13.2): the quick panel names the inboxes as the full page does, in the black-and-white style.
const PANEL_WORDS = { notifications: "Alerts", chats: "Team", activity: "Mingla activity" };
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";

export function MessagesBody({ messages, tab, threadId, onChange }) {
  const base = useId();
  const moments = useStaffMoments(messages.userId); // #4931
  const texts = useTextReplies(messages.userId);
  const activity = useActivity();  // #4398: Mingla activity, Admin-only unread
  // #4847 M47: WhatsApp chats with unread messages (on a card or still needing linking).
  const waUnread = useOpsPoll(() => crm.fetchWhatsAppUnread(), { key: "wa-unread", intervalMs: 60_000 });
  const counts = {
    activity: Number(activity.data?.unread?.mingla || 0),
    notifications: Math.max(0, (messages.count ?? 0) - Number(messages.badge?.chats || 0)),
    chats: Number(messages.badge?.chats || 0),
    whatsapp: Number(waUnread.data?.threads || 0),
    email: 0,
    texts: texts.unread,
    settings: 0,
  };
  const openChat = (id) => onChange("chats", id);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" aria-label="Messages" className="flex shrink-0 flex-wrap gap-1 border-b border-[var(--gray-200)] px-2.5 pb-2">
        {visibleTabs(moments).map((t) => (
          <button key={t.id} type="button" role="tab" id={`${base}-tab-${t.id}`} aria-selected={tab === t.id ? "true" : "false"} aria-controls={`${base}-panel`}
            data-messages-tab={t.id} onClick={() => onChange(t.id, null)}
            className={`inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[13px] font-semibold ${t.id === "settings" ? "ml-auto" : ""} ${tab === t.id ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-ink)] hover:bg-[var(--a-well)]"} ${FOCUS}`}>
            {PANEL_WORDS[t.id] || t.label}
            {counts[t.id] > 0 && <span className="min-w-[18px] rounded-full bg-[var(--a-acc)] px-1.5 text-center text-[11px] font-bold tabular-nums text-[var(--a-ink)]">{counts[t.id]}</span>}
          </button>
        ))}
      </div>
      {/* #4423 rework 1 (P2-1): the numbers and notifications are kept on a failed or held-back read; say so. */}
      {messages.stale && (
        <div data-messages-stale="" className="shrink-0 px-2.5 pt-2">
          <AlertCard variant="warning" title="Messages may be out of date"
            action={<Button type="button" variant="secondary" className="min-h-11" onClick={() => messages.refetch()}>Try again</Button>}>
            {messages.paused ? STALE_PAUSED_WORDS : null}
          </AlertCard>
        </div>
      )}
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${tab}`} className="flex min-h-0 flex-1 flex-col">
        {tab === "notifications" && <MessagesNotifications messages={messages} onOpenChat={openChat} />}
        {tab === "activity" && <MessagesActivity activity={activity} />}
        {tab === "chats" && <TeamChats threadId={threadId} onThreadChange={(id) => onChange("chats", id)} />}
        {tab === "whatsapp" && <WhatsAppInbox />}
        {tab === "email" && <EmailInbox />}
        {tab === "texts" && <TextsInbox texts={texts} />}
        {tab === "settings" && <MessagesSettings />}
      </div>
    </div>
  );
}
