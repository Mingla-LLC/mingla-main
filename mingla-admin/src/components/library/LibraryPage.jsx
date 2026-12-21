// #4847 B1 (screen 4, Seth 12 Dec): Work › Library, the last Work tab. One folder per host card (the person and
// their business), with a strip of up to four stored thumbnails, counts, setup progress and the last upload. Search
// finds a person, business, brand or file name; filters (setup, files, Brand group, stage, owner), sort, Folders or
// List, and the storage meter (60 GB, amber from 40 GB; uploads are never refused). A folder opens the host's
// library in a side panel. #4847 B3: "Import from Drive" opens the Drive import review batch (DriveImportView).
import { listNav, openListRow } from "../../lib/listNav";
import { useEffect, useMemo, useState } from "react";
import { FolderInput, FolderOpen, LayoutGrid, List, Search } from "lucide-react";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { useLibraryThumbs } from "../../hooks/useHostLibrary";
import { useCrmConfig } from "../../hooks/useCrmConfig";
import { loadErrorWords } from "../../lib/crmModel";
import { LIBRARY_FILTERS, LIBRARY_SORTS, agoWords, folderTitle, filtersToSend, folderCounts, initials, meterState, setupWords, sizeLabel } from "../../lib/hostLibraryModel";
import { listHostLibrary } from "../../services/hostLibraryService";
import { FileThumb, FOCUS } from "./LibraryBits";
import { DriveImportView } from "./DriveImportView";

const SELECT = `h-9 min-w-0 max-w-[13rem] rounded-lg border-[1.5px] border-[var(--a-rule,var(--gray-300))] bg-[var(--a-panel,var(--color-background-primary))] px-2 text-[13px] text-[var(--a-ink,var(--color-text-primary))] max-[599.98px]:h-11 ${FOCUS}`;
const PAGE = 60;

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function Meter({ usage }) {
  const m = meterState(usage);
  return (
    <div data-library-meter="" data-amber={m.amber ? "true" : "false"} title={m.help} className="flex min-w-[9rem] flex-col gap-1">
      <span className={`text-[12px] font-semibold tabular-nums ${m.amber ? "text-[var(--a-stop-ink,var(--color-warning-700))]" : "text-[var(--a-text2,var(--color-text-secondary))]"}`}>{m.words}</span>
      <span role="meter" aria-label="Library storage" aria-valuenow={Math.round(m.pct)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={m.words}
        className="relative block h-1.5 w-full overflow-hidden rounded-full bg-[var(--a-well,var(--gray-100))]">
        <span className={`absolute inset-y-0 left-0 rounded-full ${m.amber ? "bg-[var(--a-stop-ink)]" : "bg-[var(--a-ink,var(--color-text-primary))]"}`} style={{ width: `${Math.max(m.pct, m.used ? 1 : 0)}%` }} />
      </span>
    </div>
  );
}

function Folder({ f, thumbs, onOpen }) {
  const unknown = f.person_known === false;
  const head = folderTitle(f);
  return (
    <li className="min-w-0">
      <button type="button" onClick={() => onOpen(f)} data-library-folder={f.record_id} aria-label={`Open ${head.title}’s library`}
        className={`flex h-full min-h-[116px] w-full min-w-0 flex-col gap-2 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-3 text-left transition-shadow hover:border-[var(--a-rule,var(--gray-400))] hover:shadow-sm ${FOCUS}`}>
        <span className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--a-chip,var(--gray-100))] text-[11px] font-bold text-[var(--a-chip-ink,var(--color-text-secondary))]">{initials(f.name, unknown)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-semibold text-[var(--color-text-primary)]">{head.title}</span>
            {head.subtitle && <span className="block truncate text-[12px] text-[var(--color-text-tertiary)]">{head.subtitle}</span>}
          </span>
        </span>
        {f.thumbs?.length > 0 && (
          <span className="flex gap-1">{f.thumbs.map((id) => <FileThumb key={id} file={{ kind: "image" }} url={thumbs[id]} size={40} />)}</span>
        )}
        <span className="mt-auto block truncate text-[11.5px] text-[var(--color-text-secondary)]">{folderCounts(f)} · {setupWords(f.setup)}</span>
        <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">{f.last_activity_at ? `Last activity ${agoWords(f.last_activity_at)}` : f.last_upload_at ? `Last upload ${agoWords(f.last_upload_at)}` : `Card made ${agoWords(f.created_at)}`}</span>
      </button>
    </li>
  );
}

export function LibraryPage() {
  const ws = useWorkspacePanels();
  const cfg = useCrmConfig();
  const stages = (cfg.config?.pipelines?.hosts?.stages || []).filter((s) => !s.legacy && !s.retired);
  const team = Array.isArray(cfg.config?.team) ? cfg.config.team : [];
  const phone = typeof window !== "undefined" && window.innerWidth < 600;
  const [query, setQuery] = useState("");
  const q = useDebounced(query);
  const [filters, setFilters] = useState({ setup: "", files: "", brand_group: "", stage: "", owner: "" });
  const [sort, setSort] = useState("last_activity");
  const [mode, setMode] = useState(phone ? "list" : "folders");
  const [page, setPage] = useState(0);
  const [tick, setTick] = useState(0);
  const [importing, setImporting] = useState(false);
  const sendKey = JSON.stringify([q, filtersToSend(filters), sort, page, tick]);
  const [state, setState] = useState({ key: null, data: null, error: null });
  useEffect(() => {
    let live = true;
    listHostLibrary({ query: q, filters: filtersToSend(filters), sort, page, pageSize: PAGE })
      .then((data) => { if (live) setState({ key: sendKey, data, error: null }); }, (error) => { if (live) setState((s) => ({ key: sendKey, data: s.data, error })); });
    return () => { live = false; };
  }, [sendKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const loading = state.key !== sendKey;
  const folders = useMemo(() => (Array.isArray(state.data?.folders) ? state.data.folders : []), [state.data]);
  const thumbIds = useMemo(() => folders.flatMap((f) => f.thumbs || []), [folders]);
  const thumbs = useLibraryThumbs(thumbIds);
  const total = Number(state.data?.total) || 0;
  const set = (k, v) => { setFilters((f) => ({ ...f, [k]: v })); setPage(0); };
  // #4847 M60: the library list steps with the shared Previous / Next strip.
  const open = (f) => openListRow("library", { kind: "library", id: f.record_id }, ws.open);
  useEffect(() => { listNav.publish("library", { key: sendKey, rows: folders.map((f) => ({ kind: "library", id: f.record_id })), label: "Library" }); }, [folders]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = !!(q || Object.values(filters).some(Boolean));
  if (importing) {
    return <DriveImportView onBack={() => { setImporting(false); setTick((n) => n + 1); }} onOpenLibrary={(id) => ws.open({ kind: "library", id })} />;
  }
  return (
    <div data-library-page="" className="flex min-w-0 flex-col gap-3 p-3 sm:p-6">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="relative flex min-w-[14rem] flex-1 items-center sm:max-w-[280px]">
          <span className="sr-only">Search people, businesses, brands and files</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 h-4 w-4 text-[var(--color-text-tertiary)]" />
          <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} placeholder="Search people, businesses, files" maxLength={120}
            className={`${SELECT} w-full pl-8`} />
        </label>
        {Object.entries(LIBRARY_FILTERS).map(([k, opts]) => (
          <select key={k} aria-label={opts[0].label} value={filters[k]} onChange={(e) => set(k, e.target.value)} className={SELECT}>
            {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ))}
        <select aria-label="Stage" value={filters.stage} onChange={(e) => set("stage", e.target.value)} className={SELECT}>
          <option value="">Any stage</option>
          {stages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <select aria-label="Owner" value={filters.owner} onChange={(e) => set("owner", e.target.value)} className={SELECT}>
          <option value="">Any owner</option>
          {team.map((t) => <option key={t.email} value={t.email}>{t.name || t.email}</option>)}
        </select>
        <select aria-label="Sort" value={sort} onChange={(e) => { setSort(e.target.value); setPage(0); }} className={SELECT}>
          {LIBRARY_SORTS.map((o) => <option key={o.value} value={o.value}>Sort: {o.label}</option>)}
        </select>
        <div role="group" aria-label="View" className="inline-flex overflow-hidden rounded-lg border-[1.5px] border-[var(--a-rule,var(--gray-300))]">
          {[["folders", "Folders"], ["list", "List"]].map(([v, label]) => (
            <button key={v} type="button" aria-pressed={mode === v} onClick={() => setMode(v)}
              className={`inline-flex h-9 items-center gap-1 px-2.5 text-[13px] font-semibold max-[599.98px]:h-11 ${mode === v ? "bg-[var(--a-ink,var(--color-text-primary))] text-[var(--a-panel,var(--color-background-primary))]" : "text-[var(--a-ink,var(--color-text-primary))]"} ${FOCUS}`}>
              {v === "folders" ? <LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" /> : <List aria-hidden="true" className="h-3.5 w-3.5" />}{label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <button type="button" onClick={() => setImporting(true)} data-open-drive-import=""
          className={`inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule,var(--gray-300))] px-2.5 text-[13px] font-semibold text-[var(--a-ink,var(--color-text-primary))] max-[599.98px]:h-11 ${FOCUS}`}>
          <FolderInput aria-hidden="true" className="h-3.5 w-3.5" />Import from Drive
        </button>
        {state.data?.usage && <Meter usage={state.data.usage} />}
      </div>
      {state.error && !state.data ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--color-error-700)]">
          <span>Couldn’t load the library. {loadErrorWords(state.error)}</span>
          <button type="button" onClick={() => setTick((n) => n + 1)} className={`h-9 rounded-lg border border-[var(--gray-300)] px-3 font-semibold max-sm:h-11 ${FOCUS}`}>Try again</button>
        </div>
      ) : loading && !state.data ? (
        <ul aria-busy="true" className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(232px,1fr))]">
          {[0, 1, 2, 3, 4, 5].map((i) => <li key={i} className="h-[116px] animate-pulse rounded-xl bg-[var(--gray-100)]" />)}
        </ul>
      ) : folders.length === 0 ? (
        <div data-library-empty="" className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--gray-300)] px-4 py-10 text-center">
          <FolderOpen aria-hidden="true" className="h-6 w-6 text-[var(--color-text-tertiary)]" />
          <p className="text-[14px] font-semibold text-[var(--color-text-primary)]">{filtered ? "No host matches" : "No host files yet"}</p>
          <p className="max-w-md text-[12.5px] text-[var(--color-text-tertiary)]">{filtered ? "Try another search or clear a filter." : "Files come from the setup link, Brand group chats and uploads on a host card."}</p>
          {!filtered && <a href="#/work-board?view=pipeline&tab=hosts" className={`inline-flex h-9 items-center rounded-lg border border-[var(--gray-300)] px-3 text-[13px] font-semibold max-sm:h-11 ${FOCUS}`}>Open Pipeline</a>}
        </div>
      ) : mode === "folders" ? (
        <ul data-library-folders="" aria-busy={loading || undefined} className={`grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(232px,1fr))] ${loading ? "opacity-70" : ""}`}>
          {folders.map((f) => <Folder key={f.record_id} f={f} thumbs={thumbs} onOpen={open} />)}
        </ul>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-xl border border-[var(--gray-200)]">
          <table data-library-list="" className="w-full min-w-[640px] text-left text-[13px]">
            <thead className="bg-[var(--gray-50)] text-[11.5px] uppercase tracking-wide text-[var(--color-text-tertiary)]">
              <tr><th className="px-3 py-2 font-semibold">Person · business</th><th className="w-20 px-3 py-2 font-semibold">Files</th><th className="w-32 px-3 py-2 font-semibold">Last upload</th><th className="w-28 px-3 py-2 font-semibold">Setup</th><th className="w-24 px-3 py-2 font-semibold">Owner</th></tr>
            </thead>
            <tbody className="divide-y divide-[var(--gray-100)]">
              {folders.map((f) => (
                <tr key={f.record_id} data-library-row={f.record_id} className="cursor-pointer hover:bg-[var(--gray-50)]" onClick={() => open(f)}>
                  <td className="px-3 py-2"><button type="button" onClick={(e) => { e.stopPropagation(); open(f); }} className={`min-w-0 text-left ${FOCUS}`}>
                    <span className="block font-semibold text-[var(--color-text-primary)]">{folderTitle(f).title}</span>
                    {folderTitle(f).subtitle && <span className="block text-[12px] text-[var(--color-text-tertiary)]">{folderTitle(f).subtitle}</span>}
                  </button></td>
                  <td className="px-3 py-2 tabular-nums">{f.files}{f.bytes ? ` · ${sizeLabel(f.bytes)}` : ""}</td>
                  <td className="px-3 py-2">{agoWords(f.last_upload_at) || "—"}</td>
                  <td className="px-3 py-2">{setupWords(f.setup).replace("Setup ", "")}</td>
                  <td className="px-3 py-2">{(f.owners || []).map((o) => initials(o.name)).join(" ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > PAGE && (
        <div className="flex items-center justify-between gap-2 text-[12.5px] text-[var(--color-text-secondary)]">
          <span>{page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total} hosts</span>
          <span className="flex gap-2">
            <button type="button" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))} className={`h-9 rounded-lg border border-[var(--gray-300)] px-3 font-semibold disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>Previous</button>
            <button type="button" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)} className={`h-9 rounded-lg border border-[var(--gray-300)] px-3 font-semibold disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>Next</button>
          </span>
        </div>
      )}
    </div>
  );
}
