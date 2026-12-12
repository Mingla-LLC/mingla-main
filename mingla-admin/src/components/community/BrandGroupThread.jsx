// Issue #4270 (Wave 7) — the Brand group thread, staff side. Day dividers,
// reply quotes, files, reactions, "Seen by" under my newest message, folded
// plan activity whose lines open the plan item beside the chat, a typing line,
// and sends that failed with Try again. Message actions (React, Reply, Add to
// plan, More) are real buttons that show on hover and on keyboard focus.
// It opens at the newest message and sticks there while you are near it.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarPlus, MoreHorizontal, Reply, Smile } from "lucide-react";
import { Skeleton } from "../ui/Skeleton";
import { sizeLabel } from "../../lib/hostLibraryModel";
import { PlanActivityCard } from "./PlanActivityCard";
import { REACTION_EMOJI, clockTime, initialsOf, personName } from "../../lib/brandGroupInbox";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const WORDS = "break-words [overflow-wrap:anywhere]";
const ACTION = `flex h-9 w-9 items-center justify-center rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] ${FOCUS}`;
const STICK_PX = 120;

function DayDivider({ label }) {
  return (
    <div data-day-divider="" className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">
      <span aria-hidden="true" className="h-px flex-1 bg-[var(--gray-200)]" />{label}<span aria-hidden="true" className="h-px flex-1 bg-[var(--gray-200)]" />
    </div>
  );
}

function reactionLabel(pill) {
  const words = `${pill.emoji}, ${pill.count} ${pill.count === 1 ? "reaction" : "reactions"}`;
  return pill.mine ? `${words}. Remove yours` : `${words}. React with ${pill.emoji}`;
}

/** The six-emoji popover. Esc closes it (and only it); focus goes back to React. */
function ReactPicker({ onPick, onClose }) {
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  return (
    <div role="menu" aria-label="Pick a reaction" data-react-picker=""
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}
      className="absolute bottom-full right-0 z-10 mb-1 flex gap-1 rounded-full border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-1 shadow-[var(--shadow-md)]">
      {REACTION_EMOJI.map((emoji, i) => (
        <button key={emoji} ref={i === 0 ? first : undefined} type="button" role="menuitem" aria-label={`React with ${emoji}`}
          onClick={() => { onPick(emoji); onClose(); }}
          className={`flex h-9 w-9 items-center justify-center rounded-full text-[18px] hover:bg-[var(--gray-100)] ${FOCUS}`}>{emoji}</button>
      ))}
    </div>
  );
}

function MoreMenu({ selected, hasText, onSelect, onSignal, onCopy, onClose }) {
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  const item = `flex min-h-11 w-full items-center px-3 text-left text-[13px] text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] ${FOCUS}`;
  return (
    <div role="menu" aria-label="More actions" data-more-menu=""
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}
      className="absolute right-0 top-full z-10 mt-1 w-56 overflow-hidden rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] py-1 shadow-[var(--shadow-md)]">
      <button ref={first} type="button" role="menuitem" className={item} onClick={() => { onSelect(); onClose(); }}>{selected ? "Unselect" : "Select"}</button>
      <button type="button" role="menuitem" className={item} onClick={() => { onSignal(); onClose(); }}>Create ticket</button>
      {hasText && <button type="button" role="menuitem" className={item} onClick={() => { onCopy(); onClose(); }}>Copy text</button>}
    </div>
  );
}

/** One message with its actions, reactions and (my newest) Seen by. */
// #4847 B1 (M31): a chat file as a real card: the stored thumbnail of a picture or video (240 px wide), else a type
// tile; name, type and size.
function ChatFileCard({ message, info, thumb, onPreview }) {
  const mime = String(info?.mime || message.file_mime || "");
  const kind = message.message_type === "video" ? "video" : message.message_type === "image" ? "image" : "file";
  const type = kind === "image" ? "Picture" : kind === "video" ? "Video" : mime === "application/pdf" ? "PDF" : "File";
  const size = message.file_size ? sizeLabel(message.file_size) : "";
  return (
    <button type="button" onClick={() => onPreview(message)} data-chat-file={message.file_id} aria-label={`Open ${message.file_name}`}
      className={`flex min-w-52 max-w-[260px] flex-col overflow-hidden rounded-xl border border-current/20 text-left hover:bg-black/5 ${FOCUS}`}>
      {thumb && (kind === "image" || kind === "video") && (
        <span className="relative block w-full bg-black/5"><img src={thumb} alt="" loading="lazy" className="block max-h-[200px] w-full object-cover" />
          {kind === "video" && <span aria-hidden="true" className="absolute inset-0 grid place-items-center text-[22px] text-white drop-shadow">▶</span>}</span>
      )}
      <span className="flex min-w-0 items-center gap-3 p-2">
        {!(thumb && (kind === "image" || kind === "video")) && (
          <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-black/10 text-[11px] font-bold">{kind === "video" ? "▶" : kind === "image" ? "IMG" : mime === "application/pdf" ? "PDF" : "FILE"}</span>
        )}
        <span className="min-w-0"><strong className="block truncate">{message.file_name}</strong><span className="text-[11px] opacity-70">{[type, size].filter(Boolean).join(" · ") || "Secure shared file"} · Open</span></span>
      </span>
    </button>
  );
}

// #4847 B1: staff only, under a chat file: where it sits in the host library, Save to Brand assets, Open in the library.
function LibraryLine({ info, library, mine }) {
  const [saving, setSaving] = useState(false);
  if (!info) return null;
  if (!info.in_library) return <span data-library-line="drive" className="text-[11px] text-[var(--color-text-tertiary)]">In the shared Drive folder · moves to the library later</span>;
  const saved = Array.isArray(info.saved) ? info.saved : [];
  const where = saved.length ? `Brand assets › ${saved.map((x) => SAVED_WORDS[x.sub_label] || "Photos").join(", ")}` : "Brand group";
  return (
    <span data-library-line="" className={`flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-text-tertiary)] ${mine ? "justify-end" : ""}`}>
      <span className="rounded-full bg-[var(--gray-100)] px-1.5 py-0.5 font-semibold text-[var(--color-text-secondary)]">In library · {where}</span>
      <button type="button" onClick={() => library.onOpenFile(info.host_file_id)} className={`min-h-7 rounded px-1 font-semibold text-[var(--color-text-secondary)] underline-offset-2 hover:underline max-sm:min-h-11 ${FOCUS}`}>Open</button>
      {!saved.length && (
        <label className="inline-flex items-center">
          <span className="sr-only">Save to Brand assets</span>
          <select value="" disabled={saving} onChange={async (e) => { const v = e.target.value; if (!v) return; setSaving(true); try { await library.onSave(info.host_file_id, v); } finally { setSaving(false); } }}
            className={`h-7 rounded-md border border-[var(--gray-200)] bg-[var(--color-background-primary)] px-1 text-[11px] font-semibold text-[var(--color-text-secondary)] max-sm:h-11 ${FOCUS}`}>
            <option value="">Save to Brand assets…</option>
            <option value="logo">Logo</option><option value="photos">Photos</option><option value="menu">Menu and prices</option>
          </select>
        </label>
      )}
    </span>
  );
}
const SAVED_WORDS = { logo: "Logo", photos: "Photos", menu: "Menu" };

function MessageRow({ message, mine, roleWords, pills, seenBy, nameFor, selected, canPlan, onReact, onReply, onAddToPlan, onSelect, onSignal, onCopy, onPreview, library = null }) {
  const [open, setOpen] = useState(null); // "react" | "more" | null
  const reactButton = useRef(null);
  const moreButton = useRef(null);
  const close = (which) => {
    setOpen(null);
    (which === "react" ? reactButton : moreButton).current?.focus();
  };
  // D-4: never an address; the People tab's name for the same person first.
  const name = personName(message.sender_display_name, nameFor?.(message.sender_id));
  const meta = [name, roleWords, clockTime(message.created_at)].filter(Boolean).join(" · ");
  return (
    <div data-message={message.id} className={`group relative flex gap-2.5 ${mine ? "justify-end" : ""}`}>
      {selected && <span aria-hidden="true" className="absolute -left-2 top-0 h-full w-1 rounded bg-[var(--color-brand-500)]" />}
      {!mine && (
        <span aria-hidden="true" className="mt-5 inline-grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full bg-[var(--color-info-50)] text-[12px] font-bold text-[var(--color-info-700)]">
          {initialsOf(name).slice(0, 1)}
        </span>
      )}
      <div className={`flex min-w-0 max-w-[70%] flex-col gap-1 ${mine ? "items-end" : ""}`}>
        <span className="text-[11px] text-[var(--color-text-tertiary)]">{meta}</span>
        <div className={`flex min-w-0 flex-col gap-1.5 px-3.5 py-2.5 text-[14px] leading-5 ${mine
          ? "rounded-[16px_16px_4px_16px] bg-[var(--color-brand-500)] text-white"
          : "rounded-[16px_16px_16px_4px] border border-[var(--gray-200)] bg-[var(--color-background-primary)] text-[var(--color-text-primary)]"} ${selected ? "ring-2 ring-[var(--color-brand-700)] ring-offset-2" : ""}`}>
          {message.reply_content && (
            <blockquote className={`rounded-md border-l-[3px] px-2 py-1 text-[12px] ${mine ? "border-white/60 bg-white/15 text-white/90" : "border-[var(--color-brand-300)] bg-[var(--color-brand-50)] text-[var(--color-text-secondary)]"}`}>
              {message.reply_sender_display_name ? personName(message.reply_sender_display_name) : "Message"}: {message.reply_content}
            </blockquote>
          )}
          {message.file_id ? (
            <ChatFileCard message={message} info={library?.byFile?.get?.(message.file_id) || null} thumb={library?.thumbs?.[library?.byFile?.get?.(message.file_id)?.host_file_id]} onPreview={onPreview} />
          ) : <p className={`whitespace-pre-wrap ${WORDS}`}>{message.content}</p>}
        </div>
        {message.file_id && library && <LibraryLine info={library.byFile?.get?.(message.file_id) || null} library={library} mine={mine} />}
        {pills?.length > 0 && (
          <div data-reactions="" className="flex flex-wrap gap-1.5">
            {pills.map((pill) => (
              <button key={pill.emoji} type="button" aria-label={reactionLabel(pill)} aria-pressed={pill.mine ? "true" : "false"} onClick={() => onReact(pill.emoji)}
                className={`min-h-8 rounded-full px-2 text-[12px] ${pill.mine ? "border-2 border-[var(--color-brand-500)] bg-[var(--color-brand-50)]" : "border border-[var(--gray-200)] bg-[var(--color-background-primary)]"} ${FOCUS}`}>
                {pill.emoji} {pill.count}
              </button>
            ))}
          </div>
        )}
        {seenBy && <span data-seen-by="" className="text-[11px] text-[var(--color-text-tertiary)]">{seenBy}</span>}
      </div>
      <div data-message-actions="" className={`absolute -top-3 ${mine ? "left-0" : "right-0"} flex items-center gap-0.5 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-0.5 shadow-[var(--shadow-sm)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${open ? "opacity-100" : ""}`}>
        <div className="relative">
          <button ref={reactButton} type="button" aria-label="React" aria-haspopup="menu" aria-expanded={open === "react"} className={ACTION} onClick={() => setOpen(open === "react" ? null : "react")}>
            <Smile aria-hidden="true" className="h-4 w-4" />
          </button>
          {open === "react" && <ReactPicker onPick={onReact} onClose={() => close("react")} />}
        </div>
        <button type="button" aria-label="Reply" className={ACTION} onClick={onReply}><Reply aria-hidden="true" className="h-4 w-4" /></button>
        {canPlan && <button type="button" aria-label="Add to plan" className={ACTION} onClick={onAddToPlan}><CalendarPlus aria-hidden="true" className="h-4 w-4" /></button>}
        <div className="relative">
          <button ref={moreButton} type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open === "more"} className={ACTION} onClick={() => setOpen(open === "more" ? null : "more")}>
            <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
          </button>
          {open === "more" && (
            <MoreMenu selected={selected} hasText={!!String(message.content || "").trim() && !message.file_id}
              onSelect={onSelect} onSignal={onSignal} onCopy={onCopy} onClose={() => close("more")} />
          )}
        </div>
      </div>
    </div>
  );
}

/** A send that is on its way, or that failed (with Try again and Delete). */
function PendingBubble({ item, onRetry, onDelete }) {
  return (
    <div data-pending={item.state} className="flex justify-end">
      <div className="flex max-w-[70%] flex-col items-end gap-1">
        <div className={`rounded-[16px_16px_4px_16px] px-3.5 py-2.5 text-[14px] leading-5 ${item.state === "failed" ? "border border-[var(--color-error-500)] bg-[var(--color-error-50)] text-[var(--color-text-primary)]" : "bg-[var(--color-brand-500)] text-white opacity-70"}`}>
          <p className={`whitespace-pre-wrap ${WORDS}`}>{item.content}</p>
        </div>
        {item.state === "failed" ? (
          <div role="alert" className="flex flex-wrap items-center justify-end gap-2 text-[12px]">
            <span className="font-semibold text-[var(--color-error-700)]">{item.error}</span>
            <button type="button" onClick={() => onRetry(item)} className={`min-h-9 rounded-lg px-2 font-semibold text-[var(--color-brand-700)] hover:bg-[var(--color-brand-50)] ${FOCUS}`}>Try again</button>
            <button type="button" onClick={() => onDelete(item)} className={`min-h-9 rounded-lg px-2 text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] ${FOCUS}`}>Delete</button>
          </div>
        ) : <span role="status" className="text-[11px] text-[var(--color-text-tertiary)]">Sending…</span>}
      </div>
    </div>
  );
}

export function BrandGroupThread({
  group, entries, pending = [], loading, myUserId, roleWordsFor, reactions, seenBy, nameFor = null, typing,
  planItems, onOpenSide, canPlan, selectedIds = [], onReact, onReply, onAddToPlan, onToggleSelect,
  onSignal, onCopy, onPreview, onRetrySend, onDeleteSend, library = null,
}) {
  const scroller = useRef(null);
  const [showNew, setShowNew] = useState(false);
  const opened = useRef("");
  const count = (entries?.length || 0) + pending.length;
  const nearBottom = useRef(true);

  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    setShowNew(false);
  };
  // Opens at the newest message; new messages keep it there when you are near it.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !group) return;
    if (opened.current !== group.conversation_id) {
      if (loading || !count) return;
      opened.current = group.conversation_id;
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (nearBottom.current) el.scrollTop = el.scrollHeight;
    else setShowNew(true);
  }, [group, count, loading]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX;
    if (nearBottom.current) setShowNew(false);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-[var(--color-background-primary)]">
      <div ref={scroller} onScroll={onScroll} data-scroll="thread" role="log" aria-label={`Messages with ${group?.brand_name || "this brand"}`} aria-live="polite"
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-[22px]">
        <div className="flex flex-col gap-3.5">
          {loading && !entries?.length ? (
            <div aria-busy="true" className="flex flex-col gap-4">
              <Skeleton width="45%" height={42} /><div className="self-end"><Skeleton width={220} height={42} /></div><Skeleton width="60%" height={54} />
            </div>
          ) : !entries?.length && !pending.length ? (
            <p className="rounded-xl border border-[var(--gray-200)] p-5 text-[13px] text-[var(--color-text-secondary)]">This is the official Brand group. Start the first conversation here.</p>
          ) : null}
          {(entries || []).map((entry) => {
            if (entry.type === "day") return <DayDivider key={entry.key} label={entry.label} />;
            if (entry.type === "plan") {
              return <PlanActivityCard key={entry.key} lines={entry.lines} items={planItems} brandName={group?.brand_name} onOpen={onOpenSide} />;
            }
            const message = entry.message;
            const mine = !!myUserId && message.sender_id === myUserId;
            return (
              <MessageRow
                key={entry.key}
                message={message}
                mine={mine}
                roleWords={roleWordsFor(message)}
                pills={reactions?.get?.(message.id)}
                seenBy={seenBy?.messageId === message.id ? seenBy.text : ""}
                nameFor={nameFor}
                selected={selectedIds.includes(message.id)}
                canPlan={canPlan}
                onReact={(emoji) => onReact(message.id, emoji)}
                onReply={() => onReply(message)}
                onAddToPlan={() => onAddToPlan(message)}
                onSelect={() => onToggleSelect(message.id)}
                onSignal={() => onSignal(message)}
                onCopy={() => onCopy(message)}
                onPreview={onPreview}
                library={library}
              />
            );
          })}
          {pending.map((item) => <PendingBubble key={item.localId} item={item} onRetry={onRetrySend} onDelete={onDeleteSend} />)}
          {typing && (
            <p data-typing="" aria-live="polite" className="flex items-center gap-2 text-[12px] text-[var(--color-text-tertiary)]">
              <span aria-hidden="true" className="inline-flex gap-0.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--gray-400)]" /><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--gray-400)]" /><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--gray-400)]" /></span>
              {typing}
            </p>
          )}
        </div>
      </div>
      {showNew && (
        <button type="button" onClick={toBottom} className={`absolute bottom-3 left-1/2 min-h-9 -translate-x-1/2 rounded-full bg-[var(--color-text-primary)] px-3 text-[12px] font-semibold text-[var(--color-background-primary)] shadow-[var(--shadow-md)] ${FOCUS}`}>
          New messages ↓
        </button>
      )}
    </div>
  );
}
