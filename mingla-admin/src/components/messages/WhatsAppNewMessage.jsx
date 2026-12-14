// Issue #4847 M48 — New WhatsApp message: To (a card or a typed number) and Send from (only the lines this person may
// send from; the others are hidden). The default is the line the host last talked on, else Mingla Nigeria for +234
// numbers and Mingla US for the rest. A line that already has a chat with the number just opens it; otherwise the
// chat opens at the template step (the first message on a line must be an approved template).
// A line that is not connected yet (Mingla Nigeria until its number is linked) is shown dimmed and disabled: it can't
// be picked or focused, and reads "Not connected yet". The default is a connected line; with none, Choose template is
// off and the sheet says why.
import { useMemo, useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { defaultSendLine, lineConnected, typedNumber } from "../../lib/whatsappLines";
import { FOCUS } from "../work/WorkKit";
import { CardPicker } from "./CardPicker";
import { WhatsAppLineTag } from "./WhatsAppLineTag";

const BTN = `inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`;

export function WhatsAppNewMessage({ open, lines, items, initialNumber = "", initialRecord = null, onClose, onOpened }) {
  if (!open) return null;
  return <SheetBody lines={lines} items={items} initialNumber={initialNumber} initialRecord={initialRecord} onClose={onClose} onOpened={onOpened} />;
}

function SheetBody({ lines, items, initialNumber, initialRecord, onClose, onOpened }) {
  const [typed, setTyped] = useState(initialNumber || "");
  const [card, setCard] = useState(initialRecord ? { id: initialRecord, name: null } : null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const number = typedNumber(typed);
  const sendable = useMemo(() => (Array.isArray(lines) ? lines : []).filter((l) => l.can_send !== false), [lines]);
  const existing = useMemo(() => (Array.isArray(items) ? items : []).filter((t) => number && t.number === number), [items, number]);
  const suggested = defaultSendLine(number, sendable, existing);
  // The person's pick holds until the suggestion changes (a new number); then the suggestion is the choice again.
  const [pick, setPick] = useState({ for: suggested, key: suggested });
  const line = pick.for === suggested ? pick.key : suggested;
  const setLine = (key) => setPick({ for: suggested, key });
  const connected = useMemo(() => sendable.filter(lineConnected), [sendable]);
  const chosen = connected.find((l) => l.key === line) || null;
  const hasChat = !!chosen && existing.some((t) => t.line_key === chosen.key);

  const go = async () => {
    if (!number || !chosen) return;
    setBusy(true);
    try {
      const r = await crm.openWhatsAppThread(chosen.key, number, card?.id || null);
      onOpened?.(r.thread_id, { template: r.created === true });
    } catch (e) {
      setError(errorWords(e));
    } finally { setBusy(false); }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="New WhatsApp message" data-wa-new-sheet="" className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--a-scrim)] p-3 min-[600px]:items-center" onClick={onClose}>
      <div className="flex max-h-[85dvh] w-full max-w-[480px] flex-col gap-3 overflow-y-auto rounded-xl bg-[var(--a-panel)] p-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-[16px] font-semibold text-[var(--a-ink)]">New WhatsApp message</h3>
        <label className="flex flex-col gap-1 text-[13px] font-semibold">To
          <span className="flex items-center gap-2">
            <input type="tel" value={typed} onChange={(e) => setTyped(e.target.value)} data-wa-new-to="" placeholder="+234 800 000 0000"
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px] font-normal" />
            <button type="button" onClick={() => setPicking(true)} className={BTN}>Pick a card</button>
          </span>
        </label>
        {card?.name && <p className="text-[13px] text-[var(--a-text2)]">Card: <b className="text-[var(--a-ink)]">{card.name}</b></p>}
        {typed.trim() && !number && <p className="text-[13px] text-[var(--a-text2)]">Type the number with its country code, like +234 or +1.</p>}

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[13px] font-semibold">Send from</legend>
          {sendable.length === 0 && <p data-wa-new-no-line="" className="text-[13px] text-[var(--a-text2)]">You can't send from any WhatsApp line yet. An admin adds you as a sender in Automations › Health.</p>}
          {sendable.length > 0 && connected.length === 0 && <p data-wa-new-none-connected="" role="status" className="text-[13px] text-[var(--a-text2)]">No WhatsApp line is connected yet, so nothing can be sent. An admin connects a line in Automations › Health.</p>}
          {sendable.map((l) => {
            const here = existing.some((t) => t.line_key === l.key);
            const off = !lineConnected(l);
            return (
              <label key={l.key} data-wa-send-from={l.key} data-wa-send-from-off={off ? "" : undefined} aria-disabled={off || undefined}
                className={`flex min-h-11 items-start gap-2 rounded-lg border-[1.5px] p-2.5 ${off ? "cursor-not-allowed border-[var(--a-line)] opacity-50" : `cursor-pointer ${line === l.key ? "border-[var(--a-ink)]" : "border-[var(--a-line)]"}`}`}>
                <input type="radio" name="wa-send-from" value={l.key} disabled={off} checked={!off && line === l.key} onChange={() => { if (!off) setLine(l.key); }} className="mt-1" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[14px] text-[var(--a-ink)]">{l.label}</b><WhatsAppLineTag lineKey={l.key} short={l.short_label} label={l.label} /></span>
                  <span className="text-[12.5px] text-[var(--a-text2)]">
                    {off ? "Not connected yet"
                      : <>{here ? "You already have a chat here." : "The host hasn't messaged this number. Only an approved template can go first."}
                        {suggested === l.key && number && !here && l.key === "ng" ? " Suggested for Nigerian numbers." : ""}</>}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {!hasChat && chosen && <p className="text-[12.5px] text-[var(--a-text2)]">First message on a line needs an approved template. After the host replies you can write freely for 24 hours.</p>}
        {error && <p role="alert" className="text-[13px] text-[var(--a-due)]">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={BTN}>Cancel</button>
          <button type="button" data-wa-new-go="" disabled={!number || !chosen || busy} onClick={go}
            className={`h-11 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-4 text-[14px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`}>
            {busy ? "Opening…" : hasChat ? "Open the chat" : "Choose template"}
          </button>
        </div>
        <CardPicker open={picking} title="Message a card" onClose={() => setPicking(false)}
          onPick={(rec) => { setCard(rec); if (rec.phone) setTyped(rec.phone); setPicking(false); }} />
      </div>
    </div>
  );
}
