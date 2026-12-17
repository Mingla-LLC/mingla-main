// Issue #4847 S8 (M55) — "No reply after 6 touches: mark Lost?". One tap to confirm (the normal Lost move, the reason
// prefilled and editable) or dismiss (it comes back after a few more touches with no reply). Nothing moves a card to
// Lost by itself; this sheet is the only way the suggestion becomes Lost.
import { useId, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { lostReason } from "../../lib/touchesModel";

export function LostSuggestionSheet({ open, ...rest }) {
  // Mounted only while open, so each opening starts with the prefilled reason.
  return open ? <LostSheetBody {...rest} /> : null;
}

function LostSheetBody({ recordId, name = "", meta = null, snooze = 3, onClose, onDone }) {
  const [reason, setReason] = useState(() => lostReason(meta));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const id = useId();
  const decide = async (decision) => {
    setBusy(decision); setError("");
    try {
      const r = await crm.decideLostSuggestion(recordId, decision, reason.trim() || null);
      setBusy("");
      onDone?.(decision === "confirm" ? `${name || "The card"} is Lost` : `Dismissed. It comes back after ${r?.comes_back_at ?? "more"} touches with no reply.`);
    } catch (e) {
      setBusy("");
      setError(errorWords(e));
    }
  };
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={name ? `Mark Lost? · ${name}` : "Mark Lost?"} size="sm">
      <ModalBody>
        <div data-lost-suggestion-sheet="" className="flex flex-col gap-4 pb-2">
          <p className="text-[14px] text-[var(--a-text2)]">
            {meta?.touches ? `${meta.touches} touches (calls, emails, WhatsApp) and no reply.` : "Six touches and no reply."} Nothing moves until you decide.
            {meta?.parked ? " The call schedule has parked the card too." : ""}
          </p>
          <label htmlFor={id} className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">
            Reason
            <textarea id={id} data-lost-reason="" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
              className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] p-2 text-[14px] font-normal" />
          </label>
          {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" className="min-h-11" disabled={!!busy} onClick={onClose}>Cancel</Button>
        <Button variant="secondary" data-dismiss-lost="" className="min-h-11" disabled={!!busy} onClick={() => decide("dismiss")}>{busy === "dismiss" ? "Saving…" : `Not yet (${snooze} more)`}</Button>
        <Button data-confirm-lost="" className="min-h-11" disabled={!!busy || !reason.trim()} onClick={() => decide("confirm")}>{busy === "confirm" ? "Saving…" : "Mark Lost"}</Button>
      </ModalFooter>
    </Modal>
  );
}
