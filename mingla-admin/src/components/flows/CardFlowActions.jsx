// #4847 S4 — what a card can do with Flows: "Send a flow" (pick a live flow and
// a channel, copy a tagged link with a masked-prefill token), "Grade on a call"
// (the question set in a side panel, answers saved with source call) and
// "Book it for them" (see BOOK_FOR_THEM_NEEDS). The links and the grading are
// CRM-area writes; the server checks the area and asks the reason.
import { useCallback, useState } from "react";
import { Button } from "../ui/Button";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Select } from "../ui/Input";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { LINK_CHANNELS, outreachUrl } from "../../lib/flowsModel";
import { issueCardLink, listFlows } from "../../services/flowsService";
import { formsErrorWords } from "../../services/formsService";
import { ReasonSheet } from "../work/WorkKit";

/** Why "Book it for them" is not a live action yet: booking a demo creates the calendar event and the invite, which is the booking function's job. */
export const BOOK_FOR_THEM_NEEDS = "Needs the booking function to book on a card's behalf (open question on #4847).";

export function SendFlowDialog({ open, record, onClose }) {
  const { addToast } = useToast();
  const read = useServerRead(useCallback(() => (open ? listFlows("live") : Promise.resolve(null)), [open]));
  const flows = (read.data?.rows || []).filter((f) => f.kind === "flow" && f.status === "live");
  const [flowId, setFlowId] = useState("");
  const [channel, setChannel] = useState("whatsapp");
  const [asking, setAsking] = useState(false);
  const [issued, setIssued] = useState(null);
  const chosen = flows.find((f) => f.id === flowId) || null;
  if (!open) return null;
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); addToast({ variant: "success", title: "Link copied." }); } catch { addToast({ variant: "error", title: "Couldn't copy. Select the link and copy it by hand." }); }
  };
  return (
    <>
      <Modal open={!asking} onClose={onClose} title="Send a flow" size="sm">
        <ModalBody>
          <div className="grid gap-3" data-send-flow="">
            {read.status === "loading" ? <Skeleton height={80} /> : read.status === "error" ? <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} /> : flows.length === 0 ? (
              <p className="text-sm text-[var(--color-text-secondary)]">No flow is live yet. Publish one in Flows first.</p>
            ) : (
              <>
                <Select label="Flow" value={flowId} onChange={(e) => { setFlowId(e.target.value); setIssued(null); }} options={[{ value: "", label: "Pick a flow" }, ...flows.map((f) => ({ value: f.id, label: f.name }))]} />
                <Select label="How you will send it" value={channel} onChange={(e) => setChannel(e.target.value)} options={LINK_CHANNELS} />
                <p className="text-xs text-[var(--a-text2)]">The link is for this person only. Their details come filled in, masked, and it works for 14 days.</p>
              </>
            )}
            {issued && (
              <div data-issued-link="" className="grid gap-2 rounded-xl border border-[var(--a-line)] p-3">
                <p className="break-all font-mono text-[12.5px]">{issued}</p>
                <div><Button size="sm" onClick={() => copy(issued)}>Copy the link</Button></div>
                <p className="text-xs text-[var(--a-text2)]">Shown once. Send it yourself and log it on the card.</p>
              </div>
            )}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button disabled={!chosen} title={chosen ? undefined : "Pick a flow first"} onClick={() => setAsking(true)}>Make the link</Button>
        </ModalFooter>
      </Modal>
      <ReasonSheet open={asking} title="Make a link for this card" intro="Say why, in a few words. It is kept in the card's History." saveLabel="Make the link" busyLabel="Making…"
        onCancel={() => setAsking(false)}
        onSave={async (reason) => {
          try {
            const res = await issueCardLink(chosen.id, record.id, channel, reason);
            setIssued(outreachUrl(chosen.key, res.token));
            setAsking(false);
          } catch (e) { throw new Error(formsErrorWords(e)); }
        }} />
    </>
  );
}
