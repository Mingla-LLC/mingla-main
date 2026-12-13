// Issue #4847 M38: one email thread on a host card, as a side panel (kind `email-thread`, id = any email in it).
//   The subject, then every message in order: who it is from (a teammate by name and the From mailbox, or their
//   address), To and Cc, the date and time, the words, attachment names, and the signature used for ours.
//   Reply opens the card Email sheet as a reply in the same thread (the server sets "Re:", In-Reply-To,
//   References and the Gmail thread). Opening the panel marks the thread read for this person. No raw ids.
import { useCallback, useEffect, useState } from "react";
import { Paperclip, Reply } from "lucide-react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/Button";
import { errorWords } from "../../lib/crmModel";
import { withoutRawIds } from "../../lib/channelsModel";
import { bodyWithoutRawIds, messageFromWords, messageSignatureWords, recipientsWords } from "../../lib/emailThreadModel";
import * as crm from "../../services/crmService";
import { CardEmailSheet } from "./CardEmailSheet";
import { FOCUS } from "./WorkKit";

const when = (iso) => new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function EmailThreadPanel({ emailId, onClose, onOpenSide }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [replying, setReplying] = useState(false);
  const load = useCallback(() => {
    crm.fetchCardEmailThread(emailId)
      .then((d) => { setData(d); setError(""); crm.markCardEmailThreadRead(emailId).then(() => window.dispatchEvent(new CustomEvent("mingla:email-threads-changed", { detail: { recordId: d?.record?.id } }))).catch(() => {}); })
      .catch((e) => setError(errorWords(e)));
  }, [emailId]);
  useEffect(() => { load(); }, [load]);

  const messages = data?.messages || [];
  const last = messages[messages.length - 1] || null;
  const ours = [...messages].reverse().find((m) => m.direction === "outbound") || null;
  const record = data?.record || null;
  return (
    <Drawer open onClose={onClose} title={data?.subject ? withoutRawIds(data.subject) : "Email thread"}
      footer={record ? (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <button type="button" onClick={() => onOpenSide?.(record.pipeline === "creators" ? "creator" : "host", record.id)}
            className={`min-h-11 min-w-0 truncate rounded-lg px-1 text-left text-[13px] font-semibold underline ${FOCUS}`}>{record.name}</button>
          {record.email
            ? <Button data-email-thread-reply="" className="min-h-11 whitespace-nowrap" onClick={() => setReplying(true)}><Reply aria-hidden="true" className="mr-1.5 h-4 w-4" />Reply</Button>
            : <span className="text-[12.5px] text-[var(--a-text2)]">No email on the card</span>}
        </div>
      ) : null}>
      {error ? <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>
        : !data ? <p role="status" className="text-[13px] text-[var(--a-text2)]">Loading the thread…</p> : (
          <div data-email-thread="" className="flex min-w-0 flex-col gap-3 text-[14px]">
            <p className="text-[12.5px] text-[var(--a-text2)]">{messages.length} {messages.length === 1 ? "message" : "messages"} · {record?.name}</p>
            <ol className="flex min-w-0 flex-col gap-3">
              {messages.map((m) => (
                <li key={m.id} data-email-message={m.direction} className={`min-w-0 rounded-[10px] border-[1.5px] p-3 ${m.direction === "inbound" ? "border-[var(--a-rule)] bg-[var(--a-panel)]" : "border-[var(--a-line)] bg-[var(--a-well)]"}`}>
                  <p className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 text-[13px]">
                    <b className="min-w-0 break-words text-[var(--a-ink)]">{m.direction === "inbound" ? "They replied" : "We wrote"} · {messageFromWords(m)}</b>
                    <span className="shrink-0 text-[12px] text-[var(--a-text2)]">{when(m.at)}</span>
                  </p>
                  {recipientsWords(m) && <p className="break-words text-[12px] text-[var(--a-text2)]">{recipientsWords(m)}</p>}
                  {m.subject && m.subject !== data.subject && <p className="break-words text-[12.5px] text-[var(--a-text2)]">Subject: {withoutRawIds(m.subject)}</p>}
                  <p className="mt-2 whitespace-pre-wrap break-words text-[13.5px] text-[var(--a-ink)]">{m.body ? bodyWithoutRawIds(m.body) : "(no words kept)"}</p>
                  {(m.attachments || []).length > 0 && (
                    <ul aria-label="Attachments" className="mt-2 flex flex-wrap gap-1.5">
                      {m.attachments.map((a) => <li key={a} className="inline-flex items-center gap-1 rounded-md border border-[var(--a-line)] px-2 py-0.5 text-[12px]"><Paperclip aria-hidden="true" className="h-3.5 w-3.5" />{a}</li>)}
                    </ul>
                  )}
                  {(messageSignatureWords(m) || m.opened_at) && (
                    <p className="mt-2 text-[12px] text-[var(--a-text2)]">{[messageSignatureWords(m), m.opened_at ? `Opened ${when(m.opened_at)}` : ""].filter(Boolean).join(" · ")}</p>
                  )}
                </li>
              ))}
            </ol>
            {(messages.some((m) => (m.attachments || []).length > 0)) && <p className="text-[12px] text-[var(--a-text2)]">Attachment names only: the files stay in Gmail.</p>}
          </div>
        )}
      {record?.email && last && (
        <CardEmailSheet open={replying} recordId={record.id} pipeline={record.pipeline === "creators" ? "creators" : "hosts"} email={record.email} name={record.name}
          replyTo={{ id: last.id, subject: last.subject || data.subject, from: ours?.mailbox || null }} onClose={() => setReplying(false)} onSent={() => setTimeout(load, 400)} />
      )}
    </Drawer>
  );
}
