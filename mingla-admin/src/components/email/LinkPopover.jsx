// Issue #4847 (Seth 13 Dec): click or put the caret in a link inside an Admin rich text editor and a small popover
// anchored to it shows where it goes (opens in a new tab), Edit and Remove link. Cmd/Ctrl+K on a link opens Edit.
// Used by EmailBodyEditor (card email, campaigns, automations, setup packs) and the Blog editor.
//   rootRef: the editor's element (only links inside it count). onEdit(anchor): open the editor's link modal for it.
//   disabled: hide it (the modal is open).
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, Pencil, Unlink } from "lucide-react";
import { isLinkShortcut, linkDestinationWords, linkFrom, linkOpenHref, readLink, unwrapLink } from "../../lib/linkEditing";

export function LinkPopover({ rootRef, onEdit, disabled = false }) {
  const [at, setAt] = useState(null); // { anchor, rect }

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const place = () => {
      const sel = window.getSelection();
      const anchor = sel?.rangeCount ? linkFrom(sel.anchorNode, root) : null;
      setAt(anchor && anchor.isConnected ? { anchor, rect: anchor.getBoundingClientRect() } : null);
    };
    const onKey = (event) => {
      if (!isLinkShortcut(event)) return;
      const sel = window.getSelection();
      const anchor = sel?.rangeCount ? linkFrom(sel.anchorNode, root) : null;
      if (!anchor) return;
      event.preventDefault();
      event.stopPropagation();
      onEdit(anchor);
    };
    document.addEventListener("selectionchange", place);
    root.addEventListener("click", place);
    root.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("selectionchange", place);
      root.removeEventListener("click", place);
      root.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [rootRef, onEdit]);

  if (!at || disabled) return null;
  const link = readLink(at.anchor);
  const open = linkOpenHref(link);
  const keep = (event) => event.preventDefault(); // the caret stays in the link while a button is pressed
  const remove = () => {
    const anchor = at.anchor;
    const editable = anchor.closest("[contenteditable]");
    unwrapLink(anchor);
    if (editable) editable.dispatchEvent(new InputEvent("input", { bubbles: true }));
    setAt(null);
  };
  const BTN = "inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-100)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-300)]";
  return createPortal(
    <div data-link-popover="" role="dialog" aria-label="Link" onMouseDown={keep}
      style={{ position: "fixed", top: Math.round(at.rect.bottom + 6), left: Math.round(Math.max(8, Math.min(at.rect.left, window.innerWidth - 360))), zIndex: 1000 }}
      className="flex max-w-[352px] items-center gap-1 rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-1 shadow-lg">
      {open
        ? <a href={open} target="_blank" rel="noopener noreferrer" title={open} className="inline-flex min-h-9 min-w-0 items-center gap-1.5 truncate rounded-md px-2 text-xs text-[var(--color-brand-700)] underline hover:bg-[var(--gray-100)]"><ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{linkDestinationWords(link)}</span></a>
        : <span className="min-w-0 truncate px-2 text-xs text-[var(--color-text-secondary)]">{linkDestinationWords(link)}</span>}
      <span aria-hidden="true" className="h-5 w-px shrink-0 bg-[var(--gray-200)]" />
      <button type="button" data-link-edit="" onClick={() => onEdit(at.anchor)} className={BTN} title="Edit (⌘K)"><Pencil aria-hidden="true" className="h-3.5 w-3.5" />Edit</button>
      <button type="button" data-link-remove="" onClick={remove} className={BTN}><Unlink aria-hidden="true" className="h-3.5 w-3.5" />Remove link</button>
    </div>,
    document.body,
  );
}

