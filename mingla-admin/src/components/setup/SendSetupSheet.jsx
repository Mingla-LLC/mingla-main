// Issue #4847 B2 (design screen 11): Send setup request — one click, with the exact preview.
//   Pack from the card's ICP and variant (changeable); the items it asks for, optional ones switchable, items already
//   on Mingla shown and not asked; Send by Email, WhatsApp or Both, each blocked with its reason (no email, bounced,
//   Do not contact, Warm intro only, STOP, WhatsApp not switched on: then "Open in WhatsApp" with the words written
//   in); From (the email senders); the server's own render (Email · Desktop, Email · Phone, WhatsApp). A blank merge
//   field blocks Send; a send key made when the sheet opens means a second click never sends twice.
//   #4847 M38: Signature beside From (the same picker as the card email): any address the person may send from, or
//   none; it follows From until picked; the preview shows it; the request keeps it for its reminders.
//   #4847 M40 (Seth 13 Dec: "see how the normal email is as well"): the Email part is the same composer as the card
//   email: two columns, the From and Signature row, an editable Subject, Headline and words with the setup link and
//   checklist as one locked block between them, and the live preview on the right (Desktop, Mobile, WhatsApp).
//   "Reset to the template's words" when edited; another pack asks "Discard your changes to the template?" first.
//   The edited words go with the send (kept on the request); reminders keep the pack's own reminder words.
import { useEffect, useRef, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { blockId } from "../../lib/emailDocument";
import { canSend, channelChoices, reminderHelp, SECTION_WORDS, SETUP_TOKENS } from "../../lib/setupModel";
import { copyDraft, DISCARD_WORDS, draftHasWords, isEdited, liveOverrides, setupOverrides, templateDraft, withSides } from "../../lib/emailTemplateModel";
import { announceSetupChange, previewSetupRequest, sendSetupRequest } from "../../services/setupService";
import { FOCUS } from "../work/WorkKit";
import { SignaturePicker } from "../work/SignaturePicker";
import { EmailPreviewPane } from "../work/EmailPreviewPane";
import { EmailBodyEditor } from "../email/EmailBodyEditor";
import { TokenLine } from "../email/TokenLine";
import { CARD_TOKEN_DEFS, SETUP_LINK_DEF, tokenMenu } from "../../lib/mergeTokens";
import { listCardSignatures } from "../../services/adminSendEmailService";
import { effectiveSignature, SIGNATURE_AUTO, signatureOptions, signatureParam } from "../../lib/emailThreadModel";
import { openExternal } from "../../lib/openExternal";

const PILL = (on) => `min-h-9 whitespace-nowrap rounded-md px-3 text-[13px] font-semibold disabled:opacity-40 ${on ? "bg-[var(--a-panel)] text-[var(--a-ink)] shadow-sm" : "text-[var(--a-text2)]"} ${FOCUS}`;

export function SendSetupSheet(props) {
  return props.open ? <SendSetupForm {...props} /> : null;
}

function SendSetupForm({ recordId, name, onClose, onSent }) {
  const { addToast } = useToast();
  const editorRef = useRef(null);
  const [packId, setPackId] = useState(null);
  const [off, setOff] = useState([]);
  const [on, setOn] = useState([]);
  const [from, setFrom] = useState("");
  const [sigPicked, setSigPicked] = useState(SIGNATURE_AUTO);
  const [sigList, setSigList] = useState(null);
  const [picked, setPicked] = useState(null); // null until the server says the default
  const [tab, setTab] = useState("desktop");
  const [view, setView] = useState({ loading: true });
  const [sendKey] = useState(() => blockId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // #4847 M40: the words, loaded from the pack (base) and editable here.
  const [base, setBase] = useState(null); // { for: pack id, draft } once the pack's words loaded
  const [subject, setSubject] = useState("");
  const [headline, setHeadline] = useState("");
  const [doc, setDoc] = useState([]);
  const [typed, setTyped] = useState(0);
  const [ask, setAsk] = useState(null); // { packId } while "Discard your changes to the template?" is asked
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    listCardSignatures().then((r) => { if (live) setSigList(r?.signatures || []); }).catch(() => { if (live) setSigList([]); });
    return () => { live = false; };
  }, []);

  const words = () => (editorRef.current ? editorRef.current.flush(doc) : doc);
  const current = (document = doc) => ({ subject, headline, doc: document });
  const show = (d) => { setSubject(d.subject); setHeadline(d.headline); setDoc(d.doc); setTyped((n) => n + 1); };

  useEffect(() => {
    const n = ++seq.current;
    const loaded = base && base.for === packId;
    const t = setTimeout(() => {
      setView((v) => (v.data ? { ...v, loading: true } : v));
      previewSetupRequest({ recordId, packId, off, on, from: from || null, signature: signatureParam(sigPicked), words: loaded ? liveOverrides(current(words()), base.draft) : null })
        .then((data) => {
          if (n !== seq.current) return;
          setView({ data });
          if (!packId) setPackId(data.pack.id);
          if (!from && data.from_address) setFrom(data.from_address);
          setPicked((cur) => cur ?? (data.default_channels || []));
          // The pack's words load once per pack, then stay the person's to edit.
          if (data.words && (!base || base.for !== data.pack.id)) {
            const b = templateDraft(data.words);
            setBase({ for: data.pack.id, draft: b });
            show(copyDraft(b));
          }
        })
        .catch((e) => { if (n === seq.current) setView((v) => ({ data: v.data, error: errorWords(e) })); });
    }, loaded ? 600 : 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordId, packId, off, on, from, sigPicked, subject, headline, doc, typed]);

  const d = view.data;
  // #4847 M44: Insert shows what each short code reads on this card (the preview's values).
  const menu = d?.tokens ? tokenMenu([...CARD_TOKEN_DEFS, SETUP_LINK_DEF], { ...d.tokens, setup_link: "their own setup page" }) : SETUP_TOKENS;
  const ch = channelChoices(d?.channels);
  const items = d?.items || [];
  const asked = items.filter((i) => i.asked && i.kind !== "pointer");
  const counted = items.filter((i) => i.kind !== "pointer");
  const byEmail = (picked || []).includes("email");
  const edited = !!base && isEdited(current(), base.draft);
  const wordsReady = !byEmail || (subject.trim().length > 0 && headline.trim().length > 0 && draftHasWords(doc));
  const ready = canSend({ pack: d?.pack, channels: d?.channels, picked: picked || [], blanks: d?.email?.blanks, from }) && wordsReady && !!base;
  const firstName = d?.tokens?.first_name || name;
  const grouped = ["page", "offering", "team"].map((s) => ({ s, list: items.filter((i) => i.section === s) })).filter((g) => g.list.length);

  const toggle = (item) => {
    const isOn = item.asked;
    if (isOn) { setOn((x) => x.filter((k) => k !== item.key)); setOff((x) => [...new Set([...x, item.key])]); }
    else { setOff((x) => x.filter((k) => k !== item.key)); setOn((x) => [...new Set([...x, item.key])]); }
  };
  const setChannels = (which) => setPicked(which === "both" ? ["email", "whatsapp"] : [which]);
  const mode = (picked || []).length === 2 ? "both" : (picked || [])[0] || "";
  // Another pack brings its own words: edited words ask once first.
  const pickPack = (id, confirmed = false) => {
    if (!confirmed && edited) { setAsk({ packId: id }); return; }
    setAsk(null); setOff([]); setOn([]); setPackId(id);
  };

  const send = async () => {
    const document = words();
    setDoc(document);
    setBusy(true); setError("");
    try {
      const r = await sendSetupRequest({ recordId, packId: d.pack.id, off, on, channels: picked, from: from || null, signature: signatureParam(sigPicked), sendKey,
        words: byEmail ? setupOverrides(current(document), base.draft) : null });
      if (r.wa_url) openExternal(r.wa_url);
      addToast({ variant: "success", title: `Setup request sent to ${firstName}`,
        description: `${r.wa_url ? "WhatsApp opened with the words written in: press send there. " : ""}${r.warning ? `${r.warning} ` : ""}The link is on the card's Setup strip.` });
      announceSetupChange(recordId);
      onSent?.(r); onClose();
    } catch (e) {
      setError(e?.body?.error === "already_sent" ? "This setup request was already sent. It is on the card's History." : errorWords(e));
    } finally { setBusy(false); }
  };

  const FIELD = `min-h-11 w-full rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px] font-normal text-[var(--a-ink)] ${FOCUS}`;
  const LABEL = "flex min-w-0 flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]";
  const whatsapp = d && (
    <div data-setup-wa-preview="" className="flex min-h-[300px] flex-col justify-end gap-2 rounded-xl border border-[var(--a-line)] bg-[var(--a-well)] p-3">
      <div className="max-w-[300px] self-start whitespace-pre-wrap break-words rounded-lg bg-[var(--a-panel)] px-3 py-2 text-[13px] text-[var(--a-ink)] shadow-sm">
        {d.whatsapp.text.split("\n\nOpen setup page:")[0]}
        <span className="mt-2 block border-t border-[var(--a-line)] pt-2 text-center font-semibold text-[var(--a-ink)] underline">Open setup page</span>
      </div>
      <p className="text-[12px] text-[var(--a-text2)]">Template “{d.whatsapp.template}” · {d.channels.whatsapp.template_state.replace(/_/g, " ")}{ch.whatsapp.manual ? " · sent by hand from WhatsApp for now" : ""}. WhatsApp sends these approved words, not the email's.</p>
    </div>
  );

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Send setup request · ${name}`} size="xl">
      <ModalBody>
        {view.loading && !d ? <div role="status" className="flex items-center gap-2 text-[13px] text-[var(--a-text2)]"><Spinner size="xs" /> Getting the pack…</div>
          : view.error && !d ? <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{view.error}</p> : (
          <div data-setup-send="" className="grid min-w-0 gap-5 pb-2 text-[14px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
            <div data-setup-compose="" className="flex min-w-0 flex-col gap-3">
              <label className={LABEL}>Pack
                <select data-setup-pack="" value={packId || ""} disabled={busy} onChange={(e) => pickPack(e.target.value)} className={FIELD}>
                  {(d.packs || []).map((p) => <option key={p.id} value={p.id}>{p.label}{p.suggested ? " · from ICP" : ""}{p.live ? ` · v${p.version}` : " · draft"}</option>)}
                </select>
              </label>
              {ask && (
                <div data-setup-discard="" role="alertdialog" aria-label={DISCARD_WORDS} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-[var(--a-line)] bg-[var(--a-well)] px-3 py-2">
                  <p className="min-w-0 flex-1 text-[13px] font-semibold text-[var(--a-ink)]">{DISCARD_WORDS}</p>
                  <Button variant="secondary" className="min-h-9 whitespace-nowrap" onClick={() => setAsk(null)}>Keep editing</Button>
                  <Button className="min-h-9 whitespace-nowrap" onClick={() => pickPack(ask.packId, true)}>Discard changes</Button>
                </div>
              )}
              {d.pack.draft_only && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{d.pack.label} is still a draft. Publish it in Work › Settings › Setup packs first.</p>}
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="text-[13px] font-semibold text-[var(--a-ink)]">Asking for · {asked.length} of {counted.length}</p>
                <div className="flex max-h-48 min-w-0 flex-col overflow-y-auto rounded-lg border border-[var(--a-line)]">
                  {grouped.map((g) => (
                    <div key={g.s} className="min-w-0 border-b border-[var(--a-line)] px-3 py-2 last:border-b-0">
                      <p className="text-[12px] font-semibold uppercase tracking-wide text-[var(--a-text2)]">{SECTION_WORDS[g.s]}</p>
                      {g.list.map((i) => (
                        <label key={i.key} data-setup-item={i.key} className="flex min-h-9 min-w-0 items-center gap-2 text-[13px]">
                          <input type="checkbox" checked={!!i.asked} disabled={busy || i.on_mingla || i.required} onChange={() => toggle(i)} className="h-4 w-4" />
                          <span className="min-w-0 flex-1 truncate">{i.label}</span>
                          <span className="shrink-0 text-[12px] text-[var(--a-text2)]">{i.on_mingla ? "On Mingla" : i.required ? "Needed" : i.asked ? "Optional" : "Optional · off"}</span>
                        </label>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="text-[13px] font-semibold text-[var(--a-ink)]">Send by</p>
                <div role="radiogroup" aria-label="Send by" className="flex w-fit rounded-lg bg-[var(--a-well)] p-1">
                  <button type="button" role="radio" aria-checked={mode === "email"} disabled={!ch.email.can || busy} onClick={() => setChannels("email")} className={PILL(mode === "email")}>Email</button>
                  <button type="button" role="radio" aria-checked={mode === "whatsapp"} disabled={!ch.whatsapp.can || busy} onClick={() => setChannels("whatsapp")} className={PILL(mode === "whatsapp")}>WhatsApp</button>
                  <button type="button" role="radio" aria-checked={mode === "both"} disabled={!ch.email.can || !ch.whatsapp.can || busy} onClick={() => setChannels("both")} className={PILL(mode === "both")}>Both</button>
                </div>
                {!ch.email.can && <p data-blocked="email" className="text-[12.5px] text-[var(--a-text2)]">Email: {ch.email.why}</p>}
                {ch.whatsapp.why && <p data-blocked="whatsapp" className="text-[12.5px] text-[var(--a-text2)]">WhatsApp: {ch.whatsapp.why}</p>}
                {ch.whatsapp.can && !ch.whatsapp.manual && <p className="text-[12.5px] text-[var(--a-text2)]">WhatsApp sends the approved template “{d.whatsapp.template}”{d.channels.whatsapp.price_usd ? ` · about $${d.channels.whatsapp.price_usd} a message` : ""}.</p>}
              </div>
              {byEmail && (
                <>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                    <label className={LABEL}>From
                      {(d.senders || []).length === 0 ? <span role="alert" className="font-normal text-[var(--color-error-700)]">{d.from_error || "There is no address you can send from."}</span> : (
                        <select data-setup-from="" value={from} disabled={busy} onChange={(e) => setFrom(e.target.value)} className={FIELD}>
                          {d.senders.map((s) => <option key={s.address} value={s.address}>{s.name} &lt;{s.address}&gt;</option>)}
                        </select>
                      )}
                    </label>
                    {(d.senders || []).length > 0 && (
                      <SignaturePicker idPrefix={`setup-${recordId}`} options={signatureOptions(sigList, d.senders)} picked={sigPicked} from={from} onPick={setSigPicked} disabled={busy} loading={sigList === null} />
                    )}
                  </div>
                  <p className="break-words text-[12.5px] text-[var(--a-text2)]">To <b className="font-semibold text-[var(--a-ink)]">{d.to || "no email"}</b> · sent from Gmail as that address, so replies come back to it.</p>
                  <div className={LABEL}><span>Subject</span>
                    <TokenLine data-setup-subject="" label="Subject" value={subject} maxLength={200} readOnly={busy} onChange={setSubject} tokens={menu} fallbacks placeholder="What it's about" className={FIELD} />
                  </div>
                  <div className={LABEL}><span>Headline</span>
                    <TokenLine data-setup-headline="" label="Headline" value={headline} maxLength={200} readOnly={busy} onChange={setHeadline} tokens={menu} fallbacks placeholder="The big line at the top"
                      data-help="The large serif line at the top of the setup email." className={FIELD} />
                  </div>
                  <div data-setup-write="" className="min-w-0" onInput={() => setTyped((n) => n + 1)}>
                    <EmailBodyEditor ref={editorRef} value={doc} onChange={(next) => setDoc((cur) => withSides(typeof next === "function" ? next(cur) : next))} tokens={menu} fallbacks noDivider />
                  </div>
                  {edited && (
                    <button type="button" data-setup-reset="" onClick={() => show(copyDraft(base.draft))} className={`inline-flex min-h-9 items-center self-start whitespace-nowrap text-[13px] font-semibold text-[var(--a-ink)] underline ${FOCUS}`}>Reset to the template's words</button>
                  )}
                  <p className="text-[12px] text-[var(--a-text2)]">Your changes go with this email only. Insert adds a short code from the card, shown with what it reads here; a blank one stops the send unless you click it and give words to use instead. {reminderHelp(d.reminders)}</p>
                </>
              )}
              {d.reminders?.days?.length > 0 && <p className="text-[12.5px] text-[var(--a-text2)]">Reminders on day {d.reminders.days.join(" and day ")}{d.reminders.call_day ? `, a call task on day ${d.reminders.call_day}` : ""} · they stop when {firstName} replies.</p>}
            </div>
            <EmailPreviewPane p={{ subject: d.email.subject, from: d.from, to: d.to, html: d.email.html, blanks: d.email.blanks, signature: d.signature, signature_address: d.signature_address, gmail_connected: d.gmail_connected }}
              from={from} to={d.to || "no email"} subject={subject} sigAddress={effectiveSignature(sigPicked, from)}
              view={tab} onView={setTab} loading={!!view.loading} error={view.error} whatsapp={whatsapp} waiting="Getting the pack…" />
          </div>
        )}
        {error && <p role="alert" className="mt-2 text-[13px] text-[var(--color-error-700)]">{error}</p>}
      </ModalBody>
      <ModalFooter>
        <span className="mr-auto hidden text-[12.5px] text-[var(--a-text2)] sm:inline">Makes a new link (the old one stops) · logged in History</span>
        <Button variant="secondary" className="min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button data-setup-send-button="" className="min-h-11 whitespace-nowrap" disabled={!ready || busy} onClick={send}>
          {busy ? "Sending…" : mode === "whatsapp" && ch.whatsapp.manual ? "Open in WhatsApp" : `Send to ${firstName}`}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
