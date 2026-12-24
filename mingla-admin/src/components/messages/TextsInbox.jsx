// Issue #4931 — Messages > Texts: what people answer to our texts. Read only: an answer goes by
// WhatsApp, a call or email from their card. STOP and HELP are handled before a text gets here.
// The list and the open number take turns under 900px, as WhatsApp does.
import { useEffect, useState } from "react";
import { markTextsRead } from "../../services/teamChatService";
import { opsErrorWords } from "../../lib/opsModel";
import { whenShort } from "../../lib/channelsModel";
import { useToast } from "../../context/ToastContext";
import { workspace } from "../../hooks/useWorkspacePanels";
import { FOCUS, LateSkeleton, ScreenError } from "../work/WorkKit";

const BTN = `inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`;

export function TextsInbox({ texts }) {
  const { live, read } = texts;
  const [open, setOpen] = useState(null);
  const items = Array.isArray(read.data?.items) ? read.data.items : [];
  const chat = items.find((t) => t.number === open) || null;
  if (!live) return <p data-texts-off="" className="p-4 text-[14px] text-[var(--a-text2)]">Replies to our texts are switched off.</p>;
  return (
    <div data-texts-inbox="" className="flex min-h-0 min-w-0 flex-1">
      <section aria-label="Text replies" className={`flex min-h-0 w-full min-w-0 flex-col border-r border-[var(--a-line)] min-[900px]:w-[320px] min-[900px]:shrink-0 ${chat ? "max-[899px]:hidden" : ""}`}>
        <b className="shrink-0 border-b border-[var(--a-line)] p-3 text-[14px] text-[var(--a-ink)]">Texts</b>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {read.loading ? <LateSkeleton rows={5} label="Loading texts" />
            : read.error ? <div className="p-3"><ScreenError title="Texts didn’t load." error={read.error} onRetry={() => read.refetch()} /></div>
              : items.length === 0 ? <p className="p-4 text-[14px] text-[var(--a-text2)]">Nobody has replied to a text yet.</p>
                : items.map((t) => (
                  <button key={t.number} type="button" data-text-row={t.number} onClick={() => setOpen(t.number)} aria-current={open === t.number ? "true" : undefined}
                    className={`flex w-full min-w-0 flex-col gap-0.5 border-b border-[var(--a-line)] px-3 py-2.5 text-left ${open === t.number ? "bg-[var(--a-well)] shadow-[inset_3px_0_0_var(--a-ink)]" : ""} ${FOCUS}`}>
                    <span className="flex min-w-0 items-start gap-2">
                      <b className="min-w-0 flex-1 break-words text-[14px] text-[var(--a-ink)]">{t.name || t.number}</b>
                      <span className="shrink-0 text-[11.5px] text-[var(--a-text2)]">{whenShort(t.last_at)}</span>
                    </span>
                    <span className="flex min-w-0 items-start gap-2">
                      <span className="line-clamp-2 min-w-0 flex-1 break-words text-[13px] text-[var(--a-text2)]">{t.messages?.at(-1)?.body || ""}</span>
                      {t.unread > 0 && <span className="min-w-[20px] rounded-full bg-[var(--color-brand-500)] px-1.5 text-center text-[11px] font-bold text-white">{t.unread}</span>}
                    </span>
                  </button>
                ))}
        </div>
      </section>
      {chat ? <TextThread key={chat.number} chat={chat} onBack={() => setOpen(null)} onRead={() => read.refetch({ quiet: true })} />
        : <div className="hidden min-w-0 flex-1 items-center justify-center p-6 text-[14px] text-[var(--a-text2)] min-[900px]:flex">Pick a text.</div>}
    </div>
  );
}

function TextThread({ chat, onBack, onRead }) {
  const { addToast } = useToast();
  const unread = Number(chat.unread || 0);
  useEffect(() => {
    if (unread > 0) markTextsRead(chat.number).then(onRead).catch((e) => console.warn("[#4931] text not marked read:", e?.message || e));
  }, [chat.number, unread]); // eslint-disable-line react-hooks/exhaustive-deps
  const copy = () => {
    Promise.resolve(navigator.clipboard?.writeText(chat.number)).then(() => addToast({ variant: "success", title: "Number copied" }))
      .catch((e) => addToast({ variant: "error", title: "Couldn’t copy", description: opsErrorWords(e) }));
  };
  return (
    <section aria-label={`Texts from ${chat.name || chat.number}`} data-text-thread={chat.number} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--a-line)] p-3">
        <span className="flex min-w-0 items-center gap-2">
          <button type="button" onClick={onBack} className={`${BTN} min-[900px]:hidden`} aria-label="Back to texts">Back</button>
          <b className="min-w-0 flex-1 break-words text-[15px] text-[var(--a-ink)]">{chat.name || chat.number}</b>
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[var(--a-text2)]">
          <span>{chat.number} · Text</span>
          <button type="button" onClick={copy} className={BTN}>Copy number</button>
          {chat.record_id && <button type="button" onClick={() => workspace.open({ kind: chat.pipeline === "creators" ? "creator" : "host", id: chat.record_id })} className={BTN}>Open card</button>}
        </span>
      </header>
      <ol className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto bg-[var(--a-bg)] p-3">
        {(chat.messages || []).map((m) => (
          <li key={m.id} className="max-w-[560px] self-start rounded-[12px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] px-3 py-2">
            <p className="whitespace-pre-wrap break-words text-[14px] text-[var(--a-ink)]">{m.body}</p>
            <p className="mt-1 text-[11.5px] text-[var(--a-text2)]">{whenShort(m.at)}</p>
          </li>
        ))}
      </ol>
      <p className="shrink-0 border-t border-[var(--a-line)] p-3 text-[13px] text-[var(--a-text2)]">Texts can’t be answered from here. Reply by WhatsApp, a call or email.</p>
    </section>
  );
}
