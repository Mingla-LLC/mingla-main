// Issue #4959 §5.3 row 1 and §5.3.4 — the count line for texts ("1,402 can be texted · 318 left out (why) · 26
// held") and the why popover: matched, each left-out reason in the server's order, who is held until 8 AM in
// Nigeria, and
// a By country table. Every number is the server's (text_estimate).
import { useRef, useState } from "react";
import { useDismiss } from "./AudiencePicker";
import { countLine, countryName, countryOffLine, heldWords, textErrorMessage, textLeftOutLines } from "../../lib/textMessage";

const fmt = (n) => Number(n || 0).toLocaleString("en-US");
const WHY_ID = "email-text-why-button";

function TextWhy({ estimate, onClose }) {
  const ref = useRef(null);
  useDismiss(true, onClose, ref, WHY_ID);
  const lines = textLeftOutLines(estimate);
  const off = countryOffLine(estimate);
  const held = (estimate?.by_country || []).filter((c) => Number(c.held) > 0);
  return (
    <div ref={ref} role="dialog" aria-label="Who can't be texted" className="absolute right-0 top-full z-30 mt-2 grid w-[360px] max-w-[calc(100vw-2rem)] gap-1.5 whitespace-normal rounded-2xl border border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-3.5 text-left text-sm font-normal text-[var(--color-text-primary)] shadow-xl" data-text-why>
      <div className="flex justify-between gap-3"><span>Matched</span><b className="tabular-nums">{fmt(estimate?.matched)}</b></div>
      <div className="border-t border-[var(--gray-200)]" />
      <b>{fmt(estimate?.left_out)} left out</b>
      {lines.map((line) => (
        <div key={line.key}>
          <div className="flex justify-between gap-3"><span className="min-w-0">{line.label}</span><b className="shrink-0 tabular-nums">{fmt(line.count)}</b></div>
          {line.key === "country_off" && off && <p className="text-xs text-[var(--color-text-tertiary)]">{off}</p>}
        </div>
      ))}
      {Number(estimate?.held) > 0 && (
        <>
          <div className="border-t border-[var(--gray-200)]" />
          <b className="text-[var(--color-warning-700)]">{fmt(estimate.held)} held until 8 AM in Nigeria</b>
          {held.map((c) => <p key={c.country} className="text-xs text-[var(--color-text-secondary)]">{heldWords(c)}</p>)}
        </>
      )}
      <p className="text-xs text-[var(--color-text-tertiary)]">These are rules Mingla always applies. They are not filters.</p>
      {(estimate?.by_country || []).length > 0 && (
        <table className="mt-1 w-full text-left text-xs">
          <thead><tr className="text-[var(--color-text-tertiary)]"><th className="font-medium">By country</th><th className="text-right font-medium">Can be texted</th><th className="text-right font-medium">Held</th></tr></thead>
          <tbody>
            {estimate.by_country.map((c) => (
              <tr key={c.country}><td>{countryName(c.country)}</td><td className="text-right tabular-nums">{fmt(c.can_text)}</td><td className="text-right tabular-nums">{fmt(c.held)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** The text side of row 1's count line: loading, error (Try again), zero, working (with held in amber). */
export function TextCountLine({ estimate, loading, error, onRetry, emailEstimate = null, channel = "text" }) {
  const [open, setOpen] = useState(false);
  if (loading) {
    return (
      <span className="flex items-center gap-1.5 text-[13px] text-[var(--color-text-secondary)]" aria-live="polite">
        <span className="inline-block h-3 w-9 animate-pulse rounded bg-[var(--gray-200)] motion-reduce:animate-none" aria-hidden="true" /> can be texted
        <span className="sr-only">Counting</span>
      </span>
    );
  }
  if (error) {
    return (
      <span className="flex items-center gap-1.5 text-[13px]" aria-live="polite">
        <span className="text-[var(--color-error-700)]">{/^cost_unavailable/.test(error?.message || "") ? textErrorMessage(error) : "Couldn't count."}</span>
        <button type="button" onClick={onRetry} className="min-h-[28px] whitespace-nowrap rounded-lg border border-[var(--gray-300)] px-2.5 text-xs font-semibold hover:border-[var(--color-text-primary)]">Try again</button>
      </span>
    );
  }
  const line = countLine(channel, { email: emailEstimate, text: estimate });
  if (!line) return <span className="text-[13px] text-[var(--color-text-tertiary)]">Pick an audience to count.</span>;
  return (
    <span className="relative flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[13px] text-[var(--color-text-secondary)]" aria-live="polite" data-text-count>
      {/* #4959: one line; the words truncate with the full sentence as the tooltip; (why) and held stay whole. */}
      <span className="min-w-0 truncate" title={[line.main, line.extra, line.held].filter(Boolean).join(" · ")}>
        <b className="font-semibold text-[var(--color-text-primary)]">{line.main}</b>
        {line.extra && <span> · {line.extra}</span>}
      </span>
      <button id={WHY_ID} type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="shrink-0 whitespace-nowrap text-[var(--color-text-primary)] underline">(why)</button>
      {line.held && <span className="shrink-0 text-[var(--color-warning-700)]">· {line.held}</span>}
      {open && <TextWhy estimate={estimate} onClose={() => setOpen(false)} />}
    </span>
  );
}
