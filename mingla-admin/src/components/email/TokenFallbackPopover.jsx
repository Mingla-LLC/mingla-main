// Issue #4847 M44: click a chip to say what it reads when the card has no value for it. Empty: the email waits until
// the card is filled (never sent with a gap). Words (up to 40 characters): used instead, e.g. "Hi there,".
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { chipHtml, cleanFallback, FALLBACK_MAX, tokenLabel } from "../../lib/mergeTokens";
import { removeChip, replaceChip } from "./tokenChips";

export function TokenFallbackPopover({ edit, tokens, onClose }) {
  const [words, setWords] = useState(edit.fallback || "");
  const box = useRef(null);
  useEffect(() => {
    const away = (event) => { if (box.current && !box.current.contains(event.target)) onClose(); };
    document.addEventListener("mousedown", away, true);
    return () => document.removeEventListener("mousedown", away, true);
  }, [onClose]);
  const label = tokenLabel(edit.name, tokens) || `{${edit.name}}`;
  const save = () => {
    if (edit.chip.isConnected) replaceChip(edit.chip, chipHtml(edit.name, cleanFallback(words), tokens));
    onClose();
  };
  const remove = () => {
    if (edit.chip.isConnected) removeChip(edit.chip);
    onClose();
  };
  const BTN = "inline-flex min-h-9 items-center whitespace-nowrap rounded-md px-3 text-xs font-semibold";
  return createPortal(
    <div ref={box} data-token-fallback="" role="dialog" aria-label={`${label}: when it's blank`}
      style={{ position: "fixed", top: Math.round(edit.rect.bottom + 6), left: Math.round(Math.max(8, Math.min(edit.rect.left, window.innerWidth - 328))), zIndex: 1000 }}
      className="w-80 rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-3 shadow-lg">
      <p className="text-[13px] font-semibold text-[var(--color-text-primary)]">{label}</p>
      <label className="mt-2 block text-xs font-medium text-[var(--color-text-secondary)]">When it's blank, use
        <input autoFocus value={words} maxLength={FALLBACK_MAX} onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } if (e.key === "Escape") onClose(); }}
          placeholder="Nothing: the email waits" data-token-fallback-input=""
          className="mt-1 min-h-9 w-full rounded-md border border-[var(--gray-300)] px-2 text-[13px] text-[var(--color-text-primary)]" />
      </label>
      <p className="mt-1.5 text-[11.5px] text-[var(--color-text-tertiary)]">
        {cleanFallback(words) ? `A card with no ${label.toLowerCase()} reads “${cleanFallback(words)}”.` : `A card with no ${label.toLowerCase()} waits, so nothing goes with a gap.`}
      </p>
      <div className="mt-2 flex items-center gap-1">
        <button type="button" onClick={remove} className={`${BTN} mr-auto text-[var(--color-error-700)] hover:bg-red-50`}>Remove</button>
        <button type="button" onClick={onClose} className={`${BTN} text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)]`}>Cancel</button>
        <button type="button" onClick={save} data-token-fallback-save="" className={`${BTN} bg-[var(--color-text-primary)] text-white`}>Save</button>
      </div>
    </div>,
    document.body,
  );
}
