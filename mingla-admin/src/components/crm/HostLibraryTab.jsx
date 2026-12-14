// #4847 B1 (Seth, 12 Dec): the Library tab, fourth in Brands · Offerings · Venues · Library on a host card. Every
// file we hold for the host, in groups (Brand assets: Logo, Photos, Menu and prices; Brand group; Setup answers;
// Documents; To sort), each with its stored thumbnail. A file opens in the preview panel; "Open library" opens the
// host library panel; "Upload" picks files (drag onto the tab works too). Files from the old bottom Files section
// are here (adopted by M30). #4847 B3: "Get upload link" (a link the host sends files into) beside them, and how many
// upload links are open (Open library lists them with Stop).
import { useState } from "react";
import { Upload } from "lucide-react";
import { groupFiles, sizeLabel } from "../../lib/hostLibraryModel";
import { FileRow, FOCUS, PendingUploads } from "../library/LibraryBits";
import { usePicker } from "../../hooks/useFilePicker";
import { useLibraryUploads } from "../../hooks/useHostLibrary";
import { UploadLinkMaker, UploadLinksList } from "../library/LinkTools";
import { openExternal } from "../../lib/openExternal";

const HEAD = "sticky top-0 z-[1] flex min-h-7 items-center justify-between gap-2 bg-[var(--gray-50)] px-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)] dark:bg-[var(--a-soft)]";

export function HostLibraryTab({ record, library, disabled = false, open }) {
  const uploads = useLibraryUploads(record.id, library.reload);
  const picker = usePicker((files) => uploads.add(files));
  const [over, setOver] = useState(false);
  const files = library.files;
  const groups = groupFiles(files).filter((g) => g.files.length);
  const answers = Array.isArray(library.data?.setup_answers) ? library.data.setup_answers : [];
  const bytes = files.reduce((n, f) => n + (f.copy_of ? 0 : Number(f.size_bytes) || 0), 0);
  const openFile = (f) => (f.kind === "link" && f.url ? openExternal(f.url) : open("file", f.id));
  return (
    <div data-host-library-tab="" className="flex min-w-0 flex-col"
      onDragOver={(e) => { if (!disabled) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled) uploads.add(e.dataTransfer?.files); }}>
      {library.loading ? (
        <div role="status" className="p-2"><span className="sr-only">Loading the library…</span><div className="h-8 animate-pulse rounded-md bg-[var(--gray-100)]" /></div>
      ) : library.error && !library.data ? (
        <p className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[12px] text-[var(--color-error-700)]" role="alert">
          Couldn’t load the library. {library.error}
          <button type="button" onClick={library.reload} className={`h-8 rounded-lg border border-[var(--gray-200)] px-2 font-semibold text-[var(--color-text-primary)] max-sm:h-11 ${FOCUS}`}>Try again</button>
        </p>
      ) : (
        <div className={`flex max-h-56 min-w-0 flex-col overflow-y-auto ${over ? "outline outline-[1.5px] outline-[var(--a-acc,var(--color-brand-500))]" : ""}`}>
          {groups.length === 0 && !answers.length && (
            <p className="px-3 py-2.5 text-[12px] text-[var(--color-text-tertiary)]">No files yet. Logos, photos and menus from the setup link, their Brand group chat and uploads here show in the library.</p>
          )}
          {groups.map((g) => (
            <div key={g.key} data-library-group={g.key} className="min-w-0">
              <div className={HEAD}><span>{g.label} · {g.files.length}</span></div>
              <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)]">
                {g.files.map((f) => <FileRow key={f.id} file={f} thumb={library.thumbs[f.id]} onOpen={openFile} dense />)}
              </ul>
            </div>
          ))}
          {answers.length > 0 && (
            <div data-library-group="setup" className="min-w-0">
              <div className={HEAD}><span>Setup answers</span></div>
              <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)]">
                {answers.map((a) => (
                  <li key={a.label} className="px-3 py-1.5 text-[12.5px] text-[var(--color-text-primary)]">
                    <b className="font-semibold">{a.label}:</b> <span className="break-words">{a.value}</span>
                    <span className="block text-[11px] text-[var(--color-text-tertiary)]">From the setup link</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <div className="px-2 pb-1"><PendingUploads pending={uploads.pending} onRetry={uploads.retry} onDrop={uploads.drop} /></div>
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-2 border-t border-[var(--gray-200)] px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--color-text-tertiary)]">{files.length} {files.length === 1 ? "file" : "files"}{bytes ? ` · ${sizeLabel(bytes)}` : ""}
          <UploadLinksList recordId={record.id} compact /></span>
        <button type="button" onClick={() => open("library", record.id)} data-open-library=""
          className={`h-7 whitespace-nowrap rounded-lg border border-[var(--a-line,var(--gray-300))] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] max-sm:h-11 ${FOCUS}`}>Open library</button>
        <button type="button" onClick={picker.open} disabled={disabled} aria-label="Upload files" data-library-upload=""
          data-help={disabled ? "You’re offline. Upload once you’re back." : "Pictures go to Brand assets › Photos, the rest to Documents. Move them after."}
          className={`inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--a-ink,var(--color-text-primary))] px-2.5 text-[12.5px] font-semibold text-[var(--a-panel,var(--color-background-primary))] disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>
          <Upload aria-hidden="true" className="h-3.5 w-3.5" />Upload
        </button>
        <UploadLinkMaker recordId={record.id} firstName={record.person_known === false ? "" : String(record.name || "").split(" ")[0]} disabled={disabled} compact inline />
        {picker.input}
      </div>
    </div>
  );
}
