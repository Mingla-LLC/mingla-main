// Issue #4847 S32.7, S24.9-S24.12 — the outcome sheet.
//
// A bottom sheet (on a phone; a small dialog wider): a drag handle, the six
// outcomes as full-width one-line buttons 48px tall, 24px of breathing room
// above the home bar. It closes by swiping down, tapping outside or Cancel.
// The outcome is logged as the call (crm_record_log); the server applies the
// S24 rule (next date, tries of 6, park, Lost, demo). Not interested and
// Wrong number need a reason or the bad number, so they open the host card.
import { useEffect, useRef, useState } from "react";
import { CALL_OUTCOMES, errorWords } from "../../lib/crmModel";
import { logActivity, newRequestKey } from "../../services/crmService";
import { useToast } from "../../context/ToastContext";
import { announceNextUpChange } from "../../hooks/useNextUp";
import { FOCUS } from "./WorkKit";

const NEEDS_CARD = new Set(["not_interested", "wrong_number"]);

export function OutcomeSheet({ open, row, onClose, onLogged, onOpenCard }) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState("");
  const startY = useRef(null);
  const [dy, setDy] = useState(0);
  const sheetRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    setDy(0);
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => sheetRef.current?.querySelector("button[data-outcome]")?.focus());
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open || !row) return null;
  const pick = async (o) => {
    if (NEEDS_CARD.has(o.value)) { onClose(); onOpenCard?.(row); return; }
    setBusy(o.value);
    try {
      await logActivity(row.record_id || row.id, { kind: "touch", channel: "phone", direction: "outbound", outcome: o.value }, newRequestKey());
      addToast({ variant: "success", title: `${o.label} · logged on ${row.name}`, description: "The next step was set from it." });
      announceNextUpChange();
      onLogged?.(row, o.value);
      onClose();
    } catch (e) {
      addToast({ variant: "error", title: "That outcome wasn’t saved", description: errorWords(e) });
    } finally {
      setBusy("");
    }
  };
  return (
    <div data-outcome-sheet="" className="fixed inset-0 flex items-end justify-center min-[600px]:items-center" style={{ zIndex: "var(--z-modal)" }}>
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 cursor-default bg-[var(--a-scrim)]" />
      <div ref={sheetRef} role="dialog" aria-modal="true" aria-label={`Set the outcome for ${row.name}`}
        style={{ transform: dy > 0 ? `translateY(${dy}px)` : undefined, paddingBottom: "calc(24px + env(safe-area-inset-bottom))" }}
        onTouchStart={(e) => { startY.current = e.touches[0].clientY; }}
        onTouchMove={(e) => { if (startY.current != null) setDy(Math.max(0, e.touches[0].clientY - startY.current)); }}
        onTouchEnd={() => { if (dy > 80) onClose(); setDy(0); startY.current = null; }}
        className="relative w-full max-w-[440px] rounded-t-[16px] border-t-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] px-4 pt-2 min-[600px]:rounded-[16px] min-[600px]:border-[1.5px]">
        <div aria-hidden="true" className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-[var(--a-line)]" />
        <p className="mb-3 text-[15px] font-semibold text-[var(--a-ink)]">What happened with {row.name}?</p>
        <div className="flex flex-col gap-2">
          {CALL_OUTCOMES.map((o) => (
            <button key={o.value} type="button" data-outcome={o.value} disabled={!!busy} onClick={() => pick(o)}
              className={`min-h-12 w-full whitespace-nowrap rounded-[10px] border-[1.5px] border-[var(--a-rule)] px-3 text-left text-[15px] font-semibold text-[var(--a-ink)] hover:bg-[var(--a-well)] disabled:opacity-60 ${FOCUS}`}>
              {busy === o.value ? "Saving…" : o.label}
            </button>
          ))}
          <button type="button" onClick={onClose} className={`h-12 w-full rounded-[10px] text-[15px] font-semibold text-[var(--a-text2)] ${FOCUS}`}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
