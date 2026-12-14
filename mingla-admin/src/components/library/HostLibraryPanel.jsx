// #4847 B1 (screen 5): a host's library in a side panel (kind `library`, id = the host card). Every file grouped
// (Brand assets: Logo, Photos, Menu and prices; Brand group, shared with every card on the brand; Setup answers;
// Documents; To sort), stored thumbnails in a grid for pictures, a drop zone with Browse and "Add to", uploads with
// Retry, a link into Documents, the Drive folder for contracts (contracts stay in Drive), and files deleted in the
// last 30 days with Restore. A file opens the preview panel beside. Call recordings stay in History.
// #4847 B3: Upload links (Get upload link; the open ones with who made them, when, files in, Stop) and Share links
// (share a group of the library on files.usemingla.com; the open ones with Stop).
import { useState } from "react";
import { ExternalLink, Link2, RotateCcw } from "lucide-react";
import { Drawer } from "../ui/Drawer";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { fileMeta, groupFiles, hostUsage, initials, restoreWords, sharedWords } from "../../lib/hostLibraryModel";
import { requestKey } from "../../lib/opsModel";
import { libraryChanged, useHostLibrary, useLibraryUploads } from "../../hooks/useHostLibrary";
import { addHostLink, restoreHostFile } from "../../services/hostLibraryService";
import { DropZone, FileRow, FileThumb, FOCUS, PendingUploads } from "./LibraryBits";
import { ShareLinkMaker, ShareLinksList, UploadLinkMaker, UploadLinksList } from "./LinkTools";
import { openExternal } from "../../lib/openExternal";

const SUBHEAD = "flex min-h-7 items-center justify-between gap-2 text-[12px] font-semibold text-[var(--color-text-secondary)]";
const BTN = `inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--a-line,var(--gray-300))] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;

function Grid({ files, thumbs, onOpen }) {
  return (
    <ul className="grid min-w-0 grid-cols-4 gap-1.5">
      {files.map((f) => (
        <li key={f.id} data-library-file={f.id} data-file-kind={f.kind} className="min-w-0">
          <button type="button" onClick={() => onOpen(f)} title={`${f.name} · ${fileMeta(f)}`} aria-label={`Open ${f.name}`}
            className={`relative block aspect-square w-full overflow-hidden rounded-lg ${FOCUS}`}>
            <FileThumb file={f} url={thumbs[f.id]} size={96} className="!h-full !w-full" />
            {f.kind === "video" && <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[10px] font-semibold text-white">Video</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Group({ title, count, children, help = "" }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5" aria-label={title}>
      <h3 className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-[var(--color-text-primary)]">
        <span className="truncate">{title}{count !== null && count !== undefined ? ` · ${count}` : ""}</span>
        {help && <span className="truncate text-[11.5px] font-normal text-[var(--color-text-tertiary)]">{help}</span>}
      </h3>
      {children}
    </section>
  );
}

export function HostLibraryPanel({ recordId, onClose, onOpenSide }) {
  const { addToast } = useToast();
  const library = useHostLibrary(recordId);
  const uploads = useLibraryUploads(recordId, library.reload);
  const [target, setTarget] = useState("");
  const [linking, setLinking] = useState(false);
  const [url, setUrl] = useState("");
  const [linkError, setLinkError] = useState("");
  const data = library.data;
  const rec = data?.record || null;
  const groups = groupFiles(library.files);
  const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
  const usage = hostUsage(data?.usage);
  const answers = Array.isArray(data?.setup_answers) ? data.setup_answers : [];
  const deleted = Array.isArray(data?.deleted) ? data.deleted : [];
  const open = (f) => (f.kind === "link" && f.url ? openExternal(f.url) : onOpenSide?.("file", f.id));
  const chatShared = byKey.brand_group.files.find((f) => f.shared && sharedWords(f));
  const addLink = async (e) => {
    e.preventDefault();
    try {
      await addHostLink(recordId, url.trim(), "", requestKey("lib_link"));
      setUrl(""); setLinking(false); setLinkError("");
      addToast({ variant: "success", title: "Link added to Documents" });
      libraryChanged(recordId);
    } catch (err) { setLinkError(errorWords(err)); }
  };
  const restore = async (f) => {
    try { await restoreHostFile(f.id); addToast({ variant: "success", title: `${f.name} is back` }); libraryChanged(recordId); }
    catch (err) { addToast({ variant: "error", title: `Couldn’t restore ${f.name}`, description: errorWords(err) }); }
  };
  const title = rec ? `${rec.person_known === false ? rec.business || rec.name : rec.name} · Library` : "Library";
  const who = rec ? (rec.person_known === false ? rec.business || rec.name : rec.business || rec.name) : "";
  const shareable = (list) => list.filter((f) => f.kind !== "link").map((f) => f.id);
  const shareChoices = [
    ...byKey.brand_assets.subs.filter((x) => x.value).map((x) => ({ value: `brand_assets:${x.value}`, label: `Brand assets › ${x.label}`, ids: shareable(x.files), title: `${x.label} · ${who}` })),
    { value: "brand_group", label: "Brand group", ids: shareable(byKey.brand_group.files), title: `Brand group files · ${who}` },
    { value: "documents", label: "Documents", ids: shareable(byKey.documents.files), title: `Documents · ${who}` },
    { value: "to_sort", label: "To sort", ids: shareable(byKey.to_sort.files), title: `Files · ${who}` },
  ].filter((c) => c.ids.length > 0 && c.ids.length <= 100);
  return (
    <Drawer open onClose={onClose} title={title}>
      <div data-host-library-panel={recordId} className="flex min-w-0 flex-col gap-4">
        {library.loading ? (
          <div role="status" className="flex flex-col gap-2"><span className="sr-only">Loading the library…</span>{[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-[var(--gray-100)]" />)}</div>
        ) : library.error && !data ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--color-error-700)]">
            <span>Couldn’t load the library. {library.error}</span>
            <button type="button" onClick={library.reload} className={BTN}>Try again</button>
          </div>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2.5">
              <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--a-chip,var(--gray-100))] text-[12px] font-bold text-[var(--a-chip-ink,var(--color-text-secondary))]">{initials(rec?.name, rec?.person_known === false)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold text-[var(--color-text-primary)]">{rec?.person_known === false ? (rec?.business || rec?.name) : rec?.name}</span>
                <span className="block truncate text-[12px] text-[var(--color-text-tertiary)]">{(data?.brands || []).map((b) => b.name).join(" · ") || rec?.business || "No brand on Mingla yet"}</span>
              </span>
              <button type="button" onClick={() => onOpenSide?.("host", recordId)} className={BTN} aria-label="Open the host card">Card</button>
            </div>
            <DropZone onFiles={(files, t) => uploads.add(files, t)} target={target} onTarget={setTarget}
              note={`${usage.words}${usage.over ? " · over 1 GB, uploads still work" : ""} · pictures 15 MB, documents 25 MB, video 100 MB each`} />
            <PendingUploads pending={uploads.pending} onRetry={uploads.retry} onDrop={uploads.drop} />
            <Group title="Upload links" help="The host sends files; no sign-in">
              <div className="flex min-w-0 flex-col gap-2">
                <div><UploadLinkMaker recordId={recordId} firstName={rec?.person_known === false ? "" : String(rec?.name || "").split(" ")[0]} /></div>
                <UploadLinksList recordId={recordId} />
              </div>
            </Group>
            <Group title="Share links" help="files.usemingla.com, for anyone outside">
              <div className="flex min-w-0 flex-col gap-2">
                <div>{shareChoices.length > 0
                  ? <ShareLinkMaker recordId={recordId} choices={shareChoices} label="" buttonLabel="Share a group" />
                  : <span className="text-[12px] text-[var(--color-text-tertiary)]">Add files to share them.</span>}</div>
                <ShareLinksList recordId={recordId} />
              </div>
            </Group>
            <Group title="Brand assets" count={byKey.brand_assets.files.length}>
              {byKey.brand_assets.subs.map((s) => (
                <div key={s.value || "other"} className="flex min-w-0 flex-col gap-1">
                  <div className={SUBHEAD}><span>{s.label}{s.files.length ? ` · ${s.files.length}` : ""}</span></div>
                  {s.files.length === 0 ? <p className="text-[12px] text-[var(--color-text-tertiary)]">Nothing yet.</p>
                    : s.value === "photos" || s.value === "logo" ? <Grid files={s.files} thumbs={library.thumbs} onOpen={open} />
                      : <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">{s.files.map((f) => <FileRow key={f.id} file={f} thumb={library.thumbs[f.id]} onOpen={open} />)}</ul>}
                </div>
              ))}
            </Group>
            <Group title="Brand group" count={byKey.brand_group.files.length} help={chatShared ? sharedWords(chatShared) : ""}>
              {byKey.brand_group.files.length === 0 ? (
                <p className="text-[12px] text-[var(--color-text-tertiary)]">Files shared in their Brand group chats show here.</p>
              ) : (
                <>
                  {byKey.brand_group.files.some((f) => f.kind === "image" || f.kind === "video") && <Grid files={byKey.brand_group.files.filter((f) => f.kind === "image" || f.kind === "video")} thumbs={library.thumbs} onOpen={open} />}
                  {byKey.brand_group.files.some((f) => f.kind !== "image" && f.kind !== "video") && (
                    <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
                      {byKey.brand_group.files.filter((f) => f.kind !== "image" && f.kind !== "video").map((f) => <FileRow key={f.id} file={f} thumb={library.thumbs[f.id]} onOpen={open} />)}
                    </ul>
                  )}
                </>
              )}
            </Group>
            {answers.length > 0 && (
              <Group title="Setup answers">
                <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
                  {answers.map((a) => <li key={a.label} className="px-3 py-2 text-[12.5px]"><b className="font-semibold">{a.label}</b><span className="block break-words text-[var(--color-text-secondary)]">{a.value}</span></li>)}
                </ul>
              </Group>
            )}
            <Group title="Documents" count={byKey.documents.files.length}>
              {byKey.documents.files.length > 0 && (
                <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
                  {byKey.documents.files.map((f) => <FileRow key={f.id} file={f} thumb={library.thumbs[f.id]} onOpen={open} extra={f.kind === "link" ? <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 text-[var(--color-text-tertiary)]" /> : null} />)}
                </ul>
              )}
              {linking ? (
                <form onSubmit={addLink} className="flex min-w-0 flex-wrap items-start gap-2">
                  <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
                    <span className="sr-only">Link address</span>
                    <input autoFocus type="url" inputMode="url" maxLength={2000} value={url} placeholder="https://" aria-invalid={linkError ? "true" : undefined}
                      onChange={(e) => { setUrl(e.target.value); setLinkError(""); }} className={`h-9 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2.5 text-[13px] max-sm:h-11 ${FOCUS}`} />
                    {linkError && <span role="alert" className="text-[12px] text-[var(--color-error-700)]">{linkError}</span>}
                  </label>
                  <button type="submit" className={`h-9 rounded-lg bg-[var(--a-ink,var(--color-text-primary))] px-3 text-[12.5px] font-semibold text-[var(--a-panel,var(--color-background-primary))] max-sm:h-11 ${FOCUS}`}>Add link</button>
                  <button type="button" onClick={() => { setLinking(false); setUrl(""); setLinkError(""); }} className={`h-9 rounded-lg px-2 text-[12.5px] text-[var(--color-text-secondary)] max-sm:h-11 ${FOCUS}`}>Cancel</button>
                </form>
              ) : (
                <button type="button" onClick={() => setLinking(true)} className={`${BTN} self-start`}><Link2 aria-hidden="true" className="h-3.5 w-3.5" />Add link</button>
              )}
            </Group>
            {byKey.to_sort.files.length > 0 && (
              <Group title="To sort" count={byKey.to_sort.files.length}>
                <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
                  {byKey.to_sort.files.map((f) => <FileRow key={f.id} file={f} thumb={library.thumbs[f.id]} onOpen={open} />)}
                </ul>
              </Group>
            )}
            <Group title="Contracts">
              <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--gray-200)] px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-semibold text-[var(--color-text-primary)]">Contracts are kept in Drive</span>
                  <span className="block text-[11px] text-[var(--color-text-tertiary)]">Internal paperwork stays out of the library</span>
                </span>
                {data?.contracts_folder
                  ? <a href={data.contracts_folder} target="_blank" rel="noopener noreferrer" className={BTN}><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />Open in Drive</a>
                  : <span className="text-[11.5px] text-[var(--color-text-tertiary)]">No Drive folder yet</span>}
              </div>
            </Group>
            {deleted.length > 0 && (
              <Group title="Deleted" count={deleted.length} help="Restorable for 30 days">
                <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
                  {deleted.map((f) => (
                    <li key={f.id} data-deleted-file={f.id} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-semibold text-[var(--color-text-secondary)] line-through">{f.name}</span>
                        <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">{[f.archived_by_name, f.archive_reason, restoreWords(f)].filter(Boolean).join(" · ")}</span>
                      </span>
                      <button type="button" onClick={() => restore(f)} className={BTN}><RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />Restore</button>
                    </li>
                  ))}
                </ul>
              </Group>
            )}
            <p className="text-[11.5px] text-[var(--color-text-tertiary)]">Call recordings stay in History with Play. Hosts don’t see this library.</p>
          </>
        )}
      </div>
    </Drawer>
  );
}
