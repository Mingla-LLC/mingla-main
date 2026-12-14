// #4847 B1: the small pieces the card's Library tab, the host library panel and the preview panel share: a file's
// thumb (a stored thumbnail, else a type tile; never the full file in a list), a file row, the rows of files on
// their way up (Retry, Remove), and the drop zone (a real Browse button; drag is a shortcut).
import { useId, useState } from "react";
import { usePicker } from "../../hooks/useFilePicker";
import { Link2, Paperclip, RotateCcw, Upload, X } from "lucide-react";
import { LIMITS_WORDS, MOVE_TARGETS, fileMeta, sharedWords, sizeLabel, typeTile } from "../../lib/hostLibraryModel";

export const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";

export function FileThumb({ file, url, size = 32, className = "" }) {
  const px = `${size}px`;
  return (
    <span aria-hidden="true" style={{ width: px, height: px }} data-thumb={url ? "stored" : "tile"}
      className={`grid shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--gray-200)] bg-[var(--a-well,var(--gray-100))] ${className}`}>
      {url ? <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" />
        : file?.kind === "link" ? <Link2 className="h-3.5 w-3.5 text-[var(--color-text-secondary)]" />
          : <span className="px-0.5 text-[9.5px] font-bold tracking-wide text-[var(--color-text-secondary)]">{typeTile(file)}</span>}
    </span>
  );
}

/** One file: thumb, name, meta; the whole row opens the file. */
export function FileRow({ file, thumb, onOpen, extra = null, dense = false }) {
  const shared = file.shared ? sharedWords(file) : "";
  return (
    <li data-library-file={file.id} data-file-kind={file.kind} className="min-w-0">
      <button type="button" onClick={() => onOpen(file)} title={file.name} aria-label={`Open ${file.name}`}
        className={`grid w-full min-w-0 grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 text-left hover:bg-[var(--a-well,var(--gray-50))] ${dense ? "min-h-10 py-1" : "min-h-11 py-1.5"} ${FOCUS}`}>
        <FileThumb file={file} url={thumb} />
        <span className="min-w-0">
          <span className="block truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]">{file.name}</span>
          <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">{fileMeta(file)}{shared ? ` · ${shared}` : ""}</span>
        </span>
        {extra}
      </button>
    </li>
  );
}

/** Files on their way up (a moving bar and %), or failed (the reason, Retry, Remove). */
export function PendingUploads({ pending, onRetry, onDrop }) {
  if (!pending?.length) return null;
  return (
    <ul aria-label={`Uploading · ${pending.length}`} data-library-pending="" className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-[10px] border border-[var(--gray-200)]">
      {pending.map((p) => (
        <li key={p.key} data-pending-file="" data-state={p.state} className="flex min-w-0 items-center gap-2.5 px-2.5 py-1.5">
          <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-[var(--gray-200)]"><Paperclip className="h-3.5 w-3.5" /></span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]">{p.file.name}</span>
            {p.state === "failed" ? (
              <span role="alert" className="text-[11px] text-[var(--color-error-700)]">Didn’t upload · {sizeLabel(p.file.size)} · {p.error}</span>
            ) : (
              <span className="flex items-center gap-2">
                <span role="progressbar" aria-label={`Uploading ${p.file.name}`} aria-valuenow={Math.round((p.progress || 0) * 100)} aria-valuemin={0} aria-valuemax={100}
                  className="relative block h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--a-well,var(--gray-100))]">
                  <span className="absolute inset-y-0 left-0 w-1/3 animate-[mingla-upload_1.1s_ease-in-out_infinite] rounded-full bg-[var(--a-ink,var(--color-text-primary))] motion-reduce:animate-none" />
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-[var(--color-text-tertiary)]">{Math.round((p.progress || 0) * 100)}% · {sizeLabel(p.file.size)}</span>
              </span>
            )}
          </span>
          {p.state === "failed" && <button type="button" aria-label={`Retry ${p.file.name}`} onClick={() => onRetry(p)} className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-semibold max-sm:h-11 ${FOCUS}`}><RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />Retry</button>}
          {p.state === "failed" && <button type="button" aria-label={`Remove ${p.file.name}`} onClick={() => onDrop(p)} className={`grid h-8 w-8 shrink-0 place-items-center rounded-md max-sm:h-11 max-sm:w-11 ${FOCUS}`}><X aria-hidden="true" className="h-4 w-4" /></button>}
        </li>
      ))}
    </ul>
  );
}

/** The drop zone: drop files or Browse, and where they go ("Add to"). */
export function DropZone({ onFiles, disabled = false, disabledWhy = "", target, onTarget, note = "" }) {
  const [over, setOver] = useState(false);
  const id = useId();
  const picker = usePicker((files) => onFiles(files, target || null));
  const label = MOVE_TARGETS.find((t) => t.value === target)?.label || "Brand assets › Photos (pictures) or Documents";
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div data-drop-zone="" data-over={over ? "true" : "false"} aria-disabled={disabled || undefined}
        onDragOver={(e) => { if (disabled) return; e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled) onFiles(e.dataTransfer?.files, target || null); }}
        className={`flex min-h-[72px] min-w-0 flex-col items-center justify-center gap-1 rounded-[10px] border-[1.5px] border-dashed px-3 py-2 text-center transition-colors ${disabled ? "border-[var(--gray-200)] opacity-60" : over ? "border-[var(--a-acc,var(--color-brand-500))] bg-[var(--a-chip,var(--color-brand-50))]" : "border-[var(--a-line,var(--gray-300))]"}`}>
        <span className="flex items-center gap-2 text-[13px] text-[var(--color-text-secondary)]">
          <Upload aria-hidden="true" className="h-4 w-4 text-[var(--color-text-primary)]" />
          {disabled ? <span>{disabledWhy}</span> : over ? <b className="text-[var(--color-text-primary)]">Drop to add to {label}</b> : (
            <span>Drop files here or <button type="button" onClick={picker.open} className={`font-semibold text-[var(--color-text-primary)] underline ${FOCUS}`}>Browse</button></span>
          )}
        </span>
        <span className="text-[11px] text-[var(--color-text-tertiary)]">{note || LIMITS_WORDS}</span>
        {picker.input}
      </div>
      {onTarget && (
        <label htmlFor={id} className="flex min-w-0 items-center gap-2 text-[12px] text-[var(--color-text-secondary)]">
          <span className="shrink-0">Add to</span>
          <select id={id} value={target || ""} onChange={(e) => onTarget(e.target.value)} disabled={disabled}
            className={`h-8 min-w-0 flex-1 rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] px-2 text-[12.5px] max-sm:h-11 ${FOCUS}`}>
            <option value="">Pictures to Photos, the rest to Documents</option>
            {MOVE_TARGETS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}
