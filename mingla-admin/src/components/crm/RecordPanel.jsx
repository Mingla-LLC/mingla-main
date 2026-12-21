import { SendFlowDialog, BookForThemDialog } from "../flows/CardFlowActions";
import { notifyBoardChanged } from "../../lib/boardSignal";
import { HeaderContactIcons, HeaderOwnersIcp, HistorySection, HostOverview, StageMoveConfirm } from "../work/HostOverview";
import { GradeDisc, SOURCE_WORDS } from "../work/WorkKit";
import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { AlertCircle, ArrowRight, ChevronDown, Eye, NotebookPen, Calendar, Copy, ExternalLink, Globe, Lock, Mail, MessageSquare, MoreHorizontal, Phone, Plus } from "lucide-react";
import { Drawer } from "../ui/Drawer";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { Badge } from "../ui/Badge";
import { CONTROL_CLASS, Field, MISSING_CITY, MISSING_CITY_LABEL, Select } from "./fields";
import { IdentifiersField } from "./IdentifiersField";
import { ContactRuleField } from "./ContactRuleField";
import { MissingCityLayer } from "./MissingCityLayer";
import { MinglaLinkField } from "./MinglaLinkField";
import { DuplicateFlag } from "./DuplicateFlag";
import { PersonLine } from "./PersonLine";
import { brandCount, linkMovedWords, onMinglaHelp, onMinglaLabel } from "../../lib/cardLinksModel";
import { LogForm } from "./LogForm";
import { RecentTouchNotice } from "./RecentTouchNotice";
import { useHostOnMingla } from "../../hooks/useHostOnMingla";
import { HostToDoSection } from "./HostToDoSection";
import { SetupStrip } from "../setup/SetupStrip";
import { askSetupSend } from "../../services/setupService";
import { HostContacts } from "./HostContacts";
import { useHostContacts } from "../../hooks/useHostContacts";
import { HostPlanSection } from "./HostPlanSection";
import { RecordHygiene } from "./RecordHygiene";
import { HostBrandsOfferings } from "./HostBrandsOfferings";
import { CardReview } from "../work/CardReview";
import { CreatorProgramSection } from "../programs/CreatorProgramSection";
import { creatorProgramOnBoard } from "../../services/flowsService";
import { useAuth } from "../../context/AuthContext";
import { canOpenPage } from "../../lib/access";
import { hostMissing } from "../../lib/opsModel";
import { CardFiles } from "../ops/CardFiles";
import { useCardUploads } from "../../hooks/useCardFiles";
import { CardDue, OwnerFaces } from "./RecordCard";
import { Popover, MenuItem } from "../ops/Popover";
import { openWorkCount } from "../../lib/recordWorkLinks";
import { PropChip } from "../ops/WorkDetail";
import { PeopleField } from "../people/PeopleField";
import { OWNERS_HINT, WATCHERS_HINT, lastOwnerWords, lastWatcherWords } from "../../lib/peopleField";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { localWhen } from "../../lib/opsModel";
import {
  MOVE_BLOCK_COPY,
  TEXT_FIELDS,

  badRouteWords,
  clockTime,
  quickLinks,
  demoLocked,
  demoLockWords,
  needsLinkingWords,
  contactRuleView,
  editsToSend,
  errorWords,
  fieldLabel,
  hasUnsavedEdits,
  identifiersToSend,
  loadErrorWords,
  moveBlocker,
  nextStage,
  normalizeTyped,
  relativeTime,
  saveLine,
  stageDef,
  stageNeedsSignedAgreement,
  terminalStage,
} from "../../lib/crmModel";
import { buildCrmHash } from "../../lib/crmUrl";
import { addCardLink, demoUnlink, getRecord, recordWork, removeCardLink, setFollowers, setMainCardLink, setRecordPeople } from "../../services/crmService";
import { DemoOutcomeControl } from "./DemoOutcomeControl";
import { demoStatusWords, linkSourceWords, schedulerLink } from "../leads/demoLinkModel";

// What someone typed on a card that could not be sent before the card went
// away (they left the page). Kept in memory only, by card id, so opening the
// card again shows their text as "Not saved" with Try again. Never server data.
const leftUnsent = new Map();

const LEFT_BEHIND_WORDS = "This wasn't saved before the card closed.";

/** The same value, for a field that holds text or a list (owners). */
function sameValue(a, b) {
  return Array.isArray(a) || Array.isArray(b) ? JSON.stringify(a) === JSON.stringify(b) : a === b;
}

function restoreLeftUnsent(recordId) {
  const kept = leftUnsent.get(recordId);
  if (!kept) return { drafts: {}, unsent: {} };
  leftUnsent.delete(recordId);
  const unsent = {};
  for (const key of Object.keys(kept)) unsent[key] = { value: kept[key], message: LEFT_BEHIND_WORDS };
  return { drafts: { ...kept }, unsent };
}

/**
 * #4270 W2: on a host card, everything after Status sits in one folded
 * "Details" row; a creator card shows it open, as before.
 */
function DetailsFold({ isHosts, detailsRef, fid, children }) {
  // Seth 11 Dec: nothing is folded away any more; region is in the header, contacts in Contacts.
  if (isHosts || !isHosts) return <>{children}</>;
  return (
    <details ref={detailsRef} data-host-section="details" className="group min-w-0 border-t border-[var(--gray-200)] pt-3">
      <summary id={fid("details")} className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-1 text-[14px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)]">
        <span className="min-w-0 break-words">More details · region, contact person, numbers, contact limits, brand link</span>
        <span aria-hidden="true" className="text-[var(--color-text-tertiary)] group-open:rotate-90">›</span>
      </summary>
      <div className="mt-3 flex min-w-0 flex-col gap-5">{children}</div>
    </details>
  );
}

const SECTION = "flex min-w-0 flex-col gap-2 border-t border-[var(--gray-200)] pt-3";
const H3 = "flex min-w-0 flex-wrap items-center justify-between gap-2 text-[14px] font-semibold text-[var(--color-text-primary)]";

/** #4571 W3: which activity filter an entry falls under. */
export function activityFilterKind(a) {
  if (!a) return "";
  if (a.kind === "touch" && a.channel === "phone") return "call";
  if (a.kind === "touch") return "touch";
  if (a.kind === "stage_move") return "stage";
  if (a.kind === "note") return "note";
  return "";
}

/** #4571 W3: the record's Work (crm_record_work), loaded with the card. */
function useRecordWork(recordId, tick) {
  const [state, setState] = useState({ id: null, loading: true, error: null, data: null });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!recordId) return undefined;
    let live = true;
    setState((st) => (st.id === recordId ? { ...st, loading: !st.data } : { id: recordId, loading: true, error: null, data: null }));
    recordWork(recordId).then(
      (data) => { if (live) setState({ id: recordId, loading: false, error: null, data }); },
      (error) => { if (live) setState((st) => ({ ...st, id: recordId, loading: false, error })); },
    );
    return () => { live = false; };
  }, [recordId, tick, again]);
  return { ...state, retry: () => setAgain((n) => n + 1) };
}

/**
 * #4571 W3/W4: Demos (Google Meet), design tab 3. The card's linked demos (from
 * crm_record_get), the Demo booked lock with its reason (demo_gate), and the
 * card's own scheduler link: Book a demo opens it in a new tab so the rep books
 * during the call; Copy scheduler link copies it. A booking made with it links
 * itself. Staff book only through this link (Mingla does not read personal
 * calendars). Unlinking is refused while the card stands on that demo alone.
 */
function DemosSection({ record, demos, scheduleToken, disabled, onChanged, children = null }) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState("");
  const list = Array.isArray(demos) ? demos : [];
  const link = schedulerLink(scheduleToken);
  const gate = record.demo_gate || null;
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      addToast({ variant: "success", title: "Scheduler link copied. A demo booked with it links to this card." });
    } catch (err) {
      console.error("[crm] copy scheduler link failed:", err?.message || err);
      addToast({ variant: "error", title: "Couldn't copy the link", description: link });
    }
  };
  const unlink = async (bookingId) => {
    setBusy(bookingId);
    try {
      await demoUnlink(bookingId);
      addToast({ variant: "success", title: "Demo unlinked. It is back on Demos to link." });
      onChanged();
    } catch (err) {
      addToast({ variant: "error", title: "Couldn't unlink the demo", description: errorWords(err) });
    } finally {
      setBusy("");
    }
  };
  return (
    <section aria-label="Demos" data-record-section="demos" className={SECTION}>
      {/* Seth 11 Dec: one compact Demo block. The stage dropdown already says why Demo booked is locked. */}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className={`${H3} mr-auto`}><span>Demo <span className="font-medium text-[var(--color-text-tertiary)]">· {list.length ? `${list.length} booked` : "none booked yet"}</span></span></h3>
        {link ? (
          <>
            <a href={link} target="_blank" rel="noopener noreferrer" data-book-demo=""
              data-help="Open this host's booking page in a new tab and book a Google Meet with them while you're on the call. The booking links to this card by itself and unlocks Demo booked."
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--color-text-primary)] px-2.5 text-[12.5px] font-semibold text-[var(--color-background-primary)] hover:opacity-90 max-sm:h-11">Book a demo <ExternalLink aria-hidden="true" className="h-3 w-3" /></a>
            <button type="button" onClick={copy} data-copy-scheduler=""
              data-help="Copy this host's booking link to send them on WhatsApp or email. When they book with it, the demo links to this card by itself."
              className="inline-flex h-8 items-center rounded-lg border border-[var(--gray-200)] px-2.5 text-[12.5px] font-semibold hover:bg-[var(--gray-50)] max-sm:h-11">Copy link</button>
          </>
        ) : null}
      </div>
      {list.length > 0 && (
        <ul className="flex min-w-0 flex-col gap-1.5">
          {list.map((d) => (
            <li key={d.booking_id || d.id} data-demo={d.status} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--gray-200)] px-3 py-1.5 text-[12.5px] text-[var(--color-text-secondary)]">
              <span className="min-w-0 break-words">
                <b className="text-[var(--color-text-primary)]">{demoStatusWords(d.status)}</b> · {localWhen(d.call_at)}
                {d.status === "moved" && d.original_call_at ? <span> (was {localWhen(d.original_call_at)})</span> : null}
                {linkSourceWords(d.link_source) ? <span className="text-[var(--color-text-tertiary)]"> · {linkSourceWords(d.link_source)}{d.linked_by_name ? ` by ${d.linked_by_name}` : ""}</span> : null}
              </span>
              <span className="flex flex-wrap items-center gap-1">
                {/* #4847 S8: the demo's outcome and Set outcome. */}
                <DemoOutcomeControl demo={d} name={record.name} disabled={disabled} onChanged={onChanged} />
                {d.meet_url && d.status !== "cancelled" && d.status !== "declined" && (
                  <a href={d.meet_url} target="_blank" rel="noopener noreferrer" data-help="Join this Google Meet." className="inline-flex h-8 items-center rounded-lg px-2 font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] max-sm:h-11">Join <ExternalLink aria-hidden="true" className="ml-1 h-3.5 w-3.5" /></a>
                )}
                <Button variant="ghost" size="sm" className="max-sm:h-11" data-help="Detach this booking from the card, for example if it was linked to the wrong host. It goes back to the list of bookings to link." disabled={disabled || busy === d.booking_id} loading={busy === d.booking_id} onClick={() => unlink(d.booking_id)}>Unlink</Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {/* #4847 M28: the demo's Confirm and Reconfirm are Work cards, listed in Tasks and plans (with a Demo tag). */}
      {gate?.demo_cancelled && (
        <p role="note" data-demo-cancelled="" className="rounded-lg bg-[var(--color-warning-50)] px-3 py-1.5 text-[12.5px] text-[var(--color-warning-700)]">
          <b>Demo cancelled.</b> The card stays where it is. Book a new one, or move the card back.
        </p>
      )}
      {gate?.needs_linking && !gate?.demo_cancelled && (
        <p role="note" data-demo-needs-linking="" data-help={needsLinkingWords(record)} className="truncate rounded-md bg-[var(--a-sched-bg)] px-2.5 py-1 text-[12px] text-[var(--a-sched-ink)]">
          <b>Needs linking:</b> no booked demo or Mingla brand yet.
        </p>
      )}
      {children}
    </section>
  );
}

const ROUTE_ICONS = { website: Globe, phone: Phone, email: Mail };
const PLATFORM_WORDS = { instagram: "Instagram", tiktok: "TikTok", facebook: "Facebook", x: "X", youtube: "YouTube", linkedin: "LinkedIn", snapchat: "Snapchat", threads: "Threads" };

/**
 * #4571 design v5: Contacts as an aligned list (kind, value with what it is,
 * one action: Copy a phone for PressOne, Email, or Open). A wrong number or a
 * bounced email is red and struck through with its reason. A handle's
 * follower count is edited on its own row (the old Follower counts fold).
 */
function ContactsList({ record, disabled, onFollowers }) {
  const { addToast } = useToast();
  const links = quickLinks(record);
  const handles = new Map((record.identifiers || []).filter((i) => i.kind === "handle" && i.id).map((i) => [i.id, i]));
  if (!links.length) return <p className="rounded-lg border border-dashed border-[var(--gray-300)] px-3 py-3 text-[13px] text-[var(--color-text-tertiary)]">No handles, emails or phones yet.</p>;
  const copy = async (value) => {
    try {
      if (!navigator?.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(value);
      addToast({ variant: "success", title: `Copied ${value}` });
    } catch (err) {
      console.error("[crm] copy failed:", err?.message || err);
      addToast({ variant: "error", title: "Couldn’t copy the number", description: `Copy it by hand: ${value}` });
    }
  };
  const ACT = "inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-[var(--gray-200)] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] sm:min-h-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)]";
  return (
    <ul data-contacts-list="" className="min-w-0 overflow-hidden rounded-xl border border-[var(--gray-200)]">
      {links.map((l) => {
        const Icon = ROUTE_ICONS[l.type];
        const handle = l.type === "social" ? handles.get(l.id) : null;
        const value = l.type === "social" ? `@${l.handle}` : l.value;
        const sub = l.bad ? badRouteWords({ status: "bad", bad_reason: l.bad_reason }) || l.badWords || "Marked bad"
          : l.type === "social" ? `${PLATFORM_WORDS[l.platform] || l.label}${l.followers ? ` · ${l.followers} followers` : ""}`
            : l.type === "phone" ? "Phone · copies for PressOne" : l.type === "email" ? "Email" : "Website";
        return (
          <li key={`${l.type}:${l.id}`} data-contact-row={l.type} className="grid min-h-[46px] min-w-0 grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-2.5 border-t border-[var(--gray-200)] py-2 pl-3 pr-2 first:border-t-0">
            <span aria-hidden="true" className="grid h-[30px] w-[30px] place-items-center rounded-[7px] bg-[var(--gray-100)] text-[11px] font-bold text-[var(--color-text-secondary)]">
              {Icon ? <Icon className="h-3.5 w-3.5" /> : l.short}
            </span>
            <span className={`min-w-0 text-[13.5px] ${l.bad ? "text-[var(--color-error-700)]" : "text-[var(--color-text-primary)]"}`}>
              <span className={`break-all ${l.bad ? "line-through" : ""}`}>{value}</span>
              <small className={`block text-[12px] ${l.bad ? "" : "text-[var(--color-text-tertiary)]"}`}>{sub}</small>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {handle && (
                <input type="text" inputMode="numeric" maxLength={9} defaultValue={handle.followers ?? ""} disabled={disabled}
                  aria-label={`Followers of ${handle.value}`} placeholder="Followers"
                  onBlur={(e) => { if (String(handle.followers ?? "") !== e.target.value.trim()) onFollowers(handle, e.target.value); }}
                  className={`${CONTROL_CLASS} h-9 w-24`} />
              )}
              {l.type === "phone" ? (
                <button type="button" className={ACT} disabled={l.bad} onClick={() => copy(l.value)} aria-label={l.bad ? `${l.value}, ${sub}` : `Copy ${l.value}`}><Copy aria-hidden="true" className="h-3.5 w-3.5" />Copy</button>
              ) : l.type === "email" ? (
                <a className={ACT} href={l.href} aria-label={`Email ${l.value}`}><Mail aria-hidden="true" className="h-3.5 w-3.5" />Email</a>
              ) : (
                <a className={ACT} href={l.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${value} in a new tab`}><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />Open</a>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** One labelled row of the Follow-up grid. */
function GridRow({ label, children, id }) {
  return (
    <>
      <div id={id} className="flex min-h-[44px] items-center border-t border-[var(--gray-200)] bg-[var(--gray-50)] px-3 py-2 text-[12.5px] text-[var(--color-text-tertiary)] [&:nth-child(1)]:border-t-0">{label}</div>
      <div className="flex min-h-[44px] min-w-0 flex-wrap items-center gap-2 border-t border-[var(--gray-200)] px-3 py-2 text-[13.5px] text-[var(--color-text-primary)] [&:nth-child(2)]:border-t-0">{children}</div>
    </>
  );
}

const ICON_BTN = "!h-8 !w-8 min-w-8 shrink-0 justify-center px-0 max-sm:!h-11 max-sm:!w-11";

/**
 * Everything about one host or creator. Each field saves by itself when it
 * changes (selects, date, owners) or when focus leaves it (text).
 *
 * The rule this component keeps: nothing a person typed is ever lost quietly.
 *   - Every field whose save failed is remembered (not only the latest), the
 *     header names them, and Try again sends ALL of them.
 *   - The header never says Saved while anything is unsent or still typed.
 *   - Closing sends what is unsent first; if that fails the card stays open
 *     and says so, with Try again and "Close without saving".
 *   - If the page itself goes away, the text is kept and a message offers the
 *     card back.
 */
export function RecordPanel({
  pipeline,
  def,
  config,
  recordId,
  listRecord,
  pipe,
  online,
  canDelete,
  focusField,
  activityTick,
  suspended,
  holding = false,
  guardRef,
  onDirtyChange,
  onClose,
  onRequestMove,
  onDelete,
  onOpenCard,
  onRefreshRegions,
  footerExtra = null,
  // #4270 W7 rework (D-1): set inside the Brand group panel; links then open
  // in that panel (or show as plain words) and the page never changes.
  onOpenSide = null,
  // #4571 rework: archive, merge or undo changed the board's lists (Duplicate pairs, Show archived).
  onHygieneChanged = null,
}) {
  const { addToast } = useToast();
  const uid = useId();
  const fid = (key) => `${uid}-${key}`;
  const [detail, setDetail] = useState({ id: null, status: "loading", data: null, message: "" });
  const [reloadTick, setReloadTick] = useState(0);
  const [edits, setEdits] = useState(() => restoreLeftUnsent(recordId));
  const { drafts, unsent } = edits;
  const [savingCount, setSavingCount] = useState(0);
  const [savedAt, setSavedAt] = useState("");
  const [nameNote, setNameNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [closeBlocked, setCloseBlocked] = useState(false);
  const [cityMissing, setCityMissing] = useState(false);
  const [editContacts, setEditContacts] = useState(false); // Seth 11 Dec: contacts are edited in Contacts
  const regionRef = useRef(null);
  const askDeleteRef = useRef(null);
  const keepRef = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The page gives each card its own `key`, so a different card starts clean.

  const { applyRecord } = pipe;
  useEffect(() => {
    let live = true;
    setDetail((d) => (d.id === recordId && d.status === "ready" ? d : { id: recordId, status: "loading", data: null, message: "" }));
    getRecord(recordId).then(
      (data) => {
        if (!live) return;
        if (!data?.record || data.record.pipeline !== pipeline) {
          setDetail({ id: recordId, status: "missing", data: null, message: "" });
          return;
        }
        applyRecord(data.record);
        setDetail({ id: recordId, status: "ready", data, message: "" });
      },
      (err) => {
        if (!live) return;
        if (err?.token === "not_found") {
          setDetail({ id: recordId, status: "missing", data: null, message: "" });
        } else {
          // A refresh that failed keeps the card that is already on screen.
          setDetail((d) =>
            d.id === recordId && d.status === "ready" ? d : { id: recordId, status: "error", data: null, message: loadErrorWords(err) }
          );
        }
      }
    );
    return () => {
      live = false;
    };
  }, [recordId, pipeline, reloadTick, activityTick, applyRecord]);

  const current = detail.id === recordId ? detail : { status: "loading", data: null, message: "" };
  const record = listRecord || current.data?.record || null;
  const locked = !online;
  // #4270 W2: the host card's one server read, shared by To do, On Mingla and
  // Brand and team. Details folds the rest; a deep link to a field opens it.
  const hostRead = useHostOnMingla(pipeline === "hosts" ? record?.id || null : null, record?.brand_id || "");
  const detailsRef = useRef(null);
  // #4571 W3: the Work section (hosts and creators), the people chips, the activity filter.
  const [workTick, setWorkTick] = useState(0);
  const work = useRecordWork(record?.id || null, `${activityTick}:${workTick}`);
  // #4571 design v5: the board card's "N open" follows a link or unlink at once.
  const openNow = work.data && work.id === record?.id ? (Number.isFinite(Number(work.data.open_count)) ? Number(work.data.open_count) : openWorkCount(work.data.cards)) : null;
  useEffect(() => {
    if (openNow === null || !record || Number(record.open_work) === openNow) return;
    applyRecord({ ...record, open_work: openNow });
  }, [openNow]); // eslint-disable-line react-hooks/exhaustive-deps
  const [hygieneAsk, setHygieneAsk] = useState(null);
  // #4847 M27: many brands and places on one card. Each change answers with the card; History reloads.
  const [linkBusy, setLinkBusy] = useState("");
  const runLink = async (key, fn, okTitle) => {
    const before = record;
    setLinkBusy(key);
    try {
      const answer = await fn();
      if (answer?.record) applyRecord(answer.record);
      const moved = linkMovedWords(answer, before);
      if (moved) addToast(moved);
      else if (okTitle) addToast({ variant: "success", title: okTitle });
      setReloadTick((n) => n + 1);
      pipe.refetch?.({ quiet: true });
      notifyBoardChanged(pipeline); // #4847 retest P3: a linked demo can move the card; the board re-reads
      return true;
    } catch (err) {
      addToast({ variant: "error", title: "Couldn't change the link", description: errorWords(err) });
      return false;
    } finally {
      if (mounted.current) setLinkBusy("");
    }
  };
  const bodyRef = useRef(null);
  const [stageAsk, setStageAsk] = useState(null); // Seth 11 Dec: header stage moves ask first
  const directory = usePeopleDirectory();
  const [peopleBusy, setPeopleBusy] = useState(false);
  const logRef = useRef(null);
  const demosRef = useRef(null);
  // #4571 rework: each "Log call" opens the log form as a call, on its outcomes.
  const [callTick, setCallTick] = useState(0);
  // Seth 11 Dec: every manual log (note, call, WhatsApp, DM, email, visit) goes through ONE sheet.
  const [logOpen, setLogOpen] = useState(null); // null | { call: boolean }
  const openLogCall = () => { setCallTick((n) => n + 1); setLogOpen({ call: true }); };
  // #4571 W3: the record's files, the Work card's files model (same bucket and limits).
  const fileUploads = useCardUploads(record?.id || null, () => setReloadTick((n) => n + 1), { record: true });
  // #4847 B1: the host card's Contacts (the host and their team, by name and role only).
  const hostContacts = useHostContacts(pipeline === "hosts" ? record?.id || null : null, reloadTick);
  const [historyTick, setHistoryTick] = useState(0);
  const [sendFlow, setSendFlow] = useState(false); // #4847 S4: Send a flow
  const [bookFor, setBookFor] = useState(false); // #4847 S4b: Book it for them
  // #4847 P9: Thread focuses History's one composer (LogForm opens on Note).
  const focusNote = () => { setLogOpen({ call: false }); };

  // The latest values, for code that runs later (a close, an unmount).
  const live = useRef({ drafts, unsent, record, discarded: false });
  useEffect(() => {
    live.current = { ...live.current, drafts, unsent, record };
  }, [drafts, unsent, record]);

  useEffect(() => {
    if (!focusField || !record) return undefined;
    // #4270 W2: a field folded under Details opens it first.
    const t = setTimeout(() => {
      const target = document.getElementById(`${uid}-${focusField}`);
      const fold = target?.closest?.("details");
      if (fold && !fold.open) fold.open = true;
      target?.focus();
    }, 60);
    return () => clearTimeout(t);
  }, [focusField, record?.id, uid]); // eslint-disable-line react-hooks/exhaustive-deps

  const markMissing = useCallback(() => {
    live.current.discarded = true;
    setEdits({ drafts: {}, unsent: {} });
    setDetail({ id: recordId, status: "missing", data: null, message: "" });
    pipe.dropRecord(recordId);
  }, [recordId, pipe]);

  /** Keep the text and say so, for an edit that failed after the card went away. */
  const keepForLater = useCallback(
    (entries, name) => {
      if (entries.length === 0) return;
      const kept = { ...(leftUnsent.get(recordId) || {}) };
      for (const e of entries) kept[e.key] = e.value;
      leftUnsent.set(recordId, kept);
      const labels = Object.keys(kept).map((k) => fieldLabel(k, pipeline)).join(", ");
      addToast({
        variant: "error",
        title: `Changes to ${name} weren't saved`,
        description: `${labels}. What you typed is kept: open the card to send it again.`,
        action: {
          label: "Open the card",
          onClick: () => {
            // In the Brand group panel the card opens there again; elsewhere on its page.
            if (typeof onOpenSide === "function") onOpenSide(pipeline === "creators" ? "creator" : "host", recordId);
            else window.location.hash = buildCrmHash(pipeline, { card: recordId });
          },
        },
      });
    },
    [recordId, pipeline, addToast, onOpenSide]
  );

  // Saves that are on their way to the server, by field: key -> { value,
  // promise }. Closing a card while a field is still saving must wait for that
  // answer, not send the same value a second time.
  const inFlight = useRef(new Map());

  /** Send one field to the server. Returns true when the server took it. */
  const sendField = useCallback(
    async (key, value) => {
      const before = live.current.record;
      if (!before) return false;
      setEdits((e) => {
        const nextUnsent = { ...e.unsent };
        delete nextUnsent[key];
        return { drafts: { ...e.drafts, [key]: value }, unsent: nextUnsent };
      });
      setSavingCount((n) => n + 1);
      try {
        let res;
        if (key === "owners") {
          res = await pipe.setOwners(before.id, value);
        } else {
          let sent = value === "" ? null : value;
          if (key === "followers" && sent !== null) sent = Number(sent);
          res = await pipe.update(before.id, { [key]: sent });
        }
        if (!mounted.current) return true;
        setEdits((e) => {
          if (e.drafts[key] !== value) return e;
          const nextDrafts = { ...e.drafts };
          delete nextDrafts[key];
          return { drafts: nextDrafts, unsent: e.unsent };
        });
        setSavedAt(clockTime());
        if (key === "brand_id" || key === "place_pool_id") {
          if (res.moved_to === "live") {
            addToast({ variant: "success", title: `Linked. ${res.record.name} moved to Live.` });
          } else if (res.moved_to === "onboarded" && before.stage === "live") {
            addToast({
              variant: "warning",
              title: `${res.record.name} moved back to Onboarded`,
              description: "It is no longer linked to a brand with a public listing. Live sets itself again once it is.",
            });
          } else if (res.moved_to === "onboarded") {
            addToast({ variant: "success", title: `Linked. ${res.record.name} moved to Onboarded.` });
          }
          setReloadTick((n) => n + 1);
        }
        return true;
      } catch (err) {
        if (!mounted.current) {
          // The card is gone from the screen: never drop this quietly.
          if (err?.token !== "not_found") keepForLater([{ key, value }], before.name);
          return false;
        }
        if (err?.token === "not_found") {
          markMissing();
          return false;
        }
        setEdits((e) => ({
          drafts: e.drafts,
          unsent: {
            ...e.unsent,
            [key]: { value, message: errorWords(err), existingId: err?.token === "duplicate_name" ? err.detail : "" },
          },
        }));
        return false;
      } finally {
        if (mounted.current) setSavingCount((n) => Math.max(0, n - 1));
      }
    },
    [pipe, addToast, markMissing, keepForLater]
  );

  /**
   * Save the identifiers or the contact rule (each is saved the moment it is
   * changed, with its own answer). Resolves to { ok } or to the server's
   * sentence, with the record that already holds a contact detail when the
   * answer names one.
   */
  const saveExtra = useCallback(
    async (changes) => {
      const before = live.current.record;
      if (!before) return { message: "This card is no longer here." };
      setSavingCount((n) => n + 1);
      try {
        await pipe.update(before.id, changes);
        if (mounted.current) setSavedAt(clockTime());
        return { ok: true };
      } catch (err) {
        if (err?.token === "not_found" && mounted.current) markMissing();
        return { message: errorWords(err), existingId: err?.token === "duplicate_identifier" ? err.detail || "" : "" };
      } finally {
        if (mounted.current) setSavingCount((n) => Math.max(0, n - 1));
      }
    },
    [pipe, markMissing]
  );

  /** Save one field. Returns true when the server took it. */
  const save = useCallback(
    (key, value) => {
      const promise = sendField(key, value);
      const entry = { value, promise };
      inFlight.current.set(key, entry);
      promise.finally(() => {
        if (inFlight.current.get(key) === entry) inFlight.current.delete(key);
      });
      return promise;
    },
    [sendField]
  );

  const dropDraft = (key) =>
    setEdits((e) => {
      if (!Object.hasOwn(e.drafts, key) && !Object.hasOwn(e.unsent, key)) return e;
      const nextDrafts = { ...e.drafts };
      const nextUnsent = { ...e.unsent };
      delete nextDrafts[key];
      delete nextUnsent[key];
      return { drafts: nextDrafts, unsent: nextUnsent };
    });

  /** Check a typed value and send it. Returns true when nothing is left unsent for this field. */
  const commitValue = useCallback(
    async (key, typed) => {
      const rec = live.current.record;
      if (!rec) return false;
      const was = rec[key] === null || rec[key] === undefined ? "" : String(rec[key]);
      if (key === "name" && typed === "") {
        dropDraft("name");
        setNameNote("A name can't be empty, so the old one was kept.");
        return true;
      }
      if (key === "followers" && typed !== "" && !/^\d{1,9}$/.test(typed)) {
        setEdits((e) => ({
          drafts: { ...e.drafts, [key]: typed },
          unsent: { ...e.unsent, [key]: { value: typed, message: "Followers must be a whole number, 0 or more.", local: true } },
        }));
        return false;
      }
      if (typed === was) {
        dropDraft(key);
        return true;
      }
      return save(key, typed);
    },
    [save]
  );

  const commitText = (key) => {
    if (!Object.hasOwn(drafts, key)) return;
    commitValue(key, normalizeTyped(key, drafts[key]));
  };

  /**
   * Send EVERYTHING that has not reached the server: every field whose save
   * failed and anything typed and not yet sent. True when nothing is left.
   */
  const sendAll = useCallback(async () => {
    const { drafts: d, unsent: u, record: rec } = live.current;
    let ok = true;
    for (const edit of editsToSend(d, rec, u)) {
      const typed = TEXT_FIELDS.includes(edit.key);
      const value = typed ? normalizeTyped(edit.key, edit.value) : edit.value;
      const flying = inFlight.current.get(edit.key);
      let sent;
      if (flying && sameValue(flying.value, value)) {
        // This very value is already on its way: use that answer. Sending it
        // again would write the field (and its history) twice.
        sent = await flying.promise;
      } else {
        // A different value for a field that is mid-save goes after it.
        if (flying) await flying.promise;
        // Typed fields are checked again (a blank name, a non-number); the
        // rest are sent as they are.
        sent = typed ? await commitValue(edit.key, value) : await save(edit.key, value);
      }
      if (!sent) ok = false;
    }
    return ok;
  }, [save, commitValue]);

  const dirty = hasUnsavedEdits({ saving: savingCount, drafts, record, unsent });
  useEffect(() => {
    onDirtyChange?.(recordId, dirty);
  }, [recordId, dirty, onDirtyChange]);

  // What the page can ask of this card before it lets it go.
  useImperativeHandle(
    guardRef,
    () => ({
      id: recordId,
      /** Send what is unsent. False (and the card says why) when something still is. */
      flush: async () => {
        const ok = await sendAll();
        if (mounted.current) setCloseBlocked(!ok);
        return ok;
      },
      discard: () => {
        live.current.discarded = true;
        leftUnsent.delete(recordId);
        if (mounted.current) setEdits({ drafts: {}, unsent: {} });
      },
    }),
    [recordId, sendAll]
  );

  // The card is leaving the screen with something unsent (the person went to
  // another page): keep the text and say so.
  useEffect(
    () => () => {
      onDirtyChange?.(recordId, false);
      // Decided a tick later, and only if the card really is gone: React's
      // development mode runs every cleanup once on a card that stays.
      setTimeout(() => {
        if (mounted.current) return;
        const { drafts: d, unsent: u, record: rec, discarded } = live.current;
        if (discarded || !rec) return;
        const left = editsToSend(d, rec, u);
        if (left.length > 0) keepForLater(left, rec.name);
      }, 0);
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const val = (key) => {
    if (Object.hasOwn(drafts, key)) return drafts[key];
    const v = record?.[key];
    return v === null || v === undefined ? "" : String(v);
  };
  const setDraft = (key, value) => {
    setEdits((e) => {
      const nextUnsent = { ...e.unsent };
      // Typing again in a field that failed: it is "typed, not sent" again.
      delete nextUnsent[key];
      return { drafts: { ...e.drafts, [key]: value }, unsent: nextUnsent };
    });
    if (key === "name") setNameNote("");
  };

  const textProps = (key) => ({
    id: fid(key),
    value: val(key),
    disabled: locked,
    onChange: (e) => setDraft(key, e.target.value),
    onBlur: () => commitText(key),
    onKeyDown: (e) => {
      if (e.key === "Enter") e.currentTarget.blur();
    },
    className: CONTROL_CLASS,
  });
  const selectProps = (key) => ({
    id: fid(key),
    value: val(key),
    disabled: locked,
    onChange: (e) => save(key, e.target.value),
  });
  const fieldError = (key) => (Object.hasOwn(unsent, key) ? unsent[key].message : "");

  /** #4571 W3: owners and watchers in one step (crm_record_set_people). */
  const savePeople = async (owners, watchers, words) => {
    if (!record || peopleBusy) return;
    setPeopleBusy(true);
    try {
      const res = await setRecordPeople(record.id, owners, watchers, record.updated_at || null);
      if (res?.record) applyRecord(res.record);
      if (mounted.current) { setSavedAt(clockTime()); addToast({ variant: "success", title: words }); }
    } catch (err) {
      if (err?.token === "not_found") markMissing();
      else addToast({ variant: "error", title: "People not changed", description: errorWords(err) });
    } finally {
      if (mounted.current) setPeopleBusy(false);
    }
  };

  /** #4571 W3: a handle's follower count, as a person read it. */
  const saveFollowers = async (item, typed) => {
    const t = String(typed || "").trim();
    if (t !== "" && !/^\d{1,9}$/.test(t)) { addToast({ variant: "error", title: "Followers must be a whole number, 0 or more." }); return; }
    try {
      const res = await setFollowers(item.id, t === "" ? null : Number(t));
      if (res?.record) applyRecord(res.record);
      addToast({ variant: "success", title: t === "" ? "Follower count cleared" : "Follower count saved" });
    } catch (err) {
      addToast({ variant: "error", title: "Follower count not saved", description: errorWords(err) });
    }
  };

  const submitLog = async (entry, requestKey) => {
    try {
      const res = await pipe.log(record.id, entry, requestKey);
      if (mounted.current) {
        setDetail((d) =>
          d.id === recordId && d.data
            ? { ...d, data: { ...d.data, activity: [res.activity, ...(d.data.activity || []).filter((a) => a.id !== res.activity.id)] } }
            : d
        );
        addToast({ variant: "success", title: "Added to History" });
        setWorkTick((n) => n + 1);
        setHistoryTick((n) => n + 1); // #4847 P9: the new note or touch shows in History at once
      }
      // #4571 W2: the answer goes back to the form (a call's suggested next step).
      return { ok: true, result: res };
    } catch (err) {
      if (err?.token === "not_found") markMissing();
      return { ok: false, message: errorWords(err), retryable: err?.token === "network" || err?.token === "unknown" };
    }
  };

  // Keyboard: focus goes INTO the delete question, and back to the button that
  // asked when the answer is Keep.
  const askedRef = useRef(false);
  useEffect(() => {
    if (confirmDelete) {
      askedRef.current = true;
      keepRef.current?.focus();
    } else if (askedRef.current) {
      askedRef.current = false;
      askDeleteRef.current?.focus();
    }
  }, [confirmDelete]);

  const doDelete = async () => {
    setDeleting(true);
    const ok = await onDelete(record);
    if (mounted.current) {
      setDeleting(false);
      if (!ok) setConfirmDelete(false);
    }
  };

  const closeWithoutSaving = () => {
    live.current.discarded = true;
    leftUnsent.delete(recordId);
    setEdits({ drafts: {}, unsent: {} });
    setCloseBlocked(false);
    onDirtyChange?.(recordId, false);
    onClose();
  };

  const plural = def.label;
  const singular = def.singular;

  // ── States with no card to show ──────────────────────────────────────────
  if (!record) {
    const title =
      current.status === "missing"
        ? `That ${singular} is no longer here.`
        : current.status === "error"
          ? `Couldn't open this ${singular}`
          : `Opening ${singular}`;
    return (
      <Drawer open onClose={onClose} title={title}>
        {current.status === "loading" && (
          <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading">
            <Skeleton height={40} />
            <div className="grid grid-cols-2 gap-3">
              <Skeleton height={40} />
              <Skeleton height={40} />
              <Skeleton height={40} />
              <Skeleton height={40} />
            </div>
            <Skeleton height={72} />
            <Skeleton height={14} width="60%" />
          </div>
        )}
        {current.status === "missing" && (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-[var(--color-text-secondary)]">
              It may have been deleted, or this link is for something that was never in {plural}.
            </p>
            <Button variant="primary" onClick={onClose}>
              Back to {plural}
            </Button>
          </div>
        )}
        {current.status === "error" && (
          <div className="flex flex-col items-start gap-3" role="alert">
            <p className="text-sm text-[var(--color-text-secondary)]">{current.message}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => setReloadTick((n) => n + 1)}>
                Try again
              </Button>
              <Button variant="secondary" onClick={onClose}>
                Back to {plural}
              </Button>
            </div>
          </div>
        )}
      </Drawer>
    );
  }

  // #4270 W2: a deep link to a host field opens Details before focusing it.
  const fillIn = (what) => {
    // Seth 11 Dec: a host's ICP is set from the header's ICP chip.
    if (what === "region" && pipeline === "hosts") {
      const chip = document.querySelector('[data-popover-button="header-region"]');
      chip?.scrollIntoView?.({ block: "center" }); chip?.click?.(); return;
    }
    if (what === "contact" && pipeline === "hosts") {
      // #4847 B1: Contacts edits in place (components/crm/HostContacts).
      const edit = bodyRef.current?.querySelector?.("[data-host-contacts] [data-contacts-edit-open]");
      edit?.scrollIntoView?.({ block: "center" }); edit?.click?.();
      return;
    }
    if (what === "type" && pipeline === "hosts") {
      const chip = document.querySelector('[data-popover-button="header-icp"]');
      chip?.scrollIntoView?.({ block: "center" }); chip?.click?.(); return;
    }
    const target = document.getElementById(fid(what === "type" ? "icp" : what === "region" ? "region_id" : "contact"));
    const fold = target?.closest?.("details") || detailsRef.current;
    if (fold && !fold.open) fold.open = true;
    target?.scrollIntoView?.({ block: "center" });
    target?.focus?.();
  };

  // ── The card ─────────────────────────────────────────────────────────────
  const pending = pipe.pendingIds.has(record.id);
  const next = nextStage(def, record);
  const closing = terminalStage(def);
  const here = stageDef(def, record.stage);
  const isHosts = pipeline === "hosts";
  const keepsAgreement = stageNeedsSignedAgreement(def, record.stage);
  const opt = (list) => (list || []).map((o) => ({ value: o.id, label: o.label }));
  const regionOptions = (config.regions || []).map((r) => ({
    value: r.id,
    label: r.is_live ? r.name : `${r.name} (not live yet)`,
  }));
  if (record.region_id && !regionOptions.some((r) => r.value === record.region_id)) {
    regionOptions.push({ value: record.region_id, label: "A region no longer in the list" });
  }
  regionOptions.push({ value: MISSING_CITY, label: MISSING_CITY_LABEL });
  const rule = contactRuleView(record, config.team);
  const stageOptions = def.stages.filter((s) => s.id === record.stage || (!s.legacy && s.kind !== "state")).map((s) => ({
    value: s.id,
    label: s.label,
    disabled: s.id !== record.stage && (!!s.auto || (!!here?.auto && !s.terminal) || demoLocked(def, record, s.id)),
    locked: s.id !== record.stage && demoLocked(def, record, s.id),
  }));
  // #4571 rework: the next stage needs a linked demo first; offer the gate action instead.
  let stageHelp = "";
  if (here?.auto) stageHelp = MOVE_BLOCK_COPY.stage_is_live;
  else if (isHosts) stageHelp = "Live sets itself when the linked brand has a public listing.";
  else if (record.agreement !== "signed" && !here?.terminal) stageHelp = "Booked and Posted need the agreement marked as signed.";

  const where = [(def.icps || []).find((i) => i.id === record.icp)?.label, (config.regions || []).find((r) => r.id === record.region_id)?.name].filter(Boolean).join(" · ") || "No type or region yet";
  const signGate = !!next && moveBlocker(def, record, next.id)?.token === "agreement_required";
  const line = saveLine({ saving: savingCount, drafts, record, unsent, savedAt });
  const names = line.keys.map((k) => fieldLabel(k, pipeline)).join(", ");
  const canRetry = line.kind === "unsent" && line.keys.some((k) => !unsent[k]?.local);
  const duplicate = Object.values(unsent).find((u) => u.existingId) || null;
  const noOwner = isHosts && !(record.owners || []).length;
  const missing = isHosts ? hostMissing(record) : [];
  const header = (
    <div className="min-w-0">
      {/* Seth 11 Dec: problems sit in one quiet strip at the very top of the panel, not a box further down. */}
      {(noOwner || missing.length > 0) && (
        <div role="status" aria-label="Needs attention" data-needs-attention="" data-jump="attention" data-help="Things this card is missing. Until they are filled in, the card is left out of filters, reports and some automations."
          className="mb-2 flex min-w-0 flex-col divide-y divide-[var(--color-warning-500)]/15 rounded-lg bg-[var(--color-warning-50)] text-[12.5px]">
          {missing.length > 0 && (
            <div className="flex min-w-0 items-center gap-2 py-1 pl-2.5 pr-1">
              <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--color-warning-700)]" />
              <span className="min-w-0 flex-1 truncate" title={`Filters and reports miss this ${singular} until it is filled in.`}>
                <b className="font-semibold text-[var(--color-warning-700)]">Missing {missing.map((m) => (m === "type" ? "ICP" : m)).join(", ")}</b>
                <span className="text-[var(--color-text-secondary)]"> · not in filters or reports yet</span>
              </span>
              <button type="button" disabled={locked} onClick={() => fillIn(missing[0])}
                className="h-7 shrink-0 whitespace-nowrap rounded-md px-2 font-semibold text-[var(--color-warning-700)] hover:bg-[var(--color-warning-500)]/10 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] max-sm:h-11">Fill in</button>
            </div>
          )}
          {noOwner && (
            <div className="flex min-w-0 items-center gap-2 py-1 pl-2.5 pr-1">
              <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--color-warning-700)]" />
              <span className="min-w-0 flex-1 truncate"><b className="font-semibold text-[var(--color-warning-700)]">No owner</b><span className="text-[var(--color-text-secondary)]"> · nobody follows up</span></span>
              {config.me?.email && <button type="button" disabled={locked} onClick={() => { const mine = String(config.me?.email || "").toLowerCase(); if (mine) save("owners", [...new Set([...(record.owners || []), mine])].sort()); }}
                className="h-7 shrink-0 whitespace-nowrap rounded-md px-2 font-semibold text-[var(--color-warning-700)] hover:bg-[var(--color-warning-500)]/10 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] max-sm:h-11">Assign to me</button>}
            </div>
          )}
        </div>
      )}
      <div className="flex min-w-0 items-center gap-1">
        <input
        id={fid("name")}
        aria-label="Name"
        placeholder={isHosts ? (record.person_known === false ? "Business name" : "Their name") : undefined}
        title={isHosts ? (record.person_known === false ? "The business, until you add the person" : "The person this card is about") : undefined}
        type="text"
        maxLength={160}
        value={val("name")}
        disabled={locked}
        onChange={(e) => setDraft("name", e.target.value)}
        onBlur={() => commitText("name")}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className="h-10 min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 text-lg font-semibold text-[var(--color-text-primary)] outline-none transition-colors duration-150 hover:border-[var(--gray-300)] focus:border-[var(--color-brand-500)] focus:ring-2 focus:ring-[var(--color-brand-100)] disabled:cursor-not-allowed disabled:opacity-70"
      />
        <span data-header-people="" className="flex shrink-0 items-center gap-0.5">
        {isHosts && <HeaderOwnersIcp record={record} pipeline={pipeline} def={def} config={config} team={directory.people || config.team} part="owners" onChanged={() => { setReloadTick((n) => n + 1); pipe.refetch?.({ quiet: true }); }} />}
        <Popover label="Watching" align="right" width="w-72" dataAttr="header-watchers" help="Watchers hear about stage moves and see calls on this card, without owning the follow-up."
          button={<span className="inline-flex items-center gap-1 text-[12.5px]"><Eye aria-hidden="true" className="h-3.5 w-3.5" />{(record.watchers || []).length || ""}<span className="sr-only">Watching</span></span>}
          buttonClassName="inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-1.5 text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] max-sm:h-11">
          {() => (
            <div className="flex flex-col gap-1.5 p-2">
              <p className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Watching</p>
              <PeopleField id={fid("watchers")} label="Watching" hideLabel fitMenu value={record.watchers || []} team={directory.people || config.team} me={directory.me}
                exclude={record.owners || []} min={0} max={10} minWords={lastWatcherWords} hint={WATCHERS_HINT}
                disabled={locked} busy={peopleBusy}
                onChange={(nextWatchers) => savePeople(record.owners || [], nextWatchers, "Watchers changed. They hear about stage moves and see calls.")} />
              {!isHosts && (<>
                <p className="pt-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Owners</p>
                <PeopleField id={fid("owners")} label="Owners" hideLabel fitMenu value={record.owners || []} team={directory.people || config.team} me={directory.me}
                  exclude={record.watchers || []} min={(record.owners || []).length ? 1 : 0} max={10} minWords={lastOwnerWords} hint={OWNERS_HINT}
                  disabled={locked} busy={peopleBusy}
                  onChange={(nextOwners) => savePeople(nextOwners, record.watchers || [], "Owners changed")} />
              </>)}
            </div>
          )}
        </Popover>
        </span>
      </div>
      {/* #4847 M29: a host card is a person; their business (or "Add the person") sits under the name. */}
      {isHosts && <PersonLine record={{ ...record, pipeline }} disabled={locked || pending} onChanged={() => { setReloadTick((n) => n + 1); pipe.refetch?.({ quiet: true }); }} />}
      {/* Seth 11 Dec (designer pass): one quiet meta line under the name; the grade is the only pill. */}
      <p data-record-crumbs="" className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-2 text-[12.5px] leading-5 text-[var(--color-text-tertiary)]">
        <span data-help="The lead grade from the grading questions. A and B get a call first, C gets the self-serve walkthrough. Not graded means the questions are not answered yet; set them up under Grading."><GradeDisc grade={record.grade} /></span>
        {[plural, record.source ? (SOURCE_WORDS[record.source] || record.source) : null, ...(isHosts ? [] : where !== "No type or region yet" ? where.split(" · ") : [])]
          .filter(Boolean).map((w, i) => <span key={`${w}-${i}`} data-help={i === 0 ? `The pipeline this card is in. Its stages, automations and grading belong to ${plural}.` : w === (SOURCE_WORDS[record.source] || record.source) ? "Where this card came from. Place pool: found in Mingla's Google Places list. Form or Ad: the host signed up through one. Each source can start its own automations." : "The host's city. It picks the call script, calling hours and who gets the lead in rotation."} className="inline-flex items-center gap-1.5 whitespace-nowrap">{i > 0 && <span aria-hidden="true">·</span>}<span className={i === 0 ? "font-semibold text-[var(--color-text-secondary)]" : ""}>{w}</span></span>)}
        {isHosts && (
          <Popover label="Region" align="left" width="w-60" dataAttr="header-region"
            help="The host's city. It picks the call script, calling hours and who gets the lead in rotation."
            button={(config.regions || []).find((r) => r.id === record.region_id)?.name ? <span className="whitespace-nowrap">· {(config.regions || []).find((r) => r.id === record.region_id).name}</span> : <span className="whitespace-nowrap font-semibold text-[var(--color-warning-700)]">· No city</span>}
            buttonClassName="inline-flex h-6 items-center rounded-md px-1 text-[12.5px] hover:bg-[var(--gray-100)]">
            {(close) => (
              <div className="flex max-h-72 flex-col overflow-y-auto">
                {regionOptions.map((o) => (
                  <button key={o.value} type="button" disabled={locked || o.value === record.region_id}
                    onClick={() => { close(); if (o.value === MISSING_CITY) setCityMissing(true); else save("region_id", o.value); }}
                    className="flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-[var(--gray-50)] disabled:cursor-default">
                    <span className="w-3">{o.value === record.region_id ? "✓" : ""}</span>{o.label}
                  </button>
                ))}
              </div>
            )}
          </Popover>
        )}
        {!isHosts && where === "No type or region yet" && <span className="whitespace-nowrap font-semibold text-[var(--color-warning-700)]">· No type or region yet</span>}
        {isHosts ? (
          <HeaderOwnersIcp record={record} pipeline={pipeline} def={def} config={config} team={directory.people || config.team} onChanged={() => { setReloadTick((n) => n + 1); pipe.refetch?.({ quiet: true }); }}  part="meta" />
        ) : null}
        {/* Seth 12 Dec: On Mingla is a header pill; it opens the brand link. #4847 M27: every brand and place. */}
        {isHosts ? (
          <Popover label={onMinglaLabel(current.data?.links, record)} align="left" width="w-80" dataAttr="header-on-mingla"
            help={onMinglaHelp(current.data?.links, record)}
            button={<span>{onMinglaLabel(current.data?.links, record)}</span>}
            buttonClassName={`inline-flex h-6 items-center whitespace-nowrap rounded-full border px-2 text-[12px] font-semibold ${brandCount(current.data?.links, record) ? "border-transparent bg-[var(--color-success-50)] text-[var(--color-success-700)]" : "border-[var(--gray-300)] text-[var(--color-text-tertiary)]"}`}>
            {() => (
              <div data-host-section="brand-link" className="flex max-h-[min(70vh,32rem)] min-w-0 flex-col gap-2 overflow-y-auto overscroll-contain p-1">
                <MinglaLinkField record={record} links={current.data?.links} disabled={locked} saving={savingCount > 0 || !!linkBusy} busy={linkBusy}
                  startOpen={!record.brand_id && !(current.data?.links || []).length}
                  onAdd={(kind, row) => runLink(`add:${row.id}`, () => addCardLink(record.id, kind, row.id), `Linked ${row.name}`)}
                  onSetMain={(l) => runLink(l.id, () => setMainCardLink(record.id, l.id), `${l.name} is the main ${l.kind}`)}
                  onRemove={(l, why) => runLink(l.id, () => removeCardLink(record.id, l.id, why), `Removed ${l.name || "the link"}`)} />
                {(fieldError("brand_id") || fieldError("place_pool_id")) && <p role="alert" className="text-xs text-[var(--color-error-700)]">{fieldError("brand_id") || fieldError("place_pool_id")}</p>}
              </div>
            )}
          </Popover>
        ) : (
          <span data-header-owners="" className="ml-auto inline-flex min-h-7 items-center px-1">
            <OwnerFaces emails={(record.owners || []).map((o) => (typeof o === "string" ? o : o.email))} team={directory.people || config.team} max={3} />
          </span>
        )}
        {/* #4847 M27: possible duplicates of this card (Open, Merge…, Not a duplicate). */}
        {!record.archived_at && (
          <DuplicateFlag record={record} duplicates={current.data?.duplicates} disabled={locked || pending}
            onMerge={(pick) => setHygieneAsk({ mode: "merge", tick: Date.now(), pick })}
            onChanged={() => setReloadTick((n) => n + 1)} />
        )}
      </p>
      {/* Seth 11 Dec: spelled out in full, never cut off. */}
      {(() => {
        const c = record?.cadence;
        const roundLine = c && Number.isFinite(Number(c.round)) && Number.isFinite(Number(c.of))
          ? `Outreach round ${c.round} of ${c.of}${Array.isArray(c.steps) && c.steps.length ? `: ${c.steps.join(", ")}` : ""}`
          : "";
        const t = record?.last_touch;
        const via = t?.channel === "phone" ? "a call" : t?.channel === "whatsapp" ? "WhatsApp" : t?.channel ? String(t.channel).replace(/_/g, " ") : "";
        const touchLine = t?.at ? `Last contact: ${[t.actor_name, via && `by ${via}`].filter(Boolean).join(" ")}, ${relativeTime(t.at)}` : "Not contacted yet";
        return (
          <div data-header-cadence="" className="flex flex-col px-2 text-[12px] leading-[18px] text-[var(--color-text-tertiary)]">
            {roundLine && <span data-help="Each new host gets up to 6 rounds of outreach. A round is one call and one email; the next round is queued in Next up when this one is done.">{roundLine}</span>}
            <span data-help="Who last reached this host, how, and when. Calls, WhatsApps, emails and logged touches all count. A reply from them stops running emails.">{touchLine}</span>
          </div>
        );
      })()}
      <div className={`flex flex-wrap items-center gap-2 px-2 text-xs ${line.kind === "idle" ? "sr-only" : "min-h-7"}`} aria-live="polite">
        {line.kind === "saving" ? (
          <span className="text-[var(--color-text-tertiary)]">{holding ? "Saving before closing…" : "Saving…"}</span>
        ) : line.kind === "unsent" ? (
          <>
            <span className="font-semibold text-[var(--color-error-700)]">Not saved: {names}</span>
            {canRetry && (
              <Button variant="secondary" size="sm" className="max-sm:h-11" disabled={locked} onClick={sendAll}>
                Try again
              </Button>
            )}
          </>
        ) : line.kind === "pending" ? (
          <span className="text-[var(--color-text-tertiary)]">
            {names} not saved yet. It saves when you leave the field.
          </span>
        ) : line.kind === "saved" ? (
          <span className="text-[var(--color-success-700)]">Saved · {savedAt}</span>
        ) : (
          <span className="text-[var(--color-text-tertiary)]">Changes save as you make them</span>
        )}
      </div>
      {line.kind === "unsent" && (
        <p role="alert" className="px-2 text-xs text-[var(--color-error-700)]">
          {line.keys.length === 1 ? unsent[line.keys[0]].message : "What you typed is still here. Try again sends all of it."}{" "}
          {duplicate && (
            <button
              type="button"
              className="cursor-pointer font-semibold underline"
              onClick={() => onOpenCard(duplicate.existingId)}
            >
              Open it
            </button>
          )}
        </p>
      )}
      {closeBlocked && line.kind !== "saved" && line.kind !== "idle" && line.kind !== "saving" && (
        <div
          role="alert"
          className="mx-2 mt-2 flex flex-col gap-2 rounded-lg bg-[var(--color-warning-50)] px-3 py-2 text-xs text-[var(--color-warning-700)]"
        >
          <span>
            The card stayed open because {names} {line.keys.length === 1 ? "isn't" : "aren't"} saved. What you typed is still here.
          </span>
          <span className="flex flex-wrap gap-2">
            {canRetry && (
              <Button variant="secondary" size="sm" className="max-sm:h-11" disabled={locked} onClick={sendAll}>
                Try again
              </Button>
            )}
            <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={closeWithoutSaving}>
              Close without saving
            </Button>
          </span>
        </div>
      )}
      {nameNote && <p className="px-2 text-xs text-[var(--color-text-tertiary)]">{nameNote}</p>}
      {/* #4571 design v5: Stage, the one next move, Log call, Thread and ⋯ on ONE row. */}
      <Modal open={!!logOpen} onClose={() => setLogOpen(null)} title="Log activity" size="sm">
        <div ref={logRef} data-record-section="log" className="flex min-w-0 flex-col gap-3 px-6 pb-6 pt-4">
          <LogForm key={`${record.id}-${logOpen?.call ? callTick : "n"}`} record={record} config={config} def={def} disabled={locked} onSubmit={submitLog} callTick={logOpen?.call ? callTick : 0} onDone={() => setLogOpen(null)}
            notice={<RecentTouchNotice key={`signals-${record.id}`} record={record} online={online} />} />
        </div>
      </Modal>
      <StageMoveConfirm ask={stageAsk} record={record} pipeline={pipeline} def={def}
        onCancel={() => setStageAsk(null)}
        onConfirm={(to) => { setStageAsk(null); onRequestMove(record, to); }}
        onMovedQuietly={() => { setStageAsk(null); setReloadTick((n) => n + 1); pipe.refetch?.({ quiet: true }); }} />
      <div data-record-section="stage" className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-2">
        {/* Seth 11 Dec: one stage dropdown. Every stage in order; the next one is marked; locked ones say what unlocks them. */}
        <span data-stage-control="" data-help={`Where this card is in the ${plural} pipeline. Pick a stage to move it; you see what automations start before it moves. ${stageHelp || ""}`.trim()} className="inline-flex h-8 max-sm:h-11 shrink-0 items-stretch rounded-lg border border-[var(--color-border-default,var(--gray-200))] [&>span>button]:rounded-lg">
        <PropChip bare label="Stage" value={<span className="inline-flex items-center gap-1.5">{here?.label || record.stage}<ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-[var(--color-text-tertiary)]" /></span>} disabled={locked || pending} width="w-64">
          {(closeIt) => (
            <div className="flex flex-col">
              <p className="px-2 pb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">{plural} stages</p>
              {stageOptions.map((o) => {
                const current = o.value === record.stage;
                const isNext = next && o.value === next.id;
                const gate = o.locked ? () => { closeIt(); const box = demosRef.current; box?.scrollIntoView?.({ block: "center" }); box?.querySelector?.("a, button")?.focus?.(); }
                  : isNext && signGate ? () => { closeIt(); const box = document.getElementById(fid("agreement")); box?.scrollIntoView?.({ block: "center" }); box?.focus?.(); } : null;
                return (
                  <button key={o.value} type="button" disabled={current || (o.disabled && !gate)} aria-current={current ? "true" : undefined}
                    onClick={() => { if (gate) { gate(); return; } closeIt(); setStageAsk({ to: o.value, tick: Date.now() }); }}
                    className={`flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-[var(--gray-50)] disabled:cursor-default ${current ? "font-semibold" : ""} ${o.disabled && !gate && !current ? "opacity-50" : ""}`}>
                    <span className="w-3.5 shrink-0">{current ? "✓" : gate ? <Lock aria-hidden="true" className="h-3 w-3" /> : ""}</span>
                    <span className="min-w-0 flex-1">{o.label}{o.locked ? <span className="block text-[11.5px] font-normal text-[var(--color-text-tertiary)]">{demoLockWords(o.value)}</span> : isNext && signGate ? <span className="block text-[11.5px] font-normal text-[var(--color-text-tertiary)]">Mark the agreement signed first</span> : null}</span>
                    {isNext && !gate && <span className="shrink-0 rounded-full bg-[var(--gray-100)] px-1.5 text-[11px] font-semibold text-[var(--color-text-secondary)]">Next</span>}
                  </button>
                );
              })}
            </div>
          )}
        </PropChip>
        </span>
        <span data-header-actions="" className="ml-auto flex shrink-0 items-center gap-0.5">
        <HeaderContactIcons record={record} pipeline={pipeline} onChanged={() => setReloadTick((n) => n + 1)} />
        <Button variant="secondary" size="sm" className="!h-8 shrink-0 gap-1 !px-2.5 max-sm:!h-11" icon={NotebookPen} data-thread-button="" aria-label="Log activity" data-help="Log anything that happened with this host: a note for the team, a call, a WhatsApp, an Instagram DM, an email or a visit. It all goes into History." onClick={focusNote}>Log</Button>
        <Popover label="More actions" role="menu" align="right" width="w-56" dataAttr="record-more" help="Merge a duplicate, archive the card, or mark it as lost."
          button={<MoreHorizontal aria-hidden="true" className="h-4 w-4" />}
          buttonClassName="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] max-sm:h-11 max-sm:w-11">
          {(close) => (
            <>
              {isHosts && !record.archived_at && <MenuItem disabled={locked || pending} onClick={() => { close(); askSetupSend(record.id); }}>Send setup request…</MenuItem>}
              {!record.archived_at && <MenuItem disabled={locked || pending} onClick={() => { close(); setSendFlow(true); }}>Send a flow…</MenuItem>}
              {!record.archived_at && typeof onOpenSide === "function" && <MenuItem disabled={locked || pending} onClick={() => { close(); onOpenSide("callgrade", record.id); }}>Grade on a call</MenuItem>}
              {isHosts && !record.archived_at && <MenuItem disabled={locked || pending} onClick={() => { close(); setBookFor(true); }}>Book it for them…</MenuItem>}
              {!record.archived_at && <MenuItem disabled={locked || pending} onClick={() => { close(); setHygieneAsk({ mode: "merge", tick: Date.now() }); }}>Merge a duplicate…</MenuItem>}
              {!record.archived_at && <MenuItem disabled={locked || pending} onClick={() => { close(); setHygieneAsk({ mode: "archive", tick: Date.now() }); }}>Archive…</MenuItem>}
              {closing && record.stage !== closing.id && <MenuItem danger disabled={locked || pending} onClick={() => { close(); setStageAsk({ to: closing.id, tick: Date.now() }); }}>Mark as {closing.label.toLowerCase()}…</MenuItem>}
              {record.archived_at && !(closing && record.stage !== closing.id) && <p className="px-2 py-1.5 text-[12.5px] text-[var(--color-text-tertiary)]">This card is archived. Unarchive it below.</p>}
            </>
          )}
        </Popover>
        </span>
      </div>
      {/* Seth 11 Dec: the follow-up action points live in the header: what happens next, when, and who watches. */}
      {["owners"].map((k) => fieldError(k) && <p key={k} role="alert" className="px-2 pt-1 text-xs text-[var(--color-error-700)]">{fieldError(k)}</p>)}
    </div>
  );

  const footer = canDelete ? (
    confirmDelete ? (
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm delete">
        <span className="text-sm text-[var(--color-text-primary)]">Delete for everyone?</span>
        <Button variant="danger" size="sm" className="max-sm:h-11" loading={deleting} disabled={locked} onClick={doDelete}>
          Delete
        </Button>
        <Button ref={keepRef} variant="ghost" size="sm" className="max-sm:h-11" disabled={deleting} onClick={() => setConfirmDelete(false)}>
          Keep
        </Button>
      </div>
    ) : (
      <Button ref={askDeleteRef} variant="ghost" size="sm" className="max-sm:h-11" disabled={locked || pending} onClick={() => setConfirmDelete(true)}>
        Delete
      </Button>
    )
  ) : null; // Seth 11 Dec: Lost lives in the ⋯ menu only; Park is the everyday "not now".

  return (
    <Drawer open onClose={onClose} title={record.name} header={header} footer={footer} suspended={suspended}>
      {/* The space at the end is as tall as any message shown over the card on
          a phone, so the last fields can always be scrolled clear of it
          (components/ui/Toast.jsx sets --toast-clear). */}
      <div ref={bodyRef} className="flex flex-col gap-5" style={{ paddingBottom: "var(--toast-clear, 0px)" }}>
        {locked && (
          <p className="rounded-lg bg-[var(--color-warning-50)] px-3 py-2 text-xs text-[var(--color-warning-700)]">
            You&apos;re offline. You can read this card, but changes won&apos;t save until you&apos;re back.
          </p>
        )}
        {rule && (
          <p
            role="status"
            className={[
              "flex min-w-0 flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[13px]",
              rule.variant === "error"
                ? "bg-[var(--color-error-50)] text-[var(--color-error-700)]"
                : "bg-[var(--color-warning-50)] text-[var(--color-warning-700)]",
            ].join(" ")}
          >
            <Badge variant={rule.variant}>{rule.label}</Badge>
            <span className="min-w-0 break-words">{rule.banner.slice(rule.label.length).replace(/^ \u00b7 /, "")}</span>
          </p>
        )}
        {/* Seth 13 Dec: a card waiting for review is reviewed right here (the box Work › Review used to open beside its list). */}
        {(pipeline === "hosts" || pipeline === "creators") && <CardReview key={`review:${record.id}:${pipeline}`} recordId={record.id} pipeline={pipeline} embedded onDone={() => setReloadTick((n) => n + 1)} />}
        {/* Seth 12 Dec: Brands, Offerings and Venues sit at the top, just under the header. */}
        {/* #4847 B1 (Seth, 12 Dec): Contacts (Host · Team) just above Brands · Offerings · Venues · Library; the two read
            as one block (12 px apart). The Setup strip sits under the tabbed box (filled in B2). */}
        {isHosts && (
          <div className="flex min-w-0 flex-col gap-3">
            <div data-jump="contacts" className="min-w-0">
              <HostContacts record={record} rule={rule} disabled={locked} contacts={hostContacts} onFollowers={saveFollowers}
                onSaveExtra={saveExtra} identifiersToSend={identifiersToSend} onOpenRecord={onOpenCard} onOpenSide={onOpenSide}
                onChanged={() => { setReloadTick((n) => n + 1); pipe.refetch?.({ quiet: true }); }} />
            </div>
            <div data-jump="brands" className="min-w-0"><HostBrandsOfferings record={record} links={current.data?.links} onOpenSide={onOpenSide} disabled={locked} /></div>
            {/* #4847 B2: the Setup strip (screens 3, 15, 16). */}
            <div data-setup-slot="" className="min-w-0 empty:hidden">
              <SetupStrip record={record} disabled={locked} onOpenSide={onOpenSide} onChanged={() => setReloadTick((n) => n + 1)} />
            </div>
          </div>
        )}
        {/* #4847 S6: Overview is first on the card (pipelines, next step, outcomes, grade, owners and ICP). */}
        <HostOverview record={record} pipeline={pipeline} def={def} config={config} me={config?.me?.email}
          onChanged={() => { setReloadTick((n) => n + 1); pipe.refetch?.({ quiet: true }); }}
          onLog={() => openLogCall()} />
        {/* #4847 M60 (spec 6.3): a Creator Programme member's review lives on their Creators card. */}
        {pipeline === "creators" && <CreatorProgramOnCard recordId={record.id} />}
        {/* #4571 design v5: the reply nudge and archive state first (RecordHygiene; Merge and Archive come from the ⋯ menu). */}
        <RecordHygiene record={record} pipeline={pipeline} disabled={locked || pending} request={hygieneAsk} inMenu
          onChanged={() => { setReloadTick((n) => n + 1); pipe.refetch({ quiet: true }); onHygieneChanged?.(); }}
          onRequestMove={onRequestMove} onOpenCard={onOpenCard} />
        {!isHosts && (
          <section aria-labelledby={fid("deal")} data-record-section="deal" data-jump="deal" className="flex min-w-0 flex-col gap-2">
            <h3 id={fid("deal")} className={H3}>Deal</h3>
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--gray-200)] p-3 sm:grid-cols-2">
              <Field label="Followers" htmlFor={fid("followers")} error={fieldError("followers")}>
                <input type="text" inputMode="numeric" maxLength={9} placeholder="For example 12000" {...textProps("followers")} />
              </Field>
              <Field
                label="Agreement"
                htmlFor={fid("agreement")}
                error={fieldError("agreement")}
                helper={
                  keepsAgreement
                    ? `${here.label} keeps a signed agreement. Move the card back to Negotiating to change it.`
                    : "Mark it Signed before moving to Booked."
                }
              >
                <Select {...selectProps("agreement")} disabled={locked || keepsAgreement} placeholder="None yet" options={opt(config.agreements)} />
              </Field>
              <Field label="Rate" htmlFor={fid("rate")} full error={fieldError("rate")}>
                <input type="text" maxLength={120} placeholder="What they charge, in their words" {...textProps("rate")} />
              </Field>
            </div>
          </section>
        )}
        {!isHosts && (
        <section aria-labelledby={fid("contacts")} data-record-section="contacts" data-jump="contacts" className="flex min-w-0 flex-col gap-2">
          <h3 id={fid("contacts")} className={H3}><span>{isHosts ? "Contacts" : "Handle and reach"} <span className="font-medium text-[var(--color-text-tertiary)]">· {quickLinks(record).length}</span></span></h3>
          {!(isHosts && editContacts && !quickLinks(record).length) && <ContactsList record={record} disabled={locked} onFollowers={saveFollowers} />}
          {isHosts ? (
            editContacts ? (
              <div data-contacts-edit="" className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
                {/* #4847 M29: the person is the card's name (edited at the top), so there is no second "Who you talk to" field. */}
                <IdentifiersField
                  compact
                  value={record.identifiers}
                  disabled={locked}
                  onChange={(list, options) =>
                    saveExtra(
                      options?.allowShared
                        ? { identifiers: identifiersToSend(list), allow_shared_identifier: true }
                        : { identifiers: identifiersToSend(list) }
                    )
                  }
                  onOpenRecord={onOpenCard}
                />
                <ContactRuleField compact record={record} disabled={locked} onSave={saveExtra} />
                <div className="flex items-center justify-end border-t border-[var(--gray-200)] bg-[var(--gray-50)] px-2 py-1.5">
                  <Button variant="secondary" size="sm" className="max-sm:h-11" onClick={() => setEditContacts(false)}>Done</Button>
                </div>
              </div>
            ) : (
              <button type="button" disabled={locked} onClick={() => setEditContacts(true)} data-help="Add or change who to talk to, their numbers, emails and handles, and how often Mingla may contact them."
                className="self-start rounded-md px-1 text-[12.5px] font-semibold text-[var(--color-text-secondary)] underline-offset-2 hover:underline disabled:opacity-50 max-sm:min-h-11">Edit contacts</button>
            )
          ) : (
          <div className="flex flex-wrap gap-1">
            {["Website", "Email", "Phone", "Social"].map((w) => (
              <Button key={w} variant="ghost" size="sm" className="min-h-11 sm:min-h-9" icon={Plus} disabled={locked} onClick={() => fillIn("contact")}>{w}</Button>
            ))}
          </div>
          )}
        </section>
        )}
        {/* #4571 W3: Work for hosts and creators (crm_record_work); Add work item keeps #4270's form; design v5 adds Link existing work and Unlink. */}
        <div data-jump="work" className="min-w-0">
        <HostToDoSection key={`record-work-${record.id}`} record={record} read={work} online={online && !locked}
          onAdded={() => { work.retry(); if (isHosts) hostRead.retry(); }}
          onLinksChanged={() => { work.retry(); if (isHosts) hostRead.retry(); }}
          plan={isHosts ? <div data-jump="plan" className="min-w-0"><HostPlanSection key={`host-plan-${record.id}`} record={record} online={online && !locked} onChanged={() => hostRead.retry()} embedded /></div> : null} />
        </div>
        {/* Seth 12 Dec: Demo and its steps are one compact section; On Mingla is a header pill. */}
        {isHosts && <div ref={demosRef} data-jump="demos" className="min-w-0"><DemosSection record={record} demos={current.data?.demos} scheduleToken={current.data?.schedule_token} disabled={locked || !online} onChanged={() => setReloadTick((n) => n + 1)} /></div>}
        {/* #4847: the Calls box was removed; calls are logged from the header and show in History. */}
        {isHosts && (
          <>
            {/* #4847 B1: the "Brand / Main brand" block is gone: the brands are in the Brands tab, the team in Contacts. */}

          </>
        )}
        {/* #4270 W2: hosts fold contact, ICP, region, channels, contact rule,
            imports, the log form and activity under one Details row. */}
        <div data-jump="details" className="min-w-0">
        <DetailsFold isHosts detailsRef={detailsRef} fid={fid}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!isHosts && (
          <Field label="ICP" htmlFor={fid("icp")} error={fieldError("icp")}>
            <Select {...selectProps("icp")} placeholder="None yet" options={opt(def.icps)} />
          </Field>
          )}
          {!isHosts && (
          <Field label="Region" htmlFor={fid("region_id")} error={fieldError("region_id")}>
            <Select
              {...selectProps("region_id")}
              ref={regionRef}
              placeholder="None yet"
              options={regionOptions}
              onChange={(e) => {
                if (e.target.value === MISSING_CITY) setCityMissing(true);
                else save("region_id", e.target.value);
              }}
            />
          </Field>
          )}
          {cityMissing && (
            <MissingCityLayer
              canAddRegion={!!config.me?.can_add_region}
              onRefresh={onRefreshRegions}
              onClose={() => {
                setCityMissing(false);
                regionRef.current?.focus();
              }}
            />
          )}
          {!isHosts && (<>
          <Field label={isHosts ? "Contact" : "Handle and reach"} htmlFor={fid("contact")} full error={fieldError("contact")}>
            <input type="text" maxLength={300} placeholder="Who to talk to" {...textProps("contact")} />
          </Field>
          <IdentifiersField
            value={record.identifiers}
            disabled={locked}
            onChange={(list, options) =>
              saveExtra(
                options?.allowShared
                  ? { identifiers: identifiersToSend(list), allow_shared_identifier: true }
                  : { identifiers: identifiersToSend(list) }
              )
            }
            onOpenRecord={onOpenCard}
          />
          <ContactRuleField record={record} disabled={locked} onSave={saveExtra} />
          </>)}
        </div>

        {current.data?.imports?.length > 0 && (
          <section
            aria-labelledby={fid("import-history")}
            className="rounded-xl border border-[var(--gray-200)] bg-[var(--gray-50)] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 id={fid("import-history")} className="text-sm font-semibold text-[var(--color-text-primary)]">
                  Imported from ClickUp
                </h3>
                <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">
                  Original cards are kept as read-only context. Work continues here in Mingla.
                </p>
              </div>
              <Badge variant="default">
                {current.data.imports.length} {current.data.imports.length === 1 ? "source card" : "source cards"}
              </Badge>
            </div>
            <ul className="mt-3 space-y-2">
              {current.data.imports.map((item) => (
                <li
                  key={`${item.source_system}:${item.source_id}`}
                  className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] px-3 py-2.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-[var(--color-text-primary)]">
                      {item.task_name || record.name}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                      {[item.original_status && `Original stage: ${item.original_status}`, item.city].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  {item.source_url && (
                    <a
                      href={item.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-[var(--color-brand-700)] hover:bg-[var(--color-brand-50)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)]"
                    >
                      Open original
                      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}


        </DetailsFold>
        </div>
        {/* #4847 P9 (S28.3, Seth 11 Dec): ONE History, which replaces Activity: one composer (a note, or log a
            touch: LogForm), then the card's one timeline with the design's filters (HistorySection). No second
            note box, no Activity chips, no raw message ids. */}
        <section aria-label="History" data-record-section="history-card" data-jump="history" className={SECTION}>
          <h3 className={H3}>History</h3>
          {current.status === "error" && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-error-700)]" role="alert">
              <span>Couldn&apos;t load the card. {current.message}</span>
              <Button variant="secondary" size="sm" className="max-sm:h-11" onClick={() => setReloadTick((n) => n + 1)}>
                Try again
              </Button>
            </div>
          )}
          <SendFlowDialog open={sendFlow} record={record} onClose={() => setSendFlow(false)} />
          <BookForThemDialog open={bookFor} record={record} onClose={() => setBookFor(false)} onBooked={() => { setReloadTick((n) => n + 1); setHistoryTick((n) => n + 1); pipe.refetch?.({ quiet: true }); notifyBoardChanged(pipeline); }} />
          <HistorySection recordId={record.id} tick={reloadTick * 1000 + historyTick} embedded onOpenSide={onOpenSide} />
        </section>
        {/* #4571 W3: Files on a creator card. #4847 B1: a host's files are in the Library tab (the bottom Files section is gone). */}
        {!isHosts && (
          <div data-record-section="files" className="border-t border-[var(--gray-200)] pt-3">
            <CardFiles card={record} record files={current.data?.files || []} disabled={locked} uploads={fileUploads} onChanged={() => setReloadTick((n) => n + 1)} />
          </div>
        )}
        {footerExtra}
      </div>
    </Drawer>
  );
}

/** #4847 M60: the Creator Programme section on a creator card that belongs to a Programme member (Gigs access only). */
function CreatorProgramOnCard({ recordId }) {
  const { access } = useAuth();
  const allowed = canOpenPage(access, "program-gigs");
  const [creatorId, setCreatorId] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!allowed) return undefined;
    let live = true;
    creatorProgramOnBoard()
      .then((map) => { if (live) { setCreatorId(map?.[recordId]?.creator_id || null); setError(null); } })
      .catch((e) => { if (live) setError(e); });
    return () => { live = false; };
  }, [allowed, recordId]);
  if (!allowed) return null;
  if (error) return <p role="alert" className="text-[13px] text-[var(--color-error-700)]">Couldn&apos;t check the Creator Programme: {error.message || "try again"}.</p>;
  return creatorId ? <CreatorProgramSection creatorId={creatorId} /> : null;
}
