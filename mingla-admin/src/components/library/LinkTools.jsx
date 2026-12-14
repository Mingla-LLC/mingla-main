// #4847 B3 (design screens 18 and 21; Seth, 12 Dec): the links staff make from the host library.
//   Upload links  host.usemingla.com/u/<code>: the host sends files, no sign-in. "Get upload link" asks for an optional
//                 note and where the files go (picked every time: there is no default); Copy, Open, WhatsApp (your own
//                 message, a person presses send). At most 5 open per card; each shows who made it, when, how many
//                 files came, and Stop.
//   Share links   files.usemingla.com/f/<code>: one file, or a group of the library, for anyone outside; the page
//                 streams the files through our own web, so the storage address is never shown. 1 to 90 days, Stop.
import { useEffect, useId, useState } from "react";
import { Check, Copy, ExternalLink, Link2, MessageCircle, Share2, Upload } from "lucide-react";
import { Popover } from "../ops/Popover";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import {
  MAX_OPEN_UPLOAD_LINKS, SHARE_DAYS, UPLOAD_TARGETS, linkWhoWords, localWebUrl, shareLinkLine, uploadLinkLine, uploadLinkMessage,
} from "../../lib/hostLibraryModel";
import {
  createShareLink, createUploadLink, listShareLinks, listUploadLinks, stopShareLink, stopUploadLink,
} from "../../services/hostLibraryService";
import { FOCUS } from "./LibraryBits";
import { linksChanged, useLinksTick } from "../../hooks/useLibraryLinks";

const LOCAL = { host: import.meta.env.VITE_HOST_WEB_URL || "", files: import.meta.env.VITE_FILES_WEB_URL || "" };
const BTN = `inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--a-line,var(--gray-300))] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;
const INK = `inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-[var(--a-ink,var(--color-text-primary))] px-3 text-[12.5px] font-semibold text-[var(--a-panel,var(--color-background-primary))] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;
const ICON = `grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[var(--a-line,var(--gray-300))] text-[var(--color-text-secondary)] hover:bg-[var(--gray-50)] max-sm:h-11 max-sm:w-11 ${FOCUS}`;
const FIELD = `h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2.5 text-[13px] text-[var(--color-text-primary)] max-sm:h-11 ${FOCUS}`;
const LABEL = "text-[12px] font-semibold text-[var(--color-text-secondary)]";


function CopyButton({ url, label = "Copy link", onCopied }) {
  const { addToast } = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      onCopied?.();
    } catch { addToast({ variant: "error", title: "Couldn’t copy the link", description: url }); }
  };
  return (
    <button type="button" onClick={copy} className={INK} data-copy-link={url}>
      {copied ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : <Copy aria-hidden="true" className="h-3.5 w-3.5" />}
      {copied ? "Copied" : label}
    </button>
  );
}

function LinkLine({ url }) {
  return <p data-made-link="" className="break-all rounded-md bg-[var(--a-well,var(--gray-100))] px-2 py-1.5 font-mono text-[12px] text-[var(--color-text-primary)]">{url.replace(/^https:\/\//, "")}</p>;
}

/** "Get upload link": an optional note and a group (needed), then the link with Copy, Open and WhatsApp. */
export function UploadLinkMaker({ recordId, firstName = "", disabled = false, compact = false, inline = false }) {
  const noteId = useId();
  const targetId = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState(null);
  const reset = () => { setNote(""); setTarget(""); setError(""); setMade(null); };
  const make = async (e) => {
    e.preventDefault();
    if (!target) { setError("Pick where the files go."); return; }
    setBusy(true); setError("");
    try {
      const r = await createUploadLink(recordId, note.trim(), target);
      setMade(r);
      linksChanged(recordId);
    } catch (err) { setError(errorWords(err)); } finally { setBusy(false); }
  };
  const url = made?.url || "";
  const wa = url ? `https://wa.me/?text=${encodeURIComponent(uploadLinkMessage(url, made?.link?.note || "", firstName))}` : "";
  const body = (
        <div data-upload-link-popover="" className="flex flex-col gap-2.5 p-3">
          <p className="text-[13px] font-semibold text-[var(--color-text-primary)]">Upload link{firstName ? ` for ${firstName}` : ""}</p>
          {!made ? (
            <form onSubmit={make} className="flex flex-col gap-2.5">
              <p className="text-[12px] text-[var(--color-text-tertiary)]">They open it on their phone and send files. No sign-in.</p>
              <label htmlFor={noteId} className={LABEL}>Note (optional, they see it)</label>
              <input id={noteId} value={note} maxLength={140} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Photos for your Valentine’s night" className={FIELD} />
              <label htmlFor={targetId} className={LABEL}>Files go to</label>
              <select id={targetId} value={target} required aria-invalid={error && !target ? "true" : undefined}
                onChange={(e) => { setTarget(e.target.value); setError(""); }} className={FIELD}>
                <option value="" disabled>Pick where the files go…</option>
                {UPLOAD_TARGETS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <p className="text-[11.5px] text-[var(--color-text-tertiary)]">Works 30 days, longer while they keep sending. Stop it any time. Up to {MAX_OPEN_UPLOAD_LINKS} open per host.</p>
              {error && <p role="alert" className="text-[12px] text-[var(--color-error-700)]">{error}</p>}
              <button type="submit" disabled={busy} className={INK}>{busy ? "Making…" : "Make link"}</button>
            </form>
          ) : (
            <div className="flex flex-col gap-2">
              {made.existing && <p className="text-[12px] text-[var(--color-text-secondary)]">This note already has an open link to the same place. Here it is.</p>}
              <LinkLine url={url} />
              <p className="text-[11.5px] text-[var(--color-text-tertiary)]">{made.link?.target_words ? `Files go to ${made.link.target_words}. ` : ""}Works 30 days, longer while they keep sending.</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <CopyButton url={url} />
                <a href={wa} target="_blank" rel="noopener noreferrer" className={BTN} data-help="Opens WhatsApp with the note and the link written in. You press send."><MessageCircle aria-hidden="true" className="h-3.5 w-3.5" />WhatsApp</a>
                <a href={localWebUrl(url, LOCAL)} target="_blank" rel="noopener noreferrer" className={ICON} aria-label="Open the upload page" title="Open the upload page"><ExternalLink aria-hidden="true" className="h-4 w-4" /></a>
              </div>
            </div>
          )}
        </div>
  );
  const button = <><Upload aria-hidden="true" className="h-3.5 w-3.5" />Get upload link</>;
  if (inline) {
    // Inside a clipped box (the card's Library tab) the form opens in the flow, on its own line, not as a popover.
    return (
      <>
        <button type="button" disabled={disabled} aria-expanded={open ? "true" : "false"} data-popover-button="upload-link"
          onClick={() => { if (open) reset(); setOpen(!open); }} className={compact ? `${BTN} h-7` : BTN}
          data-help={disabled ? "You’re offline." : "A link the host opens on their phone to send files. No sign-in."}>{button}</button>
        {open && (
          <div role="dialog" aria-label="Get upload link" className="basis-full rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)]"
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); reset(); } }}>
            {body}
          </div>
        )}
      </>
    );
  }
  return (
    <Popover label="Get upload link" width="w-80" align="right" disabled={disabled} dataAttr="upload-link"
      open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}
      buttonClassName={compact ? `${BTN} h-7` : BTN}
      help={disabled ? "You’re offline." : "A link the host opens on their phone to send files. No sign-in."}
      button={button}>
      {() => body}
    </Popover>
  );
}

function StopConfirm({ words, onStop, onKeep, busy }) {
  return (
    <div role="alertdialog" aria-label="Stop this link" className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-[var(--color-error-50)] px-2.5 py-2 text-[12px] text-[var(--color-text-primary)]">
      <span className="min-w-0 flex-1">{words}</span>
      <button type="button" disabled={busy} onClick={onStop} className={`h-8 rounded-lg bg-[var(--color-error-600)] px-3 text-[12.5px] font-semibold text-white disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>{busy ? "Stopping…" : "Stop"}</button>
      <button type="button" onClick={onKeep} className={BTN}>Keep</button>
    </div>
  );
}

/** The card's upload links: open ones with Copy and Stop; stopped and ended ones folded below. */
export function UploadLinksList({ recordId, compact = false }) {
  const { addToast } = useToast();
  const [tick, reload] = useLinksTick(recordId);
  const [state, setState] = useState({ key: null, data: null, error: "" });
  const [stopping, setStopping] = useState(null);
  const [busy, setBusy] = useState(false);
  const key = `${recordId}:${tick}`;
  useEffect(() => {
    let live = true;
    listUploadLinks(recordId).then((data) => { if (live) setState({ key, data, error: "" }); }, (e) => { if (live) setState({ key, data: null, error: errorWords(e) }); });
    return () => { live = false; };
  }, [recordId, key]);
  const stop = async (l) => {
    setBusy(true);
    try { await stopUploadLink(l.id); setStopping(null); addToast({ variant: "success", title: "Upload link stopped", description: "Files already sent stay in the library." }); linksChanged(recordId); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t stop the link", description: errorWords(e) }); } finally { setBusy(false); }
  };
  if (compact) {
    const n = (state.data?.open || []).length;
    return n ? <span data-upload-links-count={n}>{` · ${n} upload ${n === 1 ? "link" : "links"} open`}</span> : null;
  }
  if (state.error) return <p role="alert" className="text-[12px] text-[var(--color-error-700)]">Couldn’t load the upload links. {state.error} <button type="button" className="underline" onClick={reload}>Try again</button></p>;
  if (!state.data) return <div role="status" className="h-8 animate-pulse rounded-md bg-[var(--gray-100)]"><span className="sr-only">Loading upload links…</span></div>;
  const openLinks = state.data.open || [];
  const closed = state.data.closed || [];
  return (
    <div data-upload-links="" className="flex min-w-0 flex-col gap-1.5">
      {openLinks.length === 0 ? <p className="text-[12px] text-[var(--color-text-tertiary)]">No open upload links.</p> : (
        <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
          {openLinks.map((l) => (
            <li key={l.id} data-upload-link={l.id} className="flex min-w-0 flex-col px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]">{l.note || "No note"}</span>
                  <span className="block truncate text-[11.5px] text-[var(--color-text-tertiary)]">{uploadLinkLine(l)}</span>
                  <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">{linkWhoWords(l)}</span>
                </span>
                <CopyButton url={l.url} label="Copy" />
                <a href={localWebUrl(l.url, LOCAL)} target="_blank" rel="noopener noreferrer" className={ICON} aria-label="Open the upload page" title="Open the upload page"><ExternalLink aria-hidden="true" className="h-4 w-4" /></a>
                <button type="button" onClick={() => setStopping(l.id)} className={`${BTN} text-[var(--color-error-700)]`}>Stop</button>
              </div>
              {stopping === l.id && <StopConfirm busy={busy} words="Stop this link? The host can’t send more. Files already sent stay." onStop={() => stop(l)} onKeep={() => setStopping(null)} />}
            </li>
          ))}
        </ul>
      )}
      {closed.length > 0 && (
        <details className="text-[12px]">
          <summary className={`cursor-pointer text-[var(--color-text-secondary)] ${FOCUS}`}>Stopped or ended · {closed.length}</summary>
          <ul className="mt-1 flex min-w-0 flex-col divide-y divide-[var(--gray-100)]">
            {closed.map((l) => (
              <li key={l.id} data-upload-link-closed={l.id} className="px-1 py-1.5">
                <span className="block truncate font-semibold text-[var(--color-text-secondary)]">{l.note || "No note"} · {l.state === "stopped" ? "Stopped" : "Ended"}</span>
                <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">{uploadLinkLine(l)} · {linkWhoWords(l)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * "Copy share link" (one file) or "Share a group" (the library panel): a title, how long it works, then the link.
 * choices: [{ value, label, ids }] to pick a group from; or fileIds + label for one file.
 */
export function ShareLinkMaker({ recordId, fileIds = null, label = "", choices = null, buttonLabel = "Copy share link", align = "left" }) {
  const titleId = useId();
  const daysId = useId();
  const groupId = useId();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(label);
  const [days, setDays] = useState(7);
  const [group, setGroup] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState(null);
  const reset = () => { setTitle(label); setDays(7); setGroup(""); setError(""); setMade(null); };
  const picked = choices ? choices.find((c) => c.value === group) : null;
  const make = async (e) => {
    e.preventDefault();
    const ids = choices ? picked?.ids : fileIds;
    if (!ids?.length) { setError("Pick what to share."); return; }
    if (!title.trim()) { setError("Give the link a title. The person who opens it sees it."); return; }
    setBusy(true); setError("");
    try {
      const r = await createShareLink(recordId, ids, title.trim(), Number(days), choices ? group : null);
      setMade(r);
      linksChanged(recordId);
    } catch (err) { setError(errorWords(err)); } finally { setBusy(false); }
  };
  return (
    <Popover label={buttonLabel} width="w-80" align={align} dataAttr="share-link" open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}
      buttonClassName={BTN} help="A link on files.usemingla.com anyone can open to see and download the files."
      button={<><Share2 aria-hidden="true" className="h-3.5 w-3.5" />{buttonLabel}</>}>
      {() => (
        <div data-share-link-popover="" className="flex flex-col gap-2.5 p-3">
          <p className="text-[13px] font-semibold text-[var(--color-text-primary)]">Share link</p>
          {!made ? (
            <form onSubmit={make} className="flex flex-col gap-2.5">
              <p className="text-[12px] text-[var(--color-text-tertiary)]">Anyone with the link can see and download {choices ? "these files" : "this file"}. Nothing else.</p>
              {choices && (
                <>
                  <label htmlFor={groupId} className={LABEL}>What to share</label>
                  <select id={groupId} value={group} onChange={(e) => { const c = choices.find((x) => x.value === e.target.value); setGroup(e.target.value); if (c && (!title || choices.some((x) => x.title === title))) setTitle(c.title); setError(""); }} className={FIELD}>
                    <option value="" disabled>Pick a group…</option>
                    {choices.map((c) => <option key={c.value} value={c.value}>{c.label} · {c.ids.length}</option>)}
                  </select>
                </>
              )}
              <label htmlFor={titleId} className={LABEL}>Title (they see it)</label>
              <input id={titleId} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
              <label htmlFor={daysId} className={LABEL}>Works for</label>
              <select id={daysId} value={days} onChange={(e) => setDays(Number(e.target.value))} className={FIELD}>
                {SHARE_DAYS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
              </select>
              {error && <p role="alert" className="text-[12px] text-[var(--color-error-700)]">{error}</p>}
              <button type="submit" disabled={busy} className={INK}>{busy ? "Making…" : "Make link"}</button>
            </form>
          ) : (
            <div className="flex flex-col gap-2">
              <LinkLine url={made.url} />
              <p className="text-[11.5px] text-[var(--color-text-tertiary)]">{made.share?.files} {made.share?.files === 1 ? "file" : "files"} · works for {days} {days === 1 ? "day" : "days"}. Stop it any time from the library.</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <CopyButton url={made.url} />
                <a href={localWebUrl(made.url, LOCAL)} target="_blank" rel="noopener noreferrer" className={ICON} aria-label="Open the share page" title="Open the share page"><ExternalLink aria-hidden="true" className="h-4 w-4" /></a>
              </div>
            </div>
          )}
        </div>
      )}
    </Popover>
  );
}

/** The card's share links: open ones with Copy and Stop, ended ones folded. */
export function ShareLinksList({ recordId }) {
  const { addToast } = useToast();
  const [tick, reload] = useLinksTick(recordId);
  const [state, setState] = useState({ key: null, data: null, error: "" });
  const [stopping, setStopping] = useState(null);
  const [busy, setBusy] = useState(false);
  const key = `${recordId}:${tick}`;
  useEffect(() => {
    let live = true;
    listShareLinks(recordId).then((data) => { if (live) setState({ key, data, error: "" }); }, (e) => { if (live) setState({ key, data: null, error: errorWords(e) }); });
    return () => { live = false; };
  }, [recordId, key]);
  const stop = async (s) => {
    setBusy(true);
    try { await stopShareLink(s.id); setStopping(null); addToast({ variant: "success", title: "Share link stopped", description: "It shows “This link is closed” now." }); linksChanged(recordId); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t stop the link", description: errorWords(e) }); } finally { setBusy(false); }
  };
  if (state.error) return <p role="alert" className="text-[12px] text-[var(--color-error-700)]">Couldn’t load the share links. {state.error} <button type="button" className="underline" onClick={reload}>Try again</button></p>;
  if (!state.data) return null;
  const openLinks = state.data.open || [];
  const closed = state.data.closed || [];
  if (!openLinks.length && !closed.length) return <p className="text-[12px] text-[var(--color-text-tertiary)]">No share links yet.</p>;
  return (
    <div data-share-links="" className="flex min-w-0 flex-col gap-1.5">
      {openLinks.length > 0 && (
        <ul className="flex min-w-0 flex-col divide-y divide-[var(--gray-100)] rounded-lg border border-[var(--gray-200)]">
          {openLinks.map((s) => (
            <li key={s.id} data-share-link={s.id} className="flex min-w-0 flex-col px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Link2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-tertiary)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]">{s.label}</span>
                  <span className="block truncate text-[11.5px] text-[var(--color-text-tertiary)]">{shareLinkLine(s)}</span>
                  <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">{linkWhoWords(s)}</span>
                </span>
                <CopyButton url={s.url} label="Copy" />
                <a href={localWebUrl(s.url, LOCAL)} target="_blank" rel="noopener noreferrer" className={ICON} aria-label="Open the share page" title="Open the share page"><ExternalLink aria-hidden="true" className="h-4 w-4" /></a>
                <button type="button" onClick={() => setStopping(s.id)} className={`${BTN} text-[var(--color-error-700)]`}>Stop</button>
              </div>
              {stopping === s.id && <StopConfirm busy={busy} words="Stop this link? Anyone who opens it sees “This link is closed”." onStop={() => stop(s)} onKeep={() => setStopping(null)} />}
            </li>
          ))}
        </ul>
      )}
      {closed.length > 0 && (
        <details className="text-[12px]">
          <summary className={`cursor-pointer text-[var(--color-text-secondary)] ${FOCUS}`}>Stopped or ended · {closed.length}</summary>
          <ul className="mt-1 flex min-w-0 flex-col">
            {closed.map((s) => <li key={s.id} className="truncate px-1 py-1 text-[11.5px] text-[var(--color-text-tertiary)]">{s.label} · {s.state === "stopped" ? "Stopped" : "Ended"} · {shareLinkLine(s)}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
