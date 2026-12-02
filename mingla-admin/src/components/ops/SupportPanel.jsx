// Issue #4677 — Support lives in Work. The "Support" toggle in the Work
// header opens the request list as panel one of Work's PanelStack, in the
// same Drawer shape as a Work card; a request opens as the next panel, and
// its links (the Work card, the host, the brand, another request) open as
// the panel after it (up to three side by side):
//   * the list: Support requests with the filters Open, Waiting on us, Mine,
//     From the app and Closed; each row shows the host and brand, the last
//     message, its status, source, owner and age;
//   * a request: the Status picker, Owners and Watching (the Work card's
//     people fields: add and remove), the quiet timer, the
//     app error box for a request the app opened, one thread mixing the host's
//     messages with team-only notes, the inline reply (support-send), and
//     Close, which offers an editable "tell the host" reply and never sends
//     one by itself.
// Every write goes through the existing rails: support-send for the
// conversation, ops_work_move / ops_work_update / ops_work_close /
// ops_work_reopen for the card, the card thread (postMessage) for a team note on a
// request with no conversation. Nothing is stored in the browser.
// The "Available for support" switch (the support rota, alerts) moved here
// from the retired Support page header, unchanged.
// Live support (Seth's walkthrough additions, lib/supportLive.js): unclaimed
// requests come first (the queue) with an Unclaimed count; "Take it" claims a
// request's conversation (support-claim; the server makes the claimer its
// first owner), "Take over" asks first ("Kunle has this. Take over?"); the
// list and the open thread follow realtime changes (polling stays the
// fallback); presence shows "Ray is viewing"; Send warns when another staff
// reply arrived since the thread was loaded.
// App error requests (Seth's calls after the live demo): one request per
// app screen, live like host conversations (the list follows
// ops_app_error_signals); inside it the From the app box lists each code seen
// and "Error sightings" lists who saw it, newest first (Support staff only,
// issue_4677_app_error_sightings). The list has a search box (Support staff):
// a host's reference (SDTHRC, any case) opens its request with the sighting
// highlighted; a host or brand name lists the requests to pick from
// (issue_4677_request_search). Nothing is read from a table directly.
// Reported enquiries (#4111) stay with Support: Support staff see them under
// the list, with Dismiss and Block everywhere (the same RPCs as before).
const REPORTED_SERVICE = Object.freeze({ listReportedEnquiries, dismissEnquiryReport, blockEnquirySenderEverywhere });
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ExternalLink, Search, X } from "lucide-react";
import { Button } from "../ui/Button";
import { Drawer } from "../ui/Drawer";
import { SideLink } from "../ui/PanelStack";
import { sideHref } from "../../lib/panelStack";
import { Spinner } from "../ui/Spinner";
import { LoadError } from "../ui/LoadError";
import { useToast } from "../../context/ToastContext";
import * as ops from "../../services/opsService";
import { claimSupportConversation, getSupportTicket, listTicketThread, loadInboxLookups, markWebsiteRequestReady, sendSupportMessage, signAttachmentUrls } from "../../services/supportDeskService";
import { supabase } from "../../lib/supabase";
import { assigneeWords, claimAction, claimedWords, latestMessageAt, newerReplyWords, newerStaffReply, subscribeConversation, takeOverWords, unclaimedCount, viewingWords } from "../../lib/supportLive";
import { SupportThread } from "../support/SupportThread";
import { SupportComposer } from "../support/SupportComposer";
import { WebsiteRequestBox } from "../support/WebsiteRequestBox";
import { ReportedEnquiryThread } from "../support/ReportedEnquiryThread";
import { blockEnquirySenderEverywhere, dismissEnquiryReport, listReportedEnquiries, listSupportStaffRoster, setSupportAvailable } from "../../services/communityService";
import { AVAILABLE_OFF_MESSAGE, AVAILABLE_ON_MESSAGE, changeSupportAvailability } from "../../lib/supportAvailability";
import { Toggle } from "../ui/Input";
import { useAuth } from "../../context/AuthContext";
import { INITIAL_REPORTED_ENQUIRIES_STATE, formatReportedAt, loadReportedEnquiries, reportedEnquiriesReducer, runReportedEnquiryAction } from "../../lib/reportedEnquiries";
import { reportedRow } from "../../lib/supportInboxModel";
import { buildSendBody, replyTargetLabel } from "../support/supportComposerModel";
import { isWebsiteRequestTicket } from "../../lib/websiteRequestModel";
import { opsErrorWords, requestKey } from "../../lib/opsModel";
import { logAdminAction } from "../../lib/auditLog";
import { ticketNumber } from "../../lib/ticketModel";
import { PeopleField } from "../people/PeopleField";
import { PeopleChip } from "./WorkDetail";
import { Popover } from "./Popover";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { OWNERS_HINT, WATCHERS_HINT, lastOwnerWords, lastWatcherWords, suggestedPeople } from "../../lib/peopleField";
import {
  REQUEST_FILTERS,
  ageWords,
  appErrorCodeLines,
  exactReferenceResult,
  noSearchResultWords,
  requestSearchQuery,
  searchMatchWords,
  seenWords,
  sightingLines,
  closeAnswerWords,
  closeProof,
  closeReplyDraft,
  columnForStatus,
  defaultOwnersSavedWords,
  defaultOwnersWarning,
  filterChipLabel,
  firstName,
  isUnowned,
  lastLine,
  otherRequestsLabel,
  ownersSavedWords,
  reachesHost,
  requestLinks,
  requestRowKey,
  threadScrollAction,
  isNearBottom,
  titleLeadsLine,
  requestStatusOptions,
  requestStatusValue,
  requestWho,
  sourceTag,
  titleLead,
  UNOWNED_WORDS,
  waitingLabel,
  watchersSavedWords,
} from "../../lib/supportRequests";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const TAG = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold";
const TAG_TONE = {
  app: "bg-[var(--color-info-50)] text-[var(--color-info-700)]",
  host: "bg-[var(--color-brand-50)] text-[var(--color-brand-700)]",
  staff: "bg-[var(--color-brand-50)] text-[var(--color-brand-700)]",
  internal: "bg-[var(--gray-100)] text-[var(--color-text-secondary)]",
  us: "bg-[var(--color-warning-50)] text-[var(--color-warning-700)]",
  host_wait: "bg-[var(--gray-100)] text-[var(--color-text-secondary)]",
  closed: "bg-[var(--color-success-50)] text-[var(--color-success-700)]",
};
const SELECT = `min-h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2 text-[13px] ${FOCUS}`;

function WaitingTag({ row }) {
  const words = waitingLabel(row);
  const tone = words === "Closed" ? TAG_TONE.closed : words === "Waiting on us" ? TAG_TONE.us : TAG_TONE.host_wait;
  return <span className={`${TAG} ${tone}`}>{words}</span>;
}

function SourceTag({ row }) {
  const tag = sourceTag(row);
  if (!tag) return null;
  return <span data-source-tag={tag.kind} className={`${TAG} ${TAG_TONE[tag.kind]}`}>{tag.text}</span>;
}

function OwnerInitials({ people }) {
  const list = Array.isArray(people) ? people : [];
  if (!list.length) return null;
  return (
    <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--color-text-secondary)]">
      {list.map((p) => p.name).filter(Boolean).join(", ")}
    </span>
  );
}

/**
 * #4677 live support: who has a request. "Unclaimed" (the queue) when its
 * conversation has nobody yet, "Kunle has this" / "You have this" when
 * someone does, else the owners (a request with no conversation).
 */
function AssigneeTag({ row }) {
  const words = assigneeWords(row);
  if (words === "Unclaimed") return <span data-unclaimed="" className={`${TAG} ${TAG_TONE.us}`}>Unclaimed</span>;
  if (words) return <span data-assignee="" className="text-[11.5px] font-medium text-[var(--color-text-secondary)]">{words}</span>;
  return <OwnerInitials people={row?.owners} />;
}

/**
 * #4677 live support: "Take it" on an unclaimed request; "Take over" on one
 * someone else has, which asks first. Calls support-claim; the server makes
 * the claimer the request's first owner, writes the takeover note and tells
 * the host "{name} from Mingla joined". A claim that loses a race to someone
 * else asks to take over with their name.
 */
function ClaimControl({ row, online = true, onClaimed, size = "sm" }) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(null);
  const action = claimAction(row);
  if (!action) return null;
  const hostFirst = reachesHost(row) ? firstName(row.host_name) : "";
  const claim = async (takeOver) => {
    setBusy(true);
    const res = await claimSupportConversation(row.support_ticket_id, { takeOver });
    setBusy(false);
    if (res.ok) {
      setAsking(null);
      addToast({ variant: "success", title: claimedWords(res.data, hostFirst) });
      await logAdminAction(takeOver ? "support.take_over" : "support.claim", "support_ticket", row.support_ticket_id);
      onClaimed?.(res.data);
      return;
    }
    if (res.held) { setAsking(res.holderName || row.assignee?.name || ""); onClaimed?.(null); return; }
    addToast({ variant: "error", title: takeOver ? "Couldn’t take this over" : "Couldn’t take this request", description: res.error });
  };
  const asked = asking !== null ? asking : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-claim-control={action}>
      {asked !== null ? (
        <>
          <span role="alert" className="text-[12.5px] text-[var(--color-text-primary)]">{takeOverWords(asked)}</span>
          <Button size={size} variant="primary" loading={busy} disabled={!online || busy} onClick={() => void claim(true)}>Take over</Button>
          <Button size={size} variant="ghost" disabled={busy} onClick={() => setAsking(null)}>Cancel</Button>
        </>
      ) : action === "take" ? (
        <Button size={size} variant="primary" loading={busy} disabled={!online || busy} onClick={() => void claim(false)}>Take it</Button>
      ) : (
        <Button size={size} variant="secondary" disabled={!online || busy} onClick={() => setAsking(row.assignee?.name || "")}>Take over</Button>
      )}
    </span>
  );
}

const CLOSE_BUTTON = "flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-secondary)] transition-colors duration-150 hover:bg-[var(--gray-100)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)]";
const LINK_CHIP = `inline-flex min-h-8 max-w-full items-center gap-1 rounded-full bg-[var(--gray-100)] px-2.5 text-[12.5px] font-medium text-[var(--color-text-primary)] hover:underline ${FOCUS}`;

/**
 * #4677: the header every Support panel draws, the same shape as a Work
 * panel's (components/ui/Drawer.jsx): title, then whatever sits under it, and
 * the 44px close button. The Drawer is `bare`, so its accessible name is the
 * Drawer's own (sr-only) title and its Back row sits above this.
 */
function PanelHeader({ title, closeLabel, onClose, actions = null, children = null }) {
  return (
    <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--gray-200)] px-4 py-3 sm:px-5">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <p aria-hidden="true" className="min-w-0 flex-1 break-words text-lg font-semibold text-[var(--color-text-primary)]">{title}</p>
          {actions}
        </div>
        {children}
      </div>
      <button type="button" aria-label={closeLabel} onClick={onClose} className={CLOSE_BUTTON}><X aria-hidden="true" className="h-5 w-5" /></button>
    </div>
  );
}

/**
 * The request list, drawn as panel one of Work's PanelStack (the same Drawer
 * shape as a Work card). Props: read (the issue_4677_requests poll:
 * { data, error, loading, refetch }), filter, onFilter(value),
 * onOpenRequest(cardId) (opens the request as the next panel), onClose,
 * openId (the request open beside it, marked in the list).
 */
export function SupportPanel({ read, filter, onFilter, onOpenRequest, onOpenSearchResult, onClose, openId = null }) {
  const rows = Array.isArray(read?.data?.rows) ? read.data.rows : [];
  const [searchText, setSearchText] = useState("");
  const searching = !!(read?.data?.support && requestSearchQuery(searchText));
  const counts = read?.data?.counts || null;
  const ownerWarning = defaultOwnersWarning(read?.data);
  return (
    <Drawer open onClose={onClose} title="Support requests" bare>
      <div id="support-panel" data-support-panel="" className="flex min-h-0 flex-1 flex-col">
        <PanelHeader title="Support requests" closeLabel="Close panel" onClose={onClose}
          actions={read?.data?.can_set_default_owners ? <DefaultOwners read={read} /> : null}>
          {ownerWarning && <p role="alert" data-default-owners-warning="" className="rounded-lg bg-[var(--color-warning-50)] px-2.5 py-1.5 text-[12.5px] text-[var(--color-warning-700)]">{ownerWarning}</p>}
          {read?.data?.support && <AvailabilitySwitch />}
          {unclaimedCount(read?.data) > 0 && filter !== "closed" && (
            <p data-unclaimed-count="" className="text-[12.5px] font-semibold text-[var(--color-warning-700)]">{`Unclaimed ${unclaimedCount(read.data)}`}</p>
          )}
          {read?.data?.support && <RequestSearchBox value={searchText} onChange={setSearchText} />}
          <div role="group" aria-label="Show requests" className="flex flex-wrap gap-1.5">
            {REQUEST_FILTERS.map((f) => (
              <button key={f.value} type="button" data-request-filter={f.value} aria-pressed={filter === f.value ? "true" : "false"} onClick={() => onFilter(f.value)}
                className={`min-h-8 rounded-full border px-2.5 text-[12.5px] font-semibold ${filter === f.value ? "border-[var(--color-brand-500)] bg-[var(--color-brand-50)] text-[var(--color-brand-700)]" : "border-[var(--gray-200)] text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)]"} ${FOCUS}`}>
                {filterChipLabel(f.value, counts)}
              </button>
            ))}
          </div>
        </PanelHeader>
        <div className="min-h-0 flex-1 overflow-y-auto" aria-live="polite">
          {searching ? (
            <RequestSearchResults text={searchText} openId={openId}
              onOpen={(r) => (onOpenSearchResult ? onOpenSearchResult(r) : onOpenRequest(r.card_id))} />
          ) : read?.loading && !read?.data ? (
            <div className="flex justify-center py-10" aria-busy="true"><Spinner /></div>
          ) : read?.error && !read?.data ? (
            <div className="p-4"><LoadError title="Couldn’t load the requests" message={opsErrorWords(read.error)} onRetry={() => read.refetch()} /></div>
          ) : rows.length === 0 ? (
            <p className="px-4 py-8 text-center text-[13px] text-[var(--color-text-tertiary)]">{filter === "closed" ? "No request closed in the last 90 days." : "Nothing here. Nice."}</p>
          ) : (
            <ul className="flex flex-col">
              {rows.map((r) => isUnowned(r) ? (
                <li key={requestRowKey(r)} data-request-unowned="" className="flex min-w-0 flex-col gap-1 border-b border-[var(--gray-100)] px-4 py-3 sm:px-5">
                  <span className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-[13px] font-semibold text-[var(--color-text-primary)]">{requestWho(r)}</span>
                    <span className="shrink-0 text-[11.5px] text-[var(--color-text-tertiary)]">{ageWords(r.last_message?.at || r.quiet_since)}</span>
                  </span>
                  <span className="line-clamp-2 min-w-0 break-words text-[12.5px] text-[var(--color-text-secondary)]">
                    {titleLeadsLine(r) ? <b className="font-semibold text-[var(--color-text-primary)]">{titleLead(r.title)}</b> : null}
                    {lastLine(r)}
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <WaitingTag row={r} />
                    <SourceTag row={r} />
                    <span className={`${TAG} ${TAG_TONE.us}`}>No owner yet</span>
                  </span>
                  <span className="text-[11.5px] text-[var(--color-text-tertiary)]">{UNOWNED_WORDS}</span>
                  {read?.data?.support && claimAction(r) && <ClaimControl row={r} onClaimed={() => read?.refetch?.({ quiet: true })} />}
                </li>
              ) : (
                <li key={r.card_id}>
                  <button type="button" data-request-row={r.card_id} aria-current={openId === r.card_id ? "true" : undefined} onClick={() => onOpenRequest(r.card_id)}
                    className={`flex w-full min-w-0 flex-col gap-1 border-b border-[var(--gray-100)] px-4 py-3 text-left hover:bg-[var(--gray-50)] sm:px-5 ${openId === r.card_id ? "bg-[var(--color-brand-50)]" : ""} ${FOCUS}`}>
                    <span className="flex min-w-0 items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate text-[13px] font-semibold text-[var(--color-text-primary)]">{requestWho(r)}</span>
                      <span className="shrink-0 text-[11.5px] text-[var(--color-text-tertiary)]">{ageWords(r.last_message?.at || r.quiet_since)}</span>
                    </span>
                    <span className="line-clamp-2 min-w-0 break-words text-[12.5px] text-[var(--color-text-secondary)]">
                      {titleLeadsLine(r) ? <b className="font-semibold text-[var(--color-text-primary)]">{titleLead(r.title)}</b> : null}
                      {lastLine(r)}
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <WaitingTag row={r} />
                      <SourceTag row={r} />
                      <AssigneeTag row={r} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {read?.data?.support && filter !== "closed" && !searching && <ReportedSection />}
        </div>
      </div>
    </Drawer>
  );
}

/** #4677: the Support panel's search box (Support staff only): a host reference or a host or brand name. */
function RequestSearchBox({ value, onChange }) {
  return (
    <form role="search" className="relative flex min-w-0 items-center" onSubmit={(e) => e.preventDefault()}>
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--color-text-tertiary)]" />
      <label className="sr-only" htmlFor="support-request-search">Search requests by reference, host or brand</label>
      <input id="support-request-search" data-request-search="" type="search" value={value} maxLength={80} autoComplete="off"
        placeholder="Reference (e.g. SDTHRC), host or brand" onChange={(e) => onChange(e.target.value)}
        className={`h-9 w-full min-w-0 rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] pl-8 pr-2 text-[13px] text-[var(--color-text-primary)] ${FOCUS}`} />
    </form>
  );
}

/**
 * #4677: the search results, read from the server as the text settles
 * (issue_4677_request_search). The exact reference a host was shown opens
 * its request at once, with that sighting highlighted; anything else lists
 * the requests to pick from.
 */
function RequestSearchResults({ text, openId, onOpen }) {
  const query = requestSearchQuery(text);
  const [state, setState] = useState({ query: "", rows: null, error: null });
  const opened = useRef("");
  const onOpenRef = useRef(onOpen);
  useEffect(() => { onOpenRef.current = onOpen; }, [onOpen]);
  useEffect(() => {
    if (!query) return undefined;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const answer = await ops.searchRequests(query);
        if (!live) return;
        setState({ query, rows: Array.isArray(answer?.rows) ? answer.rows : [], error: null });
        const exact = exactReferenceResult(answer, query);
        if (exact && opened.current !== query.toUpperCase()) {
          opened.current = query.toUpperCase();
          onOpenRef.current?.(exact);
        }
      } catch (error) {
        if (live) setState({ query, rows: null, error });
      }
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [query]);
  const current = state.query === query;
  if (!current || (!state.rows && !state.error)) {
    return <div className="flex justify-center py-10" aria-busy="true"><Spinner /></div>;
  }
  if (state.error) {
    return <div className="p-4"><LoadError title="Couldn’t search the requests" message={opsErrorWords(state.error)} onRetry={() => setState({ query: "", rows: null, error: null })} /></div>;
  }
  if (state.rows.length === 0) {
    return <p data-request-search-empty="" className="px-4 py-8 text-center text-[13px] text-[var(--color-text-tertiary)]">{noSearchResultWords(query)}</p>;
  }
  return (
    <ul data-request-search-results="" className="flex flex-col">
      {state.rows.map((r) => (
        <li key={`${r.card_id}:${r.sighting_id || ""}`}>
          <button type="button" data-request-search-result={r.card_id} aria-current={openId === r.card_id ? "true" : undefined} onClick={() => onOpen(r)}
            className={`flex w-full min-w-0 flex-col gap-1 border-b border-[var(--gray-100)] px-4 py-3 text-left hover:bg-[var(--gray-50)] sm:px-5 ${openId === r.card_id ? "bg-[var(--color-brand-50)]" : ""} ${FOCUS}`}>
            <span className="min-w-0 truncate text-[13px] font-semibold text-[var(--color-text-primary)]">{r.title || "Request"}</span>
            <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
              <span>{searchMatchWords(r)}</span>
              {r.source === "app" && <span className={`${TAG} ${TAG_TONE.app}`}>From the app</span>}
              {r.closed && <span className={`${TAG} ${TAG_TONE.closed}`}>Closed</span>}
              {r.at && <span className="text-[var(--color-text-tertiary)]">{ageWords(r.at)}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * #4677: "Error sightings" inside an app error request: who saw it, their
 * brand, the reference they were shown, the cause, version and platform,
 * where and when, newest first (issue_4677_app_error_sightings, Support
 * staff only). `highlight` is the sighting a reference search found: it is
 * marked and scrolled into view. `liveKey` changes when the request is seen
 * again (the live list), so the sightings are read again.
 */
function AppErrorSightings({ cardId, support, highlight = null, liveKey = "" }) {
  const [state, setState] = useState({ rows: null, total: 0, error: null });
  const marked = useRef(null);
  const load = useCallback(async () => {
    try {
      const answer = await ops.listAppErrorSightings(cardId);
      setState({ rows: Array.isArray(answer?.rows) ? answer.rows : [], total: Number(answer?.total) || 0, error: null });
    } catch (error) {
      setState((s) => ({ ...s, error }));
    }
  }, [cardId]);
  useEffect(() => { if (support) void load(); }, [support, load, liveKey]);
  useEffect(() => {
    if (highlight != null && state.rows && marked.current) marked.current.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [highlight, state.rows]);
  if (!support) {
    return <p data-app-error-sightings="" className="px-4 py-3 text-[12.5px] text-[var(--color-text-tertiary)]">Support access is needed to see who saw this error.</p>;
  }
  return (
    <section data-app-error-sightings="" aria-labelledby={`sightings-${cardId}`} className="border-t border-[var(--gray-200)] px-4 py-3">
      <h3 id={`sightings-${cardId}`} className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
        Error sightings{state.total ? ` (${state.total})` : ""}
      </h3>
      {state.error && !state.rows ? (
        <div className="pt-2"><LoadError title="Couldn’t load the sightings" message={opsErrorWords(state.error)} onRetry={() => load()} /></div>
      ) : !state.rows ? (
        <div className="flex justify-center py-4" aria-busy="true"><Spinner /></div>
      ) : state.rows.length === 0 ? (
        <p className="pt-2 text-[12.5px] text-[var(--color-text-tertiary)]">No sightings kept for this request.</p>
      ) : (
        <ol className="mt-2 flex flex-col gap-2">
          {state.rows.map((r) => {
            const l = sightingLines(r);
            const on = highlight != null && String(r.id) === String(highlight);
            return (
              <li key={r.id} ref={on ? marked : undefined} data-sighting={r.id} data-sighting-highlight={on ? "" : undefined} aria-current={on ? "true" : undefined}
                className={`rounded-lg border px-3 py-2 text-[12.5px] ${on ? "border-[var(--color-brand-500)] bg-[var(--color-brand-50)]" : "border-[var(--gray-200)]"}`}>
                <span className="flex min-w-0 items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate font-semibold text-[var(--color-text-primary)]">{l.who}</span>
                  <span className="shrink-0 text-[11.5px] text-[var(--color-text-tertiary)]">{ageWords(r.at)}</span>
                </span>
                <span className="block text-[var(--color-text-secondary)]">
                  {l.reference ? <>Reference <b className="font-mono font-semibold text-[var(--color-text-primary)]">{l.reference}</b> · </> : null}{l.cause}
                </span>
                {(l.version || l.where) && (
                  <span className="block text-[11.5px] text-[var(--color-text-tertiary)]">
                    {l.version}{l.version && l.where ? " · " : ""}{l.where && <span className="font-mono">{l.where}</span>}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/**
 * One request, drawn as a panel of Work's PanelStack (panel two beside the
 * list, panel one, or panel three from a link). Props: cardId, read (the
 * requests poll, for the list row and the brand's other requests), onClose,
 * columns (the board's live columns), team, canBoard (card actions), online,
 * onChanged (refresh the board). Its links (the Work card, the host, the
 * brand, another request) are SideLinks, so they open as the next panel.
 */
export function RequestPanel({ cardId, read, onClose, columns = [], team = [], canBoard = true, online = true, onChanged, highlight = null }) {
  const rows = Array.isArray(read?.data?.rows) ? read.data.rows : [];
  const listRow = rows.find((r) => r.card_id === cardId) || null;
  return (
    <RequestDetail key={cardId} cardId={cardId} listRow={listRow} rows={rows} support={read?.data?.support !== false} highlight={highlight}
      onClose={onClose} columns={columns} team={team} canBoard={canBoard} online={online}
      onChanged={() => { read?.refetch?.({ quiet: true }); onChanged?.(); }} />
  );
}

/** One request: its facts, actions, links and thread. */
function RequestDetail({ cardId, listRow, rows = [], support, onClose, columns, team, canBoard, online, onChanged, highlight = null }) {
  const { addToast } = useToast();
  const [card, setCard] = useState(null);
  const [cardError, setCardError] = useState(null);
  const [busy, setBusy] = useState("");
  const [closing, setClosing] = useState(false);
  const [tell, setTell] = useState("");
  // #4677: bumped after Send and close, so the closing message shows in the thread at once.
  const [threadVersion, setThreadVersion] = useState(0);
  const loadCard = useCallback(async () => {
    if (!canBoard) return;
    try {
      const answer = await ops.getWork(cardId);
      setCard(answer?.card || null);
      setCardError(null);
    } catch (error) {
      setCardError(error);
    }
  }, [cardId, canBoard]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on open, like the Support inbox did
  useEffect(() => { void loadCard(); }, [loadCard]);
  // #4677 live support: the owners follow a claim made anywhere (the list
  // re-reads on every conversation change), so read the card again.
  // #4677 retest P3-1: so does a status change made elsewhere (the board, a
  // teammate's picker, the host replying): the list row is live, and when its
  // status, column or revision moves the open request reads its card again,
  // so the header tag and the Status picker follow without a reload.
  const assigneeId = listRow?.assignee?.id || null;
  const liveKey = `${assigneeId || ""}|${listRow?.status || ""}|${listRow?.column || ""}|${listRow?.revision ?? ""}|${listRow?.conversation_status || ""}|${listRow?.seen_count ?? ""}`;
  const seenLive = useRef(liveKey);
  useEffect(() => {
    if (seenLive.current === liveKey) return;
    seenLive.current = liveKey;
    void loadCard();
  }, [liveKey, loadCard]);

  const row = useMemo(() => {
    const fromCard = card ? {
      card_id: card.id, number: card.number, title: card.title, status: card.status, revision: card.revision,
      owners: card.owners, watchers: card.watchers, quiet_since: card.updated_at,
      source: card.ticket?.created_from === "app_error" ? "app" : undefined,
      seen_count: card.ticket?.app_error?.seen_count ?? null,
      support_ticket_id: (card.links || []).find((l) => l.kind === "support_conversation")?.id || null,
    } : {};
    const merged = { ...(listRow || {}), ...Object.fromEntries(Object.entries(fromCard).filter(([, v]) => v !== undefined)) };
    // #4677: the list's title is the one this reader may see (the host's first line for admins and Support staff).
    if (listRow?.title) merged.title = listRow.title;
    // #4677 P3: the live list's count is the newest; the card's copy is read once and goes stale.
    if (listRow?.seen_count != null) merged.seen_count = Math.max(Number(listRow.seen_count) || 0, Number(card?.ticket?.app_error?.seen_count) || 0);
    if (!merged.source) merged.source = merged.support_ticket_id ? "host" : "internal";
    // The card's column is the one truth (#4677 walkthrough), so the tag follows a move at once.
    if (card) merged.waiting = card.status === "done" ? "closed" : card.status === "doing" && reachesHost(merged) ? "host" : "us";
    else if (merged.status === "done") merged.waiting = "closed";
    return merged;
  }, [card, listRow]);
  const closed = row.status === "done";
  const hostFacing = reachesHost(row);
  const hostFirst = firstName(row.host_name);
  const appError = card?.ticket?.app_error || null;
  const appErrorShown = appError && row.seen_count != null ? { ...appError, seen_count: row.seen_count } : appError;
  const links = useMemo(() => requestLinks({ cardId, card, row, rows, canBoard }), [cardId, card, row, rows, canBoard]);

  const act = async (name, task, success) => {
    setBusy(name);
    try {
      const answer = await task();
      if (success) addToast({ variant: "success", title: typeof success === "function" ? success(answer) : success });
      await loadCard();
      onChanged?.();
      return answer || true;
    } catch (error) {
      if (error?.token === "stale_write") { addToast({ variant: "warning", title: "Someone changed this request. Showing the latest." }); await loadCard(); }
      else addToast({ variant: "error", title: "That didn’t save", description: opsErrorWords(error) });
      return null;
    } finally {
      setBusy("");
    }
  };

  // #4677 walkthrough: one status vocabulary. Waiting on us / Waiting on
  // host move the card to its To do / In progress column (the server moves
  // the conversation with it); Closed opens the close flow.
  const statusOptions = requestStatusOptions(row);
  const statusWords = (value) => statusOptions.find((o) => o.value === value)?.label || "";
  const moveTo = (value) => {
    if (!card || value === requestStatusValue(card)) return;
    if (value === "done") { setTell(closeReplyDraft(row)); setClosing(true); return; }
    const to = columnForStatus(columns, value);
    if (!to) { addToast({ variant: "error", title: "That didn’t save", description: "The board has no column for that. Reload, then try again." }); return; }
    void act("status", () => ops.moveWork(card.id, to.id, card.revision), statusWords(value));
  };
  // #4677 retest P2-1: owners and watchers are the Work card's people
  // fields (add and remove, never a silent swap), saved through the card's
  // own update path with its revision.
  const directory = usePeopleDirectory();
  const people = team && team.length ? team : directory.people;
  // #4677 live support: the assignee is the first owner.
  const assigneeEmail = listRow?.assignee?.email || null;
  const cardOwners = useMemo(() => {
    const list = Array.isArray(card?.owners) ? [...card.owners] : [];
    return assigneeEmail ? [...list.filter((p) => p.email === assigneeEmail), ...list.filter((p) => p.email !== assigneeEmail)] : list;
  }, [card, assigneeEmail]);
  const ownerEmails = cardOwners.map((p) => p.email);
  const watcherEmails = (card?.watchers || []).map((p) => p.email);
  const nameOf = (email) => firstName(people.find((p) => p.email === email)?.name || [...(card?.owners || []), ...(card?.watchers || [])].find((p) => p.email === email)?.name) || email;
  const savePeople = (role, next) => {
    if (!card) return;
    void act(role, () => ops.updateWork(card.id, { [role]: next }, card.revision, requestKey(`web_req_${role}`)),
      () => (role === "owners" ? ownersSavedWords(next.map(nameOf)) : watchersSavedWords(next.map(nameOf))));
  };
  const finishClose = async (told) => {
    if (!card) return;
    if (told) {
      setBusy("close");
      const sent = await sendSupportMessage(buildSendBody({ ticketId: row.support_ticket_id, mode: "reply", content: tell }));
      setBusy("");
      if (!sent.ok) { addToast({ variant: "error", title: "Couldn’t send", description: sent.error }); return; }
      setThreadVersion((n) => n + 1);
      await logAdminAction("support.reply", "support_ticket", row.support_ticket_id, { closing: true });
    }
    const answer = await act("close", () => ops.closeWork(card.id, closeProof(told), told ? `Closed. ${hostFirst || "The host"} was told.` : "Closed. Nobody outside the team was told.", card.revision),
      (a) => closeAnswerWords(a, told));
    if (answer) setClosing(false);
  };
  const reopen = () => card && act("reopen", () => ops.reopenWork(card.id, null, card.revision), "Reopened");
  const title = row.title || "Request";

  return (
    <Drawer open onClose={onClose} title={title} bare>
      <div data-request-panel={cardId} className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title={title} closeLabel="Close panel" onClose={onClose}
        actions={canBoard && card ? (closed ? (
          <Button size="sm" variant="secondary" loading={busy === "reopen"} disabled={!online || !!busy} onClick={reopen}>Reopen</Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!online || !!busy || closing} onClick={() => { setTell(closeReplyDraft(row)); setClosing(true); }}>Close</Button>
        )) : null}>
        <div className="flex flex-wrap items-center gap-1.5">
          <WaitingTag row={row} />
          <SourceTag row={row} />
          {!closed && <AssigneeTag row={{ ...row, owners: [] }} />}
          {row.number != null && <span className={`${TAG} ${TAG_TONE.internal}`}>{ticketNumber(row.number)}</span>}
          {canBoard && (
            <SideLink side={{ kind: "card", id: cardId }} href={sideHref({ kind: "card", id: cardId })} data-open-card="" className={`inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-[12px] font-semibold text-[var(--color-brand-700)] hover:underline ${FOCUS}`}>
              Open card <ExternalLink aria-hidden="true" className="h-3 w-3" />
            </SideLink>
          )}
        </div>
        {support && !closed && claimAction(row) && (
          <ClaimControl row={row} online={online} onClaimed={() => { void loadCard(); onChanged?.(); }} />
        )}
      </PanelHeader>

      <div data-request-scroll="" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]">
        {cardError && <div className="p-4"><LoadError title="Couldn’t load this request" message={opsErrorWords(cardError)} onRetry={() => loadCard()} /></div>}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 border-b border-[var(--gray-200)] px-4 py-3 text-[12.5px]">
          <dt className="text-[var(--color-text-tertiary)]">Status</dt>
          <dd>
            {canBoard && card && !closed ? (
              <select aria-label="Status" data-request-status="" className={SELECT} value={requestStatusValue(card)} disabled={!online || !!busy || closing} onChange={(e) => moveTo(e.target.value)}>
                {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : <span>{waitingLabel(row)}</span>}
          </dd>
          <dt className="text-[var(--color-text-tertiary)]">Host</dt>
          <dd className="min-w-0 break-words">{row.source === "internal" ? <span className="text-[var(--color-text-tertiary)]">Internal only. No host sees this.</span> : requestWho(row)}</dd>
          <dt className="text-[var(--color-text-tertiary)]">Owners</dt>
          <dd data-request-owners="" className="min-w-0">
            {canBoard && card && !closed ? (
              <PeopleChip id={`request-${cardId}-owners-pop`} label="Owners" people={cardOwners} field={
                <PeopleField id={`request-${cardId}-owners`} label="Owners" value={ownerEmails} team={people} me={directory.me}
                  suggested={suggestedPeople(directory.me, ownerEmails)} exclude={watcherEmails} min={1} max={10}
                  minWords={lastOwnerWords} hint={OWNERS_HINT} disabled={!online} busy={!!busy}
                  onChange={(next) => savePeople("owners", next)} />
              } />
            ) : <OwnerInitials people={row.owners} />}
          </dd>
          <dt className="text-[var(--color-text-tertiary)]">Watching</dt>
          <dd data-request-watchers="" className="min-w-0">
            {canBoard && card && !closed ? (
              <PeopleChip id={`request-${cardId}-watchers-pop`} label="Watching" people={card.watchers || []} field={
                <PeopleField id={`request-${cardId}-watchers`} label="Watching" value={watcherEmails} team={people} me={directory.me}
                  suggested={[directory.me].filter(Boolean)} exclude={ownerEmails} min={1} max={10}
                  minWords={lastWatcherWords} hint={WATCHERS_HINT} disabled={!online} busy={!!busy}
                  onChange={(next) => savePeople("watchers", next)} />
              } />
            ) : <OwnerInitials people={row.watchers} />}
          </dd>
          <dt className="text-[var(--color-text-tertiary)]">Quiet for</dt>
          <dd>{ageWords(row.quiet_since) || "—"}</dd>
          {links.items.length > 0 && (
            <>
              <dt className="text-[var(--color-text-tertiary)]">Linked</dt>
              <dd data-request-links="" className="flex min-w-0 flex-wrap gap-1.5">
                {links.items.map((l) => (
                  <SideLink key={`${l.side.kind}:${l.side.id}`} side={l.side} href={sideHref(l.side)} className={LINK_CHIP}>
                    <span className="min-w-0 truncate">{l.prefix && <span className="text-[var(--color-text-tertiary)]">{l.prefix}: </span>}{l.label}</span>
                  </SideLink>
                ))}
              </dd>
            </>
          )}
          {links.others.length > 0 && (
            <>
              <dt className="self-start pt-1.5 text-[var(--color-text-tertiary)]">{otherRequestsLabel(row.brand_name)}</dt>
              <dd data-request-others="" className="flex min-w-0 flex-col items-start gap-1">
                {links.others.map((r) => (
                  <SideLink key={r.card_id} side={{ kind: "request", id: r.card_id }} href={sideHref({ kind: "request", id: r.card_id })} className={`min-h-8 max-w-full truncate rounded-md px-1 text-left text-[12.5px] font-semibold text-[var(--color-brand-700)] hover:underline ${FOCUS}`}>
                    {r.title || "Request"}
                  </SideLink>
                ))}
              </dd>
            </>
          )}
        </dl>

        {appError && (
          <div data-app-error-box="" className="m-4 rounded-xl bg-[var(--color-info-50)] p-3 text-[12.5px] text-[var(--color-info-700)]">
            <b>From the app.</b> {seenWords(appErrorShown.seen_count)} on this screen
            {appError.app_version ? `, last on version ${appError.app_version}` : ""}.
            <span className="mt-1 block">Where: {appError.screen_label || "a screen the app does not name yet"} <span className="font-mono">({appError.screen})</span></span>
            {appErrorCodeLines(appError).length > 0 && (
              <>
                <span className="mt-1 block">What went wrong, newest first:</span>
                <ul data-app-error-codes="" className="ml-4 list-disc">
                  {appErrorCodeLines(appError).map((c) => (
                    <li key={c.code}>{c.label} <span className="font-mono">({c.code})</span> · {c.count}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
        {(appError || row.source === "app") && (
          <AppErrorSightings cardId={cardId} support={support} highlight={highlight}
            liveKey={`${listRow?.seen_count ?? ""}|${listRow?.revision ?? ""}`} />
        )}

        {closing && (
          <div data-close-box="" className="m-4 flex flex-col gap-2 rounded-xl border border-[var(--gray-200)] p-3">
            {hostFacing ? (
              <>
                <label htmlFor="request-tell" className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">{`Tell ${hostFirst || "the host"} it’s sorted`}</label>
                <textarea id="request-tell" value={tell} maxLength={8000} onChange={(e) => setTell(e.target.value)}
                  className={`min-h-[80px] w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] p-2 text-[13px] ${FOCUS}`} />
                <p className="text-[12px] text-[var(--color-text-tertiary)]">Edit it first if you like. Nothing is sent unless you press Send and close.</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" loading={busy === "close"} disabled={!online || !!busy || !tell.trim()} onClick={() => finishClose(true)}>Send and close</Button>
                  <Button size="sm" variant="secondary" disabled={!online || !!busy} onClick={() => finishClose(false)}>Close without telling</Button>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setClosing(false)}>Cancel</Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-[12.5px] text-[var(--color-text-secondary)]">This request is internal, so nobody outside the team is told.</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" loading={busy === "close"} disabled={!online || !!busy} onClick={() => finishClose(false)}>Close request</Button>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setClosing(false)}>Cancel</Button>
                </div>
              </>
            )}
          </div>
        )}

        {cardError ? null : row.support_ticket_id && support ? (
          <ConversationThread supportTicketId={row.support_ticket_id} closed={closed} reloadSignal={threadVersion} onSent={() => onChanged?.()}
            myName={people.find((p) => p.email === directory.me)?.name || ""} />
        ) : row.support_ticket_id ? (
          <p className="px-4 py-6 text-[12.5px] text-[var(--color-text-tertiary)]">Support access is needed to read this conversation.</p>
        ) : (
          <CardNotes cardId={cardId} canBoard={canBoard} closed={closed} online={online} onPosted={() => onChanged?.()} />
        )}
      </div>
      </div>
    </Drawer>
  );
}

/**
 * The host conversation: messages and team-only notes, then Reply / Internal
 * note. #4677 live support: new messages arrive by realtime (the
 * conversation channel, removed on close), presence shows the other staff
 * viewing it, and Send warns when another staff reply arrived since the
 * thread was loaded.
 */
function ConversationThread({ supportTicketId, closed, reloadSignal = 0, onSent, myName = "" }) {
  const { addToast } = useToast();
  const { session } = useAuth();
  const myUserId = session?.user?.id || null;
  const [ticket, setTicket] = useState(null);
  const [messages, setMessages] = useState([]);
  const [urls, setUrls] = useState({});
  const [lookups, setLookups] = useState({ profilesById: {}, brandsById: {} });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [viewers, setViewers] = useState([]);
  const [warning, setWarning] = useState(null);
  const bottomRef = useRef(null);
  // The thread as this person loaded it: the send warning compares against it.
  const baselineRef = useRef(null);
  const load = useCallback(async ({ baseline = true } = {}) => {
    try {
      const t = await getSupportTicket(supportTicketId);
      if (!t) { setError("This conversation is not here any more."); return; }
      const rows = await listTicketThread(t);
      const paths = rows.flatMap((m) => m.attachments.map((a) => a.storage_path));
      let signed = {};
      try { signed = await signAttachmentUrls(paths); } catch (signError) { addToast({ variant: "warning", title: "Couldn’t open the attachments", description: signError.message }); }
      const ids = [...new Set([t.requester_user_id, ...rows.map((m) => m.sender_id)].filter(Boolean))];
      const found = await loadInboxLookups(ids);
      setTicket(t);
      setMessages(rows);
      setUrls(signed);
      setLookups({ profilesById: found.profilesById || {}, brandsById: found.brandsById || {} });
      if (baseline || baselineRef.current === null) baselineRef.current = latestMessageAt(rows) || new Date(0).toISOString();
      setError(null);
    } catch (loadError) {
      setError(loadError?.message || "Couldn’t load the conversation");
    } finally {
      setLoading(false);
    }
  }, [supportTicketId, addToast]);
  // Load on open, and again when the request says a message went (Send and close).
  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on open, like the Support inbox did
  useEffect(() => { void load(); }, [load, reloadSignal]);
  // #4677 polish: opens at the newest message; a new one follows only while the
  // reader is near the end (or wrote it). Images that load later keep it pinned.
  const previousCount = useRef(null);
  const pinned = useRef(true);
  const scrollBox = useCallback(() => bottomRef.current?.closest?.("[data-request-scroll]") || null, []);
  useEffect(() => { previousCount.current = null; pinned.current = true; }, [supportTicketId]);
  useEffect(() => {
    const box = scrollBox();
    if (!box) return undefined;
    const onScroll = () => { pinned.current = isNearBottom(box); };
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => box.removeEventListener("scroll", onScroll);
  }, [scrollBox, loading]);
  const toEnd = useCallback(() => {
    const box = scrollBox();
    if (box) box.scrollTop = box.scrollHeight;
  }, [scrollBox]);
  useEffect(() => {
    if (loading) return;
    const newest = messages[messages.length - 1];
    const action = threadScrollAction({
      previousCount: previousCount.current, count: messages.length, nearBottom: pinned.current,
      newestIsMine: !!newest && !!myUserId && newest.sender_id === myUserId && !newest.is_internal,
    });
    previousCount.current = messages.length;
    if (action === "jump" || action === "scroll") { pinned.current = true; toEnd(); requestAnimationFrame(toEnd); }
  }, [messages, loading, myUserId, toEnd]);
  // Realtime and presence on the conversation channel; the request list's poll stays the fallback.
  const conversationId = ticket?.conversation_id || null;
  const liveLoad = useRef(load);
  useEffect(() => { liveLoad.current = load; }, [load]);
  useEffect(() => {
    if (!conversationId) return undefined;
    const stop = subscribeConversation(supabase, {
      conversationId, ticketId: supportTicketId, me: myUserId, name: myName,
      onChange: () => { void liveLoad.current({ baseline: false }); },
      onViewers: (names) => setViewers(names),
    });
    return () => { stop(); setViewers([]); };
  }, [conversationId, supportTicketId, myUserId, myName]);

  // Before a reply goes: another staff reply since this thread was loaded? Ask.
  const beforeSend = useCallback(async ({ mode }) => {
    if (mode === "note" || !ticket) return true;
    let fresh = messages;
    try { fresh = await listTicketThread(ticket); } catch { fresh = messages; }
    const newer = newerStaffReply(fresh, { since: baselineRef.current, myUserId });
    if (!newer) return true;
    return new Promise((resolve) => setWarning({ words: newerReplyWords(newer), resolve }));
  }, [ticket, messages, myUserId]);
  const answerWarning = (go) => {
    warning?.resolve(go);
    setWarning(null);
    if (!go) void load();
  };

  if (loading) return <div className="flex justify-center py-8"><Spinner /></div>;
  if (error) return <div className="p-4"><LoadError title="Couldn’t load the conversation" message={error} onRetry={() => { setLoading(true); void load(); }} /></div>;
  const requester = ticket.requester_user_id ? lookups.profilesById[ticket.requester_user_id] : null;
  const brand = ticket.brand_id ? lookups.brandsById[ticket.brand_id] : null;
  const target = replyTargetLabel(ticket, { personName: firstName(requester?.display_name || requester?.username || ""), brandName: brand?.name });
  const viewing = viewingWords(viewers);
  return (
    <div className="flex flex-col">
      {isWebsiteRequestTicket(ticket) && (
        <WebsiteRequestBox ticket={ticket} profilesById={lookups.profilesById} onReady={async (note) => {
          const result = await markWebsiteRequestReady(ticket.id, note);
          if (result?.ok) {
            await logAdminAction("support.website_request_ready", "support_ticket", ticket.id, { has_note: Boolean(note) });
            await load();
            onSent?.();
          }
          return result;
        }} />
      )}
      {viewing && (
        <p data-request-viewers="" role="status" className="mx-4 mt-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-[var(--color-info-50)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-info-700)]">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--color-info-700)]" />{viewing}
        </p>
      )}
      <div data-request-thread="" className="space-y-3 p-4" onLoadCapture={() => { if (pinned.current) toEnd(); }}>
        <SupportThread ticket={ticket} messages={messages} urls={urls} profilesById={lookups.profilesById} myUserId={null} />
        <div ref={bottomRef} />
      </div>
      {!closed && (
        <div className="sticky bottom-0 border-t border-[var(--gray-200)] bg-[var(--color-background-primary)]">
          {/* #4677 retest P2-2: the newer-reply check asks inside the panel (the Work-panel pattern), not in a Modal. */}
          {warning && (
            <div role="alertdialog" aria-labelledby={`newer-reply-${ticket.id}`} data-newer-reply-confirm=""
              className="flex flex-col gap-2 border-b border-[var(--color-warning-100)] bg-[var(--color-warning-50)] px-4 py-3">
              <p id={`newer-reply-${ticket.id}`} className="text-[13px] font-semibold text-[var(--color-warning-700)]">A teammate replied</p>
              <p data-newer-reply-warning="" className="text-[12.5px] text-[var(--color-text-primary)]">{warning.words}</p>
              <span className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => answerWarning(false)}>Read it first</Button>
                <Button size="sm" variant="primary" onClick={() => answerWarning(true)}>Send anyway</Button>
              </span>
            </div>
          )}
          <SupportComposer key={ticket.id} ticket={ticket} customerName={target} waitName={firstName(requester?.display_name || requester?.username || "")}
            beforeSend={beforeSend}
            onSent={async (_data, { mode, waiting }) => {
              await logAdminAction(mode === "note" ? "support.note" : "support.reply", "support_ticket", ticket.id, { waiting });
              addToast({ variant: "success", title: mode === "note" ? "Note added. Only the team sees it." : `Sent to ${target} in the Host app` });
              await load();
              onSent?.();
            }}
            onError={(message) => addToast({ variant: "error", title: "Couldn’t send", description: message })}
            onSessionExpired={() => addToast({ variant: "error", title: "Your session ended. Sign in again to send." })} />
        </div>
      )}
    </div>
  );
}

/** A request with no conversation: the card's own thread, as team notes. */
function CardNotes({ cardId, canBoard, closed, online, onPosted }) {
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!canBoard) return;
    try { setData(await ops.listMessages(cardId, 200)); setError(null); } catch (e) { setError(e); }
  }, [cardId, canBoard]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on open, like the Support inbox did
  useEffect(() => { void load(); }, [load]);
  if (!canBoard) return <p className="px-4 py-6 text-[12.5px] text-[var(--color-text-tertiary)]">Team notes on internal requests need the Work board.</p>;
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  const post = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      await ops.postMessage(cardId, { body: text.trim(), key: requestKey("web_req_note") });
      setText("");
      addToast({ variant: "success", title: "Note added. Watchers were told in Work." });
      await load();
      onPosted?.();
    } catch (postError) {
      addToast({ variant: "error", title: "Couldn’t add the note", description: opsErrorWords(postError) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col">
      <div data-request-thread="" className="space-y-2 p-4">
        {error ? <LoadError title="Couldn’t load the notes" message={opsErrorWords(error)} onRetry={() => load()} />
          : !data ? <div className="flex justify-center py-6"><Spinner /></div>
          : messages.length === 0 ? <p className="py-6 text-center text-[12.5px] text-[var(--color-text-tertiary)]">No notes yet. This request is internal: no host sees it.</p>
          : messages.map((m) => (
            <div key={m.id} className="rounded-xl bg-[var(--color-warning-50)] px-3 py-2 text-[13px] text-[var(--color-text-primary)]">
              <b className="text-[11px] tracking-wide">TEAM NOTE · </b>{m.deleted ? <i>This note was deleted.</i> : m.body}
              <small className="block text-[11px] text-[var(--color-text-tertiary)]">{m.author_name} · {ageWords(m.created_at)}</small>
            </div>
          ))}
      </div>
      {!closed && (
        <form onSubmit={post} className="sticky bottom-0 flex flex-col gap-2 border-t border-[var(--gray-200)] bg-[var(--color-background-primary)] p-3">
          <label htmlFor={`request-note-${cardId}`} className="sr-only">Team note</label>
          <textarea id={`request-note-${cardId}`} value={text} maxLength={10000} onChange={(e) => setText(e.target.value)} placeholder="Only the team sees notes."
            className={`min-h-[64px] w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] p-2 text-[13px] ${FOCUS}`} />
          <div className="flex items-center justify-between gap-2">
            <small className="text-[11.5px] text-[var(--color-text-tertiary)]">Visible to admins and support only</small>
            <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!online || busy || !text.trim()}>Add note</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * #4677 retest P2-2: who owns new requests (app errors, host conversations).
 * Admins only (the server says can_set_default_owners and checks again):
 * a small popover with the people field, saved by
 * issue_4677_default_owners_set.
 */
function DefaultOwners({ read }) {
  const { addToast } = useToast();
  const directory = usePeopleDirectory();
  const [busy, setBusy] = useState(false);
  const current = (Array.isArray(read?.data?.default_owners) ? read.data.default_owners : []).map((p) => p.email);
  const save = async (next) => {
    setBusy(true);
    try {
      const answer = await ops.setDefaultRequestOwners(next);
      const names = (answer?.default_owners || []).map((p) => firstName(p.name) || p.email);
      addToast({ variant: "success", title: defaultOwnersSavedWords(names) });
      await logAdminAction("support.default_owners", "ops_request_settings", null, { count: next.length });
      read?.refetch?.({ quiet: true });
    } catch (error) {
      addToast({ variant: "error", title: "That didn’t save", description: opsErrorWords(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover label="Default owners" width="w-80" align="right" dataAttr="default-owners"
      button={<span className="text-[12.5px] font-semibold">Default owners</span>}
      buttonClassName={`min-h-9 rounded-lg px-2 text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] ${FOCUS}`}>
      <div className="flex flex-col gap-2 p-1">
        <p className="text-[12px] text-[var(--color-text-secondary)]">They own every new request nobody picked people for: app errors and host messages.</p>
        <PeopleField id="support-default-owners" label="Default owners" value={current} team={directory.people} me={directory.me}
          suggested={suggestedPeople(directory.me, current)} min={1} max={10} minWords="New requests need at least one owner." busy={busy}
          onChange={(next) => void save(next)} />
      </div>
    </Popover>
  );
}

/** #4111 reported enquiries, kept with Support: a list under the requests, opened in place. */
function ReportedSection() {
  const [state, dispatch] = useReducer(reportedEnquiriesReducer, INITIAL_REPORTED_ENQUIRIES_STATE);
  const [openId, setOpenId] = useState(null);
  const reload = useCallback(() => loadReportedEnquiries(dispatch, REPORTED_SERVICE), []);
  useEffect(() => { void reload(); }, [reload]);
  const rows = Array.isArray(state.rows) ? state.rows : [];
  const open = openId ? rows.find((r) => r.id === openId) || null : null;
  if (state.status === "loading" && rows.length === 0) return null;
  if (state.status === "error" && rows.length === 0) {
    return <div className="p-4"><LoadError title="Couldn’t load reported enquiries" message={state.loadError} onRetry={() => reload()} /></div>;
  }
  if (rows.length === 0) return null;
  return (
    <section aria-label="Reported enquiries" className="border-t border-[var(--gray-200)]">
      <h3 className="px-4 pt-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">{`Reported enquiries · ${rows.length}`}</h3>
      {open ? (
        <div className="p-3">
          <ReportedEnquiryThread row={reportedRow(open)} state={state} onClose={() => setOpenId(null)}
            onDismiss={async (id) => { if (await runReportedEnquiryAction(dispatch, REPORTED_SERVICE, { id, kind: "dismiss" })) setOpenId(null); }}
            onAskBlock={(id) => dispatch({ type: "ask_block", id })}
            onCancelBlock={() => dispatch({ type: "cancel_block" })}
            onConfirmBlock={async (id) => { if (await runReportedEnquiryAction(dispatch, REPORTED_SERVICE, { id, kind: "block" })) setOpenId(null); }} />
        </div>
      ) : (
        <ul className="flex flex-col">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" data-reported-row={r.id} onClick={() => setOpenId(r.id)}
                className={`flex w-full min-w-0 items-baseline justify-between gap-2 border-b border-[var(--gray-100)] px-4 py-2.5 text-left hover:bg-[var(--gray-50)] ${FOCUS}`}>
                <span className="min-w-0 truncate text-[13px] font-medium text-[var(--color-text-primary)]">{[r.guest_name, r.brand_name].filter(Boolean).join(" · ") || "Reported enquiry"}</span>
                <span className="shrink-0 text-[11.5px] text-[var(--color-text-tertiary)]">{formatReportedAt(r.reported_at)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The support rota switch (was the Support page's "Available for support"). */
function AvailabilitySwitch() {
  const { session } = useAuth();
  const myId = session?.user?.id || null;
  const [state, setState] = useState({ loaded: false, onRoster: false, available: false, busy: false, error: null });
  useEffect(() => {
    if (!myId) return undefined;
    let live = true;
    listSupportStaffRoster().then((rows) => {
      if (!live) return;
      const mine = (rows || []).find((row) => row.user_id === myId);
      setState((prev) => ({ ...prev, loaded: true, onRoster: !!mine?.enabled, available: Boolean(mine?.enabled && mine?.available) }));
    }).catch((cause) => {
      if (live) setState((prev) => ({ ...prev, loaded: true, error: cause?.message || "Couldn’t read the support rota." }));
    });
    return () => { live = false; };
  }, [myId]);
  if (!state.loaded || !state.onRoster) return null;
  const toggle = async (next) => {
    setState((prev) => ({ ...prev, busy: true, error: null }));
    const result = await changeSupportAvailability({ next, current: state.available, setAvailable: setSupportAvailable });
    setState((prev) => ({ ...prev, busy: false, available: result.available, error: result.message }));
  };
  return (
    <div className="flex flex-col gap-0.5">
      <Toggle label="Available for support" checked={state.available} disabled={state.busy} onChange={(next) => void toggle(next)} />
      <p role={state.error ? "alert" : "status"} className={`text-[11.5px] ${state.error ? "text-[var(--color-error-700)]" : "text-[var(--color-text-tertiary)]"}`}>
        {state.error || (state.available ? AVAILABLE_ON_MESSAGE : AVAILABLE_OFF_MESSAGE)}
      </p>
    </div>
  );
}
