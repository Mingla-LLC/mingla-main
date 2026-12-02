// Issue #4677 — the Photos and Links part of New request (both kinds): drop,
// paste or choose screenshots, and add links (a name and an address). The
// photos wait in the form until the request is made.
import { useState } from "react";
import { Link2, X } from "lucide-react";
import { AttachmentDropZone } from "../support/AttachmentUploader";
import { LABEL_MAX, LINKS_PER_REQUEST, linkEntryProblems, safeHref } from "../../lib/safeLinks";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const INPUT = `min-h-11 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-[13px] text-[var(--color-text-primary)] ${FOCUS}`;
const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]";

export function RequestAttachments({ uploads, links, onLinks, disabled = false, photosHint }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [problems, setProblems] = useState({});
  const add = () => {
    const found = linkEntryProblems({ label, url }, links);
    setProblems(found);
    if (Object.keys(found).length) return;
    onLinks([...links, { label: label.trim(), url: safeHref(url) }]);
    setLabel(""); setUrl(""); setOpen(false);
  };
  return (
    <div className="flex min-w-0 flex-col gap-3" data-request-attachments="">
      <div className="flex min-w-0 flex-col gap-1">
        <span className={LABEL}>Photos and screenshots (optional)</span>
        <AttachmentDropZone uploads={uploads} disabled={disabled} />
        {photosHint && <span className="text-[12px] text-[var(--color-text-tertiary)]">{photosHint}</span>}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Links (optional)</span>
        {links.length > 0 && (
          <ul className="flex min-w-0 flex-col gap-1" aria-label="Links added">
            {links.map((l, i) => (
              <li key={l.url} className="flex min-w-0 items-center gap-1 rounded-lg bg-[var(--gray-100)] py-0.5 pl-2.5 pr-0.5 text-[13px]">
                <Link2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 break-all">{l.label ? `${l.label}: ` : ""}{l.url}</span>
                <button type="button" disabled={disabled} aria-label={`Remove link ${l.label || l.url}`} onClick={() => onLinks(links.filter((_, j) => j !== i))}
                  className={`inline-grid min-h-8 min-w-8 place-items-center rounded-full hover:bg-[var(--gray-200)] ${FOCUS}`}><X aria-hidden="true" className="h-3.5 w-3.5" /></button>
              </li>
            ))}
          </ul>
        )}
        {open ? (
          <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--gray-200)] p-2">
            <input value={label} maxLength={LABEL_MAX} onChange={(e) => setLabel(e.target.value)} placeholder="Name (optional)" aria-label="Link name" className={INPUT} />
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" aria-label="Link address" aria-invalid={problems.url ? "true" : undefined} className={INPUT}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
            {(problems.url || problems.label) && <span role="alert" className="text-[12px] text-[var(--color-error-700)]">{problems.url || problems.label}</span>}
            <div className="flex gap-2">
              <button type="button" onClick={add} className={`min-h-11 rounded-lg bg-[var(--color-brand-800)] px-3 text-[13px] font-semibold text-white ${FOCUS}`}>Add link</button>
              <button type="button" onClick={() => { setOpen(false); setProblems({}); }} className={`min-h-11 rounded-lg px-3 text-[13px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] ${FOCUS}`}>Cancel</button>
            </div>
          </div>
        ) : (
          <button type="button" disabled={disabled || links.length >= LINKS_PER_REQUEST} onClick={() => setOpen(true)}
            className={`min-h-11 self-start rounded-lg px-2 text-[13px] font-semibold text-[var(--color-brand-700)] hover:bg-[var(--color-brand-50)] disabled:opacity-50 ${FOCUS}`}>+ Add link</button>
        )}
      </div>
    </div>
  );
}
