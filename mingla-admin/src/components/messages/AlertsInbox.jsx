// Issue #4847 P9 (S13.4, S13.5, S13.10; Seth 11 Dec) — Messages › Alerts on
// the full page: the inbox list on the left (S13.4 rows: where it came from,
// who or what, the last words, the time, an unread dot) and the open alert on
// the right (S13.5: what it is, the card, and its actions). It reads the same
// team_inbox rows as before (lib/messagesModel), so a host's WhatsApp reply
// reads "Harmattan Night Market replied on WhatsApp", never "A teammate
// mentioned you". Under 900px the list and the open alert take turns, with Back.
import { useMemo, useState } from "react";
import { CheckCheck, ChevronLeft } from "lucide-react";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import * as ops from "../../services/opsService";
import { markInboxRead } from "../../services/dashboardService";
import { announceMessagesChange } from "../../hooks/useMessages";
import { workspace } from "../../hooks/useWorkspacePanels";
import { alertHashRoute, SUPPORT_ALERT_TYPES } from "../../lib/emailAlerts";
import { NOTIFICATION_FILTERS, notificationGroups, rowTarget } from "../../lib/messagesModel";
import { opsErrorWords, requestKey } from "../../lib/opsModel";
import { timeAgo } from "../../lib/formatters";
import { markRead } from "./markRead";
import { ListNavProvider, ListNavStrip } from "../ui/ListNavStrip";
import { listNav, nextAfterGone, usePublishList } from "../../lib/listNav";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--a-acc)] focus-visible:ring-offset-1";
const BTN = `inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold text-[var(--a-ink)] hover:bg-[var(--a-well)] disabled:opacity-50 ${FOCUS}`;
const INK = `inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-3 text-[13px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`;
const EMPTY_WORDS = {
  you: "No alerts for you. Replies, mentions, decisions and support alerts show here.",
  watch: "No changes on cards you own or watch.",
  all: "No alerts here yet.",
};

function targetOf(row) {
  if (row.kind === "support") return alertHashRoute(row.alert) ? { hash: alertHashRoute(row.alert) } : null;
  return rowTarget(row);
}

function openWords(row) {
  if (row.group === "decide") return "Review and approve";
  if (row.kind === "chat") return "Open chat";
  if (row.kind === "record") return "Open card";
  if (row.kind === "support" || row.kind === "link") return "Open";
  return "Open card";
}

/** S13.4: one conversation row. */
function AlertRow({ row, selected, onSelect }) {
  return (
    <li>
      <button type="button" data-alert-row={row.key} data-unread={row.isNew ? "true" : "false"} aria-current={selected ? "true" : undefined} onClick={() => onSelect(row)}
        className={`flex w-full min-w-0 flex-col gap-0.5 border-b-[1.5px] border-[var(--a-line)] py-2.5 pl-3 pr-3 text-left ${selected ? "bg-[var(--a-well)] shadow-[inset_3px_0_0_var(--a-ink)]" : "hover:bg-[var(--a-well)]"} ${FOCUS}`}>
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[10.5px] font-bold uppercase tracking-wide text-[var(--a-text2)]">{row.sourceWords || row.label}</span>
          {row.at && <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--a-text2)]">{timeAgo(row.at)}</span>}
        </span>
        <span className="flex min-w-0 items-start gap-2">
          <span className={`min-w-0 flex-1 break-words text-[14px] leading-snug text-[var(--a-ink)] ${row.isNew ? "font-bold" : "font-semibold"}`}>{row.isNew && <span className="sr-only">Unread: </span>}{row.title}</span>
          {row.isNew && <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[var(--a-acc)]" />}
        </span>
        {row.detail && <span className="min-w-0 truncate text-[13px] text-[var(--a-text2)]">{row.detail}</span>}
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--a-text2)]">
          <span className="shrink-0 rounded-full border border-[var(--a-line)] px-1.5 font-semibold">{row.label}</span>
          {row.more.length > 0 && <span className="shrink-0">+{row.more.length} more</span>}
        </span>
      </button>
    </li>
  );
}

/** S13.5: the open alert: what it is, everything it holds, and its actions. */
function AlertPane({ row, onBack, onDone, onOpenChat, onOpenInbox }) {
  const { addToast } = useToast();
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const target = targetOf(row);
  const open = () => {
    if (!target) return;
    markRead(row.source).then(announceMessagesChange).catch((error) => console.warn("[Messages] not marked read:", error?.message || error));
    if (target.tab === "chats") onOpenChat(target.threadId);
    else if (target.panel) workspace.open(target.panel);
    else window.location.hash = target.hash;
  };
  const done = async () => {
    setBusy(true);
    try { await Promise.all(row.sources.map(markRead)); onDone(row); announceMessagesChange(); }
    catch (error) { addToast({ variant: "error", title: "Couldn’t mark it done", description: opsErrorWords(error) }); }
    finally { setBusy(false); }
  };
  const canReply = row.kind === "card" && row.group === "mention" && !!row.cardId;
  const sendReply = async (e) => {
    e.preventDefault();
    const body = reply.trim();
    if (!body || busy || !canReply) return;
    setBusy(true);
    try {
      await ops.postMessage(row.cardId, { body, key: requestKey("web_msg") });
      await markRead(row.source);
      setReply("");
      addToast({ variant: "success", title: "Replied in the card’s thread" });
      announceMessagesChange();
    } catch (error) {
      addToast({ variant: "error", title: "Your reply didn’t send", description: `${opsErrorWords(error)} Your words are kept.` });
    } finally { setBusy(false); }
  };
  const all = [row, ...row.more];
  return (
    <section aria-label={row.title} data-alert-pane={row.key} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-2 border-b-[1.5px] border-[var(--a-rule)] px-4 py-3">
        <button type="button" onClick={onBack} className={`inline-flex h-11 items-center gap-1 self-start text-[13px] font-semibold min-[900px]:hidden ${FOCUS}`}><ChevronLeft aria-hidden="true" className="h-4 w-4" />Back</button>
        <h2 className="break-words text-[16px] font-semibold leading-snug text-[var(--a-ink)]">{row.title}</h2>
        <p className="text-[12.5px] text-[var(--a-text2)]">{row.label}{row.at ? ` · ${timeAgo(row.at)}` : ""}</p>
        <span className="flex flex-wrap items-center gap-1.5">
          {target && <button type="button" onClick={open} className={INK}>{openWords(row)}</button>}
          {row.kind === "record" && row.sourceWords === "WhatsApp" && <button type="button" onClick={() => onOpenInbox("whatsapp")} className={BTN}>Open WhatsApp</button>}
          <button type="button" disabled={busy} onClick={done} className={BTN}>Done</button>
        </span>
      </header>
      <div className="relative min-h-0 flex-1 overflow-y-auto bg-[var(--a-bg)] p-4">
        <ol className="flex flex-col gap-2.5">
          {all.map((m) => (
            <li key={m.key} className="max-w-[560px] rounded-[12px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] px-3 py-2">
              <p className="whitespace-pre-wrap break-words text-[14px] text-[var(--a-ink)]">{m.detail || m.title}</p>
              <p className="mt-1 text-[11.5px] text-[var(--a-text2)]">{m === row ? row.label : m.title}{m.at ? ` · ${timeAgo(m.at)}` : ""}</p>
            </li>
          ))}
        </ol>
      </div>
      {canReply && (
        <form onSubmit={sendReply} className="flex shrink-0 items-center gap-2 border-t-[1.5px] border-[var(--a-rule)] p-2.5">
          <label className="min-w-0 flex-1"><span className="sr-only">Reply in the card’s thread</span>
            <input value={reply} maxLength={10000} onChange={(e) => setReply(e.target.value)} placeholder="Reply in the card’s thread…"
              className={`h-11 w-full rounded-lg border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] px-3 text-[14px] ${FOCUS}`} />
          </label>
          <button type="submit" disabled={busy || !reply.trim()} className={`inline-flex h-11 shrink-0 items-center rounded-lg bg-[var(--a-acc)] px-4 text-[13px] font-semibold text-[var(--a-ink)] disabled:opacity-50 ${FOCUS}`}>Send</button>
        </form>
      )}
    </section>
  );
}

export function AlertsInbox({ messages, onOpenChat, onOpenInbox }) {
  const { addToast } = useToast();
  const [filter, setFilter] = useState("you");
  const [hidden, setHidden] = useState(() => new Set());
  const [openKey, setOpenKey] = useState("");
  const [marking, setMarking] = useState(false);
  const groups = useMemo(() => notificationGroups(messages.inbox, filter, hidden), [messages.inbox, filter, hidden]);
  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const selected = rows.find((r) => r.key === openKey) || null;
  const unreadShown = rows.some((r) => r.isNew);
  // #4847 M60 (spec 6.4): Previous / Next through the alerts in the list's order; after Done, the one below opens.
  usePublishList("alerts", { key: filter, label: "Alerts", rows: rows.map((r) => ({ kind: "alert", id: r.key, label: r.title || "" })) });
  const markAll = async () => {
    setMarking(true);
    try {
      await markInboxRead(filter === "watch" ? "work_updates" : "all", SUPPORT_ALERT_TYPES);
      await messages.refetch();
      addToast({ variant: "success", title: "Marked as read" });
    } catch (error) {
      addToast({ variant: "error", title: "Couldn’t mark them read", description: opsErrorWords(error) });
    } finally { setMarking(false); }
  };
  return (
    <div data-messages-notifications="" className="flex min-h-0 min-w-0 flex-1">
      <div className={`flex min-h-0 w-full flex-col border-r-[1.5px] border-[var(--a-rule)] min-[900px]:w-[340px] min-[900px]:shrink-0 ${selected ? "max-[899.98px]:hidden" : ""}`}>
        <div className="flex shrink-0 items-center gap-1.5 border-b-[1.5px] border-[var(--a-rule)] px-3 py-2">
          <div role="group" aria-label="Show" className="flex gap-1">
            {NOTIFICATION_FILTERS.map((f) => (
              <button key={f.id} type="button" data-filter={f.id} aria-pressed={filter === f.id ? "true" : "false"} onClick={() => setFilter(f.id)}
                className={`h-8 whitespace-nowrap rounded-lg border-[1.5px] px-2.5 text-[12.5px] font-semibold ${filter === f.id ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-rule)] text-[var(--a-ink)] hover:bg-[var(--a-well)]"} ${FOCUS}`}>{f.label}</button>
            ))}
          </div>
          <button type="button" disabled={marking || !unreadShown} onClick={markAll} aria-label="Mark all read" title="Mark all read"
            className={`ml-auto grid h-8 w-8 shrink-0 place-items-center rounded-lg hover:bg-[var(--a-well)] disabled:opacity-40 ${FOCUS}`}><CheckCheck aria-hidden="true" className="h-4 w-4" /></button>
        </div>
        <div className="relative min-h-0 flex-1 overflow-y-auto">
          {messages.inboxError && !messages.inbox ? (
            <div className="p-3"><LoadError title="Couldn’t load your alerts" message={opsErrorWords(messages.inboxError)} onRetry={messages.refetch} /></div>
          ) : messages.loading ? (
            <div aria-busy="true" aria-label="Loading alerts" className="flex flex-col gap-2 p-3"><Skeleton height={60} /><Skeleton height={60} /><Skeleton height={60} /></div>
          ) : rows.length === 0 ? (
            <p className="px-4 py-8 text-center text-[13px] text-[var(--a-text2)]">{EMPTY_WORDS[filter]}</p>
          ) : (
            groups.map((g) => (
              <section key={g.id} data-group={g.id} aria-label={g.label}>
                <h3 className="border-b-[1.5px] border-[var(--a-line)] px-3 pb-1 pt-2.5 text-[11px] font-bold uppercase tracking-wide text-[var(--a-text2)]">{g.label}</h3>
                <ul>{g.rows.map((r) => <AlertRow key={r.key} row={r} selected={r.key === openKey} onSelect={(x) => setOpenKey(x.key)} />)}</ul>
              </section>
            ))
          )}
        </div>
      </div>
      {selected ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ListNavProvider listId="alerts" current={`alert:${selected.key}`} go={(row) => setOpenKey(row.id)}><ListNavStrip /></ListNavProvider>
          <AlertPane key={selected.key} row={selected} onBack={() => setOpenKey("")} onOpenChat={onOpenChat} onOpenInbox={onOpenInbox}
            onDone={(r) => {
              const key = `alert:${r.key}`;
              const after = nextAfterGone(listNav.list("alerts").rows, key);
              listNav.markDone("alerts", key);
              setHidden((h) => new Set([...h, ...[r, ...r.more].map((x) => x.key)]));
              setOpenKey(after ? after.id : "");
            }} />
        </div>
      ) : (
        <div className="hidden min-w-0 flex-1 items-center justify-center bg-[var(--a-bg)] p-6 text-[14px] text-[var(--a-text2)] min-[900px]:flex">Pick an alert.</div>
      )}
    </div>
  );
}
