// Issue #4847 E6 (S6.1c, S25): Email on a card sends through Mingla, so it is tracked on the card.
// From the card's main owner by name at the Mingla sending address; replies go to the owner. The
// card's {first_name}, {card_name}, {city} and {owner_first_name} are filled in; a blank one is
// refused, never sent with a gap. "Use my mail app" still opens the person's own mail (untracked).
import { useEffect, useId, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";
import { useToast } from "../../context/ToastContext";
import { sendCardEmail } from "../../services/adminSendEmailService";
import { FOCUS } from "./WorkKit";

export function CardEmailSheet({ open, recordId, pipeline, email, name, onClose, onSent }) {
  const { addToast } = useToast();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sid = useId();
  const bid = useId();
  useEffect(() => { if (open) { setSubject(""); setBody(""); setError(""); setBusy(false); } }, [open]);
  if (!open) return null;
  const ok = subject.trim().length > 0 && body.trim().length > 0 && !busy;
  const send = async () => {
    setBusy(true); setError("");
    try {
      const r = await sendCardEmail({ recordId, pipeline, subject: subject.trim(), body: body.trim() });
      addToast({ variant: "success", title: `Sent to ${r.to}`, description: "It is on the card's History; opens and clicks show there." });
      onSent?.(); onClose();
    } catch (e) {
      setError(e?.words || "The email didn't go. Nothing was sent; try again.");
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Email ${name}`} size="md">
      <ModalBody>
        <div data-card-email="" className="flex flex-col gap-3 pb-2 text-[14px]">
          <p className="break-words text-[13px] text-[var(--a-text2)]">To {email} · from Mingla as the card's owner; replies go to the owner. Opens and clicks show on the card.</p>
          <label htmlFor={sid} className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Subject
            <input id={sid} data-card-email-subject="" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)}
              className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal" />
          </label>
          <label htmlFor={bid} className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Message
            <textarea id={bid} data-card-email-body="" rows={7} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)}
              placeholder="Hi {first_name}, …" className="min-h-32 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] p-2 text-[14px] font-normal" />
          </label>
          <p className="text-[12.5px] text-[var(--a-text2)]">You can use {"{first_name}"}, {"{card_name}"}, {"{city}"} and {"{owner_first_name}"}. A blank one stops the send.</p>
          {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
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
