// Issue #5023: the small pieces the Host city report page and its editor share. Every control is at least 44 px tall.
import { Button } from "../ui/Button";

export const Act = ({ className = "", ...props }) => <Button variant="secondary" {...props} className={`!h-11 ${className}`} />;

export function Switch({ on, label, disabled = false, onChange }) {
  return (
    <button
      type="button" role="switch" aria-checked={!!on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className="inline-flex h-11 w-[52px] shrink-0 cursor-pointer items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-500)] disabled:cursor-default disabled:opacity-50"
    >
      <span aria-hidden="true" className={`relative block h-[30px] w-[52px] rounded-full transition-colors duration-150 ${on ? "bg-[var(--color-success-600)]" : "bg-[var(--a-line)]"}`}>
        <span className={`absolute left-[3px] top-[3px] block h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150 motion-reduce:transition-none ${on ? "translate-x-[22px]" : ""}`} />
      </span>
    </button>
  );
}

const TONES = {
  plain: "bg-[var(--a-soft)] text-[var(--color-text-secondary)]",
  warning: "bg-[var(--color-warning-50)] text-[var(--color-warning-700)]",
  error: "bg-[var(--color-error-50)] text-[var(--color-error-700)]",
};
export const Say = ({ tone = "plain", children }) => (
  <div role={tone === "error" ? "alert" : undefined} className={`rounded-xl px-3.5 py-3 text-sm ${TONES[tone]}`}>{children}</div>
);

export function Row({ title, detail, struck = false, fresh = false, children }) {
  return (
    <div className={`flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5 ${fresh ? "-mx-2.5 rounded-xl bg-[var(--color-brand-50)] px-2.5" : "border-b border-[var(--gray-200)] last:border-b-0"}`}>
      <div className="min-w-0 flex-1 basis-[170px] break-words [overflow-wrap:anywhere]">
        <p className={`text-[15px] font-semibold ${struck ? "text-[var(--color-text-tertiary)] line-through" : "text-[var(--color-text-primary)]"}`}>{title}</p>
        {detail ? <p className="text-[13px] text-[var(--color-text-tertiary)]">{detail}</p> : null}
      </div>
      {children ? <div className="flex shrink-0 items-center gap-2">{children}</div> : null}
    </div>
  );
}

export function Section({ title, detail, children }) {
  return (
    <section className="pt-6">
      <h3 className="text-base font-semibold text-[var(--color-text-primary)]">{title}</h3>
      {detail ? <p className="mb-1 mt-0.5 text-sm text-[var(--color-text-tertiary)]">{detail}</p> : null}
      {children}
    </section>
  );
}
