// Issue #4959 §5.3.2 — the text editor: a textarea that starts with "Mingla:", {first_name} as the only token, the
// locked opt-out line under it, the meter ("142/160 · 1 text", amber at 2–3 texts, red above 3), the special
// characters chip with Fix, long-link hints and the cost line from the server's estimate.
import { useRef } from "react";
import { Braces, Lock } from "lucide-react";
import {
  LINK_FOOTER_SHOWN,
  STOP_FOOTER,
  addBrand,
  costLine,
  longLinks,
  sanitizeGsm7,
  startsWithBrand,
  textMeter,
  unfixableChars,
  unsupportedTokens,
} from "../../lib/textMessage";

export const TEXT_EDITOR_ID = "email-text-body";

/** The meter on its own (row 2 shows it too, so it stays visible while typing below). */
export function TextMeter({ body, routes, compact = false }) {
  const meter = textMeter(body, routes);
  const tone = meter.state === "block" ? "text-[var(--color-error-700)]" : meter.state === "warn" ? "text-[var(--color-warning-700)]" : "text-[var(--color-text-primary)]";
  const [count, rest] = meter.label.split(" · ");
  return (
    <span className={`whitespace-nowrap text-xs tabular-nums ${tone}`} data-text-meter={meter.state}>
      <b className="font-semibold">{count}</b> · {rest}
      {!compact && meter.note ? <span> · {meter.note}</span> : null}
    </span>
  );
}

export function TextEditor({ value, onChange, estimate, estimating = false, pricesError = false, disabled = false }) {
  const ref = useRef(null);
  const routes = (estimate?.by_country || []).map((c) => c.route);
  const meter = textMeter(value, routes);
  const brandOk = !String(value || "").trim() || startsWithBrand(value);
  const badTokens = unsupportedTokens(value);
  const unfixable = unfixableChars(value);
  const fixable = meter.encoding === "ucs2" && sanitizeGsm7(value) !== value;
  const links = longLinks(value);
  const footers = new Set(routes.map((r) => (r === "toll_free" ? "stop" : "link")));
  const footerLines = footers.size ? [...footers] : ["link"];

  function insertFirstName() {
    const node = ref.current;
    const text = String(value || "");
    const start = node?.selectionStart ?? text.length;
    const end = node?.selectionEnd ?? text.length;
    onChange(`${text.slice(0, start)}{first_name}${text.slice(end)}`);
    queueMicrotask(() => node?.focus?.());
  }

  return (
    <div className="flex min-h-0 w-full max-w-[560px] flex-col gap-2" data-text-editor>
      <div className="relative">
        <label htmlFor={TEXT_EDITOR_ID} className="sr-only">Text</label>
        <textarea
          id={TEXT_EDITOR_ID}
          ref={ref}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Mingla: what's on this weekend in your city…"
          rows={6}
          maxLength={1000}
          className="block min-h-[160px] w-full resize-y rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 py-2.5 pr-11 text-base leading-[1.5] text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)] focus:ring-2 focus:ring-[var(--color-brand-100)] disabled:opacity-60"
        />
        <button
          type="button"
          onClick={insertFirstName}
          disabled={disabled}
          title="Insert a first name"
          aria-label="Insert a first name"
          className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-md text-[var(--color-text-tertiary)] hover:bg-[var(--gray-100)] hover:text-[var(--color-text-primary)]"
        >
          <Braces className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {footerLines.map((kind) => (
        <p key={kind} className="flex items-center gap-1.5 text-xs text-[var(--color-text-tertiary)]">
          <Lock className="h-3 w-3" aria-hidden="true" />
          {kind === "stop" ? STOP_FOOTER : LINK_FOOTER_SHOWN}
          <span className="text-[var(--color-text-tertiary)]">· added to every text{footerLines.length > 1 ? (kind === "stop" ? " in the US" : " where replies can't reach us") : ""}</span>
        </p>
      ))}
      {!brandOk && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-warning-700)]" role="status">
          Texts start with “Mingla:” so people know who it's from.
          <button type="button" onClick={() => onChange(addBrand(value))} className="h-7 whitespace-nowrap rounded-md px-2 text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-100)]">Add it</button>
        </p>
      )}
      {badTokens.length > 0 && (
        <p className="text-xs text-[var(--color-error-700)]" role="status">Texts can only use the first name. Remove {badTokens.join(", ")}.</p>
      )}
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        <TextMeter body={value} routes={routes} />
        {meter.encoding === "ucs2" && (
          <span className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--gray-300)] px-2.5 text-xs text-[var(--color-text-secondary)]">
            Special characters: 70 per text
            {fixable && <button type="button" onClick={() => onChange(sanitizeGsm7(value))} className="font-semibold text-[var(--color-text-primary)] underline">Fix</button>}
          </span>
        )}
        {meter.encoding === "ucs2" && unfixable.length > 0 && (
          <span className="text-xs text-[var(--color-text-tertiary)]">Can't fix: {unfixable.slice(0, 6).join(" ")}</span>
        )}
      </div>
      {links.map((l) => <p key={l.link} className="text-xs text-[var(--color-text-tertiary)]">Long link: about {l.length} characters</p>)}
      <p className="text-xs text-[var(--color-text-secondary)]" data-text-cost>
        {pricesError
          ? <span className="text-[var(--color-error-700)]">Prices couldn't load</span>
          : estimating
            ? "Counting the cost…"
            : !estimate
              ? "The cost shows once the text starts with “Mingla:” and an audience is chosen."
              : <>{costLine(estimate.cost)} · {Number(estimate.can_text || 0).toLocaleString("en-US")} texts</>}
      </p>
    </div>
  );
}
