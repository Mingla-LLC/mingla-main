// Issue #3980 (R7, R8) — Work: what needs doing, who's on it, and what's
// slipping.
//
// Issue #4130 (Wave 1) — Board (default), Today, This week and This month.
//
// Issue #4255 (Wave 2) — ONE filter bar that filters every tab the same way
// (lib/workViews.js workFilter). Needs attention is a Show option and Agent
// activity sits at the foot of Today (D9). A card opens in panel one; a host,
// creator, post, event or other card linked from it opens in panel two beside
// it (components/ui/PanelStack), so nothing typed in the card is lost.
//
// Issue #4255 (Work board v2, W2) — kanban only, rebuilt around the board:
//   * the header is ONE line: Work, the four tabs, search, Owner, Show and
//     Linked to as chips, the Show subtasks switch and + New card
//     (components/ops/WorkHeader); it never wraps;
//   * the sprint bar under it (components/ops/SprintBar): goals as pills that
//     filter the board, cards done of planned, hours against capacity, late,
//     and Plan sprint, which opens the planner as panel one at full width;
//   * columns are statuses (ops_status_*); admins add, rename, recolour,
//     reorder and archive them; cards drag between columns (ops_work_move,
//     always with the card's revision): the move shows at once, a conflict
//     (PT409) snaps it back and says so, a drop in a Closed column asks for
//     proof first, and every move offers Undo for 8 seconds.
// (W3) The card opens at 720px with a focus mode; its thread opens beside it.
//
// Issue #4677 — Support lives in Work. The header keeps everything it had;
// it gains the Support toggle (open requests, issue_4677_requests) that opens
// the request list (components/ops/SupportPanel) as panel one of the shared
// panels (?support=<filter>); a request opens as panel two
// (?side=request:<card>), or as panel one on its own (?request=<card>), and
// what it links to opens as panel three. An old ?req=<card> address still
// opens the request. Its "+ New" menu's Ticket is now Request
// (components/ops/RequestForm: Message a host or Internal only). The old
// Support page addresses open this panel (lib/adminRoutes.js). Someone with
// Support access but not the Work board sees the panel alone.
import { useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../components/ui/PageHeader";
import { AlertCard, SectionCard } from "../components/ui/Card";
import { STALE_PAUSED_WORDS } from "../lib/requestCeiling";
import { Button } from "../components/ui/Button";
import { Drawer } from "../components/ui/Drawer";
import { Skeleton } from "../components/ui/Skeleton";
import { LoadError } from "../components/ui/LoadError";
import { PanelLinksContext, PanelStack } from "../components/ui/PanelStack";
import { SidePanel } from "../components/panels/SidePanel";
import { SprintBar } from "../components/ops/SprintBar";
import { SprintPlanner } from "../components/ops/SprintPlanner";
import { WorkBoard } from "../components/ops/WorkBoard";
import { WorkHeader } from "../components/ops/WorkHeader";
import { ArchiveColumnDialog, CloseCardDialog } from "../components/ops/BoardDialogs";
import { WorkCardDrawer } from "../components/ops/WorkCardDrawer";
import { WorkAddForm } from "../components/ops/WorkAddForm";
import { RequestForm } from "../components/ops/RequestForm";
import { RequestPanel, SupportPanel } from "../components/ops/SupportPanel";
import { PeriodView } from "../components/ops/WorkViews";
import { loadPeriod, loadToday } from "../components/ops/workToday";
import { useHashQuery } from "../hooks/useHashQuery";
import { usePanelStack } from "../hooks/usePanelStack";
import { useOnline } from "../hooks/useCrmPipeline";
import { useOpsPoll, useOpsWork } from "../hooks/useOpsWork";
import { useOpsConfig } from "../hooks/useOpsConfig";
import { useSprintPlan, useWorkStatuses } from "../hooks/useWorkBoard";
import { usePeopleDirectory } from "../hooks/usePeopleDirectory";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import * as ops from "../services/opsService";
import { addDays, cardReasons, mondayOf, opsErrorWords, parseWorkSearch, todayIso } from "../lib/opsModel";
import { canChangeColumns, liveColumns, moveErrorWords, moveLocally, planMove } from "../lib/workBoardModel";
import { WORK_VIEWS, pageFiltersActive, parseWorkView, periodWindow, rememberWorkView, rememberedWorkView, standupPeople, standupRows, standupText, workFilter } from "../lib/workViews";
import { NextUpView } from "../components/work/NextUp";
import { PipelineView } from "../components/work/PipelineView";
import { CallsView, PlacePoolSheet, WinbackSheet } from "../components/work/CallsView";
import { LibraryPage } from "../components/library/LibraryPage";
import { FOCUS } from "../components/work/WorkKit";
import { workspace } from "../hooks/useWorkspacePanels";
import { carryPanels } from "../lib/workspacePanels";
import { Popover, MenuItem } from "../components/ops/Popover";
import { openCount, supportPanelFromParams } from "../lib/supportRequests";
import { subscribeRequestList } from "../lib/supportLive";
import { supabase } from "../lib/supabase";
import { AREA } from "../lib/access";
import { listNav, openListRow, usePublishList } from "../lib/listNav";
import { ListNavProvider } from "../components/ui/ListNavStrip";

// Panel one is one of these at a time; opening one closes the others and panel two.
// #4677: the Support list and a request on its own are panel one too.
const FIRST_PANEL_KEYS = ["card", "add", "newticket", "plan", "support", "request"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BOARD_LIMIT = 300;

/** #4847 S5.6: cards grouped by their first linked host (No host last). */
function hostLanes(cards) {
  const lanes = new Map();
  for (const c of cards) {
    const host = (Array.isArray(c.links) ? c.links : []).find((l) => l?.kind === "host");
    const key = host ? host.id : "none";
    if (!lanes.has(key)) lanes.set(key, { key, label: host ? host.label || "Host" : "No host", cards: [] });
    lanes.get(key).cards.push(c);
  }
  return [...lanes.values()].sort((a, b) => (a.key === "none") - (b.key === "none") || a.label.localeCompare(b.label));
}

export function WorkBoardPage() {
  const [search, setSearch] = useHashQuery("work-board");
  const query = useMemo(() => parseWorkSearch(search), [search]);
  const { access: who0 } = useAuth();
  // #4847 S2.1: each person's last view is remembered; Tasks is the default.
  const remembered = useMemo(() => rememberedWorkView(typeof window !== "undefined" ? window.localStorage : null, who0?.email), [who0?.email]);
  const view = useMemo(() => parseWorkView(search, remembered), [search, remembered]);
  useEffect(() => { rememberWorkView(typeof window !== "undefined" ? window.localStorage : null, who0?.email, view.view); }, [view.view, who0?.email]);
  const [sheet, setSheet] = useState("");
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const showSubtasks = params.get("subs") === "1";
  const goalId = UUID_RE.test(params.get("goal") || "") ? params.get("goal").toLowerCase() : null;
  const focus = params.get("focus") === "1";
  const planning = params.get("plan") === "1";
  // #4420: "+ New", then Ticket, opens the ticket form beside the board.
  // #4677: it is Request now (same address, so old links still open it).
  const newTicket = params.get("newticket") === "1";
  const supportPanel = useMemo(() => supportPanelFromParams(params), [params]);
  // #4677: a request opened on its own, as panel one.
  const requestParam = UUID_RE.test(params.get("request") || "") ? params.get("request").toLowerCase() : null;
  const addColumn = UUID_RE.test(params.get("addcol") || "") ? params.get("addcol") : null;
  const stack = usePanelStack(search, setSearch);
  const online = useOnline();
  const { access } = useAuth();
  // #4677: Support staff without the Work board see the Support panel alone.
  const canBoard = Array.isArray(access?.areas) ? access.areas.includes(AREA.CRM) : true;
  const { addToast } = useToast();
  const config = useOpsConfig();
  const people = usePeopleDirectory();
  const today = todayIso();
  const ownerFilter = view.owner || (params.get("who") === "mine" ? people.me : null);
  const who = view.show === "watch" ? "watching" : "all";
  const onTasks = view.view === "tasks";
  const onBoard = onTasks && view.sub === "board" && canBoard;
  const statuses = useWorkStatuses({ enabled: onBoard });
  const columns = useMemo(() => liveColumns(statuses.data?.columns || config.data?.columns || []), [statuses.data, config.data]);
  const canChange = canChangeColumns(statuses.data, config.data);
  const list = useOpsWork({ who, week: query.week, owner: ownerFilter, q: view.q, limit: BOARD_LIMIT, perStatus: true, subtasks: showSubtasks, goalId, enabled: onBoard });
  const win = useMemo(() => (onBoard || !onTasks ? null : periodWindow(view.sub)), [onBoard, onTasks, view.sub]);
  const period = useOpsPoll(() => loadPeriod(win, { owner: ownerFilter, who, q: view.q }), {
    key: `${access?.email || ""}|period|${view.sub}|${win ? win.from.toISOString() : ""}|${ownerFilter || ""}|${who}|${view.q}`,
    intervalMs: view.sub === "today" ? 60_000 : 120_000,
    enabled: onTasks && !onBoard && canBoard,
  });
  // #4677: the Support requests (the toggle's count and the panel's list).
  const requests = useOpsPoll(() => ops.listRequests(supportPanel.open || !canBoard ? supportPanel.filter : "open"), {
    key: `${access?.email || ""}|requests|${supportPanel.open || !canBoard ? supportPanel.filter : "open"}`,
    intervalMs: supportPanel.open || !canBoard ? 30_000 : 60_000,
  });
  const thisWeek = mondayOf(today);
  const isThisWeek = !query.week || query.week === thisWeek;
  const sprint = list.data?.sprint || config.data?.sprint?.current || { starts_on: query.week || thisWeek };
  // The current sprint's plan (goals, capacity, cards in it) for the bar; another week reads its own.
  const plan = useSprintPlan(isThisWeek ? null : sprint?.id, { enabled: onBoard && (isThisWeek || !!sprint?.id) });
  const [typing, setTyping] = useState({ q: view.q, text: view.q });
  const typed = typing.q === view.q ? typing.text : view.q;
  const setTyped = (text) => setTyping({ q: view.q, text });
  // #4420 rework 4 (F7): whenever the address changes `q` (a redirect, a filter link, Clear), the box follows it; older typing never comes back.
  const [seenQ, setSeenQ] = useState(view.q);
  if (seenQ !== view.q) { setSeenQ(view.q); setTyping({ q: view.q, text: view.q }); }
  const [closing, setClosing] = useState(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [archiving, setArchiving] = useState(null);
  const [archiveBusy, setArchiveBusy] = useState(false);


  // #4677 retest P3-1: opening the Support panel reads the requests again,
  // so a request made or changed since the last poll shows at once.
  const refetchRequests = requests.refetch;
  useEffect(() => {
    if (supportPanel.open) refetchRequests?.({ quiet: true });
  }, [supportPanel.open]); // eslint-disable-line react-hooks/exhaustive-deps

  // #4677 live support: while the list is on screen, a support conversation
  // change (a host message, a claim, a status) or an app error report (a
  // request opened, reopened or seen again: ops_app_error_signals) reads it
  // again at once; the
  // poll above stays as the fallback. The channel is removed on close.
  // Round 2 of Seth's walkthrough: the board follows too. A host reply, a
  // Send and wait or a close moves the request's card on the server (the
  // conversation and its column are kept in step there), so while the board
  // is on screen the same change reads the board again at once instead of
  // waiting up to two minutes for its poll.
  const requestsLive = supportPanel.open || !canBoard;
  const supportLive = requestsLive || onBoard;
  const refetchRequestsRef = useRef(refetchRequests);
  useEffect(() => { refetchRequestsRef.current = refetchRequests; }, [refetchRequests]);
  const refetchBoardRef = useRef(null);
  useEffect(() => { refetchBoardRef.current = onBoard ? list.refetch : null; }, [onBoard, list.refetch]);
  const requestsLiveRef = useRef(requestsLive);
  useEffect(() => { requestsLiveRef.current = requestsLive; }, [requestsLive]);
  useEffect(() => {
    if (!supportLive) return undefined;
    return subscribeRequestList(supabase, () => {
      if (requestsLiveRef.current) refetchRequestsRef.current?.({ quiet: true });
      refetchBoardRef.current?.({ quiet: true });
    });
  }, [supportLive]);

  // #4677: the sighting a reference search found, marked in its request
  // (kept for the page's life only; never stored).
  const [sightingMark, setSightingMark] = useState(null);
  const openSearchResult = (r) => {
    if (!r?.card_id) return;
    setSightingMark(r.sighting_id != null ? { cardId: r.card_id, sightingId: r.sighting_id } : null);
    stack.openSide({ kind: "request", id: r.card_id }, { fresh: true });
  };
  const markFor = (cardId) => (sightingMark && sightingMark.cardId === cardId ? sightingMark.sightingId : null);

  // #4677: an old Support address named a conversation: open its request.
  const conversationParam = UUID_RE.test(params.get("conversation") || "") ? params.get("conversation").toLowerCase() : null;
  const requestRows = requests.data?.rows;
  useEffect(() => {
    if (!conversationParam || !Array.isArray(requestRows)) return;
    const hit = requestRows.find((r) => r.support_ticket_id === conversationParam);
    const p = new URLSearchParams(search);
    p.delete("conversation");
    // An unowned conversation (no card yet) opens the list, where it is shown.
    if (hit?.card_id) { p.set("support", p.get("support") || "open"); p.set("side", `request:${hit.card_id}`); p.delete("third"); }
    else if (hit) p.set("support", p.get("support") || "open");
    setSearch(p.toString(), { replace: true });
  }, [conversationParam, requestRows]); // eslint-disable-line react-hooks/exhaustive-deps

  // #4677: an old ?req=<card> address opens that request beside the list
  // (or on its own without the list), the shared-panel way.
  const oldRequestParam = supportPanel.requestId;
  useEffect(() => {
    if (!params.has("req")) return;
    const p = new URLSearchParams(search);
    p.delete("req");
    if (oldRequestParam && p.get("support")) { p.set("side", `request:${oldRequestParam}`); p.delete("third"); }
    else if (oldRequestParam) p.set("request", oldRequestParam);
    setSearch(p.toString(), { replace: true });
  }, [oldRequestParam, params.has("req")]); // eslint-disable-line react-hooks/exhaustive-deps

  // One address for the page: change only what the patch names.
  const go = (patch, opts) => {
    const p = new URLSearchParams(search);
    for (const [k, value] of Object.entries(patch)) {
      if (value === null || value === undefined || value === false || value === "" || (k === "sub" && value === "board")) p.delete(k);
      else p.set(k, value === true ? "1" : String(value));
    }
    if (Object.hasOwn(patch, "sub") || Object.hasOwn(patch, "show")) { p.delete("tab"); p.delete("att"); }
    // #4847: moving between the four views keeps the panels; the old Tasks
    // sub-view word in view= is rewritten as sub=.
    if (Object.hasOwn(patch, "view") && ["board", "today", "week", "month"].includes(p.get("view"))) p.delete("view");
    if (Object.hasOwn(patch, "owner") || Object.hasOwn(patch, "show")) p.delete("who");
    if (FIRST_PANEL_KEYS.some((k) => patch[k])) {
      for (const k of FIRST_PANEL_KEYS) if (!Object.hasOwn(patch, k)) p.delete(k);
      if (!Object.hasOwn(patch, "side")) p.delete("side");
      p.delete("third");
      if (!patch.card) p.delete("focus");
    }
    setSearch(p.toString(), opts);
  };
  const isAdmin = !!config.data?.me?.can_override;
  const filters = { owner: ownerFilter, show: view.show, linked: view.linked, type: view.type, q: view.q, me: people.me, today, reasonsOf: cardReasons, isAdmin };
  const setFilter = (patch) => go(patch, { replace: true });
  const filtersOn = !!(view.owner || view.show || view.linked || view.type || view.q || params.get("who"));
  const clearFilters = () => { setTyped(""); go({ owner: null, show: null, linked: null, type: null, q: null, who: null }, { replace: true }); };

  // #4847 S14: a Work card opens as a workspace panel (beside any view).
  const openCard = (id) => openListRow("work-board", { kind: "card", id }, workspace.open);
  const openRequest = (id) => { if (!id) return; listNav.viewed("support", `request:${id}`); stack.openSide({ kind: "request", id }, { fresh: true }); };
  const closeDrawer = () => {
    const id = query.card;
    go({ card: null, add: null, newticket: null, plan: null, request: null, side: null, third: null, focus: null, addcol: null });
    if (id) requestAnimationFrame(() => document.querySelector(`[data-card-id="${id}"]`)?.focus?.());
  };

  const allCards = list.data?.cards || [];
  const cards = useMemo(() => workFilter(allCards, filters), [allCards, filters.owner, filters.show, filters.linked, filters.type, filters.q, filters.me, filters.today, filters.isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  const periodCards = useMemo(() => workFilter(period.data?.cards || [], filters), [period.data, filters.owner, filters.show, filters.linked, filters.type, filters.q, filters.me, filters.today, filters.isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  const late = cards.filter((c) => c.overdue).length;
  // #4847 M60 (spec 6.4): Previous / Next walks the board column by column, top to bottom (the filters are its key).
  usePublishList("work-board", { key: `${view.view}|${JSON.stringify(filters)}`, label: "Work board",
    rows: columns.flatMap((col) => cards.filter((c) => c.status_id === col.id)).map((c) => ({ kind: "card", id: c.id, label: c.title || "" })) });
  const supportRows = Array.isArray(requests?.data?.rows) ? requests.data.rows : [];
  usePublishList("support", { key: `support|${supportPanel.filter || ""}`, label: "Support",
    rows: supportRows.map((r) => ({ kind: "request", id: r.card_id, label: r.title || r.subject || "" })) });
  const team = people.people.filter((p) => !p.invited);

  const copyStandup = async () => {
    try {
      const data = await loadToday(ownerFilter);
      const rows = standupRows(standupPeople(people.people, ownerFilter), data.cards, data.standup?.by_person);
      await navigator.clipboard.writeText(standupText(rows));
      addToast({ variant: "success", title: "Standup copied.", description: "Paste it into the team chat." });
    } catch (error) {
      addToast({ variant: "error", title: "Couldn’t copy the standup", description: error?.token ? opsErrorWords(error) : "Your browser blocked copying. Open Today and copy it from there." });
    }
  };
  const refreshAll = () => { list.refetch({ quiet: true }); period.refetch({ quiet: true }); plan.refetch({ quiet: true }); requests.refetch({ quiet: true }); };

  // ---- Moving cards ---------------------------------------------------------
  const offerUndo = (answer, title) => {
    const eventId = answer?.event_id;
    if (!eventId) { addToast({ variant: "success", title }); return; }
    addToast({ variant: "success", title, duration: 8000, action: { label: "Undo", onClick: async () => {
      try { await ops.undoWork(eventId); refreshAll(); addToast({ variant: "success", title: "Undone." }); }
      catch (error) { addToast({ variant: "error", title: "Undo didn’t work", description: opsErrorWords(error) }); }
    } } });
  };
  const runMove = async (card, to, extra) => {
    const before = list.data;
    list.setData((prev) => (prev ? { ...prev, cards: moveLocally(prev.cards, card.id, to) } : prev));
    try {
      const answer = await ops.moveWork(card.id, to.id, card.revision, extra);
      offerUndo(answer, `Moved to ${to.name}`);
      refreshAll();
      return true;
    } catch (error) {
      list.setData(before);
      if (error?.token === "stale_write") addToast({ variant: "warning", title: moveErrorWords(error, opsErrorWords) });
      else addToast({ variant: "error", title: `Couldn’t move card ${card.number}`, description: opsErrorWords(error) });
      list.refetch({ quiet: true });
      return false;
    }
  };
  const onMoveCard = (card, to) => {
    const what = planMove(card, to);
    if (what.kind === "close") setClosing({ card, column: to });
    else if (what.kind === "move") runMove(card, to);
  };

  // ---- Columns (admins) ------------------------------------------------------
  const columnCall = async (task, success) => {
    try {
      await task();
      await Promise.all([statuses.refetch({ quiet: true }), list.refetch({ quiet: true })]);
      if (success) addToast({ variant: "success", title: success });
      return true;
    } catch (error) {
      if (error?.token === "stale_write") { addToast({ variant: "warning", title: "The columns changed. Showing the latest." }); statuses.refetch({ quiet: true }); }
      else addToast({ variant: "error", title: "That didn’t save", description: opsErrorWords(error) });
      return false;
    }
  };
  const columnActions = {
    add: ({ name, grp, color }) => columnCall(() => ops.addStatus(name, color, grp), `Column “${name}” added. Drag its header to move it.`),
    rename: (col, name) => columnCall(() => ops.updateStatus(col.id, { name }, col.revision), "Column renamed"),
    recolour: (col, color) => columnCall(() => ops.updateStatus(col.id, { color }, col.revision), "Colour changed"),
    move: (col, position) => columnCall(() => ops.moveStatus(col.id, position, col.revision), `${col.name} moved`),
    archive: (col) => setArchiving(col),
  };

  const first = query.cardInvalid ? (
    <Drawer open onClose={closeDrawer} title="That card isn’t here">
      <Button variant="secondary" className="min-h-11" onClick={closeDrawer}>Back to Work</Button>
    </Drawer>
  ) : planning ? (
    <SprintPlanner sprintId={isThisWeek ? null : sprint?.id} team={people.people} online={online} onClose={() => go({ plan: null })} onChanged={refreshAll} />
  ) : query.add ? (
    <Drawer open onClose={() => go({ add: null, addcol: null })} title="Add card">
      <WorkAddForm
        key="add"
        config={config.data}
        online={online}
        onCancel={() => go({ add: null, addcol: null })}
        onAdded={(card) => {
          const to = columns.find((c) => c.id === addColumn);
          go({ add: null, addcol: null, card: card.id });
          if (to && card && card.status_id !== to.id) onMoveCard(card, to);
          else refreshAll();
        }}
        onOpenCard={(id) => id && go({ add: null, addcol: null, card: id })}
      />
    </Drawer>
  ) : newTicket ? (
    <Drawer open onClose={() => go({ newticket: null })} title="New request">
      <RequestForm
        key="newticket"
        config={config.data}
        online={online}
        canMessageHosts={requests.data?.support !== false}
        onCancel={() => go({ newticket: null })}
        onCreated={(card) => { go({ newticket: null, support: supportPanel.filter || "open", side: card?.id ? `request:${card.id}` : null }); refreshAll(); requests.refetch({ quiet: true }); }}
        onOpenCard={(id) => id && go({ newticket: null, card: id })}
      />
    </Drawer>
  ) : query.card ? (
    <WorkCardDrawer cardId={query.card} config={config.data} online={online} onClose={closeDrawer} onChanged={refreshAll}
      focus={focus} onFocus={(on) => go({ focus: on ? true : null }, { replace: true })} onOpenCard={(id) => go({ card: id })} columns={columns} />
  ) : requestParam ? (
    <RequestPanel key={requestParam} cardId={requestParam} read={requests} onClose={() => go({ request: null, side: null, third: null })}
      columns={columns} team={people.people} canBoard={canBoard} online={online} onChanged={refreshAll} highlight={markFor(requestParam)} />
  ) : supportPanel.open || !canBoard ? (
    <SupportPanel
      read={requests}
      filter={supportPanel.filter}
      openId={stack.side?.kind === "request" ? stack.side.id : null}
      onFilter={(f) => { const p = new URLSearchParams(search); p.set("support", f); setSearch(p.toString(), { replace: true }); }}
      // #4677: a row in panel one replaces panel two (no Back trail).
      onOpenRequest={(id) => openRequest(id)}
      // #4677: a search result opens its request; a reference marks its sighting.
      onOpenSearchResult={openSearchResult}
      onClose={() => (canBoard ? go({ support: null, side: null, third: null }, { replace: true }) : go({ side: null, third: null }, { replace: true }))}
    />
  ) : null;
  // #4677: panels two and three. A request is drawn here (it needs the
  // board's columns, team and requests); everything else is the shared SidePanel.
  const sidePanel = (side, onClose) => (side.kind === "request" ? (
    // #4847 M60 (spec 6.4): Previous / Next through the Support list, in its order.
    <ListNavProvider listId="support" current={`request:${side.id}`} go={(row) => openRequest(row.id)}>
      <RequestPanel key={`request:${side.id}`} cardId={side.id} read={requests} onClose={onClose}
        columns={columns} team={people.people} canBoard={canBoard} online={online} onChanged={refreshAll} highlight={markFor(side.id)} />
    </ListNavProvider>
  ) : (
    <SidePanel key={`${side.kind}:${side.id}`} side={side} onClose={onClose} onChanged={refreshAll} />
  ));
  const firstSize = planning || (query.card && focus) ? "full" : query.card ? "card" : "default";

  return (
    <div className="@container/work flex min-w-0 flex-col gap-3" data-work-page={view.view} data-fit-view="">
      {/* #4847 P9 (S0.9, Seth 11 Dec): Work is one fixed screen. The title row, the view tabs and the
          filters keep their height; the view under them takes the rest and scrolls inside itself (a
          board sideways and per column), so the page never scrolls and an open panel stays at the
          right. Under 600px the tabs take their own row under the title, so all four views are on
          screen (S32.2). */}
      <div className="min-w-0 shrink-0"><PageHeader title="Work" phoneWrap inline={
        <div className="flex min-w-0 flex-1 items-center gap-2 max-[599.98px]:contents @max-[780px]/work:contents">
          {/* #4847 S2.1, S32.2: the four views; the one on screen is ink filled, 36px; a row that scrolls sideways on a phone (44px). */}
          <nav role="tablist" aria-label="Work views" className="flex min-w-0 shrink gap-1.5 overflow-x-auto max-[599.98px]:order-last max-[599.98px]:w-full @max-[780px]/work:order-last @max-[780px]/work:w-full">
            {WORK_VIEWS.map((v) => (
              <button key={v.value} type="button" role="tab" id={`tab-${v.value}`} aria-selected={view.view === v.value} aria-controls={`tabpanel-${v.value}`}
                onClick={() => go({ view: v.value }, { replace: true })}
                className={`h-9 shrink-0 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[14px] font-semibold max-[599.98px]:h-11 max-[599.98px]:px-2.5 ${view.view === v.value ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-ink)] hover:bg-[var(--a-well)]"} ${FOCUS}`}>{v.label}</button>
            ))}
          </nav>
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {/* #4847 P8: Review and Settings sit on the title line at every width (S32.2 phone top bar): one line each,
                44px tall on a phone, so a phone or tablet can reach both without the desktop header. */}
            <a href="#/work-review" data-work-review-link="" className={`inline-flex h-9 items-center whitespace-nowrap rounded-lg border border-[var(--a-line)] px-3 text-[13px] font-semibold max-[599.98px]:h-11 max-[599.98px]:px-2.5 ${FOCUS}`}
              onClick={(e) => { e.preventDefault(); window.location.hash = carryPanels("#/work-review", window.location.hash); }}>Review</a>
            <a href="#/work-settings" data-work-settings-link="" className={`inline-flex h-9 items-center whitespace-nowrap rounded-lg border border-[var(--a-line)] px-3 text-[13px] font-semibold max-[599.98px]:h-11 max-[599.98px]:px-2.5 ${FOCUS}`}
              onClick={(e) => { e.preventDefault(); window.location.hash = carryPanels("#/work-settings", window.location.hash); }}>Settings</a>
            {/* #4847 S2.12: + New: Work card, Host, Creator, Add from place pool, Bring back Lost. */}
            <Popover label="New" role="menu" width="w-56" align="right" dataAttr="work-new" disabled={!online} rootClassName="shrink-0"
              button={<span className="inline-flex items-center gap-1 whitespace-nowrap">+ New</span>}
              buttonClassName="inline-flex h-9 items-center rounded-lg bg-[var(--a-acc)] px-3 text-[13px] font-semibold text-[var(--a-ink)] disabled:opacity-50">
              {(close) => (
                <>
                  <MenuItem onClick={() => { close(); go({ view: "tasks", add: true }); }}>Work card</MenuItem>
                  <MenuItem onClick={() => { close(); go({ view: "pipeline", tab: "hosts", addhost: "hosts" }); }}>Host</MenuItem>
                  <MenuItem onClick={() => { close(); go({ view: "pipeline", tab: "creators", addhost: "creators" }); }}>Creator</MenuItem>
                  <MenuItem onClick={() => { close(); setSheet("pool"); }}>Add from place pool</MenuItem>
                  <MenuItem onClick={() => { close(); setSheet("winback"); }}>Bring back Lost</MenuItem>
                </>
              )}
            </Popover>
          </span>
        </div>
      } /></div>
      {!online && <div className="shrink-0"><AlertCard variant="warning" title="You’re offline">You’re offline. You can read Work; adding and changes need a connection.</AlertCard></div>}
      {view.view === "next_up" && <div role="tabpanel" id="tabpanel-next_up" aria-labelledby="tab-next_up" data-work-scroll="" className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"><NextUpView me={people.me} /></div>}
      {view.view === "pipeline" && <div role="tabpanel" id="tabpanel-pipeline" aria-labelledby="tab-pipeline" className="flex min-h-0 min-w-0 flex-1 flex-col"><PipelineView me={people.me} /></div>}
      {view.view === "calls" && <div role="tabpanel" id="tabpanel-calls" aria-labelledby="tab-calls" data-work-scroll="" className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"><CallsView me={people.me} /></div>}
      {view.view === "library" && <div role="tabpanel" id="tabpanel-library" aria-labelledby="tab-library" data-work-scroll="" className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"><LibraryPage /></div>}
      <PlacePoolSheet open={sheet === "pool"} onClose={() => setSheet("")} onDone={() => {}} />
      <WinbackSheet open={sheet === "winback"} onClose={() => setSheet("")} onDone={() => {}} />
      {onTasks && <div data-work-frame="" className="min-w-0 shrink-0"><WorkHeader
        view={view.sub}
        onView={(v) => go({ sub: v }, { replace: true })}
        typed={typed}
        onTyped={setTyped}
        onSearch={(q) => { if (q !== view.q) setFilter({ q: q || null }); }}
        ownerOptions={[{ value: "", label: "Everyone" }, ...(people.me ? [{ value: people.me, label: "Me" }] : []), ...team.filter((p) => p.email !== people.me).map((p) => ({ value: p.email, label: p.name }))]}
        owner={ownerFilter}
        onOwner={(v) => setFilter({ owner: v })}
        show={view.show}
        onShow={(v) => setFilter({ show: v })}
        linked={view.linked}
        onLinked={(v) => setFilter({ linked: v })}
        type={view.type}
        onType={(v) => setFilter({ type: v })}
        onNewTicket={() => go({ newticket: true })}
        onSupport={() => go(supportPanel.open ? { support: null, side: null, third: null } : { support: "open" }, { replace: true })}
        supportOpen={supportPanel.open}
        supportCount={openCount(requests.data)}
        onClear={clearFilters}
        filtersOn={filtersOn}
        showSubtasks={showSubtasks}
        onToggleSubtasks={() => setFilter({ subs: showSubtasks ? null : true })}
        onNewCard={() => go({ add: true })}
        onCopyStandup={copyStandup}
        online={online}
      /></div>}

      {onTasks && <div role="tabpanel" id="tabpanel-tasks" aria-labelledby="tab-tasks" data-work-scroll="" className="relative min-h-0 min-w-0 flex-1 overflow-auto">
        {onBoard ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="sticky left-0 min-w-0"><SprintBar
              sprint={sprint}
              plan={plan.data && (isThisWeek || plan.data?.sprint?.starts_on === sprint?.starts_on) ? plan.data : null}
              today={today}
              late={late}
              goalId={goalId}
              online={online}
              isThisWeek={isThisWeek}
              onGoal={(id) => setFilter({ goal: id })}
              onWeek={(d) => go({ week: addDays(query.week || thisWeek, d) === thisWeek ? null : addDays(query.week || thisWeek, d), goal: null }, { replace: true })}
              onThisWeek={() => go({ week: null, goal: null }, { replace: true })}
              onPlan={() => go({ plan: true })}
            /></div>
            {list.stale && <AlertCard variant="warning" title="The board may be out of date" action={<Button variant="secondary" className="min-h-11" onClick={() => list.refetch()}>Try again</Button>}>{list.paused ? STALE_PAUSED_WORDS : null}</AlertCard>}
            {list.loading || (statuses.loading && !columns.length) ? (
              <div className="flex gap-2.5 overflow-hidden" aria-busy="true" aria-label="Loading the board"><div className="w-[280px] shrink-0"><Skeleton height={320} /></div><div className="w-[280px] shrink-0"><Skeleton height={320} /></div><div className="hidden w-[280px] shrink-0 md:block"><Skeleton height={320} /></div></div>
            ) : list.error ? (
              <LoadError title="Couldn’t load the board" message={opsErrorWords(list.error)} onRetry={() => list.refetch()} />
            ) : statuses.error && !columns.length ? (
              <LoadError title="Couldn’t load the board’s columns" message={opsErrorWords(statuses.error)} onRetry={() => statuses.refetch()} />
            ) : cards.length === 0 && !filtersOn && !query.week && !goalId && columns.length === 0 ? (
              <SectionCard><p className="text-[13px] text-[var(--color-text-secondary)]">No cards yet. Add one, or set a host’s next event on their card: its steps appear here by themselves.</p></SectionCard>
            ) : (
              <>
              {/* #4847 S5.6: Group by host: one swimlane per host, the same columns. */}
              <div className="sticky left-0 flex items-center gap-2">
                <button type="button" data-group-by-host="" aria-pressed={params.get("group") === "host"} onClick={() => setFilter({ group: params.get("group") === "host" ? null : "host" })}
                  className={`h-9 rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${params.get("group") === "host" ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-text2)]"} ${FOCUS}`}>Group by host</button>
              </div>
              {(params.get("group") === "host" ? hostLanes(cards) : [{ key: "all", label: "", cards }]).map((lane) => (
                <div key={lane.key} data-host-lane={lane.key} className="flex min-w-0 flex-col gap-1.5">
                  {lane.label && <h3 className="text-[14px] font-semibold text-[var(--a-ink)]">{lane.label} <span className="font-normal text-[var(--a-text2)]">· {lane.cards.length}</span></h3>}
                  <WorkBoard
                    columns={columns}
                    cards={lane.cards}
                    info={view.show || view.linked || view.type || lane.key !== "all" ? null : list.data?.status_columns || null}
                    today={today}
                    selectedId={query.card}
                    onSelect={(card) => openCard(card.id)}
                    canChange={canChange && lane.key === "all"}
                    online={online}
                    onMoveCard={onMoveCard}
                    onAddCard={(col) => go({ add: true, addcol: col.id })}
                    columnActions={columnActions}
                  />
                </div>
              ))}
              </>
            )}
          </div>
        ) : canBoard ? (
          <PeriodView win={win} read={period} cards={periodCards} people={people.people} onOpenCard={openCard} filtersActive={pageFiltersActive(filters)} />
        ) : (
          // #4677: Support staff without the Work board see the Support panel alone.
          <SectionCard><p className="text-[13px] text-[var(--color-text-secondary)]">You see Support requests here. The rest of Work needs a Work board role: ask an admin in Team and roles.</p></SectionCard>
        )}
      </div>}

      {closing && (
        <CloseCardDialog card={closing.card} column={closing.column} me={people.me} busy={closeBusy}
          onCancel={() => setClosing(null)}
          onClose={async (proof, result, children) => {
            setCloseBusy(true);
            const ok = await runMove(closing.card, closing.column, { proof, result, closeChildren: children });
            setCloseBusy(false);
            if (ok) setClosing(null);
          }} />
      )}
      {archiving && (
        <ArchiveColumnDialog column={archiving} columns={columns} busy={archiveBusy}
          onCancel={() => setArchiving(null)}
          onArchive={async (to) => {
            setArchiveBusy(true);
            const ok = await columnCall(() => ops.archiveStatus(archiving.id, to, archiving.revision), `Column “${archiving.name}” archived`);
            setArchiveBusy(false);
            if (ok) setArchiving(null);
          }} />
      )}

      <PanelLinksContext.Provider value={stack.links}>
        <PanelStack
          stack={stack}
          first={first}
          firstSize={firstSize}
          second={stack.side ? sidePanel(stack.side, stack.closeSide) : null}
          third={stack.third ? sidePanel(stack.third, stack.closeThird) : null}
        />
      </PanelLinksContext.Provider>
    </div>
  );
}
