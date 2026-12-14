// Issue #4847 M44: the Insert menu for short codes. Each entry is the token's plain label and what it reads: the real
// card's value when the editor has one (or "blank", and what happens then), else a sample. Picking one adds a chip.
//   tokens: [{ value: "{first_name}", label, example, help?, blank? }]; onPick(value); up: opens upward.
import { useRef } from "react";

export function TokenMenu({ tokens, onPick, up = false, icon = null, label = "Insert ▾", disabled = false }) {
  const ref = useRef(null);
  const keep = (event) => event.preventDefault(); // the caret stays where it was while the menu is used
  return (
    <details ref={ref} className="relative" data-token-menu="">
      <summary onMouseDown={keep} aria-disabled={disabled || undefined}
        className="flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-md border border-[var(--gray-200)] bg-[var(--color-background-primary)] px-2 py-1 text-[11px] font-semibold text-[var(--color-text-secondary)]">
        {icon}{label}
      </summary>
      <div role="menu" className={`absolute right-0 z-30 w-72 max-w-[80vw] rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-1 shadow-lg ${up ? "bottom-full mb-1" : "top-full mt-1"}`}>
        {(tokens || []).map((token) => (
          <button key={token.value} type="button" role="menuitem" title={token.help || undefined} disabled={disabled}
            onMouseDown={keep}
            onClick={() => { if (ref.current) ref.current.open = false; onPick(token.value); }}
            className="flex w-full min-w-0 items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-xs hover:bg-[var(--gray-50)]">
            <span className="shrink-0 font-semibold text-[var(--color-text-primary)]">{token.label}</span>
            <span className={`min-w-0 truncate ${token.blank ? "text-[var(--color-warning-700,#b45309)]" : "text-[var(--color-text-tertiary)]"}`}>
              {token.blank ? "blank on this card" : token.example}
            </span>
          </button>
        ))}
      </div>
    </details>
  );
}
