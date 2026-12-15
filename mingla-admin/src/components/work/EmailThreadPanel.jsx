// Issue #4847 M38/M39: one email thread on a host card, as a side panel (kind `email-thread`, id = any email in it),
//   laid out like Gmail or Apple Mail so it looks the way the person sees it in their mailbox:
//   - the subject once, as the title;
//   - each message a card: the sender's round initial, name and address, "to …", the date on the right and a small
//     "We wrote" / "They replied" tag; older messages fold to one line (the sender and a line of their own words, from
//     the plain text), the newest is open; a click opens or folds one; a long thread folds its middle into
//     "N older messages";
//   - the body is the real email (its HTML, pictures and signature as designed) in a sandboxed iframe with no scripts
//     (EmailMessageFrame); an email logged before its HTML was kept is fetched from Gmail when it is opened and kept
//     on the card; an email that only has words shows them (and says why, when it is very large or gone);
//   - the older email quoted under a reply folds behind "•••"; attachments are chips with name and size.
//   Reply opens the card Email sheet as a reply in the same thread (the server sets "Re:", In-Reply-To, References and
//   the Gmail thread). Opening the panel marks the thread read for this person. No raw ids.
//   #4847 M47: the reply goes to whoever last wrote to us in the thread (reply_to; else the card's email), shown as
//   "To …" beside Reply before anything is written; inline (Messages › Email) the thread refreshes every 10 seconds,
//   a failed load has Retry, and the pane keeps the newest message in view as each email's frame finishes loading.
import { useCallback, useEffect, useRef, useState } from "react";
import { Paperclip, Reply } from "lucide-react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/Button";
import { errorWords } from "../../lib/crmModel";
import { withoutRawIds } from "../../lib/channelsModel";
import {
  attachmentChips, bodyWithoutRawIds, emailDate, htmlStateWords, initialOf, senderOf, snippetOf, splitQuotedText, threadLayout, toWords,
} from "../../lib/emailThreadModel";
import * as crm from "../../services/crmService";
import { fetchCardEmailHtml } from "../../services/adminSendEmailService";
import { CardEmailSheet } from "./CardEmailSheet";
import { EmailMessageFrame, QuotedToggle } from "./EmailMessageFrame";
import { FOCUS } from "./WorkKit";

function Avatar({ m, small = false }) {
  const theirs = m.direction === "inbound";
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full font-semibold ${small ? "h-8 w-8 text-[13px]" : "h-9 w-9 text-[14px]"} ${theirs ? "bg-[var(--a-chip)] text-[var(--a-chip-ink)]" : "bg-[var(--a-ink)] text-[var(--a-panel)]"}`}>
      {initialOf(senderOf(m).name)}
    </span>
  );
}

/** The words of an email that has no HTML: its own words, the quoted email folded behind "•••". */
function TextBody({ m }) {
  const [shown, setShown] = useState(false);
  const { main, quoted } = splitQuotedText(m.body || "");
  return (
    <div data-email-text="" className="min-w-0">
      <p className="whitespace-pre-wrap break-words px-4 pb-1 text-[14px] leading-relaxed text-[var(--a-ink)]">{main ? bodyWithoutRawIds(main) : "(no words kept)"}</p>
      {quoted && <QuotedToggle shown={shown} onToggle={() => setShown((v) => !v)} />}
      {quoted && shown && <p className="ml-4 mr-4 mt-1 whitespace-pre-wrap break-words border-l-2 border-[var(--a-line)] pl-3 text-[13px] text-[var(--a-text2)]">{bodyWithoutRawIds(quoted)}</p>}
    </div>
  );
}

function OpenMessage({ m, canFold, onFold }) {
  const who = senderOf(m);
  const date = emailDate(m.at);
  const chips = attachmentChips(m);
  const note = htmlStateWords(m.html ? "kept" : m.html_state, m.fetchError);
  const Head = canFold ? "button" : "div";
  return (
    <li data-email-message={m.direction} data-email-open="" className="min-w-0 rounded-[12px] border-[1.5px] border-[var(--a-line)] bg-[var(--a-panel)] pb-3">
      <Head {...(canFold ? { type: "button", onClick: onFold, "aria-expanded": true, "aria-label": `Fold the email from ${who.name}` } : {})}
        className={`flex w-full min-w-0 items-start gap-3 rounded-[12px] p-3 text-left ${canFold ? FOCUS : ""}`}>
        <Avatar m={m} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <b data-email-sender="" className="min-w-0 break-words text-[14px] text-[var(--a-ink)]">{who.name}</b>
            {who.address && <span className="min-w-0 break-all text-[12.5px] text-[var(--a-text2)]">&lt;{who.address}&gt;</span>}
          </span>
          {toWords(m) && <span data-email-to="" className="block min-w-0 truncate text-[12.5px] text-[var(--a-text2)]">{toWords(m)}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <time dateTime={m.at} title={date.full} className="whitespace-nowrap text-[12px] text-[var(--a-text2)]">{date.short}</time>
          <span data-email-tag="" className="whitespace-nowrap rounded-full bg-[var(--a-well)] px-2 py-0.5 text-[11px] font-semibold text-[var(--a-text2)]">{m.direction === "inbound" ? "They replied" : "We wrote"}</span>
        </span>
      </Head>
      <div className="min-w-0 px-1">
        {m.html ? <EmailMessageFrame html={m.html} title={`Email from ${who.name}`} /> : <TextBody m={m} />}
        {m.loadingHtml && !m.html && <p role="status" className="px-4 pt-1 text-[12px] text-[var(--a-text2)]">Loading the email as it was sent…</p>}
        {note && <p data-email-shown-as-text="" className="px-4 pt-1 text-[12px] text-[var(--a-text2)]">{note}</p>}
      </div>
      {chips.length > 0 && (
        <ul aria-label="Attachments" className="mt-3 flex flex-wrap gap-2 px-4">
          {chips.map((a, i) => (
            <li key={`${a.name}-${i}`} data-email-attachment="" className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--a-line)] bg-[var(--a-well)] px-2.5 py-1.5 text-[12.5px]">
              <Paperclip aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 truncate font-medium text-[var(--a-ink)]">{a.name}</span>
              {a.size && <span className="shrink-0 whitespace-nowrap text-[var(--a-text2)]">{a.size}</span>}
            </li>
          ))}
        </ul>
      )}
      {m.opened_at && <p className="mt-2 px-4 text-[12px] text-[var(--a-text2)]">Opened {emailDate(m.opened_at).full}</p>}
    </li>
  );
}

function MessageLine({ m, onOpen }) {
  const who = senderOf(m);
  const date = emailDate(m.at);
  return (
    <li data-email-message={m.direction} data-email-line="" className="min-w-0 rounded-[12px] border-[1.5px] border-[var(--a-line)] bg-[var(--a-panel)]">
      <button type="button" onClick={onOpen} aria-expanded={false} aria-label={`Open the email from ${who.name}, ${date.full}`}
        className={`flex min-h-11 w-full min-w-0 items-center gap-3 rounded-[12px] px-3 py-2 text-left ${FOCUS}`}>
        <Avatar m={m} small />
        <b className="max-w-[38%] shrink-0 truncate text-[13.5px] text-[var(--a-ink)]">{who.name}</b>
        <span data-email-snippet="" className="min-w-0 flex-1 truncate text-[13px] text-[var(--a-text2)]">{snippetOf(m)}</span>
        <time dateTime={m.at} title={date.full} className="shrink-0 whitespace-nowrap text-[12px] text-[var(--a-text2)]">{date.short}</time>
      </button>
    </li>
  );
}

/** Messages › Email shows the same thread in its own pane (inline); the card shows it as a side panel. */
function InlineShell({ title, footer, onClose, children, scrollKey }) {
  // The newest message is at the bottom: open the pane there.
  const body = useRef(null);
  const openedAt = useRef(0);
  useEffect(() => { openedAt.current = Date.now(); if (body.current) body.current.scrollTop = body.current.scrollHeight; }, [scrollKey]);
  // An email's frame grows when it loads (load does not bubble, so listen in the capture phase): stay at the newest.
  useEffect(() => {
    const el = body.current;
    if (!el) return undefined;
    const onLoad = (e) => {
      if (e.target?.tagName !== "IFRAME" || Date.now() - openedAt.current > 8_000) return;
      el.scrollTop = el.scrollHeight;
    };
    el.addEventListener("load", onLoad, true);
    return () => el.removeEventListener("load", onLoad, true);
  }, []);
  return (
    <section aria-label={title} data-email-thread-inline="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--a-line)] p-3">
        <button type="button" onClick={onClose} aria-label="Back to email" className={`min-h-9 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold min-[900px]:hidden ${FOCUS}`}>Back</button>
        <b className="min-w-0 flex-1 break-words text-[15px] text-[var(--a-ink)]">{title}</b>
      </header>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div>
      {footer && <footer className="shrink-0 border-t border-[var(--a-line)] p-3">{footer}</footer>}
    </section>
  );
}

export function EmailThreadPanel({ emailId, onClose, onOpenSide, inline = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [replying, setReplying] = useState(false);
  const [opened, setOpened] = useState(() => new Set());
  const [unfolded, setUnfolded] = useState(false);
  const [fetched, setFetched] = useState({});
  const load = useCallback((quiet = false) => {
    crm.fetchCardEmailThread(emailId)
      .then((d) => { setData(d); setError(""); crm.markCardEmailThreadRead(emailId).then(() => window.dispatchEvent(new CustomEvent("mingla:email-threads-changed", { detail: { recordId: d?.record?.id } }))).catch(() => {}); })
      .catch((e) => { if (!quiet) setError(errorWords(e)); });
  }, [emailId]);
  useEffect(() => { load(); }, [load]);
  // Inline (Messages › Email) the open thread refreshes every 10 seconds, like a WhatsApp chat.
  useEffect(() => {
    if (!inline) return undefined;
    const id = setInterval(() => { if (typeof document === "undefined" || document.visibilityState !== "hidden") load(true); }, 10_000);
    return () => clearInterval(id);
  }, [inline, load]);

  // Still waiting for Gmail: loadingHtml, until the answer (or the reason) is in.
  const messages = (data?.messages || []).map((m) => (fetched[m.id] ? { ...m, ...fetched[m.id] } : m.html_fetch && !m.html ? { ...m, loadingHtml: true } : m));
  const rows = threadLayout(messages, opened, unfolded);
  const last = messages[messages.length - 1] || null;
  const ours = [...messages].reverse().find((m) => m.direction === "outbound") || null;
  const record = data?.record || null;
  // Where a reply goes: whoever last wrote to us in this thread, else the card's email.
  const replyAddr = data?.reply_to || record?.email || null;

  // An open email logged before its HTML was kept: fetched from Gmail once (the server keeps it on the card).
  const asked = useRef(new Set());
  const want = rows.filter((r) => r.kind === "open" && r.message.loadingHtml).map((r) => r.message.id).join(",");
  useEffect(() => {
    for (const id of want ? want.split(",") : []) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      fetchCardEmailHtml(id)
        .then((r) => setFetched((f) => ({ ...f, [id]: { html: r?.html || null, html_state: r?.html_state || null, ...(Array.isArray(r?.files) && r.files.length ? { files: r.files } : {}) } })))
        .catch((e) => setFetched((f) => ({ ...f, [id]: { fetchError: e?.words || "the email as sent couldn't be loaded from Gmail." } })));
    }
  }, [want]);

  const Shell = inline ? InlineShell : Drawer;
  const toggle = (id, on) => setOpened((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  return (
    <Shell open onClose={onClose} scrollKey={`${emailId}|${messages.length}`} title={data?.subject ? withoutRawIds(data.subject) : "Email thread"}
      footer={record ? (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <button type="button" onClick={() => onOpenSide?.(record.pipeline === "creators" ? "creator" : "host", record.id)}
            className={`min-h-11 min-w-0 truncate rounded-lg px-1 text-left text-[13px] font-semibold underline ${FOCUS}`}>{record.name}</button>
          {replyAddr
            ? <span className="flex min-w-0 items-center gap-2">
                <span data-email-reply-to="" className="min-w-0 truncate text-[12.5px] text-[var(--a-text2)]">To {replyAddr}</span>
                <Button data-email-thread-reply="" className="min-h-11 whitespace-nowrap" onClick={() => setReplying(true)}><Reply aria-hidden="true" className="mr-1.5 h-4 w-4" />Reply</Button>
              </span>
            : <span className="text-[12.5px] text-[var(--a-text2)]">No email on the card</span>}
        </div>
      ) : null}>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--color-error-700)]">
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" data-email-thread-retry="" onClick={() => load()} className={`min-h-9 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 font-semibold text-[var(--a-ink)] ${FOCUS}`}>Retry</button>
        </div>
      )
        : !data ? <p role="status" className="text-[13px] text-[var(--a-text2)]">Loading the thread…</p> : (
          <div data-email-thread="" className="flex min-w-0 flex-col gap-2 text-[14px]">
            <p className="text-[12.5px] text-[var(--a-text2)]">{messages.length} {messages.length === 1 ? "message" : "messages"} · {record?.name}</p>
            <ol className="flex min-w-0 flex-col gap-2">
              {rows.map((r, i) => r.kind === "fold" ? (
                <li key="fold" className="flex items-center gap-2 py-1">
                  <span aria-hidden="true" className="h-px flex-1 bg-[var(--a-line)]" />
                  <button type="button" data-email-fold="" onClick={() => setUnfolded(true)}
                    className={`min-h-9 whitespace-nowrap rounded-full border border-[var(--a-line)] bg-[var(--a-panel)] px-3 text-[12.5px] font-semibold text-[var(--a-text2)] hover:bg-[var(--a-hover-bg)] ${FOCUS}`}>
                    {r.count} older messages
                  </button>
                  <span aria-hidden="true" className="h-px flex-1 bg-[var(--a-line)]" />
                </li>
              ) : r.kind === "open" ? (
                <OpenMessage key={r.message.id} m={r.message} canFold={i !== rows.length - 1} onFold={() => toggle(r.message.id, false)} />
              ) : (
                <MessageLine key={r.message.id} m={r.message} onOpen={() => toggle(r.message.id, true)} />
              ))}
            </ol>
            {messages.some((m) => attachmentChips(m).length > 0) && <p className="text-[12px] text-[var(--a-text2)]">Attachments stay in Gmail.</p>}
          </div>
        )}
      {replyAddr && last && (
        <CardEmailSheet open={replying} recordId={record.id} pipeline={record.pipeline === "creators" ? "creators" : "hosts"} email={replyAddr} name={record.name}
          replyTo={{ id: last.id, subject: last.subject || data.subject, from: ours?.mailbox || null }} onClose={() => setReplying(false)} onSent={() => setTimeout(load, 400)} />
      )}
    </Shell>
  );
}
