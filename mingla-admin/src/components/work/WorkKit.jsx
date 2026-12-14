// Issue #4847 — the small pieces every rebuilt Work screen shares, in the v21
// black-and-white look (S2.8, S6.9, S36): a section box with an ink header
// bar, chips (grade disc, due, source, no owner), the reason sheet whose Save
// stays off until a reason is typed (S38.11), and the screen states (S31:
// skeleton after 300 ms, error with an id and Try again, empty words).
import { useEffect, useId, useState } from "react";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";

export const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--a-acc)] focus-visible:ring-offset-2";

/** S2.8 / S6.9: 1.5px ink edge, 10px radius, ink header bar with title and count. */
export function Box({ title, count = null, action = null, children, className = "", id }) {
  return (
    <section id={id} data-box="" className={`min-w-0 overflow-hidden rounded-[10px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] ${className}`}>
      <header className="flex min-h-10 items-center gap-2 bg-[var(--a-head)] px-3 text-[var(--a-head-ink)]">
        <h3 className="min-w-0 flex-1 break-words text-[13.5px] font-semibold">{title}</h3>
        {count != null && <span data-box-count="" className="tabular-nums text-[13px] font-semibold">{count}</span>}
        {action}
      </header>
      <div className="min-w-0 divide-y divide-[var(--a-line)]">{children}</div>
    </section>
  );
}

/** S3.7a: A and B filled ink, C outlined, "Not graded" in due orange. */
export function GradeDisc({ grade }) {
  if (!grade) return <span data-grade="none" className="inline-flex h-6 items-center rounded-full bg-[var(--a-duebg)] px-2 text-[11.5px] font-semibold text-[var(--a-due)]">Not graded</span>;
  const filled = grade === "A" || grade === "B";
  return (
    <span data-grade={grade} aria-label={`Grade ${grade}`}
      className={`inline-grid h-6 w-6 place-items-center rounded-full text-[12px] font-bold ${filled ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[1.5px] border-[var(--a-ink)] text-[var(--a-ink)]"}`}>{grade}</span>
  );
}

export function Chip({ children, tone = "plain", dashed = false, title, ...rest }) {
  const tones = {
    plain: "border-[var(--a-line)] text-[var(--a-text2)]",
    ink: "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]",
    due: "border-transparent bg-[var(--a-duebg)] text-[var(--a-due)]",
    live: "border-transparent bg-[var(--a-live-bg)] text-[var(--a-live-ink)]",
    info: "border-transparent bg-[var(--a-sched-bg)] text-[var(--a-sched-ink)]",
  };
  return (
    <span title={title} {...rest} className={`inline-flex min-h-6 max-w-full items-center gap-1 break-words rounded-full border px-2 py-0.5 text-[11.5px] font-semibold leading-tight ${dashed ? "border-dashed" : ""} ${tones[tone] || tones.plain}`}>{children}</span>
  );
}

export const SOURCE_WORDS = Object.freeze({
  place_pool: "Place pool", winback: "Win-back", booking: "Booking", ad: "Ad", referral: "Referral", outreach: "Outreach",
  free_tool: "Free tool", inbound: "Inbound", instagram: "Instagram", tiktok: "TikTok", event: "Event", unfinished_form: "Unfinished form",
  host_app: "Host app", scheduler: "Scheduler",
});

/** S3.7c: where the card came from. Place pool is ink, Win-back is blue. */
export function SourceChip({ source }) {
  if (!source) return null;
  return <Chip tone={source === "place_pool" ? "ink" : source === "winback" ? "info" : "plain"}>{SOURCE_WORDS[source] || source}</Chip>;
}

export function shortDate(iso) {
  if (!iso) return "";
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** S3.7d: next date; orange when today or overdue. */
export function DueChip({ due, today }) {
  if (!due) return null;
  const d = String(due).slice(0, 10);
  const late = today && d < today;
  const isToday = today && d === today;
  return <Chip tone={late || isToday ? "due" : "plain"}>{late ? `Overdue · ${shortDate(d)}` : isToday ? "Due today" : shortDate(d)}</Chip>;
}

/** S15.2: a dashed ? avatar and an orange "No owner" chip. */
export function NoOwner() {
  return (
    <span className="inline-flex items-center gap-1">
      <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full border-[1.5px] border-dashed border-[var(--a-due)] text-[11px] font-bold text-[var(--a-due)]">?</span>
      <Chip tone="due">No owner</Chip>
    </span>
  );
}

export function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

export function OwnerAvatar({ owner }) {
  if (!owner) return <NoOwner />;
  return <span title={owner.name || owner.email} className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[var(--a-well)] text-[10.5px] font-bold text-[var(--a-ink)]">{initials(owner.name || owner.email)}</span>;
}

/**
 * S38.11: every change opens a short sheet asking why; Save stays off until a
 * reason is typed. `onSave(reason)` returns "" when it worked or the words of
 * the failure (kept on screen with the reason).
 */
export function ReasonSheet({ open, title, intro = "", saveLabel = "Save", busyLabel = "Saving…", children = null, onSave, onCancel, extraValid = true, needReason = true }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  useEffect(() => { if (open) { setReason(""); setError(""); setBusy(false); } }, [open]);
  if (!open) return null;
  const ok = (!needReason || reason.trim().length > 0) && extraValid;
  return (
    <Modal open onClose={busy ? () => {} : onCancel} title={title} size="sm">
      <ModalBody>
        <div className="flex flex-col gap-4 pb-2">
          {intro && <p className="text-[14px] text-[var(--a-text2)]">{intro}</p>}
          {children}
          {needReason && <label htmlFor={id} className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">
            Why?
            <textarea id={id} data-reason="" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
              className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] p-2 text-[14px] font-normal" placeholder="A short reason, kept in History" />
          </label>}
          {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" className="min-h-11" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button data-save-why="" className="min-h-11" disabled={!ok || busy} onClick={async () => {
          setBusy(true); setError("");
          const failure = await onSave(reason.trim());
          setBusy(false);
          if (failure) setError(failure);
        }}>{busy ? busyLabel : saveLabel}</Button>
      </ModalFooter>
    </Modal>
  );
}

/** S31: a skeleton that appears only after 300 ms, so quick loads never flash. */
export function LateSkeleton({ rows = 4, label = "Loading" }) {
  const [show, setShow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setShow(true), 300); return () => clearTimeout(t); }, []);
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex flex-col gap-2 p-3">
      {show && Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton-shimmer h-10 rounded-lg" />)}
    </div>
  );
}

/** S31: an error with its id and Try again. */
export function ScreenError({ title, error, onRetry }) {
  const ref = String(error?.token || error?.code || "error");
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-[10px] border-[1.5px] border-[var(--a-rule)] p-4">
      <p className="text-[14px] font-semibold text-[var(--a-ink)]">{title}</p>
      <p className="text-[13px] text-[var(--a-text2)]">{error?.message || "The server did not answer."} <span className="font-mono text-[12px]">Error id: {ref}</span></p>
      {onRetry && <Button variant="secondary" className="min-h-11" onClick={() => onRetry()}>Try again</Button>}
    </div>
  );
}
