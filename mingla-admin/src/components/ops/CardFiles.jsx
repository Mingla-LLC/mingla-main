// Issue #4255 (W3) — a card's Files and links: pictures (thumbnails), documents
// (type and size) and links (friendly name and site). Drop files on the zone
// or click it; paste a picture into the description; add a link. 25 MB per
// file (refused before upload), 50 per card. Pictures open in a viewer and
// documents in a new tab, both through 5-minute signed links from the private
// ops-work-files bucket. The card's Files section also lists files posted in
// its thread. No image transformations (spend cap, #1643): a thumbnail is the
// picture itself, scaled by the browser.
import { useEffect, useRef, useState } from "react";
import { FileText, Image as ImageIcon, Link2, Paperclip, RotateCcw, Upload, X } from "lucide-react";
import { Modal, ModalBody } from "../ui/Modal";
import { useToast } from "../../context/ToastContext";
import * as ops from "../../services/opsService";
import { opsErrorWords, requestKey } from "../../lib/opsModel";
import { FILES_PER_CARD, docTypeLabel, linkFriendlyName, linkHost, linkProblem, sizeLabel } from "../../lib/workBoardModel";
import { useOpenFile, useThumbnails } from "../../hooks/useCardFiles";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";

/** One file as a tile. */
export function FileTile({ file, thumb, onOpen, onRemove, compact = false }) {
  const meta = file.kind === "image" ? `Picture · ${sizeLabel(file.size_bytes)}` : file.kind === "document" ? `${docTypeLabel(file.mime)} · ${sizeLabel(file.size_bytes)}` : linkHost(file.url);
  return (
    <li data-file={file.id} data-file-kind={file.kind} className={`group relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] ${compact ? "w-40" : ""}`}>
      <button type="button" onClick={() => onOpen(file)} aria-label={`Open ${file.name}`} className={`flex min-w-0 flex-col text-left ${FOCUS}`}>
        <span className="grid h-20 place-items-center overflow-hidden bg-[var(--gray-100)]">
          {file.kind === "image" && thumb
            ? <img src={thumb} alt="" className="h-full w-full object-cover" loading="lazy" />
            : <span className="rounded-md bg-[var(--color-background-primary)] px-2 py-1 text-[11px] font-semibold tracking-wide text-[var(--color-text-secondary)]">{file.kind === "link" ? "LINK" : file.kind === "image" ? "PICTURE" : docTypeLabel(file.mime).toUpperCase()}</span>}
        </span>
        <span className="flex min-w-0 flex-col px-2 py-1.5">
          <span className="truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]">{file.kind === "link" ? (file.name && file.name !== linkHost(file.url) ? file.name : linkFriendlyName(file.url)) : file.name}</span>
          <span className="truncate text-[11.5px] text-[var(--color-text-tertiary)]">{meta}</span>
        </span>
      </button>
      {onRemove && !file.from_files_url && (
        <button type="button" aria-label={`Remove ${file.name}`} onClick={() => onRemove(file)} className={`absolute right-1 top-1 inline-grid h-7 w-7 place-items-center rounded-full bg-[var(--color-background-primary)] text-[var(--color-text-secondary)] opacity-80 shadow hover:opacity-100 ${FOCUS}`}><X aria-hidden="true" className="h-3.5 w-3.5" /></button>
      )}
    </li>
  );
}

/** #4847 P9 (Seth 11 Dec): one file or link as a clean row: type icon (or the picture), name, type and size, remove. */
export function FileChip({ file, thumb, onOpen, onRemove }) {
  const meta = file.kind === "image" ? `Picture · ${sizeLabel(file.size_bytes)}` : file.kind === "document" ? `${docTypeLabel(file.mime)} · ${sizeLabel(file.size_bytes)}` : linkHost(file.url);
  const name = file.kind === "link" ? (file.name && file.name !== linkHost(file.url) ? file.name : linkFriendlyName(file.url)) : file.name;
  const Icon = file.kind === "link" ? Link2 : file.kind === "image" ? ImageIcon : FileText;
  return (
    <li data-file={file.id} data-file-kind={file.kind} className="flex min-w-0 items-center gap-2 px-2 py-1.5">
      <button type="button" onClick={() => onOpen(file)} aria-label={`Open ${name}`} title={name} className={`flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md text-left hover:bg-[var(--a-well)] ${FOCUS}`}>
        <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-md border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] text-[var(--a-ink)]">
          {file.kind === "image" && thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Icon className="h-4 w-4" />}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[13px] font-semibold text-[var(--a-ink)]">{name}</span>
          <span className="truncate text-[11.5px] text-[var(--a-text2)]">{meta}</span>
        </span>
      </button>
      {onRemove && !file.from_files_url && (
        <button type="button" aria-label={`Remove ${name}`} title="Remove" onClick={() => onRemove(file)} className={`grid h-9 w-9 shrink-0 place-items-center rounded-md text-[var(--a-text2)] hover:bg-[var(--a-well)] hover:text-[var(--a-ink)] ${FOCUS}`}><X aria-hidden="true" className="h-4 w-4" /></button>
      )}
    </li>
  );
}

/** #4847 P9: a file on its way up (a moving bar), or one that failed (Retry, Remove). */
function PendingRows({ pending, onRetry, onDrop }) {
  if (!pending.length) return null;
  return (
    <ul aria-label="Uploading" className="flex min-w-0 flex-col divide-y divide-[var(--a-line)] rounded-[10px] border-[1.5px] border-[var(--a-rule)]">
      {pending.map((p) => (
        <li key={p.key} data-pending-file="" data-state={p.state} className="flex min-w-0 items-center gap-2.5 px-2 py-1.5">
          <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-md border-[1.5px] border-[var(--a-rule)]"><Paperclip className="h-4 w-4" /></span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-[13px] font-semibold text-[var(--a-ink)]">{p.file.name}</span>
            {p.state === "failed"
              ? <span role="alert" className="text-[11.5px] text-[var(--color-error-700)]">Didn’t upload · {sizeLabel(p.file.size)}</span>
              : (
                <span role="progressbar" aria-label={`Uploading ${p.file.name}`} aria-busy="true" className="relative block h-1.5 w-full overflow-hidden rounded-full bg-[var(--a-well)]">
                  <span className="absolute inset-y-0 left-0 w-1/3 animate-[mingla-upload_1.1s_ease-in-out_infinite] rounded-full bg-[var(--a-ink)]" />
                </span>
              )}
          </span>
          {p.state === "failed" && <button type="button" aria-label={`Retry ${p.file.name}`} onClick={() => onRetry(p)} className={`inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-2 text-[12.5px] font-semibold ${FOCUS}`}><RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />Retry</button>}
          {p.state === "failed" && <button type="button" aria-label={`Remove ${p.file.name}`} onClick={() => onDrop(p)} className={`grid h-9 w-9 shrink-0 place-items-center rounded-md ${FOCUS}`}><X aria-hidden="true" className="h-4 w-4" /></button>}
        </li>
      ))}
    </ul>
  );
}

/** A picture, full size, in a viewer. */
export function ImageViewer({ file, onClose, resolveUrl = ops.openableFileUrl }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    // #4255 W4: a team chat picture signs through team_attachment_sign.
    resolveUrl(file.id).then((u) => { if (live) setUrl(u); }).catch((e) => { if (live) setError(opsErrorWords(e)); });
    return () => { live = false; };
  }, [file.id, resolveUrl]);
  return (
    <Modal open onClose={onClose} title={file.name} size="lg">
      <ModalBody>
        {error ? <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>
          : url ? <img src={url} alt={file.name} className="mx-auto max-h-[70vh] max-w-full rounded-lg object-contain" />
          : <p aria-busy="true" className="text-[13px] text-[var(--color-text-tertiary)]">Opening…</p>}
      </ModalBody>
    </Modal>
  );
}

// #4571 W3: `record` shows the same section on a host or creator card (ops_record_file_add).
export function CardFiles({ card, files = [], disabled, onChanged, uploads, record = false }) {
  const { addToast } = useToast();
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  const [linking, setLinking] = useState(false);
  const [url, setUrl] = useState("");
  const [linkError, setLinkError] = useState("");
  const [removing, setRemoving] = useState(null);
  const thumbs = useThumbnails(files);
  const opener = useOpenFile();
  const full = files.length >= FILES_PER_CARD;
  const addLink = async (e) => {
    e.preventDefault();
    const v = url.trim();
    const p = linkProblem(v);
    if (p) { setLinkError(p); return; }
    try {
      await ops.addCardLink(card.id, v, linkFriendlyName(v), requestKey("web_link"), { record });
      setUrl(""); setLinking(false); setLinkError("");
      addToast({ variant: "success", title: "Link added" });
      onChanged?.();
    } catch (error) { setLinkError(opsErrorWords(error)); }
  };
  const remove = async (file) => {
    try { await ops.archiveFile(file.id); addToast({ variant: "success", title: `${file.name} removed` }); onChanged?.(); }
    catch (error) { addToast({ variant: "error", title: `Couldn’t remove ${file.name}`, description: opsErrorWords(error) }); }
    finally { setRemoving(null); }
  };
  return (
    <section aria-labelledby={`files-${card.id}`} data-card-files="" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 id={`files-${card.id}`} className="text-[13px] font-semibold text-[var(--a-ink)]">Files and links{files.length ? ` · ${files.length}` : ""}</h3>
        <span className="text-[11.5px] text-[var(--a-text2)]">25 MB each</span>
      </div>
      {/* #4847 P9 (Seth 11 Dec): one full-width line to drop on (Browse opens the picker), Add link at its end. */}
      {!disabled && !full && (
        <div
          data-drop-zone="" data-over={over ? "true" : "false"}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); uploads.add(e.dataTransfer?.files); }}
          className={`flex min-h-12 min-w-0 items-center gap-2.5 rounded-[10px] border-[1.5px] border-dashed px-3 py-1.5 transition-colors ${over ? "border-[var(--a-ink)] bg-[var(--a-well)]" : "border-[var(--a-rule)] bg-[var(--a-panel)]"}`}>
          <Upload aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--a-ink)]" />
          <span className="min-w-0 flex-1 whitespace-nowrap text-[13px] text-[var(--a-text2)]">
            {over ? <b className="text-[var(--a-ink)]">Drop to upload</b> : <>Drop files here or{" "}<button type="button" onClick={() => inputRef.current?.click()} className={`font-semibold text-[var(--a-ink)] underline ${FOCUS}`}>Browse</button></>}
          </span>
          <button type="button" onClick={() => setLinking(true)} className={`inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-2.5 text-[12.5px] font-semibold text-[var(--a-ink)] hover:bg-[var(--a-well)] ${FOCUS}`}><Link2 aria-hidden="true" className="h-3.5 w-3.5" />Add link</button>
          <input ref={inputRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true"
            accept="image/jpeg,image/png,image/webp,image/gif,image/heic,.heic,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.key,.numbers,.pages"
            onChange={(e) => { uploads.add(e.target.files); e.target.value = ""; }} />
        </div>
      )}
      {full && <p className="text-[12px] text-[var(--color-text-tertiary)]">A card holds 50 files. Remove one, or share a folder link.</p>}
      <PendingRows pending={uploads.pending} onRetry={uploads.retry} onDrop={uploads.drop} />
      {files.length > 0 && (
        <ul aria-label="Files and links" className="flex min-w-0 flex-col divide-y divide-[var(--a-line)] rounded-[10px] border-[1.5px] border-[var(--a-rule)]">
          {files.map((f) => <FileChip key={f.id} file={f} thumb={thumbs[f.id]} onOpen={opener.open} onRemove={disabled ? null : (x) => setRemoving(x)} />)}
        </ul>
      )}
      {linking && (
        <form onSubmit={addLink} className="flex min-w-0 flex-wrap items-start gap-2">
          <label className="flex min-w-[14rem] flex-1 flex-col gap-1">
            <span className="sr-only">Link address</span>
            <input autoFocus type="url" inputMode="url" maxLength={2000} value={url} placeholder="https://" onChange={(e) => { setUrl(e.target.value); setLinkError(""); }}
              aria-invalid={linkError ? "true" : undefined}
              className={`min-h-10 rounded-lg border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] px-3 text-[13px] ${FOCUS}`} />
            {linkError && <span role="alert" className="text-[12px] text-[var(--color-error-700)]">{linkError}</span>}
          </label>
          <button type="submit" className={`min-h-10 rounded-lg bg-[var(--a-ink)] px-3 text-[13px] font-semibold text-[var(--a-panel)] ${FOCUS}`}>Add link</button>
          <button type="button" onClick={() => { setLinking(false); setUrl(""); setLinkError(""); }} className={`min-h-10 rounded-lg px-3 text-[13px] text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] ${FOCUS}`}>Cancel</button>
        </form>
      )}
      {removing && (
        <div role="alertdialog" aria-label={`Remove ${removing.name}?`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-[var(--color-error-50)] px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1 text-[var(--color-text-primary)]">Remove {removing.name}? It stops being served at once.</span>
          <button type="button" onClick={() => remove(removing)} className={`min-h-9 rounded-md px-2 font-semibold text-[var(--color-error-700)] underline ${FOCUS}`}>Remove</button>
          <button type="button" onClick={() => setRemoving(null)} className={`min-h-9 rounded-md px-2 text-[var(--color-text-secondary)] underline ${FOCUS}`}>Keep</button>
        </div>
      )}
      {opener.viewing && <ImageViewer file={opener.viewing} onClose={opener.close} />}
    </section>
  );
}
