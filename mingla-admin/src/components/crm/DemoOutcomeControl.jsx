// Issue #4847 S8 (M55) — on the card's demo row: the demo's outcome ("Held · yes", "No-show", or "Needs an outcome"
// once it ended with none) and Set outcome (or Change), which opens the three choices with an optional note.
// The server refuses Held or No-show before the demo started; the button only shows once it has.
import { useState } from "react";
import { useToast } from "../../context/ToastContext";
import { announceNextUpChange } from "../../hooks/useNextUp";
import { canSetOutcome, outcomeTone, outcomeWords } from "../../lib/touchesModel";
import { Chip, FOCUS } from "../work/WorkKit";
import { DemoOutcomeSheet } from "../work/DemoOutcomeSheet";

export function DemoOutcomeControl({ demo, name = "", disabled = false, onChanged }) {
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  const words = outcomeWords(demo);
  const can = canSetOutcome(demo);
  if (!words && !can) return null;
  return (
    <>
      {words && (
        <span data-demo-outcome={demo?.outcome || "needs"} title={demo?.outcome_reason || undefined}>
          <Chip tone={outcomeTone(demo)}>{words}{demo?.outcome_by_name ? ` · ${demo.outcome_by_name}` : ""}</Chip>
        </span>
      )}
      {can && (
        <button type="button" data-set-demo-outcome="" disabled={disabled} onClick={() => setOpen(true)}
          data-help="Say how this demo went: Held and yes, Held and not now, or No-show. Held moves the card to Demo held; No-show sends it back to Reaching out with a rebook task."
          className={`inline-flex h-8 items-center rounded-lg px-2 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>
          {demo?.outcome ? "Change" : "Set outcome"}
        </button>
      )}
      <DemoOutcomeSheet open={open} bookingId={demo?.booking_id} name={name} current={demo?.outcome || null} onClose={() => setOpen(false)}
        onSaved={(w) => { setOpen(false); onChanged?.(); announceNextUpChange(); addToast({ variant: "success", title: `Outcome set: ${w}` }); }} />
    </>
  );
}
