// Issue #4959 §8.6 — who the email is from. The options come from admin-send-email (from_options), which builds
// them for this person and refuses anything else on send; the screen never adds one. #4962 (Q3): the address
// shown is the one the server returns, campaigns.usemingla.com or news.usemingla.com once the news switch is
// on, so nothing here is fixed to either; "Replies go to" shows the server's Reply-To as it is. The Mingla-only
// fallback below mirrors the server's default (lib/adminEmailSender.js) for when the options cannot load.
import { useEffect, useState } from "react";
import { ADMIN_EMAIL_REPLY_TO, ADMIN_EMAIL_SENDER } from "../../lib/adminEmailSender";

/** Mingla alone, when the other senders couldn't be loaded. */
export const MINGLA_ONLY = Object.freeze([Object.freeze({
  key: "mingla",
  label: "Mingla",
  from_name: ADMIN_EMAIL_SENDER.name,
  from_email: ADMIN_EMAIL_SENDER.address,
  reply_to: ADMIN_EMAIL_REPLY_TO,
  kind: "mingla",
})]);

export const SENDER_GONE_NOTE = "The sender on this draft is no longer available. Mingla is selected.";

export function FromSelect({ callEdgeFunction, value, onChange, onOption, onSessionExpired }) {
  const [options, setOptions] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [note, setNote] = useState(null);
  const [manageHref, setManageHref] = useState("#/work-settings?tab=senders");

  useEffect(() => {
    let cancelled = false;
    callEdgeFunction({ action: "from_options" })
      .then((result) => {
        if (cancelled) return;
        setError(false);
        const list = Array.isArray(result?.options) && result.options.length ? result.options : MINGLA_ONLY;
        setOptions(list);
        if (typeof result?.manage_href === "string" && result.manage_href.startsWith("#/")) setManageHref(result.manage_href);
      })
      .catch((err) => {
        if (err?.name === "SessionExpiredError") onSessionExpired?.();
        if (cancelled) return;
        setOptions(MINGLA_ONLY);
        setError(true);
      });
    return () => { cancelled = true; };
  }, [attempt, callEdgeFunction, onSessionExpired]);

  // A stored choice that is no longer offered goes back to Mingla, with a note.
  useEffect(() => {
    if (!options) return undefined;
    const timer = setTimeout(() => {
      const hit = options.find((o) => o.key === value);
      if (!hit) {
        if (value && value !== "mingla" && !error) setNote(SENDER_GONE_NOTE);
        onChange("mingla");
        onOption?.(options.find((o) => o.key === "mingla") || MINGLA_ONLY[0]);
      } else {
        onOption?.(hit);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [error, onChange, onOption, options, value]);

  const selected = options?.find((o) => o.key === value) || options?.[0] || null;
  const named = (options || []).filter((o) => o.kind === "mingla" || o.kind === "named");
  const senders = (options || []).filter((o) => o.kind === "own" || o.kind === "shared");

  return (
    <div className="grid gap-1" data-email-from>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label htmlFor="email-from" className="w-[90px] shrink-0 text-sm text-[var(--color-text-secondary)]">From</label>
        <select
          id="email-from"
          value={selected?.key || "mingla"}
          disabled={!options}
          onChange={(event) => { setNote(null); onChange(event.target.value); }}
          className="h-9 min-w-0 max-w-[260px] flex-1 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)] disabled:opacity-60"
        >
          {!options ? <option value="mingla">Loading senders…</option> : (
            <>
              {named.map((o) => <option key={o.key} value={o.key}>{o.key === "mingla" ? "Mingla (default)" : o.label}</option>)}
              {senders.length > 0 && (
                <optgroup label="Email senders">
                  {senders.map((o) => <option key={o.key} value={o.key}>{o.kind === "shared" ? `Shared: ${o.label}` : o.label}</option>)}
                </optgroup>
              )}
            </>
          )}
        </select>
        {selected && <span className="min-w-0 truncate text-xs text-[var(--color-text-tertiary)]" title={`${selected.from_name} <${selected.from_email}>`}>{selected.from_name} &lt;{selected.from_email}&gt;</span>}
        <a href={manageHref} className="ml-auto inline-flex min-h-8 items-center whitespace-nowrap rounded-lg border border-[var(--gray-300)] px-3 text-xs font-semibold text-[var(--color-text-primary)] hover:border-[var(--color-text-primary)]">Manage senders</a>
      </div>
      <p className="pl-[102px] text-xs text-[var(--color-text-tertiary)] max-[640px]:pl-0">
        {selected ? `Replies go to ${selected.reply_to}` : "Loading senders…"}
      </p>
      {error && (
        <p className="pl-[102px] text-xs text-[var(--color-text-secondary)] max-[640px]:pl-0">
          Couldn't load other senders.{" "}
          <button type="button" onClick={() => setAttempt((a) => a + 1)} className="whitespace-nowrap font-semibold text-[var(--color-brand-700)] hover:underline">Try again</button>
        </p>
      )}
      {note && <p className="pl-[102px] text-xs text-amber-700 max-[640px]:pl-0" role="status">{note}</p>}
    </div>
  );
}
