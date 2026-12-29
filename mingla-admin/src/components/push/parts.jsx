// Issue #4931 — small pieces every part of the Push page shares: the choice
// bar, the switch, the audience filter, a row's name and tags, and the empty
// and loading boxes. Admin's own type and tokens; every target is 44 points.
import { ChevronDown } from "lucide-react";
import { Skeleton } from "../ui/Skeleton";
import { WHO } from "../../lib/pushPage";

export const ROW_BUTTON = "min-h-11 shrink-0 !px-3.5 !text-[13px]";
export const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-500)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--a-panel)]";
export const HINT = "text-[13px] leading-[18px] text-[var(--a-muted)] text-pretty";
export const LABEL = "text-[13.5px] font-semibold text-[var(--a-text)]";

/** One choice of a few. `options`: [{ id, label }]. In the dark, panel on track is black on black, so the choice is filled like the audience pills. `flow`: names keep to one line, and one that doesn't fit goes to the next row. */
export function Choice({ label, options, value, onChange, disabled = false, describedBy, flow = false }) {
  return (
    <div role="radiogroup" aria-label={label} aria-describedby={describedBy} className={`flex rounded-md bg-[var(--a-soft)] p-[3px] ${flow ? "flex-wrap" : ""}`}>
      {options.map((o, i) => {
        const on = o.id === value;
        const move = (step) => {
          const next = options[(i + step + options.length) % options.length];
          onChange(next.id);
        };
        return (
          <button
            key={o.id} type="button" role="radio" aria-checked={on} disabled={disabled} tabIndex={on || (i === 0 && !options.some((x) => x.id === value)) ? 0 : -1}
            onClick={() => { if (!on) onChange(o.id); }}
            onKeyDown={(e) => {
              const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
              if (!step) return;
              e.preventDefault();
              move(step);
              const buttons = e.currentTarget.parentElement.querySelectorAll("[role=radio]");
              buttons[(i + step + options.length) % options.length].focus();
            }}
            className={`min-h-11 min-w-0 ${flow ? "flex-auto whitespace-nowrap" : "flex-1"} cursor-pointer rounded-[9px] px-1.5 text-center text-[13.5px] font-semibold leading-[17px] transition-colors duration-150 disabled:cursor-default ${FOCUS} ${on ? "bg-[var(--a-panel)] text-[var(--a-text)] shadow-[var(--shadow-sm)] [[data-theme=dark]_&]:bg-[var(--a-text)] [[data-theme=dark]_&]:text-[var(--a-panel)]" : "text-[var(--a-muted)] hover:text-[var(--a-text)]"}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** An on/off switch with its own name for a screen reader and a 44-point target. */
export function Switch({ label, checked, onChange, disabled = false, title, describedBy, "data-switch": dataSwitch }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} aria-describedby={describedBy} title={title} disabled={disabled} data-switch={dataSwitch}
      onClick={() => onChange(!checked)}
      className={`relative z-10 grid h-11 w-11 shrink-0 place-items-center rounded-md ${FOCUS} ${disabled ? "cursor-default opacity-60" : "cursor-pointer"}`}
    >
      <span aria-hidden="true" className={`block h-[26px] w-[42px] rounded-full p-[3px] transition-colors duration-200 ${checked ? "bg-[var(--a-text)]" : "bg-[var(--a-dim)]"}`}>
        <span className={`block h-5 w-5 rounded-full bg-[var(--a-panel)] transition-transform duration-200 ${checked ? "translate-x-4" : ""}`} />
      </span>
    </button>
  );
}

export function WhoFilter({ value, onChange }) {
  return (
    <div role="group" aria-label="Who gets it" className="admin-control-scroll -mx-1 flex gap-1.5 overflow-x-auto px-1 py-2.5">
      {WHO.map((w) => (
        <button
          key={w.id} type="button" aria-pressed={value === w.id} onClick={() => onChange(w.id)}
          className={`min-h-11 shrink-0 cursor-pointer rounded-full border px-3.5 text-[13.5px] font-medium transition-colors duration-150 ${FOCUS} ${value === w.id ? "border-[var(--a-text)] bg-[var(--a-text)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-text)] hover:bg-[var(--a-soft)]"}`}
        >
          {w.label}
        </button>
      ))}
    </div>
  );
}

const TAG = {
  plain: "bg-[var(--a-soft)] text-[var(--a-text2)]",
  warn: "bg-[var(--a-chip)] text-[var(--a-chip-ink)]",
  bad: "bg-[var(--color-error-50)] text-[var(--color-error-700)]",
};
export function Tag({ tone = "plain", children }) {
  return <span className={`inline-block self-center whitespace-nowrap rounded-[7px] px-1.5 py-px text-[13px] font-semibold leading-[18px] ${TAG[tone]}`}>{children}</span>;
}

/** A row's name. With onClick, the whole row opens it: the button's hit area fills the row (which is `relative`). */
export function RowName({ name, sub, quiet = false, onClick, children, ...rest }) {
  const inside = (
    <>
      <span className={`block break-words text-sm font-semibold leading-5 ${quiet ? "text-[var(--a-muted)]" : "text-[var(--a-text)]"}`}>{name}</span>
      {sub ? <span className="block text-pretty break-words text-[13px] leading-[18px] text-[var(--a-muted)]">{sub}</span> : null}
      {children}
    </>
  );
  if (!onClick) return <div className="min-w-0">{inside}</div>;
  return <button type="button" onClick={onClick} className={`min-w-0 cursor-pointer rounded-sm text-start after:absolute after:inset-0 ${FOCUS}`} {...rest}>{inside}</button>;
}

/** Nothing here, or it didn't load: one bold line, one plain line and what to do. */
export function Note({ title, children, action, role }) {
  return (
    <div role={role} className="border-t border-[var(--a-line)] px-6 py-12 text-center">
      <p className="text-balance text-base font-semibold text-[var(--a-text)]">{title}</p>
      <p className="mx-auto max-w-[46ch] text-balance text-sm text-[var(--a-muted)]">{children}</p>
      {action ? <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export function SkeletonRows({ rows = 6, label }) {
  return (
    <div role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="grid grid-cols-[82px_minmax(0,1fr)] items-center gap-3 border-t border-[var(--a-line)] py-[23px]">
          <Skeleton height={12} width="70%" /><Skeleton height={12} width={`${70 - (i % 3) * 12}%`} />
        </div>
      ))}
    </div>
  );
}

/** A box's label with its count on the right: "Title  12/65". */
export function FieldLabel({ htmlFor, children, side, id }) {
  const Tag2 = htmlFor ? "label" : "span";
  return (
    <span className="mb-[5px] flex items-baseline justify-between gap-3">
      <Tag2 id={id} htmlFor={htmlFor} className={LABEL}>{children}</Tag2>
      {side ? <span className="text-[13px] tabular-nums text-[var(--a-muted)]">{side}</span> : null}
    </span>
  );
}
export const FIELD = "block w-full rounded-md border-[1.5px] bg-[var(--a-panel)] px-[11px] py-[10px] text-[15px] leading-[21px] text-[var(--a-text)] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-[var(--a-muted)] focus:border-[var(--a-text)] focus:shadow-[0_0_0_4px_var(--a-focus-ring)]";

/** A drop-down whose arrow sits as far in as its words (the browser's own arrow can't be moved). */
export function Dropdown({ className = "", children, ...rest }) {
  return (
    <span className="relative block w-full min-w-0">
      <select {...rest} className={`${FIELD} min-h-11 cursor-pointer appearance-none !pe-11 !ps-4 ${className}`}>{children}</select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute end-[13px] top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--a-text)]" />
    </span>
  );
}
