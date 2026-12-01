// Issue #3802 (Wave 1) — the Hosts and Creators boards (#/hosts, #/creators).
//
// Issue #4130 (Wave 4a): drawn inside Hosts and creators (#/outreach), which
// passes the page tabs (OutreachContext); phone numbers are hidden from card
// text; stale cards can get a new due date in bulk (owner and admins, with a
// confirmation).
//
// Issue #4255 (card 606): the board is the only view (D8). Every stage is a
// column and a Stale column comes first (D1); a stale card is only in Stale,
// tagged with its stage (D2). One filter row of dropdowns filters the funnel
// and the board together, and the funnel and the column headers are the only
// counts, so every number on the page is the cards you can see. A card opens
// in the first side panel; a work card, event or drafts linked from it open
// in the second, beside it (components/ui/PanelStack).
//
// One page, two pipelines. Everything it shows comes from the crm_* server
// functions through the hooks below; this file never talks to the database
// itself. The view, the filters and the open card live in the address, so a
// reload or a pasted link shows exactly the same thing.
import { Suspense, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Plus } from "lucide-react";
import { AlertCard } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Drawer } from "../components/ui/Drawer";
import { Skeleton } from "../components/ui/Skeleton";
import { PageHeader } from "../components/ui/PageHeader";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { useHashQuery } from "../hooks/useHashQuery";
import { useCrmConfig } from "../hooks/useCrmConfig";
import { useCrmPipeline, useOnline } from "../hooks/useCrmPipeline";
import { canOpenPage } from "../lib/access";
import {
  NO_REGION,
  errorWords,
  filterRecords,
  freshnessVerdict,
  hasActiveFilters,
  loadErrorWords,
  localToday,
  moveBlocker,
  regionBySlug,
  regionSlug,
  shouldHoldCard,
  stageDef,
  stageLabel,
} from "../lib/crmModel";
import { NEW_CARD, buildCrmSearch, cleanCrmState, parseCrmSearch, sameCrmState } from "../lib/crmUrl";
import { PipelineToolbar } from "../components/crm/PipelineToolbar";
import { PipelineBoard, PipelineBoardSkeleton } from "../components/crm/PipelineBoard";
// #4571 W3: My calls today.
import { CallsQueue } from "../components/crm/CallsQueue";
import { ArchivedList, DuplicatePairs } from "../components/crm/HygieneViews";
import { DemosBanner } from "../components/leads/DemosBanner";
import { AddRecordForm } from "../components/crm/AddRecordForm";
import { ReasonPrompt } from "../components/crm/ReasonPrompt";
import { PipelineOverlays } from "../components/crm/CrmLayer";
import { HostNextContext, useHostNext } from "../hooks/useOpsWork";
import { hostMissing, hostPassesFilter } from "../lib/opsModel";
import { boardColumns, filterByDueChip, forDisplay, stageCounts } from "../lib/outreachView";
import { PanelLinksContext, PanelStack } from "../components/ui/PanelStack";
import { SidePanel } from "../components/panels/SidePanel";
import { usePanelStack } from "../hooks/usePanelStack";
import { recordSideRoute } from "../lib/panelStack";
import { OutreachContext } from "../components/outreach/OutreachContext";
import { FunnelStrip } from "../components/outreach/FunnelStrip";
import { ResetDueModal } from "../components/outreach/ResetDueModal";
import { resetStaleDue } from "../services/dashboardService";
// #4571 W3: the host and creator card loads on first open.
const RecordPanel = lazy(() => import("../components/crm/RecordPanel").then((m) => ({ default: m.RecordPanel })));

const UNDO_MS = 8000;
const BLOCK_TITLES = {
  stage_sets_itself: "Live sets itself",
  stage_is_live: "This host stays in Live",
  agreement_required: "The agreement isn't signed yet",
};
const OFFLINE_WORDS = "You're offline. You can look around, but changes won't save until you're back.";

function PipelinePage({ pipeline, onTabChange }) {
  const { access } = useAuth();
  const { addToast, removeToast } = useToast();
  const outreach = useContext(OutreachContext);
  const online = useOnline();
  const [search, setSearch] = useHashQuery(pipeline);
  const state = useMemo(() => parseCrmSearch(search), [search]);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const cfg = useCrmConfig();
  const config = cfg.config;
  const def = config?.pipelines?.[pipeline] || null;
  // The card whose edits have not all reached the server yet ("" = none), and
  // the Lost/Passed question that is open. Both pause the quiet refresh.
  const [dirtyCard, setDirtyCard] = useState("");
  const [reasonFor, setReasonFor] = useState(null); // { record, to }
  const [reasonBusy, setReasonBusy] = useState(false);
  const [reasonError, setReasonError] = useState("");
  const pipe = useCrmPipeline(pipeline, { enabled: !!def, paused: !!dirtyCard || !!reasonFor });
  const handleDirtyChange = useCallback((id, dirty) => {
    setDirtyCard((prev) => (dirty ? id : prev === id ? "" : prev));
  }, []);
  // What the open card can be asked before it is let go (RecordPanel fills it).
  const guardRef = useRef(null);
  const addButtonRef = useRef(null);
  const me = config?.me?.email || "";
  const canDelete = !!config?.me?.can_delete;
  const today = localToday();
  // Dragging needs a mouse or trackpad; touch screens use the arrow and the
  // stage menu instead (native drag does not fire on touch).
  const canDrag = useMemo(
    () => typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches,
    []
  );

  const title = pipeline === "creators" ? "Creators" : "Hosts";
  const singular = pipeline === "creators" ? "creator" : "host";

  const patch = useCallback(
    (changes, { replace = false } = {}) => {
      setSearch(buildCrmSearch({ ...stateRef.current, ...changes }), { replace });
    },
    [setSearch]
  );

  // A filter in the address that names nothing real is dropped quietly.
  useEffect(() => {
    if (!def || !config) return;
    const clean = cleanCrmState(state, {
      icpIds: def.icps.map((i) => i.id),
      regionSlugs: [...config.regions.map((r) => regionSlug(r.name)), NO_REGION],
    });
    if (!sameCrmState(clean, state)) setSearch(buildCrmSearch(clean), { replace: true });
  }, [def, config, state, setSearch]);

  const regionId = useMemo(() => {
    if (!state.region) return "";
    if (state.region === NO_REGION) return NO_REGION;
    return regionBySlug(config?.regions, state.region)?.id || "";
  }, [state.region, config]);

  const filtered = useMemo(
    () => filterRecords(pipe.records, { q: state.q, icp: state.icp, regionId, mine: state.mine, me, owner: state.owner }),
    [pipe.records, state.q, state.icp, regionId, state.mine, me, state.owner]
  );
  // #3980 (R1): each host's next dated thing, for the next-event line and the
  // "No next event" and "Go live soon" Due choices.
  const isHostBoard = pipeline === "hosts";
  const hostNext = useHostNext(isHostBoard ? pipe.records.map((r) => r.id) : [], { enabled: isHostBoard && !!def });
  const hostDue = isHostBoard && (state.due === "nonext" || state.due === "soon") ? state.due : "";
  const shown = useMemo(
    () => (hostDue ? filtered.filter((r) => hostPassesFilter(hostNext.byId[r.id], hostDue)) : filtered),
    [hostDue, filtered, hostNext.byId]
  );
  // #4255: the Due choice, then the board. Every card that passes the filters
  // is in exactly one column (lib/outreachView.js boardColumns), and the funnel
  // counts the same cards, so the numbers on the page are the cards shown.
  const dueShown = useMemo(() => filterByDueChip(shown, state.due, today), [shown, state.due, today]);
  const columns = useMemo(() => (def ? boardColumns(def, dueShown.map(forDisplay), today) : []), [def, dueShown, today]);
  const funnelCounts = useMemo(() => stageCounts(dueShown), [dueShown]);
  const isAdmin = canOpenPage(access, "overview");
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState("");
  const filtersOn = hasActiveFilters(state);
  const stack = usePanelStack(search, setSearch);

  // ── Open card ───────────────────────────────────────────────────────────
  const [focus, setFocus] = useState(null); // { id, field }
  const [activityTick, setActivityTick] = useState(0);
  // True while the open card has its own history entry (it was opened by a
  // click on this page). Closing then goes BACK to the entry before it, so the
  // Back button never reopens a card that was closed with X.
  const cardEntryPushed = useRef(false);
  const openCard = useCallback(
    (id, { field = null, replace = false } = {}) => {
      setFocus(field ? { id, field } : null);
      if (!replace && !stateRef.current.card) cardEntryPushed.current = true;
      // A new first panel starts without a second one.
      patch({ card: id, side: "" }, { replace });
    },
    [patch]
  );
  const closeCard = useCallback(() => {
    setFocus(null);
    if (!stateRef.current.card) return;
    // #4255: with a second panel open, both close here (Back would only
    // close the second one).
    if (stateRef.current.side) {
      cardEntryPushed.current = false;
      patch({ card: "", side: "" }, { replace: true });
      return;
    }
    if (cardEntryPushed.current) {
      cardEntryPushed.current = false;
      window.history.back();
    } else {
      patch({ card: "" }, { replace: true });
    }
  }, [patch]);
  useEffect(() => {
    if (!state.card) cardEntryPushed.current = false;
  }, [state.card]);
  // #4571 design v5: Mark signed on a card opens it on the agreement.
  // #4571 design v5: Work and records link both ways. A host or creator named
  // on a Work card (panel two) opens as THIS page's record panel; one from the
  // other pipeline switches to its tab with the card open (recordSideRoute).
  // #4677: `openFrom(slot, side)` is the same, from a link inside panel
  // `slot` (a link in panel two opens panel three).
  const recordLinks = useMemo(() => {
    const openFrom = (slot, side) => {
      const route = recordSideRoute(side, pipeline);
      if (route.kind === "here") openCard(route.id);
      else if (route.kind === "tab") window.location.hash = route.hash;
      else stack.openFrom(slot, side);
    };
    return { openSide: (side) => openFrom(1, side), openFrom };
  }, [pipeline, openCard, stack.openFrom]); // eslint-disable-line react-hooks/exhaustive-deps
  const openRecord = useCallback((record, opts) => openCard(record.id, { field: opts?.field || null }), [openCard]);

  // ── Moving a card ───────────────────────────────────────────────────────
  // The Undo toast for the last move. It is taken away as soon as something
  // else is logged on that card, because the server would then refuse the undo.
  const undoToast = useRef(null);
  const clearUndoToast = useCallback(
    (recordId) => {
      const live = undoToast.current;
      if (live && (!recordId || live.recordId === recordId)) {
        removeToast(live.toastId);
        undoToast.current = null;
      }
    },
    [removeToast]
  );

  // Where a failed move reports to. Normally a toast; while the Lost/Passed
  // question is open it reports there instead, so the typed reason is kept.
  const moveErrorSink = useRef(null);

  const undoMove = useCallback(
    async (activityId) => {
      undoToast.current = null;
      try {
        await pipe.undoMove(activityId);
        setActivityTick((n) => n + 1);
        addToast({ variant: "success", title: "Move undone" });
      } catch (err) {
        addToast({ variant: "error", title: "Couldn't undo that move", description: errorWords(err) });
      }
    },
    [pipe, addToast]
  );

  /** A move the server refused because the card had moved: say where it is. */
  const explainStale = useCallback(
    async (shown, to, err) => {
      let fresh;
      try {
        fresh = await pipe.checkFresh(shown.id);
      } catch (again) {
        if (again?.token === "not_found") {
          pipe.dropRecord(shown.id);
          addToast({ variant: "warning", title: `${shown.name} is no longer here`, description: "It was deleted. The board is up to date now." });
        } else {
          addToast({ variant: "warning", title: `${shown.name} didn't move`, description: errorWords(err) });
        }
        return;
      }
      pipe.applyRecord(fresh.record);
      setActivityTick((n) => n + 1);
      const verdict = freshnessVerdict(def, shown, fresh.record, to, fresh.activity);
      if (verdict.kind === "go") {
        // It is back where this person saw it: nothing to explain but the refusal.
        addToast({ variant: "warning", title: `${shown.name} didn't move`, description: errorWords(err) });
        return;
      }
      addToast({ variant: verdict.kind === "already" ? "info" : "warning", title: verdict.title, description: verdict.description });
    },
    [pipe, def, addToast]
  );

  const performMove = useCallback(
    async (record, to, reason = null) => {
      clearUndoToast(record.id);
      try {
        const res = await pipe.moveStage(record, to, reason);
        setActivityTick((n) => n + 1);
        // The server says the card was already there: someone made the same
        // move at the same moment. Say so, so this press is not silent.
        if (!res.changed) {
          addToast({
            variant: "info",
            title: `${record.name} is already in ${stageLabel(def, to)}`,
            description: "Someone else made the same move first. Nothing else was changed.",
          });
        }
        if (!res.changed) return true;
        const toastId = addToast({
          variant: "success",
          title: `${record.name} moved to ${stageLabel(def, to)}`,
          duration: UNDO_MS,
          action: res.activity_id
            ? {
                label: "Undo",
                onClick: () => undoMove(res.activity_id),
                // From the keyboard with no card open: back to the card on the board.
                focusAfter: () => [...document.querySelectorAll("[data-record-id]")].find((el) => el.getAttribute("data-record-id") === record.id) || addButtonRef.current,
              }
            : undefined,
        });
        undoToast.current = { toastId, recordId: record.id };
        return true;
      } catch (err) {
        if (err?.token === "not_found") pipe.dropRecord(record.id);
        if (err?.token === "stage_changed") {
          // Someone moved the card between the look and the move, so the
          // server moved nothing. Read the card again and say who moved it
          // where: the same words as a card found moved before the move was
          // sent. (The Lost/Passed question closes: failure stays empty.)
          await explainStale(record, to, err);
          return false;
        }
        if (moveErrorSink.current && err?.token !== "not_found") {
          moveErrorSink.current(errorWords(err));
          return false;
        }
        addToast({ variant: "error", title: `${record.name} didn't move`, description: errorWords(err) });
        if (err?.token === "agreement_required") openCard(record.id, { field: "agreement" });
        return false;
      }
    },
    [pipe, def, addToast, clearUndoToast, undoMove, openCard, explainStale]
  );

  const requestMove = useCallback(
    async (shown, to) => {
      if (!def || !shown || shown.stage === to) return;
      if (!online) {
        addToast({ variant: "warning", title: "You're offline", description: "The card stays where it is. Try again once you're back." });
        return;
      }
      // The board may be old: ask the server where the card is NOW before
      // moving it, so a card a colleague already moved is never moved again
      // from where it used to be. (The move itself also names the stage it
      // saw, and the server refuses it if the card moved in between.)
      pipe.setBusy(shown.id, true);
      let fresh;
      try {
        fresh = await pipe.checkFresh(shown.id);
      } catch (err) {
        if (err?.token === "not_found") {
          pipe.dropRecord(shown.id);
          addToast({ variant: "warning", title: `${shown.name} is no longer here`, description: "It was deleted. The board is up to date now." });
        } else {
          addToast({ variant: "error", title: `${shown.name} didn't move`, description: loadErrorWords(err) });
        }
        return;
      } finally {
        pipe.setBusy(shown.id, false);
      }
      const record = fresh.record;
      pipe.applyRecord(record);
      const verdict = freshnessVerdict(def, shown, record, to, fresh.activity);
      if (verdict.kind !== "go") {
        setActivityTick((n) => n + 1);
        addToast({ variant: verdict.kind === "already" ? "info" : "warning", title: verdict.title, description: verdict.description });
        return;
      }
      const block = moveBlocker(def, record, to);
      if (block) {
        if (block.token === "same") return;
        addToast({ variant: "warning", title: BLOCK_TITLES[block.token] || "That move isn't possible", description: block.message });
        // Show the person the field that unblocks the move.
        if (block.token === "agreement_required") openCard(record.id, { field: "agreement" });
        return;
      }
      if (stageDef(def, to)?.terminal) {
        // Lost and Passed need a reason: ask BEFORE anything moves.
        setReasonError("");
        setReasonFor({ record, to });
        return;
      }
      performMove(record, to);
    },
    [def, online, pipe, addToast, openCard, performMove]
  );

  // A failed move to Lost or Passed keeps the question open, with the reason
  // that was typed and the reason it failed.
  const confirmReason = async (reason) => {
    if (!reasonFor) return;
    setReasonBusy(true);
    setReasonError("");
    let failure = "";
    moveErrorSink.current = (words) => {
      failure = words;
    };
    const ok = await performMove(reasonFor.record, reasonFor.to, reason);
    moveErrorSink.current = null;
    setReasonBusy(false);
    if (ok || !failure) setReasonFor(null);
    else setReasonError(failure);
  };

  // ── Add, delete ─────────────────────────────────────────────────────────
  const handleDelete = useCallback(
    async (record) => {
      clearUndoToast(record.id);
      try {
        await pipe.remove(record.id);
      } catch (err) {
        addToast({ variant: "error", title: `${record.name} wasn't deleted`, description: errorWords(err) });
        return false;
      }
      if (stateRef.current.card === record.id) {
        // Nothing typed on a deleted card is worth keeping it open for.
        if (guardRef.current?.id === record.id) guardRef.current.discard();
        closeCard();
        // The card that had focus is gone: put focus somewhere real.
        setTimeout(() => addButtonRef.current?.focus(), 120);
      }
      addToast({
        variant: "success",
        title: `${record.name} deleted`,
        duration: UNDO_MS,
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              await pipe.restore(record.id);
              addToast({ variant: "success", title: `${record.name} is back` });
            } catch (err) {
              addToast({ variant: "error", title: `Couldn't bring ${record.name} back`, description: errorWords(err) });
            }
          },
        },
      });
      return true;
    },
    [pipe, addToast, clearUndoToast, closeCard]
  );

  const handleCreate = useCallback(
    async (fields, requestKey) => {
      let res;
      try {
        res = await pipe.create(fields, requestKey);
      } catch (err) {
        return { message: errorWords(err) };
      }
      if (res?.status === "duplicate") return { duplicate: res.existing, reason: res.reason || "name" };
      const record = res.record;
      openCard(record.id, { replace: true });
      addToast({
        variant: "success",
        title: `${record.name} added to ${stageLabel(def, record.stage)}`,
        duration: UNDO_MS,
        // Undoing an add is a delete, which only an owner or admin may do.
        action: canDelete
          ? { label: "Undo", onClick: () => handleDelete(record) }
          : { label: "Open", onClick: () => openCard(record.id) },
      });
      return { ok: true };
    },
    [pipe, def, canDelete, addToast, openCard, handleDelete]
  );

  // The drawer's writes: a logged entry or a brand link adds to the card's
  // history, after which the last move can no longer be undone.
  const drawerPipe = useMemo(
    () => ({
      ...pipe,
      log: async (id, ...rest) => {
        clearUndoToast(id);
        return pipe.log(id, ...rest);
      },
      update: async (id, changes) => {
        if (changes && Object.hasOwn(changes, "brand_id")) clearUndoToast(id);
        return pipe.update(id, changes);
      },
    }),
    [pipe, clearUndoToast]
  );

  // ── Screen ──────────────────────────────────────────────────────────────
  const loadError = cfg.error || pipe.error;
  const loading = !loadError && (cfg.loading || pipe.loading);
  const ready = !loading && !loadError && !!def;
  // The card on screen. Normally the one the address names; but a card whose
  // edits are not all saved is HELD on screen when the address lets go of it
  // (Close, Escape, Back), its edits are sent, and it only then closes. If
  // they cannot be sent it stays open and says so.
  const urlCard = state.card && state.card !== NEW_CARD ? state.card : "";
  const [shownCard, setShownCard] = useState(urlCard);
  const holding = shouldHoldCard(shownCard, urlCard, dirtyCard);
  if (shownCard !== urlCard && !holding) setShownCard(urlCard);
  const openId = holding ? shownCard : urlCard;
  useEffect(() => {
    if (!holding) return undefined;
    let live = true;
    const guard = guardRef.current;
    Promise.resolve(guard ? guard.flush() : true).then((ok) => {
      if (!live || ok) return;
      // Not saved: the card stays, so the address names it again, in a
      // history entry of ITS OWN on top of the board's: a new entry is added
      // and then given the card's address. X, Escape and Back therefore all
      // behave the same however many times they are refused (each one goes
      // back to the board's entry, the card is held, and it is put back
      // here), and Back never leaves the page while something is unsent.
      window.history.pushState(null, "", window.location.href);
      cardEntryPushed.current = true;
      setSearch(buildCrmSearch({ ...stateRef.current, card: shownCard }), { replace: true });
    });
    return () => {
      live = false;
    };
  }, [holding, shownCard, setSearch]);
  // When a card closes, keyboard focus goes back to that card on the board.
  // (The drawer returns focus to where it was, but a card that changed column
  // while it was open is a new element, so it is found again by its id.)
  const lastOpenId = useRef("");
  useEffect(() => {
    const closed = lastOpenId.current;
    lastOpenId.current = openId;
    if (!closed || openId) return undefined;
    const t = setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body && document.body.contains(active)) return;
      const card = [...document.querySelectorAll("[data-record-id]")].find((el) => el.getAttribute("data-record-id") === closed);
      (card || addButtonRef.current)?.focus();
    }, 80);
    return () => clearTimeout(t);
  }, [openId]);
  const openRecordInList = openId ? pipe.records.find((r) => r.id === openId) || null : null;
  const addDisabled = !ready || !online;

  const retry = () => {
    if (cfg.error) cfg.retry();
    else pipe.refetch();
  };
  const clearFilters = () => patch({ q: "", icp: "", region: "", mine: false, owner: "", due: "" }, { replace: true });

  // #4130: a new due date on the stale cards on screen, in bulk. #4255: from
  // the Stale column's header (owner and admins).
  const staleOnScreen = columns.find((c) => c.id === "stale")?.cards || [];
  const confirmReset = async (newDue) => {
    setResetBusy(true);
    setResetError("");
    try {
      const res = await resetStaleDue(pipeline, staleOnScreen.map((r) => r.id), newDue, today);
      setResetOpen(false);
      addToast({
        variant: "success",
        title: `${Number(res?.reset || 0).toLocaleString()} due ${Number(res?.reset) === 1 ? "date" : "dates"} moved to ${newDue}`,
        description: Number(res?.skipped) > 0 ? `${res.skipped} had already changed, so they were left alone.` : undefined,
      });
      pipe.refetch();
    } catch (err) {
      setResetError(errorWords(err));
    } finally {
      setResetBusy(false);
    }
  };
  // "Fill in" from Needs attention opens the card on its first missing field.
  useEffect(() => {
    if (!state.fill || !openRecordInList) return;
    const first = hostMissing(openRecordInList)[0];
    const field = first === "type" ? "icp" : first === "region" ? "region_id" : first === "contact" ? "contact" : null;
    setFocus(field ? { id: openRecordInList.id, field } : null);
    patch({ fill: false }, { replace: true });
  }, [state.fill, openRecordInList, patch]);
  const addButton = (variant = "primary", size = "md", ref = null) => (
    <Button ref={ref} variant={variant} size={size} icon={Plus} className="min-h-11" disabled={addDisabled} onClick={() => openCard(NEW_CARD)}>
      Add {singular}
    </Button>
  );

  const resetButton = isAdmin && staleOnScreen.length > 0 ? (
    <Button variant="secondary" size="sm" icon={CalendarClock} className="min-h-11" disabled={!ready || !online} onClick={() => { setResetError(""); setResetOpen(true); }}>
      Reset {staleOnScreen.length.toLocaleString()} due {staleOnScreen.length === 1 ? "date" : "dates"}
    </Button>
  ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title={outreach ? "Hosts and creators" : title}
        description={`${canDrag ? "Drag a card to move it, or use the arrow on the card." : "Use the arrow on a card to move it."} Stale cards wait in the first column until they get a new next-step date.`}
        actions={addButton("primary", "md", addButtonRef)}
        tabs={outreach?.tabs || null}
      />

      {!online && (
        <AlertCard variant="warning">{OFFLINE_WORDS}</AlertCard>
      )}
      {/* #4571 W4: booked demos that are not linked to a host card yet. */}
      {pipeline === "hosts" && online && <DemosBanner />}

      {loadError ? (
        <AlertCard
          variant="error"
          title={`Couldn't load ${title.toLowerCase()}`}
          action={
            <Button variant="secondary" size="sm" onClick={retry}>
              Retry
            </Button>
          }
        >
          {loadErrorWords(loadError)}
        </AlertCard>
      ) : (
        <>
          {/* #4255: the funnel counts the cards the board shows, after the same filters. */}
          {ready ? (
            <FunnelStrip def={def} stages={funnelCounts} label={`${title} funnel`} />
          ) : (
            <Skeleton height={96} style={{ borderRadius: 12 }} />
          )}

          <PipelineToolbar
            pipeline={pipeline}
            state={state}
            def={def}
            regions={config?.regions}
            team={config?.team}
            me={me}
            hasNoRegion={pipe.records.some((r) => !r.region_id)}
            disabled={!ready}
            canAddRegion={!!config?.me?.can_add_region}
            onRefreshRegions={cfg.retry}
            onChange={patch}
          />

          {ready && pipe.truncated && (
            <AlertCard variant="info">Showing the 5,000 most recently changed. Use search to find older ones.</AlertCard>
          )}

          {(
            <div role="group" aria-label="View" className="flex flex-wrap gap-1">
              {[["", "Board"], ...(pipeline === "hosts" ? [["calls", "My calls today"]] : []), ["duplicates", "Duplicate pairs"], ["archived", "Show archived"]].map(([v, l]) => (
                <button key={l} type="button" aria-pressed={(state.view || "") === v} onClick={() => patch({ view: v })}
                  className={`min-h-11 rounded-full border px-3 text-[13px] font-semibold ${(state.view || "") === v ? "border-[var(--color-brand-500)] bg-[var(--color-brand-50)] text-[var(--color-brand-700)]" : "border-[var(--gray-200)] text-[var(--color-text-secondary)]"}`}>{l}</button>
              ))}
            </div>
          )}
          <HostNextContext.Provider value={isHostBoard ? hostNext.byId : null}>
          {pipeline === "hosts" && state.view === "calls" ? (
            <CallsQueue def={def} today={today} tick={activityTick} onOpen={(id) => openCard(id)} />
          ) : state.view === "archived" ? (
            <ArchivedList pipeline={pipeline} def={def} tick={activityTick} onOpen={(id) => openCard(id)} />
          ) : state.view === "duplicates" ? (
            <DuplicatePairs pipeline={pipeline} def={def} tick={activityTick} onOpen={(id) => openCard(id)} />
          ) : loading ? (
            <PipelineBoardSkeleton />
          ) : pipe.records.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-[var(--gray-300)] bg-[var(--color-background-primary)] px-4 py-12 text-center">
              <p className="max-w-md text-sm text-[var(--color-text-secondary)]">
                {pipeline === "hosts"
                  ? canOpenPage(access, "beta-leads")
                    ? "No hosts yet. Add the first one with Add host above, or turn a beta lead into a host."
                    : "No hosts yet. Add the first one with Add host above."
                  : "No creators yet. Add the first one with Add creator above."}
              </p>
              {pipeline === "hosts" && canOpenPage(access, "beta-leads") && (
                <Button variant="secondary" onClick={() => onTabChange?.("beta-leads")}>
                  Open Beta leads
                </Button>
              )}
            </div>
          ) : dueShown.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-[var(--gray-300)] bg-[var(--color-background-primary)] px-4 py-12 text-center">
              <p className="text-sm text-[var(--color-text-secondary)]">No {singular}s match.</p>
              {filtersOn && (
                <Button variant="secondary" className="min-h-11" onClick={clearFilters}>
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            <PipelineBoard
              def={def}
              columns={columns}
              staleAction={resetButton}
              regions={config.regions}
              team={config.team}
              today={today}
              pendingIds={pipe.pendingIds}
              disabled={!online}
              canDrag={canDrag}
              onOpen={openRecord}
              onMove={requestMove}
            />
          )}
          </HostNextContext.Provider>
        </>
      )}

      {/* Everything that opens over the board is drawn in its own layer, at
          the top of the page (lib/crmLayers.js has the one stacking order):
          the card panel or the add form in "card", and the Lost/Passed
          question in "dialog", which is always above an open card. */}
      <PipelineOverlays
        card={
          <PanelLinksContext.Provider value={recordLinks}>
            <PanelStack
              stack={stack}
              firstSize={ready && openId && state.card !== NEW_CARD ? "record" : "default"}
              over={stack.side?.kind === "card" || stack.side?.kind === "thread"}
              firstTitle={openRecordInList?.name || ""}
              first={
                ready && state.card === NEW_CARD && !holding ? (
                  <Drawer open onClose={closeCard} title={`New ${singular}`}>
                    {/* Room at the end of the form, so a message shown over it on a
                        phone never hides its last fields (components/ui/Toast.jsx). */}
                    <div style={{ paddingBottom: "var(--toast-clear, 0px)" }}>
                      <AddRecordForm
                        pipeline={pipeline}
                        def={def}
                        config={config}
                        records={pipe.records}
                        defaults={{ icp: state.icp, regionId: regionId === NO_REGION ? "" : regionId, me }}
                        disabled={!online}
                        canAddRegion={!!config?.me?.can_add_region}
                        onRefreshRegions={cfg.retry}
                        onCreate={handleCreate}
                        onOpenExisting={(id) => openCard(id, { replace: true })}
                        onCancel={closeCard}
                      />
                    </div>
                  </Drawer>
                ) : ready && openId ? (
                  <Suspense fallback={<Drawer open onClose={closeCard} title={`Opening ${singular}`}><p role="status" aria-busy="true" className="text-sm text-[var(--color-text-secondary)]">Loading…</p></Drawer>}>
                  <RecordPanel
                    key={openId}
                    pipeline={pipeline}
                    def={def}
                    config={config}
                    recordId={openId}
                    listRecord={openRecordInList}
                    pipe={drawerPipe}
                    online={online}
                    canDelete={canDelete}
                    focusField={focus?.id === openId ? focus.field : null}
                    activityTick={activityTick}
                    suspended={!!reasonFor}
                    holding={holding}
                    guardRef={guardRef}
                    onDirtyChange={handleDirtyChange}
                    onClose={closeCard}
                    onRequestMove={requestMove}
                    onDelete={handleDelete}
                    onOpenCard={(id) => openCard(id, { replace: true })}
                    onRefreshRegions={cfg.retry}
                    onHygieneChanged={() => setActivityTick((n) => n + 1)}
                  />
                  </Suspense>
                ) : null
              }
              second={stack.side ? <SidePanel side={stack.side} onClose={stack.closeSide} onChanged={() => pipe.refetch({ quiet: true })} /> : null}
              third={stack.third ? <SidePanel key={`${stack.third.kind}:${stack.third.id}`} side={stack.third} onClose={stack.closeThird} onChanged={() => pipe.refetch({ quiet: true })} /> : null}
            />
          </PanelLinksContext.Provider>
        }
        dialog={
          reasonFor ? (
            <ReasonPrompt
              key={reasonFor ? `${reasonFor.record.id}:${reasonFor.to}` : "closed"}
              open={!!reasonFor}
              stageId={reasonFor?.to}
              recordName={reasonFor?.record?.name}
              busy={reasonBusy}
              error={reasonError}
              onConfirm={confirmReason}
              onCancel={() => {
                setReasonError("");
                setReasonFor(null);
              }}
            />
          ) : null
        }
      />

      {/* #4130: the bulk due-date reset asks first, in the shared Modal. */}
      {resetOpen && (
        <ResetDueModal
          open
          count={staleOnScreen.length}
          singular={singular}
          today={today}
          busy={resetBusy}
          error={resetError}
          onConfirm={confirmReset}
          onCancel={() => setResetOpen(false)}
        />
      )}
    </div>
  );
}

export function HostsPage(props) {
  return <PipelinePage pipeline="hosts" {...props} />;
}

export function CreatorsPage(props) {
  return <PipelinePage pipeline="creators" {...props} />;
}
