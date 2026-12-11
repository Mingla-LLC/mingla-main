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
import { Suspense, lazy, useMemo, useState } from "react";
import { useHashQuery } from "../../hooks/useHashQuery";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useCrmConfig } from "../../hooks/useCrmConfig";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { carryPanels } from "../../lib/workspacePanels";
import { useToast } from "../../context/ToastContext";
import { useAuth } from "../../context/AuthContext";
import { canOpenPage } from "../../lib/access";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { filterRows, parseFilters, withFilters } from "../../lib/workFilters";
import { Chip, DueChip, FOCUS, GradeDisc, LateSkeleton, NoOwner, OwnerAvatar, ReasonSheet, ScreenError, SOURCE_WORDS, SourceChip, shortDate } from "./WorkKit";
import { FilterBar } from "./FilterBar";
import { DemosBanner } from "../leads/DemosBanner";
import { EmbeddedPageContext } from "../layout/embeddedPage";
import { Drawer } from "../ui/Drawer";
import { AddRecordForm } from "../crm/AddRecordForm";
import { useCrmPipeline, useOnline } from "../../hooks/useCrmPipeline";

const ProgramCreatorsPage = lazy(() => import("../../pages/ProgramCreatorsPage").then((m) => ({ default: m.ProgramCreatorsPage })));
const ProgramLocalsPage = lazy(() => import("../../pages/ProgramLocalsPage").then((m) => ({ default: m.ProgramLocalsPage })));
const InboundLeadsPage = lazy(() => import("../../pages/InboundLeadsPage").then((m) => ({ default: m.InboundLeadsPage })));

const TABS = [["hosts", "Hosts"], ["creators", "Creators"], ["locals", "Locals"]];

/** The board's columns: active, non-legacy stages; Lost only when shown. */
export function boardStages(def, showLost) {
  return (def?.stages || []).filter((s) => !s.legacy && !s.retired && (s.kind !== "state" || (showLost && (s.id === "lost" || s.id === "passed"))));
}

function BoardCard({ row, today, onOpen, canDrag }) {
  const owner = row.owners?.[0];
  const other = row.other?.[0];
  // #4847 S3.7 (Part A): the name and the last note wrap instead of being cut;
  // the card has no move control of its own: drag it, or open it and use the
  // stage stepper (S6.3), which works by keyboard and touch.
  return (
    <article data-record-id={row.id} draggable={canDrag} onDragStart={(e) => { e.dataTransfer.setData("text/plain", row.id); e.dataTransfer.effectAllowed = "move"; }}
      className="min-w-0 rounded-[10px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)]">
      <button type="button" onClick={() => onOpen(row)} aria-label={`Open ${row.name}`}
        className={`flex w-full min-w-0 flex-col items-start gap-1.5 rounded-[9px] p-2.5 text-left ${FOCUS}`}>
        <span data-card-name="" className="w-full min-w-0 break-words text-[14px] font-semibold leading-snug text-[var(--a-ink)]">{row.name}</span>
        <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
          <GradeDisc grade={row.grade} />
          {(row.icp_label || row.city) && <Chip>{[row.icp_label, row.city].filter(Boolean).join(" · ")}</Chip>}
        </span>
        <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
          <SourceChip source={row.source} />
          <DueChip due={row.due_on} today={today} />
          {row.parked_until && <Chip tone="due">Parked until {shortDate(row.parked_until)}{row.parked_reason ? ` · ${row.parked_reason}` : ""}</Chip>}
          {row.review_state === "needs_review" && <Chip dashed title={`Was ${row.legacy_stage || row.stage}`}>Needs review</Chip>}
          {other && <Chip tone="info">Also {other.pipeline === "creators" ? "Creators" : "Hosts"} · {other.stage_label}</Chip>}
        </span>
        <span className="flex w-full min-w-0 items-start gap-1.5">
          {owner ? <OwnerAvatar owner={owner} /> : <NoOwner />}
          {row.last?.body && <span data-card-note="" className="min-w-0 flex-1 break-words text-[12.5px] leading-snug text-[var(--a-text2)] [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:3] overflow-hidden">{row.last.body}</span>}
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
  const program = params.get("program") === "1";
  const needsLinking = params.get("filter") === "needs_linking";
  const filters = useMemo(() => parseFilters(search), [search]);
  const cfg = useCrmConfig();
  const pipeline = tab === "creators" ? "creators" : "hosts";
  const def = cfg.config?.pipelines?.[pipeline] || null;
  const board = useOpsPoll(() => crm.fetchBoard(pipeline), { key: `board|${pipeline}`, intervalMs: 60_000, enabled: tab !== "locals" && !program });
  const ws = useWorkspacePanels();
  const online = useOnline();
  const writer = useCrmPipeline(pipeline, { enabled: false });
  const adding = params.get("addhost") === pipeline;
  const closeAdd = () => { const q = new URLSearchParams(search); q.delete("addhost"); setSearch(q.toString(), { replace: true }); };
  const [move, setMove] = useState(null); // { row, to, preview }
  const [dragOver, setDragOver] = useState("");
  const canDrag = typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;

  const icpLabel = useMemo(() => Object.fromEntries((def?.icps || []).map((i) => [i.id, i.label])), [def]);
  const allRows = useMemo(() => (board.data?.records || []).map((r) => ({ ...r, icp_label: icpLabel[r.icp] || "" })), [board.data, icpLabel]);
  const today = board.data?.today || "";
  const rows = useMemo(() => filterRows(allRows, filters, { me, today }), [allRows, filters, me, today]);
  const stages = boardStages(def, filters.lost);
  const columns = stages.map((s) => ({ ...s, cards: rows.filter((r) => (r.column || r.stage) === s.id) }));
  const shownTotal = allRows.filter((r) => !r.parked_until && r.stage !== "lost" && r.stage !== "passed").length;

  const setTab = (id) => {
    const p = new URLSearchParams(search);
    p.set("tab", id); p.delete("program");
    setSearch(p.toString(), { replace: true });
  };
  const setProgram = (on) => { const p = new URLSearchParams(search); if (on) p.set("program", "1"); else p.delete("program"); setSearch(p.toString(), { replace: true }); };
  const setF = (next) => setSearch(withFilters(search, next), { replace: true });
  const open = (row) => ws.open({ kind: pipeline === "creators" ? "creator" : "host", id: row.id });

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
    <div role="tablist" aria-label="Pipeline" className="ws-pin flex min-w-0 gap-1 overflow-x-auto border-b-[1.5px] border-[var(--a-rule)]">
      {TABS.map(([id, w]) => (
        <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
          className={`min-h-11 shrink-0 px-3 text-[14px] font-semibold ${tab === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{w}</button>
      ))}
      {tab === "creators" && canOpenPage(access, "program-gigs") && (
        <button type="button" aria-pressed={program} onClick={() => setProgram(!program)} className={`ml-auto min-h-11 shrink-0 px-3 text-[13px] font-semibold underline ${FOCUS}`}>{program ? "Back to the creator cards" : "Creator Program"}</button>
      )}
    </div>
  );

  if (tab === "locals" || (tab === "creators" && program)) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {tabs}
        <EmbeddedPageContext.Provider value={true}>
          <Suspense fallback={<LateSkeleton label="Loading" />}>{tab === "locals" ? <ProgramLocalsPage /> : <ProgramCreatorsPage />}</Suspense>
        </EmbeddedPageContext.Provider>
      </div>
    );
  }

  const preview = move?.preview;
  return (
    <div data-pipeline={pipeline} data-wide-view="" className="flex min-w-0 flex-col gap-3">
      {tabs}
      <div className="ws-pin flex">
        <button type="button" data-add-host="" disabled={!online} onClick={() => { const q = new URLSearchParams(search); q.set("addhost", pipeline); setSearch(q.toString(), { replace: true }); }}
          className={`h-11 rounded-lg bg-[var(--a-acc)] px-3 text-[13px] font-semibold text-[var(--a-ink)] disabled:opacity-50 ${FOCUS}`}>+ Add {pipeline === "creators" ? "creator" : "host"}</button>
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
      {pipeline === "hosts" && <div className="ws-pin min-w-0"><DemosBanner /></div>}
      {/* #4847 S41: cards still at their old stage; the Review queue moves each on evidence (every width). */}
      {allRows.some((r) => r.review_state === "needs_review") && (
        <div className="ws-pin min-w-0">
          <p data-review-banner="" className="flex min-w-0 flex-wrap items-center gap-2 rounded-[10px] border-[1.5px] border-dashed border-[var(--a-rule)] px-3 py-2 text-[13px]">
            <span className="min-w-0 flex-1"><b>{allRows.filter((r) => r.review_state === "needs_review").length}</b> cards keep their old stage until a person reviews them.</span>
            <a href="#/work-review" onClick={(e) => { e.preventDefault(); window.location.hash = carryPanels(`#/work-review?batch=${pipeline === "creators" ? 5 : 1}`, window.location.hash); }}
              className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 font-semibold ${FOCUS}`}>Open Review</a>
          </p>
        </div>
      )}
      {needsLinking && (
        <div className="ws-pin min-w-0"><EmbeddedPageContext.Provider value={true}>
          <Suspense fallback={<LateSkeleton label="Loading the leads" />}><InboundLeadsPage /></Suspense>
        </EmbeddedPageContext.Provider></div>
      )}
      <div className="ws-pin min-w-0"><FilterBar scope="pipeline" rows={allRows} filters={filters} onChange={setF} shown={rows.length} total={shownTotal} me={me} today={today}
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
        ]} /></div>
      {board.loading || cfg.loading ? <LateSkeleton rows={4} label="Loading the board" /> : board.error || cfg.error ? (
        <ScreenError title="Couldn’t load the board" error={board.error || cfg.error} onRetry={() => { board.refetch(); cfg.retry(); }} />
      ) : (
        <>
          {/* #4847 S3.4: ONE strip, one cell per column (small label, big count, conversion on hover). It is
              a summary of the board, not a second header: the column's own header is its ink bar (S3.6). */}
          <ol data-stage-strip="" aria-label="Cards per stage" className="flex w-max min-w-full overflow-hidden rounded-[10px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)]">
            {columns.map((c, i) => {
              const prev = i > 0 ? columns[i - 1].cards.length : 0;
              const conv = i > 0 && prev > 0 ? `${Math.round((c.cards.length / prev) * 100)}% of ${columns[i - 1].label}` : "";
              return (
                <li key={c.id} title={conv || undefined} className={`flex w-[264px] shrink-0 flex-col gap-0.5 px-3 py-2 ${i ? "border-l border-[var(--a-line)]" : ""} ${i ? "ml-1.5" : ""}`}>
                  <span className="text-[12px] text-[var(--a-text2)]">{c.label}</span>
                  <span className="text-[18px] font-semibold tabular-nums text-[var(--a-ink)]">{c.cards.length}</span>
                </li>
              );
            })}
          </ol>
          {rows.length === 0 ? (
            <div className="ws-pin flex flex-col items-start gap-2 rounded-[10px] border-[1.5px] border-dashed border-[var(--a-line)] p-6">
              <p className="text-[14px] text-[var(--a-text2)]">No cards match these filters.</p>
              <button type="button" onClick={() => setF({})} className={`min-h-11 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Clear filters</button>
            </div>
          ) : (
            <div data-board="" className="flex w-max min-w-full items-start gap-1.5 pb-4">
              {columns.map((c) => (
                <section key={c.id} data-column={c.id} aria-label={c.label}
                  onDragOver={(e) => { if (canDrag) { e.preventDefault(); setDragOver(c.id); } }} onDragLeave={() => setDragOver("")}
                  onDrop={(e) => { e.preventDefault(); setDragOver(""); const id = e.dataTransfer.getData("text/plain"); const row = allRows.find((r) => r.id === id); if (row) requestMove(row, c.id); }}
                  className={`flex w-[264px] shrink-0 flex-col overflow-hidden rounded-[10px] border-[1.5px] ${dragOver === c.id ? "border-[var(--a-acc)]" : "border-[var(--a-rule)]"} bg-[var(--a-well)]`}>
                  <header className="bg-[var(--a-head)] px-3 py-2 text-[var(--a-head-ink)]">
                    <span className="flex items-center justify-between gap-2 text-[13.5px] font-semibold"><span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--a-head-ink)]" />{c.label}</span><span className="tabular-nums">{c.cards.length}</span></span>
                    {c.hint && <span className="block text-[11.5px] leading-snug opacity-80">{c.hint}</span>}
                  </header>
                  <div className="flex flex-col gap-1.5 p-1.5">
                    {c.cards.length === 0 ? <p className="p-2 text-[12.5px] text-[var(--a-text2)]">No cards here.</p> : c.cards.map((r) => (
                      <BoardCard key={r.id} row={r} today={today} onOpen={open} canDrag={canDrag} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
      {move && (preview?.proof_missing || move.refused) ? (
        <ReasonSheet open needReason={false} title="Log it first" saveLabel="Open the card"
          intro={move.refused ? preview.proof_words : `${move.row.name} can move to ${preview.to_label} once it has ${preview.proof_words}. Log it on the card, then move it.`}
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
