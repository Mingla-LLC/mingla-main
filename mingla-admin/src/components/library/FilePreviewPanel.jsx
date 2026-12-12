// #4847 B1 (screen 6): one library file in a side panel (kind `file`, id = the file). A large preview (a picture
// fitted, a PDF in the browser's viewer, a video with controls, audio with controls, anything else a type tile and
// Download), then the details (came from, who, when, used on) and the actions: rename in place, Move to…, Download,
// Copy link (a 5-minute signed link, staff only: host-facing links come later from files.usemingla.com), Delete with
// a reason (restorable for 30 days) and Restore. A Brand group file can be kept as a Brand asset.
// #4847 B3: "Copy share link" makes a files.usemingla.com link for anyone outside (the 5-minute link is now "Staff
// link"); "Used on" lists where the file is in use (a brand's logo or cover, an offering's cover, a Brand asset) and
// each opens the brand, the offering or the file beside; a file sent by an upload link names the link's note.
import { useEffect, useId, useState } from "react";
import { Copy, Download, RotateCcw, Trash2 } from "lucide-react";
import { Drawer } from "../ui/Drawer";
import { useToast } from "../../context/ToastContext";
import { errorWords, loadErrorWords } from "../../lib/crmModel";
import { MOVE_TARGETS, SOURCE_WORDS, senderWords, SUB_LABELS, groupWords, reasonProblem, restoreWords, sharedWords, sizeLabel, targetOf, typeLabel, typeTile, durationLabel, usedOnItems } from "../../lib/hostLibraryModel";
import { libraryChanged } from "../../hooks/useHostLibrary";
import { archiveHostFile, getHostFile, hostFileUrl, moveHostFile, renameHostFile, restoreHostFile, saveChatFileToAssets } from "../../services/hostLibraryService";
import { ShareLinkMaker } from "./LinkTools";
import { FOCUS } from "./LibraryBits";

const BTN = `inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--a-line,var(--gray-300))] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;
const DT = "py-2 text-[12px] text-[var(--color-text-tertiary)]";
const DD = "min-w-0 py-2 text-[12.5px] text-[var(--color-text-primary)]";

function useFile(id) {
  const [state, setState] = useState({ key: null, data: null, error: null });
  const [tick, setTick] = useState(0);
  const key = `${id}:${tick}`;
  useEffect(() => {
    let live = true;
    getHostFile(id).then((data) => { if (live) setState({ key, data, error: null }); }, (error) => { if (live) setState({ key, data: null, error }); });
    return () => { live = false; };
  }, [id, key]);
  return { loading: state.key !== key && !state.data, data: state.data, error: state.error, reload: () => setTick((n) => n + 1) };
}

function useSignedUrl(file) {
  const [s, setS] = useState({ id: null, url: "", error: "" });
  const live = file && !file.archived_at && file.kind !== "link";
  const id = file?.id;
  useEffect(() => {
    if (!live) return undefined;
    let on = true;
    hostFileUrl(id).then((url) => { if (on) setS({ id, url, error: url ? "" : "This file can’t be opened right now." }); },
      (e) => { if (on) setS({ id, url: "", error: errorWords(e) }); });
    return () => { on = false; };
  }, [id, live]);
  return s.id === id ? s : { id, url: "", error: "" };
}

function Preview({ file, signed }) {
  if (file.archived_at) return <p className="p-4 text-center text-[13px] text-[var(--color-text-secondary)]">Deleted. Restore it to see it again.</p>;
  if (signed.error) return <p role="alert" className="p-4 text-center text-[13px] text-[var(--color-error-700)]">{signed.error}</p>;
  if (!signed.url) return <p role="status" aria-busy="true" className="p-4 text-center text-[13px] text-[var(--color-text-tertiary)]">Opening…</p>;
  if (file.kind === "image") return <img src={signed.url} alt={file.name} data-preview="image" className="max-h-[272px] max-w-full rounded object-contain" />;
  if (file.kind === "video") return <video src={signed.url} controls playsInline preload="metadata" data-preview="video" className="max-h-[272px] max-w-full rounded" />;
  if (file.kind === "audio") return <audio src={signed.url} controls data-preview="audio" className="w-full" />;
  if (file.mime === "application/pdf") return <iframe src={signed.url} title={file.name} data-preview="pdf" className="h-[272px] w-full rounded border-0 bg-white" />;
  return (
    <div data-preview="tile" className="flex flex-col items-center gap-2 p-4 text-center">
      <span className="grid h-16 w-16 place-items-center rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] text-[14px] font-bold">{typeTile(file)}</span>
      <span className="text-[12px] text-[var(--color-text-tertiary)]">No preview for this type. Download it to open.</span>
    </div>
  );
}

export function FilePreviewPanel({ fileId, onClose, onOpenSide }) {
  const { addToast } = useToast();
  const got = useFile(fileId);
  const file = got.data?.file || null;
  const cards = Array.isArray(got.data?.cards) ? got.data.cards : [];
  const signed = useSignedUrl(file);
  const [name, setName] = useState(null);
  const [nameError, setNameError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");
  const [busy, setBusy] = useState("");
  const nameId = useId();
  const reasonId = useId();
  const moveId = useId();
  const recordId = file?.record_id || cards[0]?.record_id || null;
  const changed = () => { got.reload(); if (recordId) libraryChanged(recordId); else libraryChanged(null); };

  const rename = async () => {
    const v = String(name ?? "").trim();
    setName(null);
    if (!v || v === file.name) return;
    try { await renameHostFile(file.id, v); setNameError(""); changed(); } catch (e) { setName(v); setNameError(errorWords(e)); }
  };
  const move = async (target) => {
    setBusy("move");
    try { await moveHostFile(file.id, target); addToast({ variant: "success", title: `Moved to ${MOVE_TARGETS.find((t) => t.value === target)?.label}` }); changed(); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t move it", description: errorWords(e) }); } finally { setBusy(""); }
  };
  const saveToAssets = async (sub) => {
    setBusy("save");
    try { await saveChatFileToAssets(file.copy_of || file.id, sub); addToast({ variant: "success", title: `Kept in ${groupWords("brand_assets", sub)}` }); changed(); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t keep it as a Brand asset", description: errorWords(e) }); } finally { setBusy(""); }
  };
  const download = async () => {
    // Open the tab first (browsers block a tab opened after a wait), then point it at the 5-minute link.
    const tab = window.open("", "_blank");
    try {
      const url = signed.url || (await hostFileUrl(file.id));
      if (tab) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
    } catch (e) { tab?.close(); addToast({ variant: "error", title: `Couldn’t open ${file.name}`, description: errorWords(e) }); }
  };
  const copyLink = async () => {
    try {
      const url = await hostFileUrl(file.id);
      await navigator.clipboard.writeText(url);
      addToast({ variant: "success", title: "Staff link copied: works for 5 minutes", description: "Staff only. To send a file to anyone, use Copy share link." });
    } catch (e) { addToast({ variant: "error", title: "Couldn’t copy the link", description: errorWords(e) }); }
  };
  const doDelete = async () => {
    const p = reasonProblem(reason);
    if (p) { setReasonError(p); return; }
    setBusy("delete");
    try { await archiveHostFile(file.id, reason.trim()); setDeleting(false); setReason(""); addToast({ variant: "success", title: `${file.name} deleted`, description: "You can restore it for 30 days." }); changed(); }
    catch (e) { setReasonError(errorWords(e)); } finally { setBusy(""); }
  };
  const restore = async () => {
    setBusy("restore");
    try { await restoreHostFile(file.id); addToast({ variant: "success", title: `${file.name} is back` }); changed(); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t restore it", description: errorWords(e) }); } finally { setBusy(""); }
  };

  return (
    <Drawer open onClose={onClose} title={file?.name || "File"}>
      <div data-file-preview={fileId} className="flex min-w-0 flex-col gap-3">
        {got.loading ? (
          <div role="status" className="h-[272px] animate-pulse rounded-lg bg-[var(--gray-100)]"><span className="sr-only">Opening the file…</span></div>
        ) : got.error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--color-error-700)]">
            <span>{loadErrorWords(got.error)}</span><button type="button" onClick={got.reload} className={BTN}>Try again</button>
          </div>
        ) : file && (
          <>
            {recordId && (
              <button type="button" onClick={() => onOpenSide?.("library", recordId)} className={`self-start text-[12.5px] font-semibold text-[var(--color-text-secondary)] hover:underline ${FOCUS}`}>
                ‹ {cards.find((c) => c.record_id === recordId)?.name || "Host"} · Library
              </button>
            )}
            <div className="grid min-h-[160px] place-items-center overflow-hidden rounded-lg bg-[var(--a-well,var(--gray-100))]"><Preview file={file} signed={signed} /></div>
            <div className="flex min-w-0 flex-col gap-0.5">
              {name !== null ? (
                <>
                  <label htmlFor={nameId} className="sr-only">File name</label>
                  <input id={nameId} autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} onBlur={rename}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); rename(); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setName(null); } }}
                    className={`h-9 rounded-lg border border-[var(--gray-300)] px-2.5 text-[13.5px] font-semibold max-sm:h-11 ${FOCUS}`} />
                </>
              ) : (
                <button type="button" onClick={() => !file.archived_at && setName(file.name)} disabled={!!file.archived_at} title="Rename"
                  className={`truncate text-left text-[14px] font-semibold text-[var(--color-text-primary)] hover:underline ${FOCUS}`}>{file.name}</button>
              )}
              {nameError && <span role="alert" className="text-[12px] text-[var(--color-error-700)]">{nameError}</span>}
              <span className="text-[12px] text-[var(--color-text-tertiary)]">
                {[typeLabel(file), file.duration_ms ? durationLabel(file.duration_ms) : "", file.size_bytes ? sizeLabel(file.size_bytes) : "", file.width && file.height ? `${file.width} × ${file.height}` : ""].filter(Boolean).join(" · ")}
              </span>
            </div>
            {file.archived_at ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-[var(--color-error-50)] px-3 py-2 text-[12.5px] text-[var(--color-error-700)]">
                <span className="min-w-0 flex-1">Deleted{file.archived_by_name ? ` by ${file.archived_by_name}` : ""}: {file.archive_reason}. {restoreWords(file)}.</span>
                <button type="button" onClick={restore} disabled={busy === "restore"} className={BTN}><RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />Restore</button>
              </div>
            ) : (
              <div className="flex min-w-0 flex-wrap gap-1.5">
                <button type="button" onClick={download} className={BTN}><Download aria-hidden="true" className="h-3.5 w-3.5" />Download</button>
                {file.group !== "brand_group" && (
                  <label htmlFor={moveId} className="relative inline-flex w-auto">
                    <span className="sr-only">Move to</span>
                    <select id={moveId} value="" disabled={busy === "move"} onChange={(e) => e.target.value && move(e.target.value)} className={`${BTN} w-auto max-w-[11rem] pr-6`}>
                      <option value="">Move to…</option>
                      {MOVE_TARGETS.filter((t) => t.value !== targetOf(file)).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                  </label>
                )}
                {file.group === "brand_group" && !file.copy_of && (
                  <label className="relative inline-flex">
                    <span className="sr-only">Save to Brand assets</span>
                    <select value="" disabled={busy === "save"} onChange={(e) => e.target.value && saveToAssets(e.target.value)} className={`${BTN} w-auto max-w-[13rem] pr-6`}>
                      <option value="">Save to Brand assets…</option>
                      {SUB_LABELS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                  </label>
                )}
                {recordId && file.kind !== "link" && <ShareLinkMaker recordId={recordId} fileIds={[file.id]} label={file.name} align="right" />}
                <button type="button" onClick={copyLink} className={BTN} data-help="A private link that works for 5 minutes, for staff only."><Copy aria-hidden="true" className="h-3.5 w-3.5" />Staff link</button>
                <button type="button" onClick={() => { setDeleting(true); setReasonError(""); }} className={`${BTN} text-[var(--color-error-700)]`}><Trash2 aria-hidden="true" className="h-3.5 w-3.5" />Delete…</button>
              </div>
            )}
            {deleting && !file.archived_at && (
              <div role="alertdialog" aria-labelledby={`${reasonId}-t`} className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-error-200,var(--gray-200))] bg-[var(--color-error-50)] p-3">
                <p id={`${reasonId}-t`} className="text-[13px] font-semibold text-[var(--color-text-primary)]">Delete {file.name}?</p>
                <p className="text-[12px] text-[var(--color-text-secondary)]">It stops showing at once. You can restore it for 30 days.</p>
                <label htmlFor={reasonId} className="text-[12px] font-semibold text-[var(--color-text-secondary)]">Why? (needed)</label>
                <input id={reasonId} autoFocus value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); setReasonError(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); doDelete(); } }}
                  aria-invalid={reasonError ? "true" : undefined} className={`h-9 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2.5 text-[13px] max-sm:h-11 ${FOCUS}`} />
                {reasonError && <span role="alert" className="text-[12px] text-[var(--color-error-700)]">{reasonError}</span>}
                <div className="flex gap-2">
                  <button type="button" onClick={doDelete} disabled={reason.trim().length < 3 || busy === "delete"} className={`h-8 rounded-lg bg-[var(--color-error-600)] px-3 text-[12.5px] font-semibold text-white disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>{busy === "delete" ? "Deleting…" : "Delete"}</button>
                  <button type="button" onClick={() => { setDeleting(false); setReason(""); }} className={BTN}>Keep</button>
                </div>
              </div>
            )}
            <dl className="grid min-w-0 grid-cols-[112px_minmax(0,1fr)] divide-y divide-[var(--gray-100)] border-y border-[var(--gray-100)]">
              <dt className={DT}>Group</dt><dd className={DD}>{groupWords(file.group, file.sub_label)}{file.copy_of ? " (kept from the Brand group)" : ""}</dd>
              <dt className={DT}>Came from</dt><dd className={DD}>{SOURCE_WORDS[file.source] || "Staff"}{file.link_note ? ` · ${file.link_note}` : ""}{file.chat?.sender ? ` · ${senderWords(file.chat.sender)}${file.brand_name ? ` in the ${file.brand_name} group` : ""}` : ""}</dd>
              <dt className={DT}>Uploaded</dt><dd className={DD}>{[file.added_by_name, file.uploaded_at ? new Date(file.uploaded_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""].filter(Boolean).join(" · ")}</dd>
              <dt className={DT}>Used on</dt><dd className={DD} data-used-on="">{usedOnItems(file.used_on).length ? (
                <ul className="flex min-w-0 flex-col gap-0.5">
                  {usedOnItems(file.used_on).map((u) => (
                    <li key={u.key} className="min-w-0">
                      {u.open ? <button type="button" onClick={() => onOpenSide?.(u.open.kind, u.open.id)} data-used-on-open={u.open.kind}
                        className={`text-left font-semibold text-[var(--color-text-primary)] underline decoration-[var(--gray-300)] underline-offset-2 hover:decoration-current ${FOCUS}`}>{u.words}</button>
                        : <span>{u.words}</span>}
                    </li>
                  ))}
                </ul>) : "Not used yet"}</dd>
              {file.shared && <><dt className={DT}>Shared</dt><dd className={DD}>{sharedWords(file) || "On this brand’s host cards"}</dd></>}
            </dl>
          </>
        )}
      </div>
    </Drawer>
  );
}
