// Issue #4847 S18 — the same filter bar on Next up, Pipeline and Calls.
//
// Each filter opens a picker where you tick one or more values, with a live
// count beside each. A filter in use turns black and lists its values. Clear
// one from its picker or all from the bar. Save view keeps the filters under a
// name (ops_saved_views: personal, or shared with the team); Share link copies
// the address with every filter in it; "9 of 14 cards" says how much is hidden.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Link2, Search, SlidersHorizontal, Star } from "lucide-react";
import { MenuItem, Popover } from "../ops/Popover";
import { fitCount } from "../../lib/fitRow";
import { useToast } from "../../context/ToastContext";
import { useOpsPoll } from "../../hooks/useOpsWork";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { activeCount, resultWords, valueCounts } from "../../lib/workFilters";
import { FOCUS, ReasonSheet } from "./WorkKit";

function Picker({ field, label, options, value, counts, onChange }) {
  const on = value.length > 0;
  const picked = options.filter((o) => value.includes(o.value)).map((o) => o.label);
  const words = picked.join(", ");
  // Part A: the button always shows its whole label. One value is named; more say how many.
  const shortWords = picked.length === 1 ? picked[0] : `${picked.length}`;
  return (
    <Popover label={`${label}${on ? `: ${words}` : ""}`} width="w-64" dataAttr={`filter-${field}`} rootClassName="shrink-0"
      button={<span title={on ? words : undefined} className="inline-flex items-center gap-1 whitespace-nowrap">{label}{on ? <b>{picked.length === 1 ? ": " : " · "}{shortWords}</b> : null}<ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /></span>}
      buttonClassName={`inline-flex h-9 items-center rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${on ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-text2)]"}`}>
      {() => (
        <div role="group" aria-label={label} className="flex max-h-[60vh] flex-col overflow-y-auto p-1">
          {options.map((o) => {
            const checked = value.includes(o.value);
            return (
              <label key={o.value} data-filter-option={`${field}:${o.value}`} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 text-[13.5px] hover:bg-[var(--a-well)]">
                <input type="checkbox" checked={checked} onChange={() => onChange(checked ? value.filter((v) => v !== o.value) : [...value, o.value])} className="h-4 w-4 accent-[var(--a-ink)]" />
                <span className="min-w-0 flex-1 break-words">{o.label}</span>
                <span className="tabular-nums text-[12.5px] text-[var(--a-text2)]">{counts.get(o.value) || 0}</span>
              </label>
            );
          })}
          {on && <button type="button" onClick={() => onChange([])} className={`min-h-11 rounded-md px-2 text-left text-[13px] font-semibold underline ${FOCUS}`}>Clear {label}</button>}
        </div>
      )}
    </Popover>
  );
}

/** #4847 P9: how many of the row's controls fit its width, from the hidden copy. */
function useFitCount(total) {
  const boxRef = useRef(null);
  const measureRef = useRef(null);
  const [count, setCount] = useState(total);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const m = measureRef.current;
    if (!box || !m) return undefined;
    const apply = () => {
      const kids = [...m.children];
      const more = kids.pop();
      const widths = kids.map((k) => k.getBoundingClientRect().width);
      setCount(fitCount(widths, box.clientWidth, more ? more.getBoundingClientRect().width : 0, 6));
    };
    apply();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    ro?.observe(box); ro?.observe(m);
    return () => ro?.disconnect();
  }, [total]);
  return [boxRef, measureRef, Math.min(count, total)];
}

function Toggle({ label, on, onChange, count }) {
  return (
    <button type="button" aria-pressed={on ? "true" : "false"} onClick={() => onChange(!on)}
      className={`inline-flex h-9 shrink-0 items-center gap-1 rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${on ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-text2)]"} ${FOCUS}`}>
      {on && <Check aria-hidden="true" className="h-3.5 w-3.5" />}{label}{count != null ? ` ${count}` : ""}
    </button>
  );
}

/**
 * `fields`: [{ key, label, options: [{ value, label }] }]; `toggles`: [{ key,
 * label, count }]; `rows`: everything before filtering (for the live counts);
 * `filters` and `onChange(next)` from lib/workFilters; `shown`/`total` for the
 * result words; `scope` names the screen for saved views ("pipeline", "calls").
 */
export function FilterBar({ scope, fields, toggles = [], rows, filters, onChange, shown, total, noun = "cards", me = "", today = "", onApplyView }) {
  const { addToast } = useToast();
  const [typed, setTyped] = useState(filters.q || "");
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const views = useOpsPoll(() => crm.fetchSavedViews(), { key: "saved-views", intervalMs: 300_000 });
  const mine = useMemo(() => (Array.isArray(views.data?.views) ? views.data.views : Array.isArray(views.data) ? views.data : []).filter((v) => !v.params?.scope || v.params.scope === scope), [views.data, scope]);
  const n = activeCount(filters);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      addToast({ variant: "success", title: "Link copied", description: "It opens this board with these filters." });
    } catch {
      addToast({ variant: "error", title: "Couldn’t copy the link", description: "Your browser blocked copying. Copy the address bar instead." });
    }
  };
  // #4847 P9 (Seth 11 Dec): ONE row that never wraps. The controls that fit
  // are drawn in order; the rest fold behind "Filters" (priority plus). A
  // hidden copy of every control measures them, so the fold follows the real
  // width (a panel opening, a phone). Nothing here clips: menus open below.
  const items = [
    { key: "q", ghost: <span className="block h-9 w-[11rem]" />, node: (
      <form role="search" className="relative flex w-[11rem] shrink-0 items-center" onSubmit={(e) => { e.preventDefault(); onChange({ ...filters, q: typed.trim().slice(0, 160) }); }}>
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--a-text2)]" />
        <label className="sr-only" htmlFor={`fb-${scope}-q`}>Search</label>
        <input id={`fb-${scope}-q`} type="search" value={typed} placeholder="Search" maxLength={160}
          onChange={(e) => { setTyped(e.target.value); if (!e.target.value) onChange({ ...filters, q: "" }); }}
          onBlur={() => onChange({ ...filters, q: typed.trim().slice(0, 160) })}
          className={`h-9 w-full rounded-full border border-[var(--a-line)] bg-[var(--a-panel)] pl-8 pr-2 text-[13px] ${FOCUS}`} />
      </form>
    ) },
    ...fields.map((f) => ({ key: `f-${f.key}`, node: (
      <Picker field={f.key} label={f.label} options={f.options} value={filters[f.key] || []}
        counts={valueCounts(rows, filters, f.key, { me, today })} onChange={(v) => onChange({ ...filters, [f.key]: v })} />
    ) })),
    ...toggles.map((t) => ({ key: `t-${t.key}`, node: <Toggle label={t.label} count={t.count} on={!!filters[t.key]} onChange={(v) => onChange({ ...filters, [t.key]: v })} /> })),
    ...(n > 0 ? [{ key: "clear", node: <button type="button" data-clear-filters="" onClick={() => { setTyped(""); onChange({}); }} className={`h-9 shrink-0 whitespace-nowrap rounded-md px-2 text-[12.5px] font-semibold underline ${FOCUS}`}>Clear filters</button> }] : []),
    { key: "count", node: <span data-result-count="" className="shrink-0 whitespace-nowrap text-[13px] tabular-nums text-[var(--a-text2)]">{resultWords(shown, total, noun)}</span> },
    ...(mine.length > 0 ? [{ key: "views", node: (
      <Popover label="Saved views" role="menu" width="w-64" dataAttr="saved-views" rootClassName="shrink-0"
        button={<span className="inline-flex items-center gap-1 whitespace-nowrap"><Star aria-hidden="true" className="h-3.5 w-3.5" />Views<ChevronDown aria-hidden="true" className="h-3.5 w-3.5" /></span>}
        buttonClassName="inline-flex h-9 items-center rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold">
        {(close) => mine.map((v) => <MenuItem key={v.id} onClick={() => { close(); onApplyView?.(v.params); }}>{v.name}{v.shared ? " · team" : ""}</MenuItem>)}
      </Popover>
    ) }] : []),
    { key: "share", node: <button type="button" data-share-link="" onClick={copyLink} className={`inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}><Link2 aria-hidden="true" className="h-3.5 w-3.5" />Share link</button> },
    { key: "save", node: <button type="button" data-save-view="" onClick={() => { setName(""); setShared(false); setSaving(true); }} className={`inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}><Star aria-hidden="true" className="h-3.5 w-3.5" />Save view</button> },
  ];
  const [boxRef, measureRef, fitN] = useFitCount(items.length);
  const shownItems = items.slice(0, fitN);
  const folded = items.slice(fitN);
  const foldedOn = folded.filter((it) => /^[ft]-/.test(it.key) && (it.key.startsWith("f-") ? (filters[it.key.slice(2)] || []).length > 0 : !!filters[it.key.slice(2)])).length;
  return (
    <div data-filter-bar={scope} ref={boxRef} className="relative flex min-w-[8rem] flex-1 flex-col max-[599.98px]:order-last max-[599.98px]:basis-full">
      <div className="flex min-w-0 flex-nowrap items-center gap-1.5">
        {shownItems.map((it) => <span key={it.key} className="inline-flex shrink-0">{it.node}</span>)}
        {folded.length > 0 && (
          <Popover label="More filters" width="w-[min(22rem,90vw)]" align="right" dataAttr="more-filters" rootClassName="ml-auto shrink-0"
            button={<span className="inline-flex items-center gap-1 whitespace-nowrap"><SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />Filters{foldedOn ? ` · ${foldedOn}` : ""}</span>}
            buttonClassName={`inline-flex h-9 items-center rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${foldedOn ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-ink)]"}`}>
            {() => (
              <div data-folded-filters="" className="flex flex-wrap items-center gap-1.5 p-1">
                {folded.map((it) => <span key={it.key} className="inline-flex shrink-0">{it.node}</span>)}
              </div>
            )}
          </Popover>
        )}
      </div>
      {/* The measuring copy: invisible, not focusable, not read out. */}
      <div ref={measureRef} aria-hidden="true" inert className="pointer-events-none invisible absolute left-0 top-0 flex flex-nowrap items-center gap-1.5">
        {items.map((it) => <span key={it.key} className="inline-flex shrink-0">{it.ghost || it.node}</span>)}
        <span data-measure-more="" className="inline-flex shrink-0"><span className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold"><SlidersHorizontal className="h-3.5 w-3.5" />Filters · 99</span></span>
      </div>
      <ReasonSheet open={saving} needReason={false} title="Save this view" saveLabel="Save view" extraValid={name.trim().length > 0}
        intro="Keeps these filters under a name, at the top of this screen."
        onCancel={() => setSaving(false)}
        onSave={async () => {
          try {
            await crm.saveView(null, name.trim(), { ...filters, scope }, shared);
            setSaving(false); views.refetch({ quiet: true });
            addToast({ variant: "success", title: `Saved “${name.trim()}”` });
            return "";
          } catch (e) { return errorWords(e); }
        }}>
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold">Name
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal" />
        </label>
        <label className="flex min-h-11 items-center gap-2 text-[13.5px]"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="h-4 w-4" />Share with the team</label>
      </ReasonSheet>
    </div>
  );
}
