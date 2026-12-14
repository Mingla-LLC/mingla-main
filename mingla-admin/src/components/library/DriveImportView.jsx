// #4847 B3 (design screen 8; spec Part 1 E): Work › Library › Import from Drive, the review batch.
//
// "Run dry run" reads the Shared Drive's host-details folder (READ ONLY: the function's Drive token is drive.readonly)
// and lists every host folder with its files and sizes, a proposed host card and why ("Same Drive folder", "Same name",
// "No match"), and conflicts (two cards could own it). Brand group chat files still on Drive are counted per host and
// in total. A person decides each folder: Match (the proposed card), Pick card… (search), or Skip; "Match all sure ones"
// matches only Same Drive folder rows. Copy files copies one matched folder (never contracts; Drive is never changed).
import { useCallback, useEffect, useId, useState } from "react";
import { ArrowLeft, ExternalLink, FolderInput, RefreshCw } from "lucide-react";
import { Popover } from "../ops/Popover";
import { useToast } from "../../context/ToastContext";
import { errorWords, loadErrorWords } from "../../lib/crmModel";
import { IMPORT_WHY, importFolderLine, importTotalsLine, meterState, shortDate, sizeLabel } from "../../lib/hostLibraryModel";
import {
  copyImportFolder, decideImportFolder, getImportBatch, matchSureImportFolders, runImportDryRun, searchImportCards,
} from "../../services/hostLibraryService";
import { FOCUS } from "./LibraryBits";

const BTN = `inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--a-line,var(--gray-300))] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;
const INK = `inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--a-ink,var(--color-text-primary))] px-3 text-[13px] font-semibold text-[var(--a-panel,var(--color-background-primary))] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;
const CHIP = "inline-flex h-6 items-center rounded-full px-2 text-[11.5px] font-semibold";
const WHY_TONE = {
  same_folder: "bg-[var(--color-success-50)] text-[var(--color-success-700)]",
  same_name: "bg-[var(--color-warning-50)] text-[var(--color-warning-700)]",
  none: "bg-[var(--gray-100)] text-[var(--color-text-secondary)]",
};

const cardWords = (c) => (c ? `${c.person_known === false ? "Person not known" : c.name}${c.business && c.business !== c.name ? ` · ${c.business}` : ""}` : "");

function PickCard({ onPick }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState({ q: "", rows: [] });
  const term = q.trim();
  useEffect(() => {
    if (term.length < 2) return undefined;
    let live = true;
    const t = setTimeout(() => {
      searchImportCards(term).then((r) => { if (live) setFound({ q: term, rows: Array.isArray(r) ? r : [] }); }, () => { if (live) setFound({ q: term, rows: [] }); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [term]);
  const rows = term.length >= 2 && found.q === term ? found.rows : [];
  const busy = term.length >= 2 && found.q !== term;
  return (
    <Popover label="Pick card" width="w-72" align="right" buttonClassName={BTN} button={<span>Pick card…</span>}>
      {(close) => (
        <div className="flex flex-col gap-2 p-2">
          <label htmlFor={id} className="text-[12px] font-semibold text-[var(--color-text-secondary)]">Find the host card</label>
          <input id={id} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, business or brand"
            className={`h-9 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2.5 text-[13px] max-sm:h-11 ${FOCUS}`} />
          {busy && <p role="status" className="text-[12px] text-[var(--color-text-tertiary)]">Searching…</p>}
          <ul className="flex max-h-56 flex-col overflow-y-auto">
            {rows.map((c) => (
              <li key={c.record_id}>
                <button type="button" onClick={() => { close(); onPick(c); }} className={`flex min-h-10 w-full flex-col rounded-md px-2 py-1 text-left hover:bg-[var(--gray-50)] ${FOCUS}`}>
                  <span className="truncate text-[13px] font-semibold">{c.person_known === false ? "Person not known" : c.name}</span>
                  <span className="truncate text-[11.5px] text-[var(--color-text-tertiary)]">{c.business || "No brand yet"}</span>
                </button>
              </li>
            ))}
            {!busy && q.trim().length >= 2 && rows.length === 0 && <li className="px-2 py-1 text-[12px] text-[var(--color-text-tertiary)]">No host card matches.</li>}
          </ul>
        </div>
      )}
    </Popover>
  );
}

function FolderRow({ f, busy, onDecide, onCopy, onOpenLibrary }) {
  const proposed = f.proposed;
  const conflicts = Array.isArray(f.conflicts) ? f.conflicts : [];
  return (
    <li data-import-folder={f.id} data-decision={f.decision} className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1.5">
        <span className="min-w-[12rem] flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13.5px] font-semibold text-[var(--color-text-primary)]">{f.name}</span>
            <a href={f.drive_url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${f.name} in Drive`} title="Open in Drive" className={`shrink-0 text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] ${FOCUS}`}><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" /></a>
          </span>
          <span className="block truncate text-[12px] text-[var(--color-text-tertiary)]">{importFolderLine(f)}</span>
          {Array.isArray(f.subfolders) && f.subfolders.length > 0 && (
            <span className="block truncate text-[11.5px] text-[var(--color-text-tertiary)]">{f.subfolders.map((s) => `${s.name || "(top)"} ${s.files}${s.contracts ? " · stays in Drive" : ""}`).join(" · ")}</span>
          )}
        </span>
        <span className="min-w-[11rem] flex-1">
          {f.decision === "match" && f.card ? (
            <span className="block text-[13px] font-semibold text-[var(--color-text-primary)]">Matched: {cardWords(f.card)}</span>
          ) : proposed ? (
            <span className="block truncate text-[13px] text-[var(--color-text-primary)]">{cardWords(proposed)}</span>
          ) : <span className="block text-[13px] text-[var(--color-text-tertiary)]">No card proposed</span>}
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
            <span className={`${CHIP} ${WHY_TONE[f.confidence] || WHY_TONE.none}`}>{IMPORT_WHY[f.confidence] || "No match"}</span>
            {f.decision === "skip" && <span className={`${CHIP} bg-[var(--gray-100)] text-[var(--color-text-secondary)]`}>Skipped</span>}
            {f.decided_by_name && f.decision !== "pending" && <span className="text-[11px] text-[var(--color-text-tertiary)]">by {f.decided_by_name}</span>}
          </span>
          {conflicts.map((c, i) => <span key={i} className="mt-0.5 block text-[11.5px] text-[var(--color-warning-700)]">{c.words}</span>)}
        </span>
        <span className="flex shrink-0 flex-wrap items-center gap-1.5">
          {f.decision === "pending" && (
            <>
              {proposed && <button type="button" disabled={busy} onClick={() => onDecide(f, "match", null)} className={BTN}>Match</button>}
              <PickCard onPick={(c) => onDecide(f, "match", c.record_id)} />
              <button type="button" disabled={busy} onClick={() => onDecide(f, "skip", null)} className={BTN}>Skip</button>
            </>
          )}
          {f.decision === "match" && f.copy_state !== "copied" && (
            <>
              <button type="button" disabled={busy} onClick={() => onCopy(f)} className={BTN} data-import-copy="">
                <FolderInput aria-hidden="true" className="h-3.5 w-3.5" />{busy ? "Copying…" : f.copy_state === "failed" ? "Copy again" : "Copy files"}
              </button>
              {f.copy_state !== "copying" && <button type="button" disabled={busy} onClick={() => onDecide(f, "pending", null)} className={BTN}>Undo</button>}
            </>
          )}
          {f.decision === "skip" && <button type="button" disabled={busy} onClick={() => onDecide(f, "pending", null)} className={BTN}>Undo</button>}
          {f.copy_state === "copied" && f.card && (
            <button type="button" onClick={() => onOpenLibrary(f.card.record_id)} className={BTN}>Open library</button>
          )}
        </span>
      </div>
      {f.copy_state === "copied" && <span className="text-[11.5px] text-[var(--color-text-secondary)]">Copied {f.copied_files} {f.copied_files === 1 ? "file" : "files"} · {shortDate(f.copied_at)}</span>}
      {f.copy_error && <span role="alert" className="text-[11.5px] text-[var(--color-error-700)]">{f.copy_error}</span>}
    </li>
  );
}

export function DriveImportView({ onBack, onOpenLibrary }) {
  const { addToast } = useToast();
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState("pending");
  const load = useCallback(() => {
    getImportBatch().then((data) => setState({ data, error: null, loading: false }), (error) => setState((s) => ({ ...s, error, loading: false })));
  }, []);
  useEffect(() => { load(); }, [load]);
  const run = async () => {
    setRunning(true);
    try {
      const r = await runImportDryRun();
      addToast({ variant: "success", title: "Dry run done", description: `${r.folders} folders, ${r.files} files read. Nothing was copied or changed on Drive.` });
      load();
    } catch (e) { addToast({ variant: "error", title: "The dry run didn’t finish", description: errorWords(e) }); load(); } finally { setRunning(false); }
  };
  const decide = async (f, decision, recordId) => {
    setBusy(f.id);
    try { await decideImportFolder(f.id, decision, recordId); load(); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t save that", description: errorWords(e) }); } finally { setBusy(""); }
  };
  const sure = async () => {
    setBusy("sure");
    try { const r = await matchSureImportFolders(state.data.run.id); addToast({ variant: "success", title: `Matched ${r.matched} ${r.matched === 1 ? "folder" : "folders"}` }); load(); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t match them", description: errorWords(e) }); } finally { setBusy(""); }
  };
  const copy = async (f) => {
    setBusy(f.id);
    try {
      let r = null;
      for (let i = 0; i < 30; i++) { r = await copyImportFolder(f.id); if (!r?.more) break; }
      addToast({ variant: r?.failed ? "error" : "success", title: `Copied ${r?.copied ?? 0} ${r?.copied === 1 ? "file" : "files"} from ${f.name}`,
        description: `${r?.chat ? `${r.chat} chat ${r.chat === 1 ? "file" : "files"} too. ` : ""}${r?.failed ? `${r.failed} didn’t copy; Copy again retries them.` : "Contracts stay in Drive."}` });
      load();
    } catch (e) { addToast({ variant: "error", title: "The copy didn’t finish", description: errorWords(e) }); load(); } finally { setBusy(""); }
  };
  const d = state.data;
  const t = d?.totals || {};
  const folders = Array.isArray(d?.folders) ? d.folders : [];
  const shown = folders.filter((f) => (tab === "pending" ? f.decision === "pending" : tab === "match" ? f.decision === "match" : f.decision === "skip"));
  const meter = meterState(d?.usage);
  const after = meterState({ ...(d?.usage || {}), used_bytes: (Number(d?.usage?.used_bytes) || 0) + (Number(t.matched_bytes) || 0) });
  return (
    <div data-drive-import="" className="flex min-w-0 flex-col gap-3 p-3 sm:p-6">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" onClick={onBack} className={BTN}><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />Library</button>
        <h2 className="text-[18px] font-semibold text-[var(--color-text-primary)]">Drive import</h2>
        {d?.run && <span className={`${CHIP} bg-[var(--gray-100)] text-[var(--color-text-secondary)]`}>{d.run.state === "running" ? "Dry run going…" : d.run.state === "failed" ? "Dry run stopped" : `Dry run · ${shortDate(d.run.finished_at || d.run.started_at)}`}</span>}
        <span className="flex-1" />
        <button type="button" onClick={run} disabled={running} className={INK} data-import-run="">
          <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />{running ? "Reading Drive…" : d?.run ? "Run the dry run again" : "Run dry run"}
        </button>
      </div>
      <p className="max-w-3xl text-[12.5px] text-[var(--color-text-secondary)]">The dry run only reads the Shared Drive’s host details folder and proposes a host card for each folder. Nothing is copied until you match a folder and press Copy files. Drive is never changed: nothing is moved, renamed or deleted, and contracts stay there.</p>
      {state.loading ? <div role="status" className="h-24 animate-pulse rounded-xl bg-[var(--gray-100)]"><span className="sr-only">Loading the batch…</span></div>
        : state.error && !d ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--color-error-700)]">
            <span>Couldn’t load the batch. {loadErrorWords(state.error)}</span><button type="button" onClick={load} className={BTN}>Try again</button>
          </div>
        ) : !d?.run ? (
          <div className="rounded-xl border border-dashed border-[var(--gray-300)] px-4 py-10 text-center text-[13px] text-[var(--color-text-secondary)]">No dry run yet. Run one to see what is on Drive.</div>
        ) : (
          <>
            {d.run.error && <p role="alert" className="text-[12.5px] text-[var(--color-error-700)]">{d.run.error}</p>}
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
              <span data-import-totals="" className="font-semibold text-[var(--color-text-primary)]">{importTotalsLine(t)}</span>
              <span className="text-[var(--color-text-secondary)]">To copy: {t.copy_files} files · {sizeLabel(t.copy_bytes)}</span>
              {t.contract_files > 0 && <span className="text-[var(--color-text-secondary)]">{t.contract_files} contract files stay in Drive</span>}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-[var(--color-text-secondary)]">
              <span>{IMPORT_WHY.same_folder}: {Math.max(0, (Number(t.folders) || 0) - (Number(t.same_name) || 0) - (Number(t.no_match) || 0))} · {IMPORT_WHY.same_name}: {t.same_name} · {IMPORT_WHY.none}: {t.no_match}{t.conflicts ? ` · conflicts: ${t.conflicts}` : ""}</span>
              <span data-import-chat="">Brand group chat files still on Drive: {d.chat?.files || 0} in {d.chat?.brands || 0} {d.chat?.brands === 1 ? "brand" : "brands"} · {sizeLabel(d.chat?.bytes)} (they copy with the matched host)</span>
              <span title={after.help}>After copy: {after.words}{meter.amber || after.amber ? " (past the alert line; uploads still work)" : ""}</span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div role="tablist" aria-label="Folders" className="inline-flex overflow-hidden rounded-lg border-[1.5px] border-[var(--a-rule,var(--gray-300))]">
                {[["pending", `To decide · ${t.to_decide || 0}`], ["match", `Matched · ${t.matched || 0}`], ["skip", `Skipped · ${t.skipped || 0}`]].map(([v, label]) => (
                  <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => setTab(v)}
                    className={`h-9 px-3 text-[13px] font-semibold max-sm:h-11 ${tab === v ? "bg-[var(--a-ink,var(--color-text-primary))] text-[var(--a-panel,var(--color-background-primary))]" : "text-[var(--a-ink,var(--color-text-primary))]"} ${FOCUS}`}>{label}</button>
                ))}
              </div>
              {t.sure > 0 && <button type="button" onClick={sure} disabled={busy === "sure"} className={BTN} data-import-sure="">Match all sure ones · {t.sure}</button>}
            </div>
            {shown.length === 0 ? <p className="text-[12.5px] text-[var(--color-text-tertiary)]">Nothing here.</p> : (
              <ul data-import-folders="" className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-xl border border-[var(--gray-200)]">
                {shown.map((f) => <FolderRow key={f.id} f={f} busy={busy === f.id} onDecide={decide} onCopy={copy} onOpenLibrary={onOpenLibrary} />)}
              </ul>
            )}
          </>
        )}
    </div>
  );
}
