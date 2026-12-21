// Issue #4847 S3, S11, S12, S15, S18, S24, S33 — Work › Pipeline.
//
// Tabs Hosts, Creators and Locals (underline). Columns come from the stages
// table (crm_config): active stages in order; a card still in a legacy stage
// sits in the column that stage is shown in, with the dashed Needs review
// chip. Parked and Show Lost are filters; Overdue replaces the Stale column.
// The stage strip (one cell per column with its count) replaces the funnel.
// Each card: grade disc, type and city, source, due, owner and last note,
// Parked chip, "Also Creators · Replied", Needs review. Drag to move, or the
// card's Move menu (keyboard and touch). Every move first asks the server what
// it needs and what it starts (crm_move_preview): missing proof opens "Log it
// first", Lost asks a reason, an automation shows "This starts …" with Move
// and Move without automations (logged). Park is a button on the card, never
// a drop target. A card opens as a workspace panel.
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useHashQuery } from "../../hooks/useHashQuery";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { subscribeBoardChanged } from "../../lib/boardSignal";
import { refreshStages, useCrmConfig } from "../../hooks/useCrmConfig";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { carryPanels } from "../../lib/workspacePanels";
import { useToast } from "../../context/ToastContext";
import { useAuth } from "../../context/AuthContext";
import { canOpenPage } from "../../lib/access";
import * as crm from "../../services/crmService";
import { dueWords } from "../../lib/nextAction";
import { ConversionView } from "./ConversionView";
import { errorWords } from "../../lib/crmModel";
import { filterRows, keepDecisionCards, parseFilters, withFilters } from "../../lib/workFilters";
import { Chip, DueChip, FOCUS, GradeDisc, LateSkeleton, NoOwner, OwnerAvatar, ReasonSheet, ScreenError, SOURCE_WORDS, SourceChip, shortDate } from "./WorkKit";
import { FilterBar } from "./FilterBar";
import { StageSheet } from "./StageSheet";
import { MenuItem, Popover } from "../ops/Popover";
import { stageAbilities, stageAutomationsHref, stageOrderAfterMove } from "../../lib/stageEdits";
import { MoreHorizontal } from "lucide-react";
import { DemosBanner } from "../leads/DemosBanner";
import { EmbeddedPageContext } from "../layout/embeddedPage";
import { Drawer } from "../ui/Drawer";
import { AddRecordForm } from "../crm/AddRecordForm";
import { useCrmPipeline, useOnline } from "../../hooks/useCrmPipeline";
import { PersonName } from "../crm/PersonName";
import { personBusinessLine, proofIntro } from "../../lib/personCardModel";
import { CREATOR_COLUMNS, creatorCardThumb, creatorColumnFor, payoutNameReview, verificationWord } from "../../lib/creatorPrograms";
import { creatorProgramOnBoard, creatorProgramUnlinked } from "../../services/flowsService";
import { lastViewedProps, listNav, openListRow, useLastViewed } from "../../lib/listNav";

/** #4847 M60: the Creators board's Program filter (shown only with the Gigs page's access). */
export const PROGRAM_FILTERS = Object.freeze([{ id: "any", label: "Any" }, ...CREATOR_COLUMNS.map(({ id, label }) => ({ id, label }))]);
const PROGRAM_NEW_LIST = "pipeline:creators:program-new";

const ProgramLocalsPage = lazy(() => import("../../pages/ProgramLocalsPage").then((m) => ({ default: m.ProgramLocalsPage })));

const TABS = [["hosts", "Hosts"], ["creators", "Creators"], ["locals", "Locals"]];

/** The board's columns: active, non-legacy stages; Lost only when shown. */
export function boardStages(def, showLost) {
  return (def?.stages || []).filter((s) => !s.legacy && !s.retired && (s.kind !== "state" || (showLost && (s.id === "lost" || s.id === "passed"))));
}

function BoardCard({ row, today, onOpen, canDrag, mark = null, now = Date.now(), program = null, viewed = {} }) {
  const owner = row.owners?.[0];
  // #4847 M41: the card's next action and when, in one line; overdue gets the due-orange edge and the words.
  const due = mark && mark.action !== "parked" && mark.action !== "none" ? dueWords(mark.due, now, mark.zone) : null;
  const other = row.other?.[0];
  // #4847 S3.7 (Part A): the name and the last note wrap instead of being cut;
  // the card has no move control of its own: drag it, or open it and use the
  // stage stepper (S6.3), which works by keyboard and touch.
  return (
    <article data-record-id={row.id} draggable={canDrag} onDragStart={(e) => { e.dataTransfer.setData("text/plain", row.id); e.dataTransfer.effectAllowed = "move"; }}
      data-overdue={due?.overdue ? "" : undefined} {...viewed}
      className={`min-w-0 rounded-[10px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] ${due?.overdue ? "border-l-[4px] border-l-[var(--a-due)]" : ""}`}>
      <button type="button" onClick={() => onOpen(row)} aria-label={`Open ${personBusinessLine(row)}`}
        className={`flex w-full min-w-0 flex-col items-start gap-1.5 rounded-[9px] p-2.5 text-left ${FOCUS}`}>
        <span data-card-name="" className="w-full min-w-0 break-words text-[14px] font-semibold leading-snug text-[var(--a-ink)]"><PersonName row={row} stacked businessClassName="font-normal text-[var(--a-text2)]" /></span>
        <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
          <GradeDisc grade={row.grade} />
          {(row.icp_label || row.city) && <Chip>{[row.icp_label, row.city].filter(Boolean).join(" · ")}</Chip>}
        </span>
        <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
          <SourceChip source={row.source} />
          {due ? <Chip tone={due.tone}>{due.words}</Chip> : !mark && <DueChip due={row.due_on} today={today} />}
          {row.parked_until && <Chip tone="due">Parked until {shortDate(row.parked_until)}{row.parked_reason ? ` · ${row.parked_reason}` : ""}</Chip>}
          {row.review_state === "needs_review" && <Chip dashed title={`Was ${row.legacy_stage || row.stage}`}>Needs review</Chip>}
          {other && <Chip tone="info">Also {other.pipeline === "creators" ? "Creators" : "Hosts"} · {other.stage_label}</Chip>}
          {program && <span data-program-chip=""><Chip tone="info">Programme · {(CREATOR_COLUMNS.find((c) => c.id === creatorColumnFor(program.verification)) || {}).label || verificationWord(program.verification)}</Chip></span>}
        </span>
        <span className="flex w-full min-w-0 items-start gap-1.5">
          {owner ? <OwnerAvatar owner={owner} /> : <NoOwner />}
          {mark && mark.action !== "parked" && <span data-card-next="" className="min-w-0 flex-1 break-words text-[12.5px] leading-snug"><span className="mr-1 text-[10.5px] font-bold uppercase tracking-[0.05em] text-[var(--a-text2)]">Next</span><b className="font-semibold text-[var(--a-ink)]">{mark.what}</b></span>}
          {!mark && row.last?.body && <span data-card-note="" className="min-w-0 flex-1 break-words text-[12.5px] leading-snug text-[var(--a-text2)] [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:3] overflow-hidden">{row.last.body}</span>}
        </span>
      </button>
    </article>
  );
}

export function PipelineView({ me }) {
  const { access } = useAuth();
  const { addToast } = useToast();
  const [search, setSearch] = useHashQuery("work-board");
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const tab = TABS.some(([id]) => id === params.get("tab")) ? params.get("tab") : "hosts";
  const canProgram = tab === "creators" && canOpenPage(access, "program-gigs");
  const programFilter = canProgram && PROGRAM_FILTERS.some((f) => f.id === params.get("program")) ? params.get("program") : "any";
  const showConversion = params.get("show") === "conversion" && tab === "hosts";
  const filters = useMemo(() => parseFilters(search), [search]);
  const cfg = useCrmConfig();
  const pipeline = tab === "creators" ? "creators" : "hosts";
  const def = cfg.config?.pipelines?.[pipeline] || null;
  const board = useOpsPoll(() => crm.fetchBoard(pipeline), { key: `board|${pipeline}`, intervalMs: 60_000, enabled: tab !== "locals" });
  // #4847 retest P3: a card moved from its side panel (Book it for them) shows in its new column at once.
  const refetchBoard = board.refetch;
  useEffect(() => subscribeBoardChanged((p) => { if (p === pipeline) refetchBoard?.({ quiet: true }); }), [pipeline, refetchBoard]);
  // #4847 M41: each host card's next action (the same rule as the host card and Next up).
  const marks = useOpsPoll(() => crm.fetchNextActionsBoard(), { key: "next-actions-board", intervalMs: 60_000, enabled: pipeline === "hosts" && tab !== "locals" });
  const markOf = (id) => (pipeline === "hosts" ? marks.data?.cards?.[id] || null : null);
  const refetchMarks = marks.refetch;
  useEffect(() => { refetchMarks?.({ quiet: true }); }, [board.data, refetchMarks]);
  const ws = useWorkspacePanels();
  const online = useOnline();
  const writer = useCrmPipeline(pipeline, { enabled: false });
  const adding = params.get("addhost") === pipeline;
  const closeAdd = () => { const q = new URLSearchParams(search); q.delete("addhost"); setSearch(q.toString(), { replace: true }); };
  const [move, setMove] = useState(null); // { row, to, preview }
  const [dragOver, setDragOver] = useState("");
  const [stageSheet, setStageSheet] = useState(null);
  const canDrag = typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;

  const icpLabel = useMemo(() => Object.fromEntries((def?.icps || []).map((i) => [i.id, i.label])), [def]);
  const allRows = useMemo(() => (board.data?.records || []).map((r) => ({ ...r, icp_label: icpLabel[r.icp] || "" })), [board.data, icpLabel]);
  const today = board.data?.today || "";
  // #4847 final gate 3 P3-F4-8: a parked card waiting on "mark Lost?" stays in view, so a person can reach it.
  const keepParked = useMemo(() => (pipeline === "hosts" ? keepDecisionCards(marks.data?.cards) : null), [pipeline, marks.data]);
  // #4847 M60 (spec 6.3): one Creators view. Programme members with no card sit in the first column; members on a
  // card carry a Programme chip; the Program filter narrows both. Only with the Gigs page's access.
  const unlinked = useOpsPoll(() => creatorProgramUnlinked(), { key: "program-unlinked", intervalMs: 60_000, enabled: canProgram });
  const onBoard = useOpsPoll(() => creatorProgramOnBoard(), { key: "program-on-board", intervalMs: 60_000, enabled: canProgram });
  const programOf = (id) => (canProgram ? onBoard.data?.[id] || null : null);
  const inProgramColumn = (verification) => programFilter === "any" || creatorColumnFor(verification) === programFilter;
  const filteredRows = useMemo(() => filterRows(allRows, filters, { me, today, keepParked }), [allRows, filters, me, today, keepParked]);
  const rows = useMemo(() => (programFilter === "any" ? filteredRows
    : filteredRows.filter((r) => onBoard.data?.[r.id] && inProgramColumn(onBoard.data[r.id].verification))), [filteredRows, programFilter, onBoard.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const newMembers = useMemo(() => (canProgram ? (unlinked.data || []).filter((m) => inProgramColumn(m.verification)) : []), [canProgram, unlinked.data, programFilter]); // eslint-disable-line react-hooks/exhaustive-deps
  const stages = boardStages(def, filters.lost);
  const columns = stages.map((s) => ({ ...s, cards: rows.filter((r) => (r.column || r.stage) === s.id) }));
  const shownTotal = allRows.filter((r) => !r.parked_until && r.stage !== "lost" && r.stage !== "passed").length;

  const setTab = (id) => {
    const p = new URLSearchParams(search);
    p.set("tab", id); p.delete("program");
    setSearch(p.toString(), { replace: true });
  };
  const setProgramFilter = (id) => { const p = new URLSearchParams(search); if (id === "any") p.delete("program"); else p.set("program", id); setSearch(p.toString(), { replace: true }); };
  const setF = (next) => setSearch(withFilters(search, next), { replace: true });
  // #4847 M60: a card opens bound to its column (Previous / Next steps through that column).
  const kind = pipeline === "creators" ? "creator" : "host";
  const columnListId = (stageId) => `pipeline:${pipeline}:${stageId}`;
  const open = (row) => openListRow(columnListId(row.column || row.stage), { kind, id: row.id }, ws.open);
  const lastNew = useLastViewed(PROGRAM_NEW_LIST);   // also re-renders the board when any list's last-viewed row changes
  useEffect(() => {
    for (const c of columns) listNav.publish(columnListId(c.id), { key: `${pipeline}|${search}`, rows: c.cards.map((r) => ({ kind, id: r.id, label: r.name })), label: c.label });
    if (canProgram) listNav.publish(PROGRAM_NEW_LIST, { key: `program|${programFilter}`, rows: newMembers.map((m) => ({ kind: "program-creator", id: m.creator_id, label: m.display_name })), label: "New in the programme" });
  }, [columns.map((c) => `${c.id}:${c.cards.map((r) => r.id).join(".")}`).join("|"), newMembers.map((m) => m.creator_id).join("."), pipeline]); // eslint-disable-line react-hooks/exhaustive-deps

  const doMove = async (row, to, { reason = null, skip = false } = {}) => {
    try {
      const res = await crm.moveInPipeline(row.id, pipeline, to, { reason, expectedFrom: row.stage, skipAutomations: skip });
      const label = stages.find((s) => s.id === to)?.label || def?.stages?.find((s) => s.id === to)?.label || to;
      addToast({ variant: "success", title: res?.changed === false ? `${row.name} is already in ${label}` : `${row.name} moved to ${label}`, description: skip ? "Moved without automations. That is logged." : undefined });
      board.refetch({ quiet: true });
      return "";
    } catch (e) {
      if (e?.token === "proof_required") { setMove({ row, to, preview: { proof_words: e.message } , refused: true }); return ""; }
      board.refetch({ quiet: true });
      return errorWords(e);
    }
  };
  const requestMove = async (row, to) => {
    if (row.stage === to) return;
    let preview;
    try { preview = await crm.previewMove(row.id, pipeline, to); }
    catch (e) { addToast({ variant: "error", title: `${row.name} didn’t move`, description: errorWords(e) }); return; }
    if (preview.proof_missing || preview.terminal || (preview.starts || []).length) { setMove({ row, to, preview }); return; }
    const failure = await doMove(row, to);
    if (failure) addToast({ variant: "error", title: `${row.name} didn’t move`, description: failure });
  };

  const tabs = (
    <div role="tablist" aria-label="Pipeline" className="flex shrink-0 gap-1 overflow-x-auto">
      {TABS.map(([id, w]) => (
        <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
          className={`h-9 shrink-0 whitespace-nowrap px-2.5 text-[14px] font-semibold ${tab === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "border-b-[3px] border-transparent text-[var(--a-text2)]"} ${FOCUS}`}>{w}</button>
      ))}
    </div>
  );

  if (tab === "locals") {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div className="shrink-0 border-b-[1.5px] border-[var(--a-rule)]">{tabs}</div>
        <div data-work-scroll="" className="relative min-h-0 flex-1 overflow-auto">
          <EmbeddedPageContext.Provider value={true}>
            <Suspense fallback={<LateSkeleton label="Loading" />}><ProgramLocalsPage /></Suspense>
          </EmbeddedPageContext.Provider>
        </div>
      </div>
    );
  }

  const preview = move?.preview;
  const needsReview = allRows.filter((r) => r.review_state === "needs_review").length;
  const allStages = def?.stages || [];
  const editStages = online && !!def;
  return (
    <div data-pipeline={pipeline} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {/* #4847 P9 (S3.1, S3.2, Seth 11 Dec): ONE row: the pipeline tabs, the filters (what does not fit
          folds behind Filters) and + Add host. Then one line of notices, then the board takes the rest. */}
      <div className="flex min-w-0 shrink-0 items-center gap-3 border-b-[1.5px] border-[var(--a-rule)] pb-1.5 max-[599.98px]:flex-wrap max-[599.98px]:gap-y-1.5">
        {tabs}
        <FilterBar scope="pipeline" rows={allRows} filters={filters} onChange={setF} shown={rows.length} total={shownTotal} me={me} today={today}
          onApplyView={(p) => setF(p)}
          fields={[
            { key: "owner", label: "Owner", options: [{ value: "me", label: "Me" }, { value: "none", label: "No owner" }, ...(cfg.config?.team || []).filter((t) => t.email !== me).map((t) => ({ value: t.email, label: t.display_name || t.email }))] },
            { key: "stage", label: "Stage", options: boardStages(def, true).map((s) => ({ value: s.id, label: s.label })) },
            { key: "grade", label: "Grade", options: [["A", "A"], ["B", "B"], ["C", "C"], ["none", "Not graded"]].map(([value, label]) => ({ value, label })) },
            { key: "source", label: "Source", options: Object.entries(SOURCE_WORDS).map(([value, label]) => ({ value, label })) },
            { key: "country", label: "Country", options: [{ value: "NG", label: "Nigeria" }, { value: "US", label: "United States" }, { value: "none", label: "No city" }] },
            { key: "city", label: "City", options: (cfg.config?.regions || []).map((r) => ({ value: r.name, label: r.name })) },
          ]}
          toggles={[
            { key: "overdue", label: "Overdue" },
            { key: "parked", label: "Parked", count: allRows.filter((r) => r.parked_until).length },
            { key: "lost", label: "Show Lost" },
          ]} />
        {canProgram && (
          <label data-program-filter="" className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold text-[var(--a-text2)]">
            Programme
            <select value={programFilter} onChange={(e) => setProgramFilter(e.target.value)} aria-label="Programme"
              className={`h-9 rounded-lg border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] px-2 text-[13px] text-[var(--a-ink)] ${FOCUS}`}>
              {PROGRAM_FILTERS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
        )}
        {pipeline === "hosts" && (
          <button type="button" data-conversion-toggle="" aria-pressed={showConversion}
            onClick={() => { const q = new URLSearchParams(search); if (showConversion) q.delete("show"); else q.set("show", "conversion"); setSearch(q.toString(), { replace: true }); }}
            className={`h-9 shrink-0 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${showConversion ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-ink)]"} ${FOCUS}`}>Conversion</button>
        )}
        <button type="button" data-add-host="" disabled={!online} onClick={() => { const q = new URLSearchParams(search); q.set("addhost", pipeline); setSearch(q.toString(), { replace: true }); }}
          className={`h-9 shrink-0 whitespace-nowrap rounded-lg bg-[var(--a-acc)] px-3 text-[13px] font-semibold text-[var(--a-ink)] disabled:opacity-50 max-[599.98px]:ml-auto ${FOCUS}`}>+ Add {pipeline === "creators" ? "creator" : "host"}</button>
      </div>
      {/* U9 S27.10-S31.14: Add a host — name plus one way to reach them; matching cards are checked before anything is saved. */}
      {adding && def && cfg.config && (
        <Drawer open onClose={closeAdd} title={pipeline === "creators" ? "Add a creator" : "Add a host"}>
          <AddRecordForm pipeline={pipeline} def={def} config={cfg.config} records={allRows} defaults={{ icp: "", regionId: "", me }}
            disabled={!online} canAddRegion={!!cfg.config?.me?.can_add_region} onRefreshRegions={cfg.retry}
            onCreate={async (fields, requestKey) => {
              let res;
              try { res = await writer.create(fields, requestKey); } catch (err) { return { message: errorWords(err) }; }
              if (res?.status === "duplicate") return { duplicate: res.existing, reason: res.reason || "name" };
              addToast({ variant: "success", title: `Added ${res.record.name}`, description: "It is a New lead, and waits in Next up until it is graded." });
              closeAdd(); board.refetch({ quiet: true }); cfg.retry();
              ws.open({ kind: pipeline === "creators" ? "creator" : "host", id: res.record.id });
              return { ok: true };
            }}
            onOpenExisting={(id) => { closeAdd(); ws.open({ kind: pipeline === "creators" ? "creator" : "host", id }); }}
            icpChips requireReach
            onNewIcp={async (label, reason) => {
              try { const made = await crm.icpAdd(pipeline, label, null, reason); return { id: made?.id, label: made?.label }; }
              catch (err) { return { message: errorWords(err) }; }
            }}
            onCancel={closeAdd} />
        </Drawer>
      )}
      {/* #4847 S3.3, S41: the notices share one line. */}
      {(pipeline === "hosts" || needsReview > 0) && (
        <div data-notices="" className="flex min-w-0 shrink-0 items-center gap-2 overflow-hidden empty:hidden">
          {pipeline === "hosts" && <DemosBanner compact />}
          {needsReview > 0 && (
            <p data-review-banner="" className="flex h-9 min-w-0 shrink items-center gap-2 rounded-lg border-[1.5px] border-dashed border-[var(--a-rule)] pl-2.5 pr-1 text-[12.5px]">
              <span className="min-w-0 truncate"><b>{needsReview}</b> cards keep their old stage until a person reviews them.</span>
              <a href="#/work-review" onClick={(e) => { e.preventDefault(); window.location.hash = carryPanels(`#/work-review?batch=${pipeline === "creators" ? 5 : 1}`, window.location.hash); }}
                className={`inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 font-semibold underline ${FOCUS}`}>Open Review</a>
            </p>
          )}
        </div>
      )}
      {showConversion ? (
        <ConversionView onOpenStage={(st) => { const q = new URLSearchParams(search); q.delete("show"); q.set("stage", st); setSearch(q.toString(), { replace: true }); }} />
      ) : board.loading || (cfg.loading && !def) ? <LateSkeleton rows={4} label="Loading the board" /> : board.error || (cfg.error && !def) ? (
        <ScreenError title="Couldn’t load the board" error={board.error || cfg.error} onRetry={() => { board.refetch(); cfg.retry(); }} />
      ) : (
        <>
          {rows.length === 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-[10px] border-[1.5px] border-dashed border-[var(--a-line)] px-3 py-2">
              <p className="text-[14px] text-[var(--a-text2)]">No cards match these filters.</p>
              <button type="button" onClick={() => setF({})} className={`min-h-9 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Clear filters</button>
            </div>
          )}
          {/* #4847 P9: the board fills what is left and scrolls inside its own box: sideways across the
              columns, and each column down through its own cards. The page itself never scrolls. */}
          <div data-board-scroll="" className="relative min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden pb-1">
            <div data-board="" className="flex h-full w-max min-w-full items-stretch gap-1.5">
              {canProgram && <ProgramNewColumn members={newMembers} read={unlinked} lastKey={lastNew}
                onOpen={(m) => openListRow(PROGRAM_NEW_LIST, { kind: "program-creator", id: m.creator_id }, ws.open)} />}
              {columns.map((c, i) => {
                const prev = i > 0 ? columns[i - 1].cards.length : 0;
                const conv = i > 0 && prev > 0 ? `${Math.round((c.cards.length / prev) * 100)}% of ${columns[i - 1].label}` : "";
                return (
                  <section key={c.id} data-column={c.id} aria-label={c.label}
                    onDragOver={(e) => { if (canDrag) { e.preventDefault(); setDragOver(c.id); } }} onDragLeave={() => setDragOver("")}
                    onDrop={(e) => { e.preventDefault(); setDragOver(""); const id = e.dataTransfer.getData("text/plain"); const row = allRows.find((r) => r.id === id); if (row) requestMove(row, c.id); }}
                    className={`flex h-full min-h-0 w-[264px] shrink-0 flex-col rounded-[10px] border-[1.5px] ${dragOver === c.id ? "border-[var(--a-acc)]" : "border-[var(--a-rule)]"} bg-[var(--a-well)]`}>
                    <header className="relative shrink-0 rounded-t-[8px] bg-[var(--a-head)] py-2 pl-3 pr-1 text-[var(--a-head-ink)]">
                      <span className="flex items-center justify-between gap-1 text-[13.5px] font-semibold">
                        <span className="inline-flex min-w-0 items-center gap-1.5"><span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--a-head-ink)]" /><span data-column-label="" className="min-w-0 break-words">{c.label}</span></span>
                        <span className="flex shrink-0 items-center gap-0.5">
                          <span className="tabular-nums" title={conv || undefined}>{c.cards.length}</span>
                          <ColumnMenu pipeline={pipeline} stage={c} stages={allStages} disabled={!editStages} onEdit={setStageSheet} />
                        </span>
                      </span>
                      {pipeline === "hosts" && marks.data && (() => {
                        const ms = c.cards.map((r) => markOf(r.id)).filter(Boolean);
                        const late = ms.filter((m) => m.overdue).length;
                        const due = ms.filter((m) => m.today && !m.overdue).length;
                        return <span data-column-due="" className={`block text-[11.5px] font-semibold tabular-nums ${late ? "" : "opacity-80"}`}>{late} overdue · {due} today</span>;
                      })()}
                      {c.hint && <span className="block text-[11.5px] leading-snug opacity-80">{c.hint}</span>}
                    </header>
                    <div data-column-body="" className="relative flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-1.5">
                      {c.cards.length === 0 ? <p className="p-2 text-[12.5px] text-[var(--a-text2)]">No cards here.</p> : c.cards.map((r) => (
                        <BoardCard key={r.id} row={r} today={today} onOpen={open} canDrag={canDrag} mark={markOf(r.id)} program={programOf(r.id)}
                          viewed={lastViewedProps(listNav.lastViewed(columnListId(c.id)), { kind, id: r.id })} />
                      ))}
                    </div>
                  </section>
                );
              })}
              {/* #4847 P9 (S35 from the board): a new stage, with a name, a place and an optional proof rule. */}
              <button type="button" data-add-stage="" disabled={!editStages} onClick={() => setStageSheet({ kind: "add" })}
                className={`flex h-full w-[200px] shrink-0 items-start justify-center rounded-[10px] border-[1.5px] border-dashed border-[var(--a-line)] pt-3 text-[13.5px] font-semibold text-[var(--a-ink)] hover:bg-[var(--a-well)] disabled:opacity-50 ${FOCUS}`}>+ Add stage</button>
            </div>
          </div>
        </>
      )}
      <StageSheet pipeline={pipeline} stages={allStages} sheet={stageSheet} onCancel={() => setStageSheet(null)}
        onDone={(words) => { setStageSheet(null); refreshStages(); board.refetch({ quiet: true }); addToast({ variant: "success", title: words, description: "Every change is a version in Work › Settings › Stages." }); }} />
      {move && (preview?.proof_missing || move.refused) ? (
        <ReasonSheet open needReason={false} title="Log it first" saveLabel="Open the card"
          intro={move.refused ? preview.proof_words : proofIntro(move.row.name, { ...preview, contacted_label: (allStages || []).find((s) => s.id === "contacted")?.label })}
          onCancel={() => setMove(null)} onSave={async () => { open(move.row); setMove(null); return ""; }} />
      ) : move && preview?.terminal ? (
        <ReasonSheet open title={`Move ${move.row.name} to ${preview.to_label}`} saveLabel={`Move to ${preview.to_label}`}
          intro="Lost needs one reason. It stays in History." onCancel={() => setMove(null)}
          onSave={async (reason) => { const f = await doMove(move.row, move.to, { reason }); if (!f) setMove(null); return f; }} />
      ) : move ? (
        <MoveStarts move={move} onCancel={() => setMove(null)} onMove={async (skip) => { const f = await doMove(move.row, move.to, { skip }); if (!f) setMove(null); return f; }} />
      ) : null}
    </div>
  );
}

/**
 * #4847 M60 (spec 6.3): "New in the programme": Creator Programme members with no Creators card yet. Each opens the
 * member's panel (the Creator Programme section and the Grade block, then Make the card); once made they move into
 * the board's columns.
 */
function ProgramNewColumn({ members, read, onOpen, lastKey }) {
  return (
    <section data-column="program-new" aria-label="New in the programme"
      className="flex h-full min-h-0 w-[264px] shrink-0 flex-col rounded-[10px] border-[1.5px] border-dashed border-[var(--a-acc)] bg-[var(--a-well)]">
      <header className="shrink-0 rounded-t-[8px] bg-[var(--a-head)] py-2 pl-3 pr-2 text-[var(--a-head-ink)]">
        <span className="flex items-center justify-between gap-1 text-[13.5px] font-semibold"><span data-column-label="">New in the programme</span><span className="tabular-nums">{members.length}</span></span>
        <span className="block text-[11.5px] leading-snug opacity-80">Grade them to make their card.</span>
      </header>
      <div data-column-body="" className="relative flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-1.5">
        {read.loading && !read.data ? <LateSkeleton rows={2} label="Loading the Programme" />
          : read.error && !read.data ? <ScreenError title="Couldn’t load the Programme" error={read.error} onRetry={() => read.refetch()} />
          : members.length === 0 ? <p className="p-2 text-[12.5px] text-[var(--a-text2)]">Every member is on a card.</p>
          : members.map((m) => {
            // #4402 kept from the retired Creators board: the showcase thumbnail (or No video yet) and the payout-name warning.
            const thumb = creatorCardThumb(m);
            const nameReview = payoutNameReview(m);
            return (
            <article key={m.creator_id} data-program-member={m.creator_id} {...lastViewedProps(lastKey, { kind: "program-creator", id: m.creator_id })}
              className="min-w-0 rounded-[10px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)]">
              <button type="button" onClick={() => onOpen(m)} aria-label={`Open ${m.display_name}`} className={`flex w-full min-w-0 flex-col items-start gap-1.5 rounded-[9px] p-2.5 text-left ${FOCUS}`}>
                <span className="flex w-full min-w-0 items-start gap-2">
                  {thumb ? <img src={thumb} alt="" loading="lazy" className="h-12 w-9 shrink-0 rounded-md bg-[var(--gray-200)] object-cover" />
                    : <span aria-hidden="true" title="No video yet" className="flex h-12 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--gray-100)] text-center text-[8px] leading-tight text-[var(--color-text-tertiary)]">No video yet</span>}
                  <span className="min-w-0 flex-1 break-words text-[14px] font-semibold leading-snug text-[var(--a-ink)]">{m.display_name}</span>
                </span>
                <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
                  <Chip tone="info">Programme · {(CREATOR_COLUMNS.find((c) => c.id === creatorColumnFor(m.verification)) || {}).label || verificationWord(m.verification)}</Chip>
                  {m.city && <Chip>{m.city}</Chip>}
                  {Array.isArray(m.missing) && m.missing.length > 0 && <Chip tone="due">{m.missing.length} to grade</Chip>}
                </span>
                {nameReview && <span data-payout-name-review=""><Chip tone="due">{nameReview.warning}</Chip></span>}
              </button>
            </article>
            );
          })}
      </div>
    </section>
  );
}

/**
 * #4847 P9 (Seth 11 Dec): a column's menu: Rename, Move left or right, Edit
 * proof rule and Automations for this stage. Automatic stages (Live), legacy
 * stages and states can be renamed only, and the menu says why.
 */
function ColumnMenu({ pipeline, stage, stages, disabled, onEdit }) {
  const can = stageAbilities(stages, stage.id);
  const moveTo = (dir) => { const ids = stageOrderAfterMove(stages, stage.id, dir); if (ids) onEdit({ kind: "move", stage, ids, dir }); };
  return (
    <Popover label={`${stage.label}: stage menu`} role="menu" width="w-60" align="right" dataAttr={`column-menu-${stage.id}`} disabled={disabled}
      button={<MoreHorizontal aria-hidden="true" className="h-4 w-4" />}
      buttonClassName="grid h-7 w-7 place-items-center rounded-md hover:bg-[color-mix(in_srgb,var(--a-head-ink)_18%,transparent)] disabled:opacity-50">
      {(close) => (
        <div className="text-[var(--a-ink)]">
          <MenuItem onClick={() => { close(); onEdit({ kind: "rename", stage }); }}>Rename</MenuItem>
          <MenuItem disabled={!can.left} onClick={() => { close(); moveTo(-1); }}>Move left</MenuItem>
          <MenuItem disabled={!can.right} onClick={() => { close(); moveTo(1); }}>Move right</MenuItem>
          <MenuItem disabled={!can.proof} onClick={() => { close(); onEdit({ kind: "proof", stage }); }}>Edit proof rule</MenuItem>
          <a role="menuitem" href={stageAutomationsHref(pipeline, stage.id)} onClick={() => close()}
            className={`flex min-h-10 w-full items-center rounded-lg px-2.5 text-[13px] hover:bg-[var(--gray-100)] ${FOCUS}`}>Automations for this stage</a>
          {can.why && <p className="px-2.5 pb-1 pt-1.5 text-[12px] leading-snug text-[var(--a-text2)]">{can.why}</p>}
        </div>
      )}
    </Popover>
  );
}

/** S24.6: "This starts What we need (email in 1 hour)". Move, or Move without automations (logged). */
function MoveStarts({ move, onCancel, onMove }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const starts = move.preview.starts || [];
  const go = async (skip) => { setBusy(true); setError(""); const f = await onMove(skip); setBusy(false); if (f) setError(f); };
  return (
    <div data-move-preview="" role="dialog" aria-modal="true" aria-label={`Move ${move.row.name}`} className="fixed inset-0 grid place-items-center p-4" style={{ zIndex: "var(--z-modal)" }}>
      <button type="button" aria-label="Cancel" onClick={onCancel} className="absolute inset-0 cursor-default bg-[var(--a-scrim)]" />
      <div className="relative flex w-full max-w-[440px] flex-col gap-3 rounded-[16px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] p-5">
        <h2 className="text-[17px] font-semibold text-[var(--a-ink)]">Move {move.row.name} to {move.preview.to_label}</h2>
        {starts.map((s) => <p key={s.id} className="text-[14px] text-[var(--a-text2)]">This starts <b className="text-[var(--a-ink)]">{s.name}</b> ({s.first}).</p>)}
        {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
        <div className="flex flex-col gap-2 pt-1">
          <button type="button" disabled={busy} onClick={() => go(false)} className={`h-11 rounded-lg bg-[var(--a-acc)] font-semibold text-[var(--a-ink)] disabled:opacity-60 ${FOCUS}`}>{busy ? "Moving…" : "Move"}</button>
          <button type="button" disabled={busy} onClick={() => go(true)} className={`h-11 rounded-lg border-[1.5px] border-[var(--a-rule)] font-semibold disabled:opacity-60 ${FOCUS}`}>Move without automations</button>
          <button type="button" disabled={busy} onClick={onCancel} className={`h-11 rounded-lg font-semibold text-[var(--a-text2)] ${FOCUS}`}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
