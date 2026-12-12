// Issue #4847 B2 (design screens 3, 15, 16): the Setup strip on the host card, under the tabbed box.
//   "Setup · <pack> · N of M" with the link state (Not sent · Sent · Opened · Expired · Done), the sections with
//   their counts (open to see each item and where it came from: On Mingla, From link · date, WhatsApp reply, Email
//   reply, Waiting), the link line and the reminder plan, Copy link / Open / New link, Send (or Resend) setup
//   request, replies to sort ("It's the…" files one against a pack item and ticks it), and Review and apply when the
//   needed items are in. Shown after a good demo and during onboarding (Demo held, Setting up, Onboarded) or once a
//   request exists; when it is done and applied it folds into one line pointing at the Library tab.
//   The Send setup request sheet opens from here, the card's ⋯ menu, Next up and the card email's templates.
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Copy, ExternalLink, Mail } from "lucide-react";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { itemSource, linkLine, reminderLine, sortTargets, STATE_WORDS } from "../../lib/setupModel";
import { getHostLibrary } from "../../services/hostLibraryService";
import { OPEN_SETUP_SEND, SETUP_CHANGED, announceSetupChange, getSetupStrip, renewSetupLink, sortSetupFile, takeSetupSendAsk } from "../../services/setupService";
import { libraryChanged } from "../../hooks/useHostLibrary";
import { Chip, FOCUS } from "../work/WorkKit";
import { SendSetupSheet } from "./SendSetupSheet";

const BTN = `inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--a-line,var(--gray-300))] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;
const ICON = `grid h-8 w-8 place-items-center rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] max-sm:h-11 max-sm:w-11 ${FOCUS}`;
const TONE = { sent: "info", opened: "info", expired: "due", revoked: "due", done: "live", not_sent: "plain" };

export function SetupStrip({ record, disabled, onOpenSide, onChanged }) {
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(() => takeSetupSendAsk(record.id));
  const [toSort, setToSort] = useState([]);
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    getSetupStrip(record.id).then((d) => { setData(d); setError(""); }).catch((e) => setError(errorWords(e)));
  }, [record.id]);
  useEffect(() => { load(); }, [load, record.stage]);
  useEffect(() => {
    const ask = (e) => { if (e.detail?.recordId === record.id) { takeSetupSendAsk(record.id); setSheet(true); } };
    const changed = (e) => { if (!e.detail?.recordId || e.detail.recordId === record.id) load(); };
    window.addEventListener(OPEN_SETUP_SEND, ask);
    window.addEventListener(SETUP_CHANGED, changed);
    return () => { window.removeEventListener(OPEN_SETUP_SEND, ask); window.removeEventListener(SETUP_CHANGED, changed); };
  }, [record.id, load]);
  const sortCount = data?.to_sort?.count || 0;
  useEffect(() => {
    if (!sortCount) return;
    getHostLibrary(record.id).then((lib) => setToSort((lib?.files || []).filter((f) => f.group === "to_sort" && /_reply$/.test(f.source || "")))).catch(() => setToSort([]));
  }, [record.id, sortCount, data]);

  const sheetEl = <SendSetupSheet open={sheet} recordId={record.id} name={record.name} onClose={() => setSheet(false)} onSent={() => { load(); onChanged?.(); }} />;
  if (error) return <>{sheetEl}<p role="alert" data-setup-strip="error" className="text-[12.5px] text-[var(--color-error-700)]">The Setup strip didn’t load: {error}</p></>;
  if (!data || !data.show) return sheetEl;

  const req = data.request;
  const sortList = sortCount ? toSort : [];
  const state = req?.state || "not_sent";
  const counts = req?.counts || { done: (data.preview_items || []).filter((i) => i.done).length, total: (data.preview_items || []).length };
  const applied = data.apply && !data.apply.undone_at;
  const copy = async () => {
    try { await navigator.clipboard.writeText(req.url); addToast({ variant: "success", title: "Setup link copied", description: req.url }); }
    catch { addToast({ variant: "info", title: "Copy this link", description: req.url }); }
  };
  const renew = async () => {
    setBusy("renew");
    try { await renewSetupLink(record.id); addToast({ variant: "success", title: "New setup link made", description: "The old one stops. Copy or send the new one." }); load(); onChanged?.(); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t make a new link", description: errorWords(e) }); }
    finally { setBusy(""); }
  };
  const sort = async (file, key) => {
    setBusy(file.id);
    try {
      await sortSetupFile(file.id, key);
      addToast({ variant: "success", title: `Sorted ${file.name}`, description: "It is in the Library and the item is ticked." });
      libraryChanged?.(record.id); announceSetupChange(record.id); onChanged?.();
    } catch (e) { addToast({ variant: "error", title: "Couldn’t sort it", description: errorWords(e) }); }
    finally { setBusy(""); }
  };

  if (state === "done" && applied) {
    return (
      <>
        {sheetEl}
        <div data-setup-strip="folded" className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-[var(--gray-200)] px-3 py-2 text-[13px]">
          <Chip tone="live">Setup done</Chip>
          <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]">{req.pack} · {counts.done} of {counts.total} · applied to {data.apply.brand}</span>
          <button type="button" className={BTN} onClick={() => onOpenSide?.("library", record.id)}>Library</button>
          <button type="button" className={BTN} onClick={() => onOpenSide?.("setup", record.id)}>Review</button>
        </div>
      </>
    );
  }
  const items = req ? req.items.filter((i) => i.asked || i.done) : (data.preview_items || []);
  const sections = req?.sections || [];
  const targets = sortTargets(req);
  return (
    <section data-setup-strip={state} aria-label="Setup" className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-3">
      {sheetEl}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)} className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${FOCUS}`}>
          {open ? <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0" /> : <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />}
          <span className="truncate text-[14px] font-semibold text-[var(--color-text-primary)]" title={`Setup · ${req?.pack || data.pack?.label} · ${counts.done} of ${counts.total}`}>Setup · {req?.pack || data.pack?.label} · {counts.done} of {counts.total}</span>
        </button>
        {sortCount > 0 && <Chip tone="due">{sortCount} to sort</Chip>}
        <Chip tone={TONE[state]}>{STATE_WORDS[state]}</Chip>
        {req?.url && (
          <>
            <button type="button" className={ICON} aria-label="Copy setup link" title="Copy setup link" onClick={copy}><Copy aria-hidden="true" className="h-4 w-4" /></button>
            <a className={ICON} aria-label="Open the setup page" title="Open the setup page" href={req.url.replace("https://host.usemingla.com", import.meta.env.VITE_HOST_WEB_URL || "https://host.usemingla.com")} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" className="h-4 w-4" /></a>
          </>
        )}
        <button type="button" className={ICON} aria-label={req ? "Resend setup request" : "Send setup request"} title={req ? "Resend setup request" : "Send setup request"} disabled={disabled} onClick={() => setSheet(true)}><Mail aria-hidden="true" className="h-4 w-4" /></button>
      </div>
      {sections.length > 0 && (
        <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-[var(--color-text-secondary)]">
          {sections.filter((s) => s.total > 0).map((s) => <span key={s.key}>{s.label} · {s.done} of {s.total}</span>)}
        </div>
      )}
      {open && (
        <ul data-setup-items="" className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
          {items.map((i) => (
            <li key={i.key} data-setup-item={i.key} className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-[13px]">
              <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border text-[10px] ${i.done ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--gray-300)]"}`}>{i.done ? "✓" : ""}</span>
              <span className="min-w-0 flex-1 truncate">{i.label}{i.required === false && i.kind !== "pointer" ? <span className="text-[var(--color-text-tertiary)]"> · optional</span> : null}</span>
              <span className="shrink-0 text-[12px] text-[var(--color-text-secondary)]">{i.kind === "pointer" ? (i.done ? "On" : "In the Host app · not yet") : req ? itemSource(i) : i.source_words}</span>
            </li>
          ))}
        </ul>
      )}
      {sortList.length > 0 && (
        <div data-setup-to-sort="" className="flex min-w-0 flex-col gap-1 rounded-lg bg-[var(--a-well,var(--gray-50))] p-2">
          <p className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">To sort · {sortList.length}</p>
          {sortList.map((f) => (
            <div key={f.id} data-sort-file={f.id} className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
              <button type="button" className={`min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline ${FOCUS}`} onClick={() => onOpenSide?.("file", f.id)}>{f.name}</button>
              <span className="shrink-0 text-[12px] text-[var(--color-text-secondary)]">{f.source === "whatsapp_reply" ? "WhatsApp reply" : "Email reply"}</span>
              <label className="sr-only" htmlFor={`sort-${f.id}`}>It’s the…</label>
              <select id={`sort-${f.id}`} defaultValue="" disabled={!!busy || disabled || !targets.length} onChange={(e) => { if (e.target.value) sort(f, e.target.value); }}
                className={`h-8 max-w-[11rem] rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-1.5 text-[12.5px] max-sm:h-11 ${FOCUS}`}>
                <option value="">It’s the…</option>
                {targets.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </div>
          ))}
        </div>
      )}
      <p className="text-[12.5px] text-[var(--color-text-secondary)]">{linkLine(req)}{reminderLine(req) ? ` · ${reminderLine(req)}` : ""}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {!req && <button type="button" data-setup-send-open="" className={BTN} disabled={disabled} onClick={() => setSheet(true)}>Send setup request</button>}
        {req && (state === "expired" || state === "revoked") && <button type="button" className={BTN} disabled={disabled || busy === "renew"} onClick={renew}>New link</button>}
        {req && state === "done" && <button type="button" data-setup-review-open="" className={BTN} onClick={() => onOpenSide?.("setup", record.id)}>Review and apply</button>}
        {data.apply && !data.apply.undone_at && <span className="text-[12px] text-[var(--color-text-secondary)]">Applied to {data.apply.brand}{data.apply.can_undo ? " · Undo in Review" : ""}</span>}
      </div>
    </section>
  );
}
