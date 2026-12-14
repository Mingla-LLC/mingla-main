// Issue #4847 S39, S31.19 to S31.22 — Messages › WhatsApp: the Mingla number on the Cloud API.
//
// Three panes (chats · thread · the card beside it), one viewport high; only the list and the
// thread scroll. Every send goes through whatsapp-send, which asks the database first: text only
// inside 24 hours of their last message (otherwise a template, with Meta's price), nothing after
// STOP or on a Do not contact card. Before launch day the page says WhatsApp moves in then; a
// disconnected number shows a banner and replies are off. There is no WhatsApp call button: +234
// business numbers cannot start calls, so "Call back on PressOne" copies the number (S40.7).
// #4847 M47: on the Twilio route the banner and the template picker name no Meta token or price; a
// chat on no card has Link to a card and New card from this chat in its header (always visible);
// "Photo or file" opens with View; the inbox shows when it is switched off (Automations › Health).
import { useEffect, useMemo, useRef, useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { openExternal } from "../../lib/openExternal";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { useToast } from "../../context/ToastContext";
import { Chip, FOCUS, LateSkeleton, ScreenError } from "../work/WorkKit";
import { CardPicker } from "./CardPicker";
import { windowWords, sendStateWords, whenShort } from "../../lib/channelsModel";

const FILTERS = [["all", "All"], ["needs_reply", "Needs a reply"], ["unlinked", "Needs linking"]];
// PressOne is a Nigerian line: Call back on PressOne only for +234 numbers.
const pressOneCanCall = (number) => /^\+234/.test(String(number || ""));
// The template picker's country words: the person's own country, never a fall back to Nigeria.
const priceCountryWords = (country) => (country === "US" ? "the United States" : country === "NG" ? "Nigeria" : null);
// The disconnected banner: Meta's token only on the Meta route; Twilio says sending is paused.
function disconnectedWords(data) {
  if (data?.provider === "twilio") return `WhatsApp sending is paused: ${data?.disconnected_reason || "Twilio refused the send."}`;
  return `WhatsApp is disconnected: ${data?.disconnected_reason || "Meta refused Mingla's token."} Replies are off. Seth and Taofeek have been told.`;
}
const BTN = `inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`;

export function WhatsAppInbox() {
  const [scope, setScope] = useState("everyone");
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState(null);
  const list = useOpsPoll(() => crm.fetchWhatsAppInbox(scope, filter, q.trim() || null), { key: `wa|${scope}|${filter}|${q}`, intervalMs: 15_000 });
  const data = list.data || {};
  const items = Array.isArray(data.items) ? data.items : [];
  const live = data.live === true;
  const provider = data.provider === "twilio" ? "twilio" : "meta";

  return (
    <div data-whatsapp-inbox="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {data.disconnected && (
        <p role="alert" data-wa-disconnected="" className="shrink-0 border-b border-[var(--a-line)] bg-[var(--a-duebg)] px-3 py-2 text-[13px] font-semibold text-[var(--a-due)]">
          {disconnectedWords(data)}
        </p>
      )}
      {list.data && !live && (
        <p role="status" data-wa-not-live="" className="shrink-0 border-b border-[var(--a-line)] bg-[var(--a-well)] px-3 py-2 text-[13px] font-semibold text-[var(--a-ink)]">
          The WhatsApp inbox is switched off: replies are off here. An admin switches it on in Automations › Health.
        </p>
      )}
      <div className="flex min-h-0 min-w-0 flex-1">
        <section aria-label="WhatsApp chats" className={`flex min-h-0 w-full min-w-0 flex-col border-r border-[var(--a-line)] min-[900px]:w-[320px] min-[900px]:shrink-0 ${openId ? "max-[899px]:hidden" : ""}`}>
          <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--a-line)] p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span role="group" aria-label="Whose chats" className="flex rounded-lg border-[1.5px] border-[var(--a-rule)] p-0.5">
                {[["everyone", "Everyone"], ["mine", "Mine"]].map(([v, w]) => (
                  <button key={v} type="button" aria-pressed={scope === v} onClick={() => setScope(v)}
                    className={`h-8 rounded-md px-2.5 text-[12.5px] font-semibold ${scope === v ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{w}</button>
                ))}
              </span>
              {FILTERS.map(([v, w]) => (
                <button key={v} type="button" aria-pressed={filter === v} onClick={() => setFilter(v)}
                  className={`min-h-8 rounded-full border px-2.5 text-[12px] font-semibold ${filter === v ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)]"} ${FOCUS}`}>{w}</button>
              ))}
            </div>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search WhatsApp" placeholder="Search WhatsApp…"
              className="min-h-10 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px]" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.loading ? <LateSkeleton rows={5} label="Loading chats" />
              : list.error ? <div className="p-3"><ScreenError title="Chats didn’t load." error={list.error} onRetry={() => list.refetch()} /></div>
                : !live && items.length === 0 ? (
                  <div data-wa-prelaunch="" className="flex flex-col gap-2 p-4 text-[14px]">
                    <b>WhatsApp moves into Admin on launch day</b>
                    <span className="text-[var(--a-text2)]">Until then keep using the phone. The chats you export are imported here before launch, matched to their cards.</span>
                  </div>
                ) : items.length === 0 ? <p className="p-4 text-[14px] text-[var(--a-text2)]">{filter === "needs_reply" ? "No chats need a reply" : "No WhatsApp chats here yet"}</p>
                  : items.map((t) => (
                    <button key={t.id} type="button" data-wa-row={t.id} onClick={() => setOpenId(t.id)} aria-current={openId === t.id ? "true" : undefined}
                      className={`flex w-full min-w-0 flex-col gap-0.5 border-b border-[var(--a-line)] px-3 py-2.5 text-left ${openId === t.id ? "bg-[var(--a-well)] shadow-[inset_3px_0_0_var(--a-ink)]" : ""} ${FOCUS}`}>
                      <span className="text-[10.5px] font-bold uppercase tracking-wide text-[var(--a-text2)]">WhatsApp{t.record_id ? "" : " · Needs linking"}</span>
                      <span className="flex min-w-0 items-start gap-2">
                        <b className="min-w-0 flex-1 break-words text-[14px] text-[var(--a-ink)]">{t.name || t.number}</b>
                        <span className="shrink-0 text-[11.5px] text-[var(--a-text2)]">{whenShort(t.last_at)}</span>
                      </span>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--a-text2)]">{t.opted_out ? "STOP" : t.last || ""}</span>
                        {t.unread > 0 && <span className="min-w-[20px] rounded-full bg-[var(--color-brand-500)] px-1.5 text-center text-[11px] font-bold text-white">{t.unread}</span>}
                      </span>
                      <span className="text-[11.5px] text-[var(--a-text2)]">{t.assignee || "No owner"} · {windowWords(t.window_left_seconds, true)}</span>
                    </button>
                  ))}
          </div>
        </section>
        {openId ? <WhatsAppThread key={openId} threadId={openId} disconnected={!!data.disconnected} live={live} provider={provider} onBack={() => setOpenId(null)} onChanged={() => list.refetch({ quiet: true })} />
          : <div className="hidden min-w-0 flex-1 items-center justify-center p-6 text-[14px] text-[var(--a-text2)] min-[900px]:flex">Pick a chat.</div>}
      </div>
    </div>
  );
}

function WhatsAppThread({ threadId, disconnected, live, provider = "meta", onBack, onChanged }) {
  const { addToast } = useToast();
  const ws = useWorkspacePanels();
  const { people } = usePeopleDirectory();
  const read = useOpsPoll(() => crm.fetchWhatsAppThread(threadId), { key: `wa-thread|${threadId}`, intervalMs: 5_000 });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [making, setMaking] = useState(false);
  const scroller = useRef(null);
  const t = read.data?.thread || {};
  const card = read.data?.card || null;
  const msgs = useMemo(() => (Array.isArray(read.data?.messages) ? read.data.messages : []), [read.data]);
  const imported = msgs.filter((m) => m.imported);
  const liveMsgs = msgs.filter((m) => !m.imported);
  useEffect(() => { crm.markWhatsAppRead(threadId).then(() => onChanged?.()).catch((e) => console.error("[wa] read mark failed", e?.message)); }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; }, [msgs.length]);

  const windowOpen = Number(t.window_left_seconds || 0) > 0;
  // Outside the window a template is the only way: on Twilio only one with a Content SID can go.
  const tpls = useOpsPoll(() => crm.fetchWhatsAppTemplates(threadId), { key: `wa-tpl-any|${threadId}`, intervalMs: 600_000, enabled: !read.loading && !windowOpen });
  const noTemplate = provider === "twilio" && tpls.data && (Array.isArray(tpls.data.items) ? tpls.data.items.length : 0) === 0;
  const blocked = disconnected ? "Replies are off while WhatsApp is disconnected."
    : !live ? "WhatsApp moves into Admin on launch day."
      : t.opted_out ? "They wrote STOP. Do not contact them on WhatsApp."
        : card?.contact_rule === "do_not_contact" ? "This card says Do not contact." : "";

  const send = async (payload) => {
    setBusy(true);
    try {
      await crm.sendWhatsApp(threadId, payload);
      setText(""); setTplOpen(false); read.refetch({ quiet: true }); onChanged?.();
    } catch (e) {
      addToast({ variant: "error", title: "Not sent", description: errorWords(e) });
    } finally { setBusy(false); }
  };
  const viewMedia = async (m) => {
    try {
      const r = await crm.whatsAppMediaUrl(m.id);
      if (!r?.url) throw new Error("no url");
      openExternal(r.url);
    } catch (e) {
      addToast({ variant: "error", title: "Couldn’t open the file", description: errorWords(e) });
    }
  };
  // New card from this chat: a host card named from their WhatsApp name with the number on it, then linked.
  const makeCard = async () => {
    setMaking(true);
    try {
      const name = (t.profile_name || "").trim() || `WhatsApp ${t.number}`;
      const res = await crm.createRecord("hosts", { name, identifiers: [{ kind: "phone", value: t.number }] }, crm.newRequestKey());
      const rec = res?.status === "duplicate" ? res.existing : res?.record;
      if (!rec?.id) throw new Error("The server did not return the card.");
      await crm.linkWhatsApp(threadId, rec.id);
      read.refetch({ quiet: true }); onChanged?.();
      addToast({ variant: res?.status === "duplicate" ? "info" : "success", title: res?.status === "duplicate" ? `Already on ${rec.name}: linked to it` : `Card made: ${rec.name}` });
    } catch (e) {
      addToast({ variant: "error", title: "No card made", description: errorWords(e) });
    } finally { setMaking(false); }
  };
  const copyNumber = () => {
    navigator.clipboard?.writeText(t.number || "").then(() => addToast({ variant: "success", title: "Number copied", description: "Dial it in PressOne: the call logs itself." }))
      .catch(() => addToast({ variant: "error", title: "Couldn’t copy", description: t.number }));
  };

  if (read.loading) return <div className="min-w-0 flex-1"><LateSkeleton rows={6} label="Loading the chat" /></div>;
  if (read.error) return <div className="min-w-0 flex-1 p-3"><ScreenError title="This chat didn’t load." error={read.error} onRetry={() => read.refetch()} /></div>;
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <section aria-label={`Chat with ${t.name || t.number}`} data-wa-thread={threadId} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--a-line)] p-3">
          <span className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={onBack} className={`${BTN} min-[900px]:hidden`} aria-label="Back to chats">Back</button>
            <b className="min-w-0 flex-1 break-words text-[15px] text-[var(--a-ink)]">{t.name || t.number}</b>
          </span>
          <span className="text-[12.5px] text-[var(--a-text2)]">{t.number} · WhatsApp · {t.assignee ? `assigned to ${t.assignee}` : "No owner"}</span>
          <span className="flex flex-wrap items-center gap-1.5">
            <Chip tone={windowOpen ? "live" : "due"}>{windowWords(t.window_left_seconds)}</Chip>
            {t.opted_out && <Chip tone="due">STOP: do not contact on WhatsApp</Chip>}
            {pressOneCanCall(t.number) && <button type="button" data-wa-pressone="" onClick={copyNumber} className={BTN}>Call back on PressOne</button>}
            {!t.record_id && <button type="button" data-wa-link="" onClick={() => setLinkOpen(true)} className={BTN}>Link to a card</button>}
            {!t.record_id && <button type="button" data-wa-new-card="" disabled={making} onClick={makeCard} className={`${BTN} disabled:opacity-50`}>{making ? "Making the card…" : "New card from this chat"}</button>}
          </span>
        </header>
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-[var(--a-bg)] p-3">
          {msgs.length === 0 && <p className="text-[14px] text-[var(--a-text2)]">No messages yet.</p>}
          {imported.length > 0 && <Divider>Imported from the phone export</Divider>}
          {imported.map((m) => <Bubble key={m.id} m={m} onView={viewMedia} />)}
          {imported.length > 0 && liveMsgs.length > 0 && <Divider>From here the chat runs in Admin</Divider>}
          {liveMsgs.map((m) => <Bubble key={m.id} m={m} onView={viewMedia} onRetry={m.status === "failed" ? () => send(retryPayload(m)) : null} />)}
        </div>
        <footer className="shrink-0 border-t border-[var(--a-line)] p-2.5">
          {blocked ? <p data-wa-blocked="" className="text-[13px] font-semibold text-[var(--a-text2)]">{blocked}</p>
            : windowOpen ? (
              <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send({ kind: "text", body: text.trim() }); }}>
                <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Message ${t.name || t.number}`} placeholder={`Message ${t.name || t.number}`}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (text.trim() && !busy) void send({ kind: "text", body: text.trim() }); } }}
                  className="max-h-32 min-h-11 min-w-0 flex-1 resize-none rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] p-2.5 text-[14px]" />
                <button type="submit" disabled={busy || !text.trim()} className={`h-11 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-4 text-[14px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`}>{busy ? "Sending…" : "Send"}</button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 text-[13px] text-[var(--a-text2)]">{noTemplate ? "Outside the 24-hour window only an approved template can go. No approved Twilio template yet." : "Outside the 24-hour window only an approved template can go."}</span>
                <button type="button" data-wa-template="" disabled={noTemplate} title={noTemplate ? "No approved Twilio template yet" : undefined} onClick={() => setTplOpen(true)} className={`h-11 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-4 text-[14px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`}>Send a template</button>
              </div>
            )}
        </footer>
        {tplOpen && <TemplatePicker threadId={threadId} card={card} busy={busy} onClose={() => setTplOpen(false)} onSend={(tpl) => send({ kind: "template", template: tpl })} />}
        <CardPicker open={linkOpen} title="Link this chat to a card" onClose={() => setLinkOpen(false)}
          onPick={async (rec) => { await crm.linkWhatsApp(threadId, rec.id); setLinkOpen(false); read.refetch({ quiet: true }); onChanged?.(); addToast({ variant: "success", title: `Linked to ${rec.name}` }); }} />
      </section>
      <aside aria-label="The card" data-wa-context="" className="hidden w-[240px] shrink-0 flex-col gap-2 border-l border-[var(--a-line)] p-3 text-[13px] min-[1200px]:flex">
        {card ? (
          <>
            <b className="text-[14px] text-[var(--a-ink)]">{card.name}</b>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-[var(--a-text2)]">Stage</dt><dd>{card.stage || "—"}</dd>
              <dt className="text-[var(--a-text2)]">Owner</dt><dd>{card.owner || "No owner"}</dd>
              <dt className="text-[var(--a-text2)]">Grade</dt><dd>{card.grade || "Not graded"}</dd>
              <dt className="text-[var(--a-text2)]">Next</dt><dd className="break-words">{card.next_action || "—"}</dd>
            </dl>
            <button type="button" onClick={() => ws.open({ kind: card.pipeline === "creators" ? "creator" : "host", id: card.id })} className={BTN}>Open card</button>
            <label className="flex flex-col gap-1 font-semibold">Assign
              <select data-wa-assign="" value={t.assignee_email || ""} onChange={async (e) => {
                try { await crm.assignWhatsApp(threadId, e.target.value); read.refetch({ quiet: true }); onChanged?.(); }
                catch (err) { addToast({ variant: "error", title: "Not assigned", description: errorWords(err) }); }
              }} className="min-h-10 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] font-normal">
                <option value="">No owner</option>
                {people.map((p) => <option key={p.email} value={p.email}>{p.name || p.email}</option>)}
              </select>
            </label>
            <p className="text-[12px] text-[var(--a-text2)]">Every message here is also in the card’s History.</p>
          </>
        ) : (
          <>
            <p className="text-[var(--a-text2)]">This number is on no card yet. Link it to one, or make a card.</p>
            <button type="button" onClick={() => setLinkOpen(true)} className={BTN}>Link to a card</button>
            <button type="button" disabled={making} onClick={makeCard} className={`${BTN} disabled:opacity-50`}>New card from this chat</button>
          </>
        )}
      </aside>
    </div>
  );
}

function Divider({ children }) {
  return <p className="mx-auto my-2 w-fit rounded-lg border border-dashed border-[var(--a-rule)] px-3 py-1.5 text-center text-[12px] text-[var(--a-text2)]">{children}</p>;
}

/** Retry a failed send: a template goes again with its own stored language (and its SID on Twilio). */
function retryPayload(m) {
  if (m.template) return { kind: "template", template: { name: m.template, language: m.template_language || "en" } };
  return { kind: "text", body: m.body?.replace(/\n\n[^\n]+$/, "") || "" };
}

function Bubble({ m, onRetry, onView }) {
  const ours = m.direction === "outbound";
  if (m.kind === "call" || m.kind === "system") return <Divider>{m.body || "Call"} · {whenShort(m.at)}</Divider>;
  const state = ours && !m.imported ? sendStateWords(m.status) : null;
  return (
    <div className={`my-1.5 flex ${ours ? "justify-end" : "justify-start"}`}>
      <div data-wa-bubble={m.direction} className={`max-w-[80%] rounded-xl border-[1.5px] px-3 py-2 text-[14px] ${ours ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-rule)] bg-[var(--a-panel)] text-[var(--a-ink)]"}`}>
        {m.imported && m.author && <span className="block text-[11.5px] font-semibold opacity-80">{m.author}</span>}
        {m.template && <span className="block text-[11.5px] font-semibold opacity-80">Template · {m.template_label || m.template}</span>}
        <span className="whitespace-pre-wrap break-words">{m.body || (m.has_media ? "Photo or file" : "")}</span>
        {m.has_media && onView && <button type="button" data-wa-view={m.id} onClick={() => onView(m)} className={`mt-1 block rounded-md border border-current px-2 py-0.5 text-[12px] font-semibold ${FOCUS}`}>View</button>}
        <span className="mt-1 flex items-center justify-end gap-1.5 text-[11px] opacity-80">
          {whenShort(m.at)}
          {state && <span data-wa-state={m.status || "sending"} className={state.pill ? "rounded-full bg-[var(--a-panel)] px-1.5 text-[var(--a-ink)]" : ""}>{state.mark}</span>}
        </span>
        {m.status === "failed" && (
          <span className="mt-1 flex flex-wrap items-center gap-2 text-[12px]">
            <span>Not sent: {m.error || "No reason was given."}</span>
            {onRetry && <button type="button" onClick={onRetry} className={`rounded-md border border-current px-2 py-0.5 font-semibold ${FOCUS}`}>Retry</button>}
          </span>
        )}
      </div>
    </div>
  );
}

function TemplatePicker({ threadId, card, busy, onClose, onSend }) {
  const read = useOpsPoll(() => crm.fetchWhatsAppTemplates(threadId), { key: `wa-tpl|${threadId}`, intervalMs: 600_000 });
  const items = Array.isArray(read.data?.items) ? read.data.items : [];
  const [pick, setPick] = useState(null);
  const twilio = read.data?.provider === "twilio";
  const country = priceCountryWords(read.data?.country);
  return (
    <div role="dialog" aria-modal="true" aria-label="Send a template" className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--a-scrim)] p-3 min-[600px]:items-center" onClick={onClose}>
      <div className="flex max-h-[85dvh] w-full max-w-[480px] flex-col gap-3 overflow-y-auto rounded-xl bg-[var(--a-panel)] p-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-[16px] font-semibold text-[var(--a-ink)]">Send a template</h3>
        <p className="text-[13px] text-[var(--a-text2)]">
          {twilio ? "Approved WhatsApp templates." : "Meta-approved templates."}{country ? ` Price per message for ${country}.` : ""} Filled from {card?.name || "the chat"}.
        </p>
        {read.loading ? <LateSkeleton rows={3} label="Loading templates" /> : read.error ? <ScreenError title="Templates didn’t load." error={read.error} onRetry={() => read.refetch()} />
          : items.length === 0 ? <p className="text-[14px] text-[var(--a-text2)]">{twilio ? "No approved Twilio template yet." : "No approved templates yet. They appear here once Meta approves them."}</p>
            : items.map((tpl) => (
              <button key={`${tpl.name}:${tpl.language}`} type="button" data-wa-tpl={tpl.name} aria-pressed={pick?.name === tpl.name} onClick={() => setPick(tpl)}
                className={`flex flex-col items-start gap-1 rounded-lg border-[1.5px] p-3 text-left ${pick?.name === tpl.name ? "border-[var(--a-ink)]" : "border-[var(--a-line)]"} ${FOCUS}`}>
                <span className="flex w-full flex-wrap items-center gap-2"><b className="flex-1 text-[14px]">{tpl.name.replace(/_/g, " ")}</b><Chip>{tpl.category || "marketing"}</Chip>{tpl.price_usd != null && <Chip tone="ink">${Number(tpl.price_usd).toFixed(4)}</Chip>}</span>
                <span className="text-[12.5px] text-[var(--a-text2)]">{previewOf(tpl, card)}</span>
              </button>
            ))}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={BTN}>Cancel</button>
          <button type="button" disabled={!pick || busy} onClick={() => onSend({ name: twilio ? pick.content_sid : pick.name, language: pick.language, params: card?.name ? [card.name] : [] })}
            className={`h-11 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-4 text-[14px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`}>{busy ? "Sending…" : "Send template"}</button>
        </div>
      </div>
    </div>
  );
}

function previewOf(tpl, card) {
  const body = Array.isArray(tpl.body) ? tpl.body.find((c) => String(c?.type).toUpperCase() === "BODY")?.text : null;
  return String(body || "The approved words.").replace(/\{\{1\}\}/g, card?.name || "{{1}}");
}
