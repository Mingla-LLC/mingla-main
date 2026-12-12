// Issue #4847 B2 (design screen 16): Review and apply, a side panel (kind `setup`, id = the host card).
//   Each brand field the host answered: now → new, ticked when the brand field is empty, off when it would overwrite
//   (tick it to overwrite), the words editable first. "Apply N to <brand>" writes only the ticked fields (the server
//   copies a chosen logo or cover into the brand's images first); Undo for 24 hours. The offering answers are the
//   build brief: Copy brief, and after applying it is on "Build the first offering" in Next up.
//   Nothing goes to a brand page without this step (setup-answers-reach-brand-only-through-review).
import { useEffect, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/Button";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { applyPayload, briefText, dayWords, startTicks } from "../../lib/setupModel";
import { announceSetupChange, applySetup, getSetupReview, undoSetupApply } from "../../services/setupService";
import { FOCUS } from "../work/WorkKit";

export function SetupReviewPanel({ recordId, onClose, onOpenSide }) {
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [ticks, setTicks] = useState({});
  const [edits, setEdits] = useState({});
  const [busy, setBusy] = useState(false);
  const load = () => getSetupReview(recordId).then((d) => { setData(d); setTicks(startTicks(d.changes)); setEdits({}); setError(""); }).catch((e) => setError(errorWords(e)));
  useEffect(() => { load(); }, [recordId]); // eslint-disable-line react-hooks/exhaustive-deps

  const changes = data?.changes || [];
  const picked = applyPayload(changes, ticks, edits);
  const brandName = data?.brand?.name || "the brand";
  const apply = async () => {
    setBusy(true);
    try {
      const r = await applySetup(recordId, picked);
      addToast({ variant: "success", title: `Applied ${r.fields.length} to ${r.brand}`, description: "Undo works for 24 hours. The build brief is in Next up." });
      announceSetupChange(recordId); window.dispatchEvent(new Event("mingla:next-up-changed")); load();
    } catch (e) { addToast({ variant: "error", title: "Nothing was applied", description: errorWords(e) }); }
    finally { setBusy(false); }
  };
  const undo = async () => {
    setBusy(true);
    try { await undoSetupApply(data.last_apply.id); addToast({ variant: "success", title: "Undone", description: `${brandName} has its old values back.` }); announceSetupChange(recordId); load(); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t undo", description: errorWords(e) }); }
    finally { setBusy(false); }
  };
  const copyBrief = async () => {
    const text = briefText(brandName, data?.brief);
    try { await navigator.clipboard.writeText(text); addToast({ variant: "success", title: "Build brief copied" }); }
    catch { addToast({ variant: "info", title: "Build brief", description: text }); }
  };
  const req = data?.request;
  return (
    <Drawer open onClose={onClose} title="Review and apply"
      footer={data && data.brand ? (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {data.last_apply?.can_undo && <Button variant="secondary" className="min-h-11" disabled={busy} onClick={undo}>Undo last apply</Button>}
          <Button data-setup-apply="" className="min-h-11 whitespace-nowrap" disabled={busy || picked.length === 0} onClick={apply}>{busy ? "Applying…" : `Apply ${picked.length} to the page`}</Button>
        </div>
      ) : null}>
      {error ? <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p> : !data ? <p role="status" className="text-[13px] text-[var(--color-text-secondary)]">Loading…</p> : (
        <div data-setup-review="" className="flex min-w-0 flex-col gap-4 text-[14px]">
          <p className="text-[13px] text-[var(--color-text-secondary)]">{req.pack} pack v{req.version}{data.answered_by ? ` · answers from ${data.answered_by}` : ""}{req.finished_at ? ` · finished ${dayWords(req.finished_at)}` : ""}</p>
          {!data.brand && <p role="alert" className="rounded-lg bg-[var(--color-warning-50)] px-3 py-2 text-[13px] text-[var(--color-warning-700)]">This card has no brand yet. Link it in the Brands tab, then apply.</p>}
          {data.last_apply && (
            <p className="text-[12.5px] text-[var(--color-text-secondary)]">Last applied {dayWords(data.last_apply.applied_at)} by {data.last_apply.applied_by_name}: {data.last_apply.fields.join(", ")}{data.last_apply.undone_at ? " · undone" : data.last_apply.can_undo ? " · undo works for 24 hours" : ""}</p>
          )}
          <section className="flex min-w-0 flex-col gap-2" aria-label={`To ${brandName}'s page`}>
            <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">To {brandName}’s page</h3>
            {changes.length === 0 ? <p className="text-[13px] text-[var(--color-text-secondary)]">No page answers to apply.</p> : changes.map((c) => (
              <div key={c.field} data-setup-change={c.field} className="flex min-w-0 flex-col gap-1 rounded-lg border border-[var(--gray-200)] p-2.5">
                <label className="flex min-w-0 items-center gap-2">
                  <input type="checkbox" className="h-4 w-4" checked={!!ticks[c.field]} disabled={!data.brand} onChange={(e) => setTicks((t) => ({ ...t, [c.field]: e.target.checked }))} />
                  <span className="font-semibold">{c.label}</span>
                  {c.overwrites && <span className="text-[12px] text-[var(--color-text-tertiary)]">{ticks[c.field] ? "will replace what is there" : "would replace · off"}</span>}
                </label>
                <p className="min-w-0 break-words text-[12.5px] text-[var(--color-text-secondary)]">Now: {c.now || (c.field === "cover" ? "colour band" : "empty")}</p>
                {c.editable ? (
                  <textarea aria-label={`${c.label}, new`} rows={c.kind === "long_text" ? 4 : 2} value={Object.hasOwn(edits, c.field) ? edits[c.field] : (c.new || "")}
                    onChange={(e) => setEdits((x) => ({ ...x, [c.field]: e.target.value }))}
                    className={`w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2 py-1.5 text-[13.5px] ${FOCUS}`} />
                ) : (
                  <p className="min-w-0 break-words text-[13.5px]">→ {c.file_id ? <button type="button" className="underline" onClick={() => onOpenSide?.("file", c.file_id)}>{c.new}</button> : c.new}</p>
                )}
              </div>
            ))}
          </section>
          <section className="flex min-w-0 flex-col gap-2" aria-label="Build brief">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">First offering · build brief</h3>
              <button type="button" onClick={copyBrief} disabled={!(data.brief || []).length} className={`inline-flex h-8 items-center rounded-lg border border-[var(--gray-300)] px-2.5 text-[12.5px] font-semibold max-sm:h-11 ${FOCUS}`}>Copy brief</button>
            </div>
            {(data.brief || []).length === 0 ? <p className="text-[13px] text-[var(--color-text-secondary)]">No offering answers yet.</p> : (
              <dl className="grid min-w-0 grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
                {data.brief.map((b) => (
                  <div key={b.item} className="contents"><dt className="text-[var(--color-text-secondary)]">{b.label}</dt><dd className="min-w-0 break-words">{b.text || (b.files ? `${b.files} file${b.files === 1 ? "" : "s"} (Library)` : "—")}</dd></div>
                ))}
              </dl>
            )}
            <p className="text-[12px] text-[var(--color-text-tertiary)]">Fields that would overwrite are off until you tick them. Files are already in the Library, marked “From setup”.</p>
          </section>
        </div>
      )}
    </Drawer>
  );
}
