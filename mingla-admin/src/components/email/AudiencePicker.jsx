// Issue #4959 §8.3 — the audience picker: plays in their groups, saved audiences, lists, then Everyone. Search
// narrows; arrow keys move; Enter picks. Admins get a ⋯ menu per item, the footer actions (Paste a list, Upload
// CSV, New play) and an Archived view; other teammates pick only.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Spinner } from "../ui/Spinner";
import { archivedItems, pickerCount, pickerSections } from "../../lib/audienceModel";

/**
 * Close a popover on Escape and on a click outside it, and give focus back to the button that opened it.
 * `triggerId` is the opener's id (read when an event happens, never during render); `panelRef` the popover.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useDismiss(open, onClose, panelRef, triggerId) {
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!open) return undefined;
    const trigger = () => (triggerId ? document.getElementById(triggerId) : null);
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current?.();
        trigger()?.focus?.();
      }
    };
    const onDown = (event) => {
      const panel = panelRef.current;
      if (!panel || panel.contains(event.target) || trigger()?.contains?.(event.target)) return;
      closeRef.current?.();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, panelRef, triggerId]);
}

const fmt = (value) => Number(value).toLocaleString();

function ItemMenu({ item, onAction, onClose }) {
  const ref = useRef(null);
  useDismiss(true, onClose, ref, null);
  const actions = item.type === "list"
    ? [["rebuild", "Rebuild"], ["archive", "Archive"]]
    : [["edit", "Edit"], ["duplicate", "Duplicate"], ["history", "History"], ["archive", "Archive"]];
  return (
    <div ref={ref} role="menu" className="absolute right-1 top-8 z-30 w-36 rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-1 shadow-lg">
      {actions.map(([action, label]) => (
        <button
          key={action}
          type="button"
          role="menuitem"
          onClick={() => { onClose(); onAction(action, item); }}
          className={`block w-full whitespace-nowrap rounded-md px-3 py-1.5 text-left text-sm hover:bg-[var(--gray-50)] ${action === "archive" ? "text-[var(--color-error-700)]" : "text-[var(--color-text-primary)]"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * @param {object} props
 * @param {{groups: object[], audiences: object[], lists: object[]} | null} props.data
 * @param {Record<string, {matched: number, goal_reached: number}> | null} props.counts
 */
export function AudiencePicker({
  data, loading, loadError, onRetry, counts, countsError, everyoneCount, isAdmin, selectedId,
  onPick, onAction, onFooter, onRestore, onClose, triggerId,
}) {
  const panelRef = useRef(null);
  const searchRef = useRef(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [menuFor, setMenuFor] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  useDismiss(true, onClose, panelRef, triggerId);
  useEffect(() => { searchRef.current?.focus(); }, []);

  const sections = useMemo(() => pickerSections(data, query), [data, query]);
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const archived = useMemo(() => archivedItems(data), [data]);

  const countFor = useCallback((item) => {
    if (item.type === "everyone") return everyoneCount === undefined || everyoneCount === null ? "…" : fmt(everyoneCount);
    if (countsError) return "—";
    const value = pickerCount(counts, item.id);
    return value === null ? "…" : fmt(value);
  }, [counts, countsError, everyoneCount]);

  const onKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, Math.max(flat.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter" && flat[active]) {
      event.preventDefault();
      onPick(flat[active]);
    }
  };

  let index = -1;
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Choose audience"
      className="absolute left-0 top-full z-30 mt-2 flex max-h-[70vh] w-[380px] max-w-[calc(100vw-2rem)] flex-col whitespace-normal rounded-2xl border border-[var(--color-text-primary)] bg-[var(--color-background-primary)] shadow-xl max-[640px]:right-0 max-[640px]:w-auto max-[640px]:max-w-none"
      onKeyDown={onKeyDown}
    >
      <div className="p-3 pb-1">
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          placeholder="Search plays, audiences and lists"
          aria-label="Search audiences"
          className="h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)]"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" role="listbox" aria-label="Audiences">
        {loading && !data ? (
          <div className="flex items-center gap-2 px-3 py-4 text-sm text-[var(--color-text-secondary)]"><Spinner size="xs" /> Loading audiences…</div>
        ) : loadError ? (
          <div role="alert" className="px-3 py-4 text-sm text-[var(--color-text-secondary)]">
            <p>Couldn't load audiences.</p>
            <button type="button" onClick={onRetry} className="mt-2 whitespace-nowrap rounded-lg border border-[var(--gray-300)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--color-text-primary)]">Try again</button>
          </div>
        ) : showArchived ? (
          <>
            <div className="mx-2 mb-1 mt-2 flex items-center justify-between text-[11.5px] font-bold text-[var(--color-text-tertiary)]">
              <span>Archived</span>
              <button type="button" onClick={() => setShowArchived(false)} className="whitespace-nowrap font-semibold text-[var(--color-brand-700)] hover:underline">Back</button>
            </div>
            {archived.length === 0 ? <p className="px-3 py-3 text-sm text-[var(--color-text-tertiary)]">Nothing archived.</p> : archived.map((item) => (
              <div key={`${item.type}:${item.id}`} className="flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-sm">
                <span className="min-w-0 truncate" title={item.name}>{item.name}</span>
                <button type="button" onClick={() => onRestore(item)} className="shrink-0 whitespace-nowrap text-xs font-semibold text-[var(--color-brand-700)] hover:underline">Restore</button>
              </div>
            ))}
          </>
        ) : flat.length === 0 ? (
          <p className="px-3 py-4 text-sm text-[var(--color-text-tertiary)]">Nothing called that.</p>
        ) : sections.map((section) => (
          <div key={section.key}>
            {section.title ? (
              <div className="mx-2 mb-0.5 mt-2.5 flex justify-between text-[11.5px] font-bold text-[var(--color-text-tertiary)]">
                <span>{section.title}</span><span>{section.items.length}</span>
              </div>
            ) : <div className="mx-2 my-2 border-t border-[var(--gray-200)]" />}
            {section.items.map((item) => {
              index += 1;
              const at = index;
              const current = item.id === selectedId;
              return (
                <div key={`${item.type}:${item.id}`} className="relative">
                  <button
                    type="button"
                    role="option"
                    aria-selected={current}
                    aria-current={current ? "true" : undefined}
                    onMouseEnter={() => setActive(at)}
                    onClick={() => onPick(item)}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left text-sm ${at === active ? "bg-[var(--gray-100)]" : ""} ${isAdmin && item.type !== "everyone" ? "pr-9" : ""}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate" title={item.name}>{item.name}</span>
                      {item.builtIn && <span className="shrink-0 rounded-full bg-[var(--gray-100)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-text-secondary)]">Mingla</span>}
                    </span>
                    <span className="shrink-0 text-[13px] tabular-nums text-[var(--color-text-tertiary)]">{countFor(item)}</span>
                  </button>
                  {isAdmin && item.type !== "everyone" && (
                    <button
                      type="button"
                      aria-label={`More for ${item.name}`}
                      aria-haspopup="menu"
                      onClick={() => setMenuFor(menuFor === item.id ? null : item.id)}
                      className="absolute right-1 top-1 rounded-md p-1 text-[var(--color-text-tertiary)] hover:bg-[var(--gray-100)] hover:text-[var(--color-text-primary)]"
                    >
                      <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                  {menuFor === item.id && <ItemMenu item={item} onAction={onAction} onClose={() => setMenuFor(null)} />}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--gray-200)] px-3 py-2.5">
        {isAdmin ? (
          <>
            <span className="flex flex-wrap items-center gap-1">
              <button type="button" onClick={() => onFooter("paste")} className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-semibold hover:bg-[var(--gray-100)]">Paste a list</button>
              <button type="button" onClick={() => onFooter("csv")} className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-semibold hover:bg-[var(--gray-100)]">Upload CSV</button>
              <button type="button" onClick={() => setShowArchived((v) => !v)} className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)]">Archived</button>
            </span>
            <button type="button" onClick={() => onFooter("new_play")} className="whitespace-nowrap rounded-lg border border-[var(--gray-300)] px-3 py-1.5 text-[13px] font-semibold hover:border-[var(--color-text-primary)]">New play</button>
          </>
        ) : (
          <p className="text-xs text-[var(--color-text-tertiary)]">Ask an admin to add plays or lists.</p>
        )}
      </div>
    </div>
  );
}
