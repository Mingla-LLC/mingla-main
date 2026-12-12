// Issue #4847 M27 — the "Possible duplicate" pill in a card's header. Its list names each other card and why
// (same email, same phone, same Mingla account, similar name), with Open (beside), Merge… (the card's own
// merge flow, with that card chosen) and Not a duplicate (a short reason; Undo on the toast).
import { useState } from "react";
import { Popover } from "../ops/Popover";
import { SideLink } from "../ui/PanelStack";
import { CONTROL_CLASS } from "./fields";
import { useToast } from "../../context/ToastContext";
import { dismissDuplicate, undismissDuplicate } from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { duplicateFlagLabel, duplicateReasonWords } from "../../lib/cardLinksModel";
import { PersonName } from "./PersonName";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)]";
const SMALL = `inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-1.5 text-[12px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;

export function DuplicateFlag({ record, duplicates, disabled = false, onMerge, onChanged }) {
  const { addToast } = useToast();
  const [asking, setAsking] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState("");
  const list = Array.isArray(duplicates) ? duplicates : [];
  const label = duplicateFlagLabel(list);
  if (!label) return null;
  const side = (d) => ({ kind: (d.pipeline || record.pipeline) === "creators" ? "creator" : "host", id: d.record_id });

  const dismiss = async (d) => {
    setBusy(d.record_id);
    try {
      await dismissDuplicate(record.id, d.record_id, reason.trim());
      setAsking("");
      setReason("");
      onChanged?.();
      addToast({
        variant: "success", duration: 10_000,
        title: `Marked as not a duplicate of ${d.name}`,
        description: "The reason is on both cards' History.",
        action: { label: "Undo", onClick: () => { undismissDuplicate(record.id, d.record_id).then(() => onChanged?.(), (err) => addToast({ variant: "error", title: "Not undone", description: errorWords(err) })); } },
      });
    } catch (err) {
      addToast({ variant: "error", title: "Couldn't save that", description: errorWords(err) });
    } finally {
      setBusy("");
    }
  };

  return (
    <Popover label={label} align="left" width="w-80" dataAttr="header-duplicates"
      help="Another card looks like the same host: the same email or phone, the same Mingla account, or a similar name. Open to compare, merge them, or say they are not the same."
      button={<span>{label}</span>}
      buttonClassName="inline-flex h-6 items-center whitespace-nowrap rounded-full border border-transparent bg-[var(--color-warning-50)] px-2 text-[12px] font-semibold text-[var(--color-warning-700)]">
      {(close) => (
        <ul data-duplicate-list="" className="flex flex-col divide-y divide-[var(--gray-200)]">
          {list.map((d) => (
            <li key={d.record_id} data-duplicate={d.reason} className="flex min-w-0 flex-col gap-1 px-1 py-1.5">
              <p className="min-w-0 break-words text-[13px] text-[var(--color-text-primary)]">
                <b><PersonName row={d} businessClassName="font-normal text-[var(--color-text-tertiary)]" /></b> <span className="text-[12px] text-[var(--color-text-tertiary)]">· {duplicateReasonWords(d)}</span>
              </p>
              {asking === d.record_id ? (
                <form className="flex min-w-0 flex-wrap items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) dismiss(d); }}>
                  <input autoFocus aria-label="Why are they not the same?" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
                    placeholder="Why are they not the same?" className={`${CONTROL_CLASS} !h-8 min-w-0 flex-1 text-[12.5px]`} />
                  <button type="submit" disabled={disabled || !reason.trim() || busy === d.record_id} className={SMALL}>Save</button>
                  <button type="button" onClick={() => { setAsking(""); setReason(""); }} className={SMALL}>Cancel</button>
                </form>
              ) : (
                <div className="flex flex-wrap items-center gap-0.5">
                  <SideLink side={side(d)} className={SMALL} data-help="Open that card beside this one to compare.">Open</SideLink>
                  <button type="button" disabled={disabled} className={SMALL} data-help="Merge that card into this one. Its touches, notes, contacts, people, demos, files and links move here; Undo stays on this card for 7 days."
                    onClick={() => { close(); onMerge?.({ id: d.record_id, name: d.name }); }}>Merge…</button>
                  <button type="button" disabled={disabled} className={SMALL} data-help="They are two different hosts. The pair stops showing as a possible duplicate; your reason goes on both cards' History."
                    onClick={() => { setAsking(d.record_id); setReason(""); }}>Not a duplicate</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}
