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
//     inbox-style frame scaled to fit, Desktop or Mobile; nothing is cut off (EmailPreviewPane, shared with Send
//     setup request).
//   - #4847 M38: as a Reply (replyTo, from the email thread panel) the subject is the thread's "Re: …" and the
//     server sends it in the same Gmail thread.
//   - #4847 M40 (Seth 13 Dec): Template is always shown on a host card: "None, write it yourself" or a template.
//     Choosing Setup request stays here: the pack's subject, headline and words load into the composer, editable,
//     with the setup link and checklist as one locked block between them; the preview is the real setup email
//     (setup-request preview with the edited words) and Send goes through setup-request (email only here; WhatsApp is
//     in Send setup request). Back to None brings their own draft back; edited template words ask once first; "Reset
//     to the template's words" when edited. Reminders keep the pack's own reminder words.
//   - #4847 M44: the short codes are chips (Subject, Headline and the words), Insert shows what each reads on THIS card
//     (from the preview: "blank on this card" when it has none), a click on a chip sets words for a blank
//     ({first_name|there}). Brand: when the person is on more than one brand, which one {business_name} and
//     {brand_name} mean (their main one first). A setup request is always about their main brand.
import { useEffect, useRef, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../../context/ToastContext";
import { listCardSignatures, previewCardEmail, sendCardEmail } from "../../services/adminSendEmailService";
import { fetchEmailSenders } from "../../services/crmService";
import { EmailBodyEditor } from "../email/EmailBodyEditor";
import { blockId, textBlock } from "../../lib/emailDocument";
import { FOCUS } from "./WorkKit";
import { brandChoices, cardEmailTokens, fromOptions, hasWords } from "../../lib/cardEmailModel";
import { CARD_EMAIL_TEMPLATES, reminderHelp } from "../../lib/setupModel";
import { CARD_TOKEN_DEFS, SETUP_LINK_DEF, tokenMenu } from "../../lib/mergeTokens";
import { TokenLine } from "../email/TokenLine";
import { announceSetupChange, previewSetupRequest, sendSetupRequest } from "../../services/setupService";
import { errorWords } from "../../lib/crmModel";
import {
  DISCARD_WORDS, draftHasWords, isEdited, liveOverrides, NO_TEMPLATE, resetTemplate, setupOverrides, startTemplates, switchTemplate, withSides,
} from "../../lib/emailTemplateModel";
import { SignaturePicker } from "./SignaturePicker";
import { EmailPreviewPane } from "./EmailPreviewPane";
import { effectiveSignature, replySubject, SIGNATURE_AUTO, signatureOptions, signatureParam } from "../../lib/emailThreadModel";

/** Mounted fresh each time it opens, so every email starts blank with its own send key. */
export function CardEmailSheet(props) {
  return props.open ? <CardEmailForm {...props} /> : null;
}

function CardEmailForm({ recordId, pipeline, email, name, onClose, onSent, replyTo = null }) {
  const { addToast } = useToast();
  const editorRef = useRef(null);
  const previewSeq = useRef(0);
  const [subject, setSubject] = useState(() => (replyTo ? replySubject(replyTo.subject) : ""));
  const [headline, setHeadline] = useState("");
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
  // #4847 M40: the template in use, the person's own draft kept aside, and the template's words (to tell edits).
  const [tpl, setTpl] = useState(startTemplates);
  const [setup, setSetup] = useState(null); // the setup-request preview the template loaded from (pack, To)
  const [tplNote, setTplNote] = useState("");
  const [tplLoading, setTplLoading] = useState(false);
  const [ask, setAsk] = useState(null); // { next } while "Discard your changes to the template?" is asked
  const [brandId, setBrandId] = useState(null); // #4847 M44: the brand this email is about (null: their main one)
  const [cardTokens, setCardTokens] = useState(null); // what each token reads on this card (from the preview)
  const [brands, setBrands] = useState([]);
  const template = CARD_EMAIL_TEMPLATES.find((t) => t.id === tpl.template) || null;
  const isSetup = template?.kind === "setup";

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
  const draft = () => ({ subject, headline, doc: words() });
  // The server renders exactly what would go for this card and this From (the words as they are now).
  const loadPreview = (document, address, sig = sigPicked) => {
    if (!address) return;
    const seq = ++previewSeq.current;
    setPreview({ loading: true });
    const asked = isSetup
      ? previewSetupRequest({ recordId, packId: setup?.pack?.id, from: address, signature: signatureParam(sig), words: liveOverrides({ subject, headline, doc: document }, tpl.base) })
        .then((d) => ({ subject: d.email?.subject, from: d.from, to: d.to, html: d.email?.html, blanks: d.email?.blanks, signature: d.signature, signature_address: d.signature_address, gmail_connected: d.gmail_connected, tokens: d.tokens }))
      : previewCardEmail({ recordId, pipeline, subject: subject.trim(), document, from: address, signature: signatureParam(sig), replyTo: replyTo?.id || null, brandId });
    asked
      .then((data) => {
        if (seq !== previewSeq.current) return;
        setPreview({ data });
        if (data?.tokens) setCardTokens(data.tokens);
        if (!isSetup && Array.isArray(data?.brands)) setBrands(data.brands);
      })
      .catch((e) => { if (seq === previewSeq.current) setPreview({ error: e?.words || (isSetup ? errorWords(e) : "") || "The preview didn't load. Try again." }); });
  };

  const options = senders?.options || [];
  const ok = subject.trim().length > 0 && (isSetup ? draftHasWords(doc) && headline.trim().length > 0 : hasWords(doc)) && !!from && !busy && !tplLoading;
  // Live preview: a short pause after any change (words, subject, From, signature, template) renders it again.
  useEffect(() => {
    if (!from) return undefined;
    const t = setTimeout(() => loadPreview(words(), from, sigPicked), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, typed, subject, headline, from, sigPicked, tpl, brandId]);
  const pickFrom = (address) => setFrom(address);
  const pickSignature = (value) => setSigPicked(value);
  const sigOptions = signatureOptions(sigList, options);

  const show = (d) => { setSubject(d.subject); setHeadline(d.headline || ""); setDoc(d.doc); setTyped((n) => n + 1); };
  // Template: None, or a template's words loaded here (a setup request first asks setup-request for this card's pack).
  const chooseTemplate = async (next, confirmed = false) => {
    const current = draft();
    setTplNote("");
    if (!confirmed && tpl.template && next !== tpl.template && isEdited(current, tpl.base)) { setAsk({ next }); return; }
    setAsk(null);
    const t = CARD_EMAIL_TEMPLATES.find((x) => x.id === next);
    let loaded = null;
    if (t?.kind === "setup") {
      setTplLoading(true);
      try {
        const d = await previewSetupRequest({ recordId, from: from || null, signature: signatureParam(sigPicked) });
        if (d.pack?.draft_only || !d.words) {
          setTplNote(`${d.pack?.label || "This card's setup pack"} has no published version yet. Publish it in Work › Settings › Setup packs, then pick it here.`);
          return;
        }
        if (!d.channels?.email?.ok) { setTplNote(`A setup request can't go by email to this card: ${d.channels?.email?.why || "no email"}`); return; }
        setSetup(d);
        loaded = d.words;
      } catch (e) {
        setTplNote(`${errorWords(e)} The setup request needs a published setup pack for this card (Work › Settings › Setup packs).`);
        return;
      } finally { setTplLoading(false); }
    }
    const r = switchTemplate(tpl, current, next, loaded, { confirmed: true });
    setTpl(r.state);
    if (!r.state.template) setSetup(null);
    show(r.draft);
  };
  const edited = !!tpl.template && isEdited({ subject, headline, doc }, tpl.base);

  const send = async () => {
    const document = words();
    setDoc(document);
    if (isSetup ? !draftHasWords(document) : !hasWords(document)) { setError("Write the email first."); return; }
    setBusy(true); setError("");
    try {
      if (isSetup) {
        // #4847 M40: the setup request goes through setup-request (its link, request, reminders, History), by email only.
        const r = await sendSetupRequest({ recordId, packId: setup.pack.id, channels: ["email"], from, signature: signatureParam(sigPicked), sendKey,
          words: setupOverrides({ subject, headline, doc: document }, tpl.base) });
        addToast({ variant: "success", title: `Setup request sent to ${setup.tokens?.first_name || name}`,
          description: `${r.warning ? `${r.warning} ` : ""}From your Gmail, with their own setup link. It is on the card's Setup strip and History.` });
        announceSetupChange(recordId);
      } else {
        const r = await sendCardEmail({ recordId, pipeline, subject: subject.trim(), document, from, sendKey, signature: signatureParam(sigPicked), replyTo: replyTo?.id || null, brandId });
        addToast({ variant: "success", title: `${replyTo ? "Reply sent" : "Sent"} to ${r.to}`, description: replyTo ? "In the same thread, from Gmail. It is in the card's History." : "From your Gmail. It is on the card's History; opens and clicks show there." });
      }
      onSent?.(); onClose();
    } catch (e) {
      setError(isSetup
        ? (e?.body?.error === "already_sent" ? "This setup request was already sent. It is on the card's History." : errorWords(e))
        : (e?.words || "The email didn't go. Nothing was sent; try again."));
    } finally { setBusy(false); }
  };
  const p = preview?.data;
  const FIELD = `min-h-11 w-full rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px] font-normal ${FOCUS}`;
  const LABEL = "flex min-w-0 flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]";
  const LINK = `inline-flex min-h-9 items-center whitespace-nowrap text-[13px] font-semibold text-[var(--a-ink)] underline ${FOCUS}`;
  const to = isSetup ? setup?.to || email : email;
  // #4847 M44: Insert shows what each token reads on this card; a setup request also has the setup link.
  const menu = isSetup ? tokenMenu([...CARD_TOKEN_DEFS, SETUP_LINK_DEF], cardTokens ? { ...cardTokens, setup_link: "their own setup page" } : null)
    : cardEmailTokens(cardTokens);
  const brandList = isSetup ? [] : brandChoices(brands);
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
            <p className="break-words text-[12.5px] text-[var(--a-text2)]">To <b className="font-semibold text-[var(--a-ink)]">{to}</b> · sent from Gmail as that address, so replies come back to it. Opens and clicks show on the card.</p>
            {pipeline !== "creators" && !replyTo && (
              <div data-card-email-template-row="" className="flex min-w-0 flex-col gap-1.5">
                <label className={LABEL}>Template
                  <span className="flex min-w-0 items-center gap-2">
                    <select data-card-email-template="" value={tpl.template} disabled={busy || tplLoading}
                      data-help="Start from a template, or write it yourself. A template's words load here and you can change any of them. Pick None to go back to what you wrote."
                      onChange={(e) => chooseTemplate(e.target.value)}
                      className={`${FIELD} text-[var(--a-ink)]`}>
                      <option value={NO_TEMPLATE}>None, write it yourself</option>
                      {CARD_EMAIL_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                    </select>
                    {tplLoading && <Spinner size="xs" />}
                  </span>
                </label>
                {template && <p className="text-[12.5px] text-[var(--a-text2)]">{template.help}</p>}
                {ask && (
                  <div data-card-email-discard="" role="alertdialog" aria-label={DISCARD_WORDS} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-[var(--a-line)] bg-[var(--a-well)] px-3 py-2">
                    <p className="min-w-0 flex-1 text-[13px] font-semibold text-[var(--a-ink)]">{DISCARD_WORDS}</p>
                    <Button variant="secondary" className="min-h-9 whitespace-nowrap" onClick={() => setAsk(null)}>Keep editing</Button>
                    <Button className="min-h-9 whitespace-nowrap" onClick={() => chooseTemplate(ask.next, true)}>Discard changes</Button>
                  </div>
                )}
                {tplNote && <p role="alert" data-card-email-template-note="" className="text-[13px] text-[var(--color-error-700)]">{tplNote}</p>}
              </div>
            )}
            {brandList.length > 1 && !replyTo && (
              <label className={LABEL}>Brand
                <select data-card-email-brand="" value={brandId || preview?.data?.brand_id || brandList[0].id} disabled={busy} onChange={(e) => setBrandId(e.target.value)}
                  data-help="They are on more than one brand. Business name and Brand name in this email mean the brand picked here (their main brand to start)."
                  className={`${FIELD} text-[var(--a-ink)]`}>
                  {brandList.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
              </label>
            )}
            {replyTo ? (
              <label className={LABEL}>Subject
                <input data-card-email-subject="" value={subject} maxLength={200} readOnly placeholder="What it's about"
                  data-help="A reply keeps the thread's subject, so it stays one conversation in Gmail and in their mail app."
                  className={`${FIELD} text-[var(--a-ink)] read-only:text-[var(--a-text2)]`} />
              </label>
            ) : (
              <div className={LABEL}><span>Subject</span>
                <TokenLine data-card-email-subject="" label="Subject" value={subject} onChange={setSubject} tokens={menu} fallbacks maxLength={200} placeholder="What it's about"
                  className={`${FIELD} text-[var(--a-ink)]`} />
              </div>
            )}
            {isSetup && (
              <div className={LABEL}><span>Headline</span>
                <TokenLine data-card-email-headline="" label="Headline" value={headline} onChange={setHeadline} tokens={menu} fallbacks maxLength={200} placeholder="The big line at the top"
                  data-help="The large serif line at the top of the setup email." className={`${FIELD} text-[var(--a-ink)]`} />
              </div>
            )}
            {replyTo && <p data-card-email-reply="" className="text-[12.5px] text-[var(--a-text2)]">Replying in the same thread. It goes to {email} and shows as one conversation in Gmail and on the card.</p>}
            <div data-card-email-write="" className="min-w-0" onInput={() => setTyped((n) => n + 1)}>
              <EmailBodyEditor ref={editorRef} value={doc} onChange={(next) => setDoc((cur) => { const v = typeof next === "function" ? next(cur) : next; return isSetup ? withSides(v) : v; })} tokens={menu} fallbacks noDivider={isSetup} />
            </div>
            {edited && (
              <button type="button" data-card-email-reset="" onClick={() => show(resetTemplate(tpl))} className={`${LINK} self-start`}>Reset to the template's words</button>
            )}
            <p className="text-[12px] text-[var(--a-text2)]">Insert adds a short code from the card, shown with what it reads here. One that is blank on this card stops the send, unless you click it and give words to use instead (like “there” for First name).{isSetup ? ` ${reminderHelp(setup?.reminders)}` : ""}</p>
            {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
          </div>

          {/* Preview: the right column, live, sticky while the words scroll. */}
          <EmailPreviewPane p={p} from={from} to={to} subject={subject.trim()} sigAddress={effectiveSignature(sigPicked, from)}
            view={view} onView={setView} loading={!!preview?.loading} error={preview?.error} />
        </div>
      </ModalBody>
      <ModalFooter>
        <a href={`mailto:${email}`} className={`mr-auto inline-flex min-h-11 items-center whitespace-nowrap text-[13px] font-semibold underline ${FOCUS}`}>Use my mail app</a>
        <Button variant="secondary" className="min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button data-card-email-send="" className="min-h-11 whitespace-nowrap" disabled={!ok} onClick={send}>{busy ? "Sending…" : isSetup ? "Send setup request" : "Send"}</Button>
      </ModalFooter>
    </Modal>
  );
}
