// Issue #4847 S28.6, S31.18 — Messages › Email: every email to or from a host or creator, matched
// to the card by address and shown as a thread: who sent it (the team member, or an automation as
// them), when, opened. M46: one conversation is one row; an email on a card opens the card's own
// thread view here (every message, oldest first, the newest open at the bottom) with Reply, which
// sends from the card's email composer in the same thread. An email not on a card is read only, with Link to a
// card (#4847 M47: it and the rest of its Gmail thread go onto the card, then it opens as the card's thread).
// M47: Everyone first (as WhatsApp), Needs linking, and the open thread follows the list's newest email.
import { useState } from "react";
import * as crm from "../../services/crmService";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { Chip, FOCUS, LateSkeleton, ScreenError } from "../work/WorkKit";
import { whenShort } from "../../lib/channelsModel";
import { EmailThreadPanel } from "../work/EmailThreadPanel";
import { CardPicker } from "./CardPicker";
import { FILTER_ROW, FILTER_SEGMENT, filterChipClass, filterSegmentClass } from "./filterRowStyles";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { ListNavProvider, ListNavStrip } from "../ui/ListNavStrip";
import { usePublishList } from "../../lib/listNav";

// The filter row stays on one line (filterRowStyles, shared with WhatsApp): "Needs linking" reads "Unlinked" on the chip,
// with the full meaning for screen readers and the tooltip.
const FILTERS = [["all", "All"], ["needs_reply", "Reply", "Needs a reply: waiting on us"], ["unlinked", "Unlinked", "Unlinked: needs linking to a card"]];

/** The empty list in plain words. */
function emptyEmailWords({ mailboxesOn, scope, filter, q }) {
  if (Number(mailboxesOn || 0) === 0) return "Admin isn't reading any mailbox yet. An admin can switch one on in Automations › Health.";
  if (scope === "mine" && filter === "all" && !String(q || "").trim()) return "No emails on your cards yet. Switch to Everyone to see the whole team's.";
  if (filter === "needs_reply") return "Nothing needs a reply.";
  if (filter === "unlinked") return "Every email is on a card.";
  return "No messages here yet";
}

export function EmailInbox() {
  const [scope, setScope] = useState("everyone");
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null);
  const ws = useWorkspacePanels();
  const list = useOpsPoll(() => crm.fetchEmailInbox(scope, filter, q.trim() || null), { key: `email|${scope}|${filter}|${q}`, intervalMs: 30_000 });
  const back = useOpsPoll(() => crm.fetchEmailBackfill(), { key: "email-backfill", intervalMs: 120_000 });
  const items = Array.isArray(list.data?.items) ? list.data.items : [];
  const on = Number(list.data?.mailboxes_on || 0);
  // The open thread follows the list: its newest email (open_id) stays fresh as replies arrive.
  const current = open ? items.find((t) => t.thread === open.thread) || open : null;
  // #4847 M60 (spec 6.4): Previous / Next through the threads in the list's order, above the open thread.
  usePublishList("email-inbox", { key: `${scope}|${filter}|${q.trim()}`, label: "Email", rows: items.map((t) => ({ kind: "thread", id: t.thread, label: t.name || t.subject || "" })) });
  const strip = current ? (
    <ListNavProvider listId="email-inbox" current={`thread:${current.thread}`} go={(row) => setOpen(items.find((t) => t.thread === row.id) || null)}>
      <ListNavStrip />
    </ListNavProvider>
  ) : null;
  return (
    <div data-email-inbox="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {back.data?.running && (
        <p data-email-backfill="" className="shrink-0 border-b border-[var(--a-line)] px-3 py-1.5 text-[12.5px] text-[var(--a-text2)]">
          Loading 12 months of email: {back.data.done} of {back.data.on} mailboxes done. Everything already loaded shows here.
        </p>
      )}
      <div className="flex min-h-0 min-w-0 flex-1">
        <section aria-label="Email threads" className={`flex min-h-0 w-full min-w-0 flex-col border-r border-[var(--a-line)] min-[900px]:w-[340px] min-[900px]:shrink-0 ${open ? "max-[899px]:hidden" : ""}`}>
          <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--a-line)] p-2.5">
            <div data-email-filter-row="" className={FILTER_ROW}>
              <span role="group" aria-label="Whose email" className={FILTER_SEGMENT}>
                {[["everyone", "Everyone"], ["mine", "Mine"]].map(([v, w]) => (
                  <button key={v} type="button" aria-pressed={scope === v} onClick={() => setScope(v)}
                    className={filterSegmentClass(scope === v)}>{w}</button>
                ))}
              </span>
              {FILTERS.map(([v, w, full]) => (
                <button key={v} type="button" aria-pressed={filter === v} aria-label={full || undefined} title={full || undefined} onClick={() => setFilter(v)}
                  className={filterChipClass(filter === v)}>{w}</button>
              ))}
            </div>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search email" placeholder="Search email…"
              className="min-h-10 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px]" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.loading ? <LateSkeleton rows={5} label="Loading email" />
              : list.error ? <div className="p-3"><ScreenError title="Email didn’t load." error={list.error} onRetry={() => list.refetch()} /></div>
                : items.length === 0 ? (
                  <p data-email-empty="" className="p-4 text-[14px] text-[var(--a-text2)]">{emptyEmailWords({ mailboxesOn: on, scope, filter, q })}</p>
                ) : items.map((t) => (
                  <button key={t.thread} type="button" data-email-row={t.thread} onClick={() => setOpen(t)} aria-current={open?.thread === t.thread ? "true" : undefined}
                    className={`flex w-full min-w-0 flex-col gap-0.5 border-b border-[var(--a-line)] px-3 py-2.5 text-left ${open?.thread === t.thread ? "bg-[var(--a-well)] shadow-[inset_3px_0_0_var(--a-ink)]" : ""} ${FOCUS}`}>
                    <span className="text-[10.5px] font-bold uppercase tracking-wide text-[var(--a-text2)]">Email{t.direction === "inbound" ? " · needs a reply" : ""}</span>
                    <span className="flex min-w-0 items-start gap-2">
                      <b className="min-w-0 flex-1 break-words text-[14px] text-[var(--a-ink)]">{t.name || "Needs linking"}</b>
                      <span className="shrink-0 text-[11.5px] text-[var(--a-text2)]">{whenShort(t.last_at)}</span>
                    </span>
                    <span className="truncate text-[13px] text-[var(--a-text2)]">{t.subject || "(no subject)"}</span>
                    <span className="text-[11.5px] text-[var(--a-text2)]">{t.owner || "No owner"} · {t.count > 1 ? `${t.count} messages` : "1 message"}{t.opened ? " · opened" : ""}</span>
                  </button>
                ))}
          </div>
        </section>
        {current ? (
          <div data-email-open="" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {strip}
            {current.open_id
              ? <EmailThreadPanel inline key={current.thread} emailId={current.open_id} onClose={() => setOpen(null)}
                  onOpenSide={(kind, id) => ws.open({ kind, id })} />
              : <EmailThread key={current.thread} row={current} onBack={() => setOpen(null)}
                  onLinked={(row) => { setOpen(row); list.refetch({ quiet: true }); }} />}
          </div>
        ) : <div className="hidden min-w-0 flex-1 items-center justify-center p-6 text-[14px] text-[var(--a-text2)] min-[900px]:flex">Pick a thread.</div>}
      </div>
    </div>
  );
}

function EmailThread({ row, onBack, onLinked }) {
  const ws = useWorkspacePanels();
  const { addToast } = useToast();
  const [linkOpen, setLinkOpen] = useState(false);
  const read = useOpsPoll(() => crm.fetchEmailThread(row.thread), { key: `email-thread|${row.thread}`, intervalMs: 60_000 });
  const msgs = Array.isArray(read.data?.messages) ? read.data.messages : [];
  return (
    <section aria-label={`Email with ${row.name || "an unknown address"}`} data-email-thread={row.thread} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--a-line)] p-3">
        <button type="button" onClick={onBack} aria-label="Back to email" className={`min-h-9 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold min-[900px]:hidden ${FOCUS}`}>Back</button>
        <b className="min-w-0 flex-1 break-words text-[15px] text-[var(--a-ink)]">{row.subject || "(no subject)"}</b>
        {row.record_id && <button type="button" onClick={() => ws.open({ kind: row.pipeline === "creators" ? "creator" : "host", id: row.record_id })}
          className={`min-h-9 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Open card</button>}
        {!row.record_id && row.email_id && <button type="button" data-email-link="" onClick={() => setLinkOpen(true)}
          className={`min-h-9 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Link to a card</button>}
      </header>
      <CardPicker open={linkOpen} title="Link this email to a card" onClose={() => setLinkOpen(false)}
        onPick={async (rec) => {
          try {
            const r = await crm.linkEmail(row.email_id, rec.id);
            setLinkOpen(false);
            addToast({ variant: "success", title: `Linked to ${rec.name}` });
            onLinked?.({ ...row, record_id: rec.id, name: rec.name, pipeline: rec.pipeline, open_id: r?.open_id || row.email_id,
                         thread: row.thread });
          } catch (e) { addToast({ variant: "error", title: "Not linked", description: errorWords(e) }); throw e; }
        }} />
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {read.loading ? <LateSkeleton rows={4} label="Loading the thread" /> : read.error ? <ScreenError title="The thread didn’t load." error={read.error} onRetry={() => read.refetch()} />
          : msgs.map((m) => (
            <article key={m.id} data-email-msg={m.direction} className={`mb-3 rounded-[10px] border-[1.5px] p-3 text-[14px] ${m.direction === "outbound" ? "border-[var(--a-ink)]" : "border-[var(--a-line)]"}`}>
              <p className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[var(--a-text2)]">
                <b className="text-[var(--a-ink)]">{m.direction === "outbound" ? (m.sent_by || m.from) : m.from}</b>
                <span>{whenShort(m.at)}</span>
                {m.opened_at && <Chip tone="live">Opened</Chip>}
                {m.source === "connector" && <Chip>Logged by the connector</Chip>}
              </p>
              <p className="mt-2 whitespace-pre-wrap break-words">{m.body || ""}</p>
              {Array.isArray(m.attachments) && m.attachments.length > 0 && <p className="mt-2 text-[12.5px] text-[var(--a-text2)]">Attachments (names only): {m.attachments.join(", ")}</p>}
            </article>
          ))}
      </div>
    </section>
  );
}
