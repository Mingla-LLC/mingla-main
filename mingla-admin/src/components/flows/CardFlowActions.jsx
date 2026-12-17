// #4847 S4 — what a card can do with Flows: "Send a flow" (pick a live flow and
// a channel, copy a tagged link with a masked-prefill token), "Grade on a call"
// (the question set in a side panel, answers saved with source call) and
// "Book it for them" (S4b: pick a time from the shared Host demo calendar; the
// booking function books it with your own session, sends the invite and the
// confirmation, and moves the card to Demo booked). The links, the grading and
// the booking are CRM-area actions; the server checks the area every time.
import { useCallback, useMemo, useState } from "react";
import { Button } from "../ui/Button";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Select } from "../ui/Input";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { LINK_CHANNELS, STAFF_BOOK_WORDS, outreachUrl, sendableFlows, slotsByDay, staffBookZone } from "../../lib/flowsModel";
import { demoSlots, issueCardLink, listFlows, staffBook, staffBookPrepare } from "../../services/flowsService";
import { formsErrorWords } from "../../services/formsService";
import { ReasonSheet } from "../work/WorkKit";

/** The browser's own time zone (the staff member's), or UTC. */
function myZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

/** #4847 S4b: "Book it for them". Seth's rule: when a lead offers a time, book it for them. */
export function BookForThemDialog({ open, record, onClose, onBooked }) {
  const { addToast } = useToast();
  const recordId = record?.id || null;
  const who = useServerRead(useCallback(() => (open && recordId ? staffBookPrepare(recordId) : Promise.resolve(null)), [open, recordId]));
  const card = who.data;
  const cardTz = card?.time_zone ?? null;
  const zone = useMemo(() => staffBookZone(cardTz, myZone()), [cardTz]);
  const cardOk = Boolean(card?.ok);
  const zoneName = zone.zone;
  const slots = useServerRead(useCallback(() => (open && cardOk ? demoSlots(zoneName) : Promise.resolve(null)), [open, cardOk, zoneName]));
  const [picked, setPicked] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  if (!open) return null;
  const days = slotsByDay(slots.data?.starts, zone.zone, 7);
  const close = () => { setPicked(null); setRefusal(""); onClose(); };
  const book = async () => {
    if (!picked || busy) return;
    setBusy(true); setRefusal("");
    try {
      const res = await staffBook(record.id, picked.iso, zone.zone);
      addToast({ variant: "success", title: `Demo booked for ${card.name}.`, description: res?.linked === false ? "They have the invite. Link it to the card from Needs linking." : "They have the invite and the confirmation. The card is at Demo booked." });
      setPicked(null);
      onBooked?.();
      onClose();
    } catch (e) {
      setRefusal(e?.message && e.code !== "server" ? e.message : STAFF_BOOK_WORDS[e?.code] || "The demo was not booked. Try again.");
      if (e?.code === "slot_taken") { setPicked(null); slots.retry(); }
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={close} title="Book it for them" size="md">
      <ModalBody>
        <div className="grid gap-3" data-book-for-them="">
          {who.status === "loading" ? <Skeleton height={60} /> : who.status === "error" ? <LoadError message={formsErrorWords(who.error)} onRetry={who.retry} /> : !card?.ok ? (
            <p role="alert" data-book-refused={card?.error || "not_found"} className="text-sm text-[var(--a-due)]">{STAFF_BOOK_WORDS[card?.error] || STAFF_BOOK_WORDS.not_found}</p>
          ) : (
            <>
              <p className="text-sm" data-book-for={record.id}>For <b className="font-semibold">{card.name}</b>{card.business ? ` · ${card.business}` : ""} · {card.email}{card.phone ? ` · ${card.phone}` : ""}</p>
              <p className="text-xs text-[var(--a-text2)]" data-book-zone="">{zone.words} The invite and the confirmation go to their email.</p>
              {slots.status === "loading" ? <Skeleton height={120} /> : slots.status === "error" ? <LoadError message={formsErrorWords(slots.error)} onRetry={slots.retry} /> : days.length === 0 ? (
                <p className="text-sm text-[var(--color-text-secondary)]">No open times on the Host demo calendar right now. Check Calendars in Flows.</p>
              ) : (
                <div className="grid max-h-[50vh] gap-3 overflow-y-auto pr-1" data-book-slots="">
                  {days.map((d) => (
                    <div key={d.day} className="grid gap-1.5">
                      <p className="text-[13px] font-semibold">{d.label}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {d.times.map((t) => (
                          <button key={t.iso} type="button" data-book-slot={t.iso} aria-pressed={picked?.iso === t.iso} onClick={() => setPicked(t)}
                            className={`min-h-9 whitespace-nowrap rounded-lg border px-2.5 text-[13px] tabular-nums ${picked?.iso === t.iso ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)] hover:bg-[var(--a-well)]"}`}>{t.label}</button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          {refusal && <p role="alert" data-book-error="" className="text-sm text-[var(--a-due)]">{refusal}</p>}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={close}>Close</Button>
        <Button disabled={!picked || busy || !card?.ok} title={picked ? undefined : "Pick a time first"} onClick={book}>{busy ? "Booking…" : picked ? `Book ${picked.label}` : "Book the demo"}</Button>
      </ModalFooter>
    </Modal>
  );
}

export function SendFlowDialog({ open, record, onClose }) {
  const { addToast } = useToast();
  const read = useServerRead(useCallback(() => (open ? listFlows("live") : Promise.resolve(null)), [open]));
  // Final test P0-2: only a flow whose link opens for the person now (in use, or one with its own booking page).
  const flows = sendableFlows(read.data?.rows);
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
              <p className="text-sm text-[var(--color-text-secondary)]">No flow is open to visitors yet. A flow opens once it is live and Flows is switched on.</p>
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
