// Issue #4959 §8.2 — the Audience row: label, picker button (name and count), chips, "+ Add filter", and the
// summary on the right ("461 will receive · 54 left out (why)"). The (why) popover lists the matched count and
// each reason people are left out, in fixed order and words; for lists, the rows never sent.
import { useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import {
  MAX_ADDED_FILTERS,
  chipFor,
  leftOutReasons,
  listRowLines,
  summaryState,
} from "../../lib/audienceModel";
import { useDismiss } from "./AudiencePicker";

const fmt = (value) => Number(value || 0).toLocaleString();

function Chip({ field, value, onRemove, muted = false }) {
  return (
    <span className={`inline-flex min-h-[30px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[12.5px] ${muted ? "border-[var(--gray-200)] bg-[var(--gray-50)] text-[var(--color-text-secondary)]" : "border-[var(--gray-300)] bg-[var(--color-background-primary)] text-[var(--color-text-primary)]"} ${onRemove ? "pr-1" : ""}`}>
      <i className="not-italic text-[var(--color-text-tertiary)]">{field}</i>
      <b className="max-w-[180px] truncate font-semibold" title={value}>{value}</b>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remove ${field}`} className="grid h-[22px] w-[22px] place-items-center rounded-full text-[var(--color-text-tertiary)] hover:bg-[var(--gray-100)]">
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

export const PICKER_BUTTON_ID = "email-audience-picker-button";
const MORE_FILTERS_ID = "email-more-filters-button";

/** #4959 §5.3 row 1: every chip after the first collapses into "+N filters"; its popover lists them, each removable. */
function MoreFilters({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(open, () => setOpen(false), ref, MORE_FILTERS_ID);
  return (
    <span className="relative shrink-0" data-more-filters={items.length}>
      <button id={MORE_FILTERS_ID} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="min-h-[30px] whitespace-nowrap rounded-full border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)]">
        +{items.length} {items.length === 1 ? "filter" : "filters"}
      </button>
      {open && (
        <div ref={ref} role="dialog" aria-label="More filters" className="absolute left-0 top-full z-30 mt-2 flex w-[300px] max-w-[calc(100vw-2rem)] flex-col items-start gap-1.5 rounded-2xl border border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-3 shadow-xl">
          {items.map((item) => <Chip key={item.key} field={item.field} value={item.value} muted={item.muted} onRemove={item.onRemove} />)}
        </div>
      )}
    </span>
  );
}
export const ADD_FILTER_BUTTON_ID = "email-add-filter-button";
const WHY_BUTTON_ID = "email-audience-why-button";

function WhyPopover({ estimate, onClose }) {
  const ref = useRef(null);
  useDismiss(true, onClose, ref, WHY_BUTTON_ID);
  const reasons = leftOutReasons(estimate);
  const lines = listRowLines(estimate);
  const leftOut = reasons.reduce((sum, r) => sum + r.count, 0);
  return (
    <div ref={ref} role="dialog" aria-label="Who is left out" className="absolute right-0 top-full z-30 mt-2 grid w-[320px] max-w-[calc(100vw-2rem)] gap-1.5 whitespace-normal rounded-2xl border border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-3.5 text-left text-sm font-normal text-[var(--color-text-primary)] shadow-xl max-[640px]:left-0 max-[640px]:right-0 max-[640px]:w-auto max-[640px]:max-w-none" data-why-popover>
      <div className="flex justify-between gap-3"><span className="min-w-0">Matched</span><b className="shrink-0 tabular-nums">{fmt(estimate?.matched)}</b></div>
      <div className="border-t border-[var(--gray-200)]" />
      <b>{fmt(leftOut)} left out</b>
      {reasons.map((r) => <div key={r.key} className="flex justify-between gap-3"><span className="min-w-0">{r.label}</span><b className="shrink-0 tabular-nums">{fmt(r.count)}</b></div>)}
      {lines.map((l) => <div key={l.key} className="flex justify-between gap-3 text-[var(--color-text-secondary)]"><span className="min-w-0">{l.label}: <b className="tabular-nums">{fmt(l.count)}</b></span><span className="shrink-0">never sent</span></div>)}
      <p className="text-xs text-[var(--color-text-tertiary)]">These are rules Mingla always applies. They are not filters.</p>
    </div>
  );
}

/**
 * @param {object} props
 * @param {object|null} props.selection           what is chosen ({type, name, ...}) or null
 * @param {string} props.buttonLabel              the picker button's name
 * @param {string|null} props.buttonCount         the picker button's count ("…" while loading)
 * @param {Array<{key:string, field:string, value:string}>} props.fixedChips  the audience's own (read-only) chips
 * @param {Array<{key:string, value:string}>} props.chips  chips added here (removable)
 */
export function AudienceRow({
  selection, buttonLabel, buttonCount, fixedChips = [], chips = [], names = {}, canAddFilters,
  estimate, estimating, estimateError, onRetry, onRemoveChip, onRemoveLastChip,
  renderPicker, renderAddFilter, pickerOpen, setPickerOpen, addOpen, setAddOpen, personChip, onRemovePerson,
  // #4959 Admin texts: the composer's row 1 drops the "Audience" label (the picker says "Choose audience") and,
  // for Text or Both, shows the text count line in place of the email summary.
  showLabel = true, summaryOverride = null,
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  const state = summaryState({ selection, estimate, loading: estimating, error: estimateError, chips });
  const full = chips.length >= MAX_ADDED_FILTERS;

  const summary = summaryOverride ? (
    <span className="flex min-h-[30px] min-w-0 flex-wrap items-center gap-1.5 min-[640px]:ml-auto min-[640px]:whitespace-nowrap min-[1280px]:flex-nowrap max-[640px]:w-full" data-audience-summary="text">{summaryOverride}</span>
  ) : (
    <span className="flex min-h-[30px] min-w-0 flex-wrap items-center gap-1.5 text-[13px] text-[var(--color-text-secondary)] min-[640px]:ml-auto min-[640px]:whitespace-nowrap min-[1280px]:flex-nowrap max-[640px]:w-full" aria-live="polite" data-audience-summary={state.kind}>
      {state.kind === "none" && <span>{state.text}</span>}
      {state.kind === "loading" && (
        <>
          <span className="inline-block h-3 w-9 animate-pulse rounded bg-[var(--gray-200)] motion-reduce:animate-none" aria-hidden="true" /> will receive ·{" "}
          <span className="inline-block h-3 w-9 animate-pulse rounded bg-[var(--gray-200)] motion-reduce:animate-none" aria-hidden="true" /> left out
          <span className="sr-only">Counting</span>
        </>
      )}
      {state.kind === "error" && (
        <>
          <span className="text-[var(--color-error-700)]">{state.text}</span>
          <button type="button" onClick={onRetry} className="min-h-[28px] whitespace-nowrap rounded-lg border border-[var(--gray-300)] px-2.5 text-xs font-semibold hover:border-[var(--color-text-primary)]">Try again</button>
        </>
      )}
      {state.kind === "zero" && (
        <>
          <span><b className="text-[var(--color-text-primary)]">0</b> will receive · {state.text}</span>
          {state.removeLabel && (
            <button type="button" onClick={onRemoveLastChip} className="min-h-[28px] whitespace-nowrap rounded-lg border border-[var(--gray-300)] px-2.5 text-xs font-semibold hover:border-[var(--color-text-primary)]">{state.removeLabel}</button>
          )}
        </>
      )}
      {state.kind === "working" && (
        <span className="relative flex min-w-0 items-center gap-1 max-[640px]:static">
          {/* #4959: one line; the words truncate, the full sentence is the tooltip, (why) stays reachable. */}
          <span className="min-w-0 truncate" title={`${fmt(state.willReceive)} will receive · ${fmt(state.leftOut)} left out`}><b className="text-[var(--color-text-primary)]">{fmt(state.willReceive)}</b> will receive · <b className="text-[var(--color-text-primary)]">{fmt(state.leftOut)}</b> left out</span>
          <button id={WHY_BUTTON_ID} type="button" onClick={() => setWhyOpen((v) => !v)} aria-expanded={whyOpen} className="shrink-0 whitespace-nowrap text-[var(--color-text-primary)] underline">(why)</button>
          {whyOpen && <WhyPopover estimate={estimate} onClose={() => setWhyOpen(false)} />}
        </span>
      )}
    </span>
  );

  return (
    <div className="relative flex flex-wrap items-center gap-1.5 min-[1280px]:flex-nowrap [&>*:not([data-audience-summary])]:shrink-0" data-audience-row>
      {showLabel && <span className="mr-1 text-[13px] font-semibold text-[var(--color-text-primary)]">Audience</span>}
      {personChip ? (
        <span className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-[10px] border-[1.5px] border-[var(--color-text-primary)] px-3 text-sm">
          <span className="truncate" title={personChip.title}>{personChip.text}</span>
          {personChip.exclusion && <span className="whitespace-nowrap text-xs font-semibold text-amber-700">{personChip.exclusion}</span>}
          <button type="button" onClick={onRemovePerson} className="whitespace-nowrap text-xs font-semibold text-[var(--color-brand-700)] hover:underline">Remove</button>
        </span>
      ) : (
        <span className="relative max-[640px]:static">
          <button
            id={PICKER_BUTTON_ID}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            onClick={() => { setAddOpen(false); setPickerOpen(!pickerOpen); }}
            className="inline-flex min-h-9 items-center gap-2 whitespace-nowrap rounded-[10px] border-[1.5px] border-[var(--color-text-primary)] bg-[var(--color-background-primary)] px-2.5 text-sm font-semibold text-[var(--color-text-primary)]"
            data-audience-picker-button
          >
            <span className="max-w-[150px] truncate" title={buttonLabel}>{buttonLabel}</span>
            {buttonCount !== null && buttonCount !== undefined && <span className="font-medium text-[var(--color-text-tertiary)]">{buttonCount}</span>}
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </button>
          {pickerOpen && renderPicker({ close: () => setPickerOpen(false), triggerId: PICKER_BUTTON_ID })}
        </span>
      )}
      {(() => {
        const all = [
          ...fixedChips.map((chip) => ({ key: `fixed:${chip.key}`, field: chip.field, value: chip.value, muted: true, onRemove: null })),
          ...chips.map((chip, i) => {
            const label = chipFor(chip.key, chip.value, { names });
            return { key: `added:${chip.key}:${i}`, field: label.field, value: label.value, muted: false, onRemove: () => onRemoveChip(i) };
          }),
        ];
        if (!all.length) return null;
        const [first, ...rest] = all;
        return (
          <>
            <Chip key={first.key} field={first.field} value={first.value} muted={first.muted} onRemove={first.onRemove} />
            {rest.length > 0 && <MoreFilters items={rest} />}
          </>
        );
      })()}
      {!personChip && (
        <span className="relative max-[640px]:static">
          <button
            id={ADD_FILTER_BUTTON_ID}
            type="button"
            disabled={!canAddFilters || full}
            title={full ? "Up to 5 filters" : !canAddFilters ? "Pick a play, audience or list to add filters" : undefined}
            aria-haspopup="dialog"
            aria-expanded={addOpen}
            onClick={() => { setPickerOpen(false); setAddOpen(!addOpen); }}
            className="min-h-[30px] whitespace-nowrap rounded-full border border-dashed border-[var(--gray-300)] px-2.5 text-[13px] font-semibold text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            + Add filter
          </button>
          {addOpen && renderAddFilter({ close: () => setAddOpen(false), triggerId: ADD_FILTER_BUTTON_ID })}
        </span>
      )}
      {summary}
    </div>
  );
}
