// Issue #4847 B2 (design screen 11): Send setup request — one click, with the exact preview.
//   Pack from the card's ICP and variant (changeable); the items it asks for, optional ones switchable, items already
//   on Mingla shown and not asked; Send by Email, WhatsApp or Both, each blocked with its reason (no email, bounced,
//   Do not contact, Warm intro only, STOP, WhatsApp not switched on: then "Open in WhatsApp" with the words written
//   in); From (the email senders); the server's own render (Email · Desktop, Email · Phone, WhatsApp). A blank merge
//   field blocks Send; a send key made when the sheet opens means a second click never sends twice.
//   #4847 M38: Signature beside From (the same picker as the card email): any address the person may send from, or
//   none; it follows From until picked; the preview shows it; the request keeps it for its reminders.
import { useEffect, useRef, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { blockId } from "../../lib/emailDocument";
import { canSend, channelChoices, SECTION_WORDS } from "../../lib/setupModel";
import { announceSetupChange, previewSetupRequest, sendSetupRequest } from "../../services/setupService";
import { FOCUS } from "../work/WorkKit";
import { SignaturePicker } from "../work/SignaturePicker";
import { listCardSignatures } from "../../services/adminSendEmailService";
import { SIGNATURE_AUTO, signatureOptions, signatureParam, signaturePreviewWords } from "../../lib/emailThreadModel";

const PILL = (on) => `min-h-9 whitespace-nowrap rounded-md px-3 text-[13px] font-semibold disabled:opacity-40 ${on ? "bg-[var(--a-panel)] text-[var(--a-ink)] shadow-sm" : "text-[var(--a-text2)]"} ${FOCUS}`;

export function SendSetupSheet(props) {
  return props.open ? <SendSetupForm {...props} /> : null;
}

function SendSetupForm({ recordId, name, onClose, onSent }) {
  const { addToast } = useToast();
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
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    listCardSignatures().then((r) => { if (live) setSigList(r?.signatures || []); }).catch(() => { if (live) setSigList([]); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(() => {
      previewSetupRequest({ recordId, packId, off, on, from: from || null, signature: signatureParam(sigPicked) })
        .then((data) => {
          if (n !== seq.current) return;
          setView({ data });
          if (!packId) setPackId(data.pack.id);
          if (!from && data.from_address) setFrom(data.from_address);
          setPicked((cur) => cur ?? (data.default_channels || []));
        })
        .catch((e) => { if (n === seq.current) setView({ error: errorWords(e) }); });
    }, 250);
    return () => clearTimeout(t);
  }, [recordId, packId, off, on, from, sigPicked]);

  const d = view.data;
  const ch = channelChoices(d?.channels);
  const items = d?.items || [];
  const asked = items.filter((i) => i.asked && i.kind !== "pointer");
  const counted = items.filter((i) => i.kind !== "pointer");
  const ready = canSend({ pack: d?.pack, channels: d?.channels, picked: picked || [], blanks: d?.email?.blanks, from });
  const firstName = d?.tokens?.first_name || name;
  const grouped = ["page", "offering", "team"].map((s) => ({ s, list: items.filter((i) => i.section === s) })).filter((g) => g.list.length);

  const toggle = (item) => {
    const isOn = item.asked;
    if (isOn) { setOn((x) => x.filter((k) => k !== item.key)); setOff((x) => [...new Set([...x, item.key])]); }
    else { setOff((x) => x.filter((k) => k !== item.key)); setOn((x) => [...new Set([...x, item.key])]); }
  };
  const setChannels = (which) => setPicked(which === "both" ? ["email", "whatsapp"] : [which]);
  const mode = (picked || []).length === 2 ? "both" : (picked || [])[0] || "";

  const send = async () => {
    setBusy(true); setError("");
    try {
      const r = await sendSetupRequest({ recordId, packId: d.pack.id, off, on, channels: picked, from: from || null, signature: signatureParam(sigPicked), sendKey });
      if (r.wa_url) window.open(r.wa_url, "_blank", "noopener");
      addToast({ variant: "success", title: `Setup request sent to ${firstName}`,
        description: `${r.wa_url ? "WhatsApp opened with the words written in: press send there. " : ""}${r.warning ? `${r.warning} ` : ""}The link is on the card's Setup strip.` });
      announceSetupChange(recordId);
      onSent?.(r); onClose();
    } catch (e) {
      setError(e?.body?.error === "already_sent" ? "This setup request was already sent. It is on the card's History." : errorWords(e));
    } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Send setup request · ${name}`} size="lg">
      <ModalBody>
        {view.loading && !d ? <div role="status" className="flex items-center gap-2 text-[13px] text-[var(--a-text2)]"><Spinner size="xs" /> Getting the pack…</div>
          : view.error && !d ? <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{view.error}</p> : (
          <div data-setup-send="" className="grid min-w-0 gap-4 pb-2 text-[14px] md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <div className="flex min-w-0 flex-col gap-3">
              <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Pack
                <select data-setup-pack="" value={packId || ""} disabled={busy} onChange={(e) => { setOff([]); setOn([]); setPackId(e.target.value); }}
                  className={`min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal ${FOCUS}`}>
                  {(d.packs || []).map((p) => <option key={p.id} value={p.id}>{p.label}{p.suggested ? " · from ICP" : ""}{p.live ? ` · v${p.version}` : " · draft"}</option>)}
                </select>
              </label>
              {d.pack.draft_only && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{d.pack.label} is still a draft. Publish it in Work › Settings › Setup packs first.</p>}
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="text-[13px] font-semibold text-[var(--a-ink)]">Asking for · {asked.length} of {counted.length}</p>
                <div className="flex max-h-60 min-w-0 flex-col overflow-y-auto rounded-lg border border-[var(--a-line)]">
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
              {(picked || []).includes("email") && (
                <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">From
                  {(d.senders || []).length === 0 ? <span role="alert" className="font-normal text-[var(--color-error-700)]">{d.from_error || "There is no address you can send from."}</span> : (
                    <select data-setup-from="" value={from} disabled={busy} onChange={(e) => setFrom(e.target.value)}
                      className={`min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal ${FOCUS}`}>
                      {d.senders.map((s) => <option key={s.address} value={s.address}>{s.name} &lt;{s.address}&gt;</option>)}
                    </select>
                  )}
                </label>
              )}
              {(picked || []).includes("email") && (d.senders || []).length > 0 && (
                <SignaturePicker idPrefix={`setup-${recordId}`} options={signatureOptions(sigList, d.senders)} picked={sigPicked} from={from} onPick={setSigPicked} disabled={busy} loading={sigList === null} />
              )}
              {d.reminders?.days?.length > 0 && <p className="text-[12.5px] text-[var(--a-text2)]">Reminders on day {d.reminders.days.join(" and day ")}{d.reminders.call_day ? `, a call task on day ${d.reminders.call_day}` : ""} · they stop when {firstName} replies.</p>}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <div role="tablist" aria-label="Preview" className="flex w-fit flex-wrap rounded-lg bg-[var(--a-well)] p-1">
                {[["desktop", "Email · Desktop"], ["phone", "Email · Phone"], ["whatsapp", "WhatsApp"]].map(([k, w]) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={PILL(tab === k)}>{w}</button>
                ))}
              </div>
              {view.loading && <div role="status" className="flex items-center gap-2 text-[12.5px] text-[var(--a-text2)]"><Spinner size="xs" /> Updating the preview…</div>}
              {tab !== "whatsapp" ? (
                <>
                  <div className="rounded-lg border border-[var(--a-line)] px-3 py-2 text-[12.5px]">
                    <p className="break-words"><span className="text-[var(--a-text2)]">From </span>{d.from || "—"}</p>
                    <p className="break-words"><span className="text-[var(--a-text2)]">To </span>{d.to || "no email"}</p>
                    <p className="break-words"><span className="text-[var(--a-text2)]">Subject </span>{d.email.subject}</p>
                  </div>
                  {d.signature && <p data-setup-signature={d.signature} className="text-[12.5px] text-[var(--a-text2)]">{signaturePreviewWords(d.signature, d.signature_address)}</p>}
                  {(d.email.blanks || []).length > 0 && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">Fill {d.email.blanks.map((b) => b.replace(/_/g, " ")).join(", ")} on the card first: an email with a blank is not sent.</p>}
                  <div className="flex justify-center overflow-auto rounded-lg bg-[var(--a-well)] p-2">
                    <div className={`overflow-hidden rounded-lg bg-white ${tab === "phone" ? "w-[340px]" : "w-full"}`}>
                      <iframe title="Setup email preview" sandbox="allow-popups" srcDoc={d.email.html} className="h-[460px] w-full border-0 bg-white" />
                    </div>
                  </div>
                </>
              ) : (
                <div data-setup-wa-preview="" className="flex min-h-[300px] flex-col justify-end gap-2 rounded-lg bg-[var(--a-well)] p-3">
                  <div className="max-w-[300px] self-start whitespace-pre-wrap break-words rounded-lg bg-[var(--a-panel)] px-3 py-2 text-[13px] text-[var(--a-ink)] shadow-sm">
                    {d.whatsapp.text.split("\n\nOpen setup page:")[0]}
                    <span className="mt-2 block border-t border-[var(--a-line)] pt-2 text-center font-semibold text-[var(--a-ink)] underline">Open setup page</span>
                  </div>
                  <p className="text-[12px] text-[var(--a-text2)]">Template “{d.whatsapp.template}” · {d.channels.whatsapp.template_state.replace(/_/g, " ")}{ch.whatsapp.manual ? " · sent by hand from WhatsApp for now" : ""}</p>
                </div>
              )}
            </div>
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
