// Issue #4847 E6 (S6.1c, S25): Email on a card goes out through Gmail, from a Mingla address, and is
// tracked on the card.
//   - From: only what this person may use: their own usemingla.com address, or a shared one an admin
//     switched on in Work › Settings › Email senders. Never someone else's (the server checks it again).
//   - The words: the same rich editor as Communications › Email (EmailBodyEditor), with the card's
//     {first_name}, {card_name}, {city} and {owner_first_name}. A blank one stops the send.
//   - Preview: the server renders exactly what will go (From, To, subject, the words and the sender's Gmail
//     signature), blanks marked, in a sandboxed frame with Desktop and Mobile, like the campaign composer.
//   - A send key made when the sheet opens means a second click can never send the email twice.
//   - "Use my mail app" still opens the person's own mail (untracked).
//   - #4847 M38: Signature beside From (SignaturePicker): the Gmail signature of any address the person may send
//     from, or none; it follows From until picked by hand; the preview shows exactly the one that goes.
//   - Seth 13 Dec: the preview sits on the right and follows the words live (a short pause after typing), in an
//     inbox-style frame scaled to fit, Desktop or Mobile; nothing is cut off.
//   - #4847 M38: as a Reply (replyTo, from the email thread panel) the subject is the thread's "Re: …" and the
//     server sends it in the same Gmail thread.
import { useEffect, useRef, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../../context/ToastContext";
import { listCardSignatures, previewCardEmail, sendCardEmail } from "../../services/adminSendEmailService";
import { fetchEmailSenders } from "../../services/crmService";
import { EmailBodyEditor } from "../email/EmailBodyEditor";
import { blockId, textBlock } from "../../lib/emailDocument";
import { FOCUS } from "./WorkKit";
import { CARD_EMAIL_TOKENS, fromOptions, hasWords } from "../../lib/cardEmailModel";
import { CARD_EMAIL_TEMPLATES } from "../../lib/setupModel";
import { askSetupSend } from "../../services/setupService";
import { SignaturePicker } from "./SignaturePicker";
import { effectiveSignature, replySubject, SIGNATURE_AUTO, signatureOptions, signatureParam, signaturePreviewWords } from "../../lib/emailThreadModel";

const PILL = (on) => `min-h-9 rounded-md px-3 text-[13px] font-semibold ${on ? "bg-[var(--a-panel)] text-[var(--a-ink)] shadow-sm" : "text-[var(--a-text2)]"} ${FOCUS}`;

/** Mounted fresh each time it opens, so every email starts blank with its own send key. */
export function CardEmailSheet(props) {
  return props.open ? <CardEmailForm {...props} /> : null;
}

function CardEmailForm({ recordId, pipeline, email, name, onClose, onSent, replyTo = null }) {
  const { addToast } = useToast();
  const editorRef = useRef(null);
  const previewSeq = useRef(0);
  const [subject, setSubject] = useState(() => (replyTo ? replySubject(replyTo.subject) : ""));
  const [sigPicked, setSigPicked] = useState(SIGNATURE_AUTO);
  const [sigList, setSigList] = useState(null); // null: loading; [] when it didn't load
  const [doc, setDoc] = useState(() => [textBlock()]);
  const [from, setFrom] = useState("");
  const [senders, setSenders] = useState(null); // null: loading; { options, error }
  const [typed, setTyped] = useState(0); // bumps on every keystroke in the editor, so the preview follows live
  const [view, setView] = useState("desktop");
  const [preview, setPreview] = useState(null); // { loading } | { data } | { error }
  const [sendKey] = useState(() => blockId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetchEmailSenders()
      .then((r) => {
        if (!live) return;
        const options = fromOptions(r);
        setSenders({ options });
        // A reply starts From the mailbox our side of the thread used (so Gmail keeps it in that thread), when allowed.
        const same = replyTo?.from && options.find((o) => o.address === replyTo.from);
        setFrom(same ? same.address : options[0]?.address || "");
      })
      .catch(() => { if (live) setSenders({ options: [], error: "The From addresses didn't load. Close this and try again." }); });
    listCardSignatures()
      .then((r) => { if (live) setSigList(r?.signatures || []); })
      .catch(() => { if (live) setSigList([]); });
    return () => { live = false; };
  }, []);

  const words = () => (editorRef.current ? editorRef.current.flush(doc) : doc);
  // The server renders exactly what would go for this card and this From (the words as they are now).
  const loadPreview = (document, address, sig = sigPicked) => {
    if (!address) return;
    const seq = ++previewSeq.current;
    setPreview({ loading: true });
    previewCardEmail({ recordId, pipeline, subject: subject.trim(), document, from: address, signature: signatureParam(sig), replyTo: replyTo?.id || null })
      .then((data) => { if (seq === previewSeq.current) setPreview({ data }); })
      .catch((e) => { if (seq === previewSeq.current) setPreview({ error: e?.words || "The preview didn't load. Try again." }); });
  };

  const options = senders?.options || [];
  const ok = subject.trim().length > 0 && hasWords(doc) && !!from && !busy;
  // Live preview: a short pause after any change (words, subject, From, signature) renders it again.
  useEffect(() => {
    if (!from) return undefined;
    const t = setTimeout(() => loadPreview(words(), from, sigPicked), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, typed, subject, from, sigPicked]);
  const pickFrom = (address) => setFrom(address);
  const pickSignature = (value) => setSigPicked(value);
  const sigOptions = signatureOptions(sigList, options);
  const send = async () => {
    const document = words();
    setDoc(document);
    if (!hasWords(document)) { setError("Write the email first."); return; }
    setBusy(true); setError("");
    try {
      const r = await sendCardEmail({ recordId, pipeline, subject: subject.trim(), document, from, sendKey, signature: signatureParam(sigPicked), replyTo: replyTo?.id || null });
      addToast({ variant: "success", title: `${replyTo ? "Reply sent" : "Sent"} to ${r.to}`, description: replyTo ? "In the same thread, from Gmail. It is in the card's History." : "From your Gmail. It is on the card's History; opens and clicks show there." });
      onSent?.(); onClose();
    } catch (e) {
      setError(e?.words || "The email didn't go. Nothing was sent; try again.");
    } finally { setBusy(false); }
  };
  const p = preview?.data;
  const FIELD = `min-h-11 w-full rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px] font-normal ${FOCUS}`;
  const LABEL = "flex min-w-0 flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]";
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={replyTo ? `Reply to ${name}` : `Email ${name}`} size="xl">
      <ModalBody>
        <div data-card-email="" className="grid min-w-0 gap-5 pb-2 text-[14px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
          {/* Write: the left column. */}
          <div data-card-email-compose="" className="flex min-w-0 flex-col gap-3">
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className={LABEL}>From
                {senders === null ? <span className="flex min-h-10 items-center gap-2 text-[13px] font-normal text-[var(--a-text2)]"><Spinner size="xs" /> Loading your addresses…</span>
                  : options.length === 0 ? <span role="alert" className="text-[13px] font-normal text-[var(--color-error-700)]">{senders.error || "There is no address you can send from. Ask an admin to add one in Work › Settings › Email senders."}</span>
                  : (
                    <select data-card-email-from="" value={from} onChange={(e) => pickFrom(e.target.value)} disabled={busy}
                      data-help="Who the email comes from. Your own Mingla address, or a shared one an admin set up for everyone (like info@). You can never send as someone else. Your Gmail signature for that address is added."
                      className={`${FIELD} text-[var(--a-ink)]`}>
                      {options.map((o) => <option key={o.address} value={o.address}>{o.label}</option>)}
                    </select>
                  )}
              </label>
              {options.length > 0 && <SignaturePicker idPrefix={`card-${recordId}`} options={sigOptions} picked={sigPicked} from={from} onPick={pickSignature} disabled={busy} loading={sigList === null} />}
            </div>
            <p className="break-words text-[12.5px] text-[var(--a-text2)]">To <b className="font-semibold text-[var(--a-ink)]">{email}</b> · sent from Gmail as that address, so replies come back to it. Opens and clicks show on the card.</p>
            {pipeline !== "creators" && !replyTo && (
              <label className={LABEL}>Use a template
                {/* #4847 B2: a template that needs its own link (the setup request) opens its own sheet. */}
                <select data-card-email-template="" value="" disabled={busy}
                  onChange={(e) => { const t = CARD_EMAIL_TEMPLATES.find((x) => x.id === e.target.value); if (t?.id === "setup_request") { onClose(); askSetupSend(recordId); } }}
                  className={`${FIELD} text-[var(--a-ink)]`}>
                  <option value="">None, write it yourself</option>
                  {CARD_EMAIL_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.label}: {t.help}</option>)}
                </select>
              </label>
            )}
            <label className={LABEL}>Subject
              <input data-card-email-subject="" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} readOnly={!!replyTo} placeholder="What it's about"
                data-help={replyTo ? "A reply keeps the thread's subject, so it stays one conversation in Gmail and in their mail app." : undefined}
                className={`${FIELD} text-[var(--a-ink)] read-only:text-[var(--a-text2)]`} />
            </label>
            {replyTo && <p data-card-email-reply="" className="text-[12.5px] text-[var(--a-text2)]">Replying in the same thread. It goes to {email} and shows as one conversation in Gmail and on the card.</p>}
            <div data-card-email-write="" className="min-w-0" onInput={() => setTyped((n) => n + 1)}>
              <EmailBodyEditor ref={editorRef} value={doc} onChange={(next) => setDoc((cur) => (typeof next === "function" ? next(cur) : next))} tokens={CARD_EMAIL_TOKENS} />
            </div>
            <p className="text-[12px] text-[var(--a-text2)]">Insert adds {"{first_name}"}, {"{card_name}"}, {"{city}"} or {"{owner_first_name}"} from the card. A blank one stops the send.</p>
            {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
          </div>

          {/* Preview: the right column, live, sticky while the words scroll. */}
          <section data-card-email-preview-pane="" aria-label="Preview" className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-0 lg:self-start">
            <div className="flex min-h-9 items-center gap-2">
              <h3 data-card-email-preview="" className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--a-text2)]"
                data-help="See exactly what they will get: From, To, subject, your words with the card's details filled in, and your Gmail signature. A missing detail is highlighted.">Preview</h3>
              {preview?.loading && <Spinner size="xs" />}
              <div className="ml-auto flex rounded-lg bg-[var(--a-well)] p-1">
                <button type="button" aria-label="Desktop preview" aria-pressed={view === "desktop"} onClick={() => setView("desktop")} className={PILL(view === "desktop")}><Monitor aria-hidden="true" className="h-4 w-4" /></button>
                <button type="button" aria-label="Mobile preview" aria-pressed={view === "mobile"} onClick={() => setView("mobile")} className={PILL(view === "mobile")}><Smartphone aria-hidden="true" className="h-4 w-4" /></button>
              </div>
            </div>
            <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--a-line)] bg-[var(--a-panel)] shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
              {/* The inbox header: how it lands. */}
              <div className="flex min-w-0 items-start gap-3 border-b border-[var(--a-line)] px-4 py-3">
                <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--a-ink)] text-[14px] font-semibold text-[var(--a-panel)]">{(p?.from || from || "M").replace(/^"?/, "").charAt(0).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold text-[var(--a-ink)]">{p?.subject || subject.trim() || "(no subject)"}</p>
                  <p className="truncate text-[12.5px] text-[var(--a-text2)]"><span>From </span><b className="font-semibold text-[var(--a-ink)]">{p?.from || from}</b></p>
                  <p className="truncate text-[12.5px] text-[var(--a-text2)]">To {p?.to || email}</p>
                </div>
              </div>
              {(p?.signature || p?.gmail_connected === false || (p?.blanks || []).length > 0 || preview?.error) && (
                <div className="flex flex-col gap-1 border-b border-[var(--a-line)] px-4 py-2">
                  {p?.signature && <p data-card-email-signature={p.signature} className="text-[12.5px] text-[var(--a-text2)]">{signaturePreviewWords(p.signature, p.signature_address || effectiveSignature(sigPicked, from))}</p>}
                  {p?.gmail_connected === false && <p className="text-[12.5px] text-[var(--a-text2)]">Sending through Gmail isn’t connected here, so Send will be refused.</p>}
                  {(p?.blanks || []).length > 0 && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">Fill {p.blanks.map((b) => b.replace(/_/g, " ")).join(", ")} on the card first: an email with a blank is not sent.</p>}
                  {preview?.error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{preview.error}</p>}
                </div>
              )}
              <div className="flex min-w-0 justify-center bg-[var(--a-well)] p-3">
                {p ? <ScaledFrame html={view === "mobile" ? phoneHtml(p.html) : p.html} width={view === "mobile" ? 390 : 680} />
                  : <p className="flex h-[460px] items-center gap-2 text-[13px] text-[var(--a-text2)]">{from ? <><Spinner size="xs" /> Rendering the email…</> : "Pick who it's from to see it."}</p>}
              </div>
            </div>
          </section>
        </div>
      </ModalBody>
      <ModalFooter>
        <a href={`mailto:${email}`} className={`mr-auto inline-flex min-h-11 items-center whitespace-nowrap text-[13px] font-semibold underline ${FOCUS}`}>Use my mail app</a>
        <Button variant="secondary" className="min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button data-card-email-send="" className="min-h-11" disabled={!ok} onClick={send}>{busy ? "Sending…" : "Send"}</Button>
      </ModalFooter>
    </Modal>
  );
}

/** Phone mail apps shrink wide parts (a Gmail signature table, a big image) to the screen; the phone preview does too. */
const PHONE_FIT = "<style>img{max-width:100%!important;height:auto!important}table{max-width:100%!important}td{word-break:break-word}</style>";
function phoneHtml(html) {
  const h = String(html || "");
  return /<\/head>/i.test(h) ? h.replace(/<\/head>/i, `${PHONE_FIT}</head>`) : PHONE_FIT + h;
}

/** The email at its real width (680 desktop, 390 phone), scaled down to fit the column so nothing is cut off. */
function ScaledFrame({ html, width }) {
  const boxRef = useRef(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const fit = () => setScale(Math.min(1, el.clientWidth / width));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  const height = 560;
  return (
    <div ref={boxRef} className="flex w-full min-w-0 justify-center" style={{ height: Math.round(height * scale) }}>
      <div className="shrink-0 overflow-hidden rounded-lg bg-white shadow-[0_1px_3px_rgba(0,0,0,0.08)]" style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top center" }}>
        <iframe title="Email preview" sandbox="allow-popups" srcDoc={html} className="h-full w-full border-0 bg-white" />
      </div>
    </div>
  );
}
