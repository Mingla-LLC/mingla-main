// Issue #4847 S29.8, S39.3 — "Link to a card" for Needs linking (a call, a WhatsApp chat).
// Searches cards by name (crm_duplicate_check: exact and close names) in Hosts and Creators, and
// (#4847 M47) by phone number: six or more digits also search the cards' phone numbers.
import { useEffect, useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { FOCUS } from "../work/WorkKit";
import { PersonName } from "../crm/PersonName";

/** The digits of a typed phone number, when there are enough to search by (else ""). */
function phoneDigits(q) {
  const d = String(q || "").replace(/[^0-9]/g, "");
  return d.length >= 6 ? d : "";
}

export function CardPicker({ open, title, onClose, onPick }) {
  if (!open) return null;
  return <PickerBody title={title} onClose={onClose} onPick={onPick} />;
}

function PickerBody({ title, onClose, onPick }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const short = q.trim().length < 2;
  useEffect(() => {
    if (short) return undefined;
    const t = setTimeout(async () => {
      try {
        const phone = phoneDigits(q);
        const [h, c, p] = await Promise.all([crm.duplicateCheck("hosts", q.trim()), crm.duplicateCheck("creators", q.trim()),
          phone ? crm.searchCardsByPhone(phone) : Promise.resolve(null)]);
        const all = [...(Array.isArray(p?.items) ? p.items : []), h?.exact, ...(h?.similar || []), c?.exact, ...(c?.similar || [])].filter(Boolean);
        setRows([...new Map(all.map((r) => [r.id, r])).values()].slice(0, 12));
        setError("");
      } catch (e) { setError(errorWords(e)); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, short]);
  const shown = short ? [] : rows;
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--a-scrim)] p-3 min-[600px]:items-center" onClick={onClose}>
      <div className="flex max-h-[85dvh] w-full max-w-[440px] flex-col gap-3 overflow-y-auto rounded-xl bg-[var(--a-panel)] p-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-[16px] font-semibold text-[var(--a-ink)]">{title}</h3>
        <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Card name or phone number" placeholder="Name, business or phone number"
          className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px]" />
        {error && <p role="alert" className="text-[13px]">{error}</p>}
        {!short && shown.length === 0 && !error && <p className="text-[13px] text-[var(--a-text2)]">No card with that name or number. Make one with + New, then link it here.</p>}
        {shown.map((r) => (
          <button key={r.id} type="button" disabled={busy} data-pick-card={r.id} onClick={async () => {
            setBusy(true);
            try { await onPick(r); } catch (e) { setError(errorWords(e)); } finally { setBusy(false); }
          }} className={`flex min-h-11 items-center justify-between gap-2 rounded-lg border border-[var(--a-line)] px-3 text-left text-[14px] ${FOCUS}`}>
            <b className="min-w-0 break-words"><PersonName row={r} businessClassName="font-normal text-[var(--a-text2)]" /></b><span className="text-[12px] text-[var(--a-text2)]">{r.pipeline === "creators" ? "Creators" : "Hosts"}</span>
          </button>
        ))}
        <div className="flex justify-end"><button type="button" onClick={onClose} className={`min-h-11 rounded-lg border border-[var(--a-line)] px-3 text-[13px] font-semibold ${FOCUS}`}>Cancel</button></div>
      </div>
    </div>
  );
}
