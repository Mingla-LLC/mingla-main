// Issue #4847 S8 (M55) — how a demo went: Held and yes, Held and not now, or No-show, with an optional note.
// Opened from the card's demo row, the Next line ("Log how the demo went") and Next up (a row or Needs an outcome).
// The server moves the card on its proof (Held: Demo held; No-show: back to Reaching out with Rebook) and keeps the
// note in History; it refuses Held or No-show before the demo started (said in plain words here).
import { useId, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { DEMO_OUTCOME_CHOICES } from "../../lib/touchesModel";

export function DemoOutcomeSheet({ open, ...rest }) {
  // Mounted only while open, so each opening starts fresh.
  return open ? <OutcomeSheetBody {...rest} /> : null;
}

function OutcomeSheetBody({ bookingId, name = "", current = null, onClose, onSaved }) {
  const [outcome, setOutcome] = useState(() => (current && DEMO_OUTCOME_CHOICES.some((c) => c.id === current) ? current : ""));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const noteId = useId();
  const chosen = DEMO_OUTCOME_CHOICES.find((c) => c.id === outcome);
  const save = async () => {
    if (!outcome || !bookingId) return;
    setBusy(true); setError("");
    try {
      await crm.setDemoOutcome(bookingId, outcome, note.trim() || null);
      setBusy(false);
      onSaved?.(chosen?.label || "Outcome set");
    } catch (e) {
      setBusy(false);
      setError(errorWords(e));
    }
  };
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={name ? `How the demo went · ${name}` : "How the demo went"} size="sm">
      <ModalBody>
        <div data-demo-outcome-sheet="" className="flex flex-col gap-4 pb-2">
          <div role="radiogroup" aria-label="How the demo went" className="flex flex-col gap-1">
            {DEMO_OUTCOME_CHOICES.map((c) => (
              <label key={c.id} className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg px-1 py-1.5 text-[14px] hover:bg-[var(--a-well)]">
                <input type="radio" name={`demo-outcome-${noteId}`} value={c.id} data-outcome={c.id} checked={outcome === c.id} onChange={() => setOutcome(c.id)} className="mt-1" />
                <span className="min-w-0">
                  <span className="block font-semibold text-[var(--a-ink)]">{c.label}</span>
                  <span className="block text-[12.5px] text-[var(--a-text2)]">{c.help}</span>
                </span>
              </label>
            ))}
          </div>
          <label htmlFor={noteId} className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">
            Note <span className="font-normal text-[var(--a-text2)]">(optional, kept in History)</span>
            <textarea id={noteId} data-outcome-note="" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)}
              className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] p-2 text-[14px] font-normal" placeholder="What they said, in a few words" />
          </label>
          {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" className="min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button data-save-outcome="" className="min-h-11" disabled={!outcome || busy} onClick={save}>{busy ? "Saving…" : "Save"}</Button>
      </ModalFooter>
    </Modal>
  );
}
