// Issue #4959 §8.2 — "+ Add filter": a search box, then each field with its values (counts from People's facets
// where People has them). In the play sheet the same menu also offers "Lists" and "Not in list".
import { useMemo, useRef, useState, useEffect } from "react";
import { addFilterGroups } from "../../lib/audienceModel";
import { useDismiss } from "./AudiencePicker";

export function AddFilterMenu({ facets, languages, usedKeys = [], lists = null, usedLists = [], onPick, onPickList, onClose, triggerId, title = "Search fields" }) {
  const panelRef = useRef(null);
  const searchRef = useRef(null);
  const [query, setQuery] = useState("");
  useDismiss(true, onClose, panelRef, triggerId);
  useEffect(() => { searchRef.current?.focus(); }, []);
  const groups = useMemo(() => addFilterGroups({ facets, languages, query, usedKeys }), [facets, languages, query, usedKeys]);
  const q = query.trim().toLowerCase();
  const listOptions = (Array.isArray(lists) ? lists : [])
    .filter((l) => !l.archived_at && !usedLists.includes(l.id) && (!q || "lists not in list".includes(q) || l.name.toLowerCase().includes(q)));

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Add filter"
      className="absolute left-0 top-full z-30 mt-2 flex max-h-[70vh] w-[300px] max-w-[calc(100vw-2rem)] flex-col whitespace-normal rounded-2xl border border-[var(--color-text-primary)] bg-[var(--color-background-primary)] shadow-xl max-[640px]:right-0 max-[640px]:w-auto max-[640px]:max-w-none"
    >
      <div className="p-3 pb-1">
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={title}
          aria-label="Search fields"
          className="h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)]"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {groups.length === 0 && listOptions.length === 0 && <p className="px-3 py-4 text-sm text-[var(--color-text-tertiary)]">Nothing called that.</p>}
        {groups.map((group) => (
          <div key={group.key}>
            <div className="mx-2 mb-0.5 mt-2.5 text-[11.5px] font-bold text-[var(--color-text-tertiary)]">{group.label}</div>
            {group.values.map((option) => (
              <button
                key={`${group.key}:${option.value}`}
                type="button"
                onClick={() => onPick({ key: group.key, value: option.value })}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left text-sm hover:bg-[var(--gray-100)]"
              >
                <span className="truncate" title={option.label}>{option.label}</span>
                {option.count !== undefined && <span className="shrink-0 text-[13px] tabular-nums text-[var(--color-text-tertiary)]">{Number(option.count).toLocaleString()}</span>}
              </button>
            ))}
          </div>
        ))}
        {onPickList && listOptions.length > 0 && (
          <>
            {[["include", "Lists"], ["exclude", "Not in list"]].map(([mode, label]) => (
              <div key={mode}>
                <div className="mx-2 mb-0.5 mt-2.5 text-[11.5px] font-bold text-[var(--color-text-tertiary)]">{label}</div>
                {listOptions.map((list) => (
                  <button
                    key={`${mode}:${list.id}`}
                    type="button"
                    onClick={() => onPickList({ id: list.id, mode })}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left text-sm hover:bg-[var(--gray-100)]"
                  >
                    <span className="truncate" title={list.name}>{list.name}</span>
                    <span className="shrink-0 text-[13px] tabular-nums text-[var(--color-text-tertiary)]">{Number(list.matched || 0).toLocaleString()}</span>
                  </button>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
