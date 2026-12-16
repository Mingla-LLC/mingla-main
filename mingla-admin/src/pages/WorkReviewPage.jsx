// Issue #4847 S41 — Work › Review: moving today's cards across on evidence, with undo.
//
// Seth, 10 Dec 2026: nothing moves by itself. Every card kept its old stage under
// a Needs review badge (M3); here a PERSON sets each one, on evidence.
//
//   Queue: the five batches in the decided order, each "done of total" (read live,
//     never hard-coded, S41.2). Rows show the old stage, the evidence found by kind
//     and the suggested stage (S41.4). Picking a row opens it beside the list (full
//     screen with Back on a phone): every piece of evidence opens in place (S41.5),
//     the suggestion names its proof (S41.6), Confirm sets it in one click (S41.7),
//     Another stage offers only stages whose proof exists and says what the others
//     are missing (S41.8), and Undo stays on the toast for 10 seconds and on the card
//     afterwards (S41.9). Prospects and Lost go a page at a time: tick the cards with
//     no evidence and confirm them with one reason (S41.10). An agent may suggest;
//     only a person confirms (S41.11).
//   Tools: the demo Work cards Mingla made become their host cards' demo steps (dry
//     run first), Leads are matched into cards (dry run first), every run can be undone,
//     a whole batch can be put back (admins, typed count), and WhatsApp chat exports are
//     imported here (U8: the import sits in the Review queue's tools).
import { CalendarInput } from "@mingla/calendar-web";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { useHashQuery } from "../hooks/useHashQuery";
import { useOpsPoll } from "../hooks/useOpsWork";
import { useWorkspacePanels, workspace } from "../hooks/useWorkspacePanels";
import { reviewQueue } from "../lib/reviewQueueNav";
import { useToast } from "../context/ToastContext";
import * as crm from "../services/crmService";
import { errorWords } from "../lib/crmModel";
import { carryPanels } from "../lib/workspacePanels";
import { EVIDENCE_KINDS, bulkStageFor, evidenceSummary, reviewBatchButton } from "../lib/reviewModel";
import { Box, Chip, FOCUS, LateSkeleton, ReasonSheet, ScreenError } from "../components/work/WorkKit";
import { WhatsAppImport } from "../components/work/ChannelsHealth";
import { DuplicatesView } from "../components/work/DuplicatesView";
import { useDuplicateCount } from "../hooks/useDuplicateCount";
import { PEOPLE_BATCH, PeopleBatchButton, PeopleReviewBatch } from "../components/work/PeopleReviewBatch";
import { PersonName } from "../components/crm/PersonName";
import { CardReview } from "../components/work/CardReview";

// #4847 M27: Duplicates sits beside the queue (possible duplicate cards, with a count).
const TABS = [["queue", "Queue"], ["duplicates", "Duplicates"], ["tools", "Tools"]];
const SHOW = [["open", "Needs review"], ["done", "Reviewed"], ["all", "All"]];
const EVIDENCE = [["any", "Any evidence"], ["with", "With evidence"], ["none", "No evidence"]];
const BTN = `min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold disabled:opacity-50 ${FOCUS}`;
const INK = `min-h-11 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-3 text-[13px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`;
const PAGE = 25;

function Seg({ items, value, onChange, label }) {
  return (
    <span role="group" aria-label={label} className="flex flex-wrap gap-1">
      {items.map(([k, w]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}
          className={`min-h-9 whitespace-nowrap rounded-full border px-2.5 text-[12.5px] font-semibold ${value === k ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-ink)]"} ${FOCUS}`}>{w}</button>
      ))}
    </span>
  );
}

function TabRow({ value, onChange, counts = {} }) {
  return (
    <div role="tablist" aria-label="Review" className="flex gap-1 overflow-x-auto border-b-[1.5px] border-[var(--a-rule)]">
      {TABS.map(([id, words]) => (
        <button key={id} role="tab" type="button" aria-selected={value === id} onClick={() => onChange(id)} data-review-tab={id}
          className={`min-h-11 shrink-0 whitespace-nowrap px-3 text-[14px] font-semibold ${value === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>
          {words}{counts[id] != null && <span data-tab-count="" className="ml-1.5 tabular-nums text-[12.5px] text-[var(--a-text2)]">{counts[id]}</span>}
        </button>
      ))}
    </div>
  );
}

// ── The queue ─────────────────────────────────────────────────────────────────
function Queue({ query, go }) {
  const { addToast } = useToast();
  const batch = Number(query.get("batch")) || 1;
  const show = query.get("show") || "open";
  const evidence = query.get("evidence") || "any";
  const page = Math.max(0, Number(query.get("page")) || 0);
  const sel = query.get("card") || "";
  const [tick, setTick] = useState(0);
  const read = useOpsPoll(() => crm.fetchReviewQueue(batch, { show, evidence, offset: page * PAGE, limit: PAGE }),
    { key: `review|${batch}|${show}|${evidence}|${page}|${tick}`, intervalMs: 120_000 });
  const [ticked, setTicked] = useState(() => new Set());
  const [bulk, setBulk] = useState(false);
  const [unchanged, setUnchanged] = useState(false);
  const q = read.data;
  const rows = q?.rows || [];
  const bulkStage = bulkStageFor(batch);
  const noEvidence = rows.filter((r) => r.review_state === "needs_review" && r.evidence_total === 0);
  useEffect(() => { setTicked(new Set(noEvidence.map((r) => r.record_id))); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = Math.max(1, Math.ceil((q?.total || 0) / PAGE));
  const refresh = () => setTick((t) => t + 1);
  const ws = useWorkspacePanels();
  // Seth 13 Dec: a row opens the host card itself, with the review at its top; the list follows any review made there.
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener("crm:review-changed", on);
    return () => window.removeEventListener("crm:review-changed", on);
  }, []);
  const openCard = (r) => { go({ card: r.record_id, pipe: r.pipeline }); ws.open({ kind: r.pipeline === "creators" ? "creator" : "host", id: r.record_id }); };
  // Seth 16 Dec: the card panel steps through this list (Previous / Next, and the next card after Confirm) without
  // closing. The list is published in its order; a step shows the new card in place of the one being reviewed.
  const listKey = `${batch}|${show}|${evidence}|${page}`;
  const openFirstFrom = useRef(null);
  const openInPlace = (r, fromId) => {
    go({ card: r.id, pipe: r.pipeline });
    const at = workspace.state.panels.findIndex((p) => p.id === fromId);
    workspace.replace(at, { kind: r.pipeline === "creators" ? "creator" : "host", id: r.id });
  };
  useEffect(() => {
    if (!q) return;
    reviewQueue.publish({
      key: listKey, rows, page, pages, label: (SHOW.find(([k]) => k === show) || SHOW[0])[1], open: openInPlace,
      nextPage: page + 1 < pages ? (fromId) => { openFirstFrom.current = fromId; go({ page: String(page + 1) }); } : null,
    });
    if (openFirstFrom.current) {
      const first = reviewQueue.state.rows.find((r) => !r.reviewed);
      if (first) openInPlace(first, openFirstFrom.current);
      openFirstFrom.current = null;
    }
  }, [q, listKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => reviewQueue.clear(), []);
  const runBulk = async (reason) => {
    try {
      const pipe = noEvidence[0]?.pipeline || "hosts";
      const r = await crm.reviewConfirmBulk([...ticked], pipe, bulkStage.stage, reason);
      addToast({ variant: "success", title: `${r.confirmed} confirmed as ${bulkStage.label}`, description: "Each keeps its old stage in a field, so this can be undone." });
      setBulk(false); refresh(); return "";
    } catch (e) { return errorWords(e); }
  };
  // #4847 M47: one button for every card whose suggested stage is the stage it is in already (a person runs it).
  const runUnchanged = async (reason) => {
    try {
      const r = await crm.reviewConfirmUnchanged(reason);
      addToast({ variant: "success", title: `${r.confirmed} confirmed where the stage stays the same`,
        description: r.skipped ? `${r.skipped} need a person to look at them. ${r.still_needs_review} still need review.` : `${r.still_needs_review} still need review.` });
      setUnchanged(false); refresh(); return "";
    } catch (e) { return errorWords(e); }
  };
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <div className="flex min-w-0 flex-col gap-3">
        {q?.can_confirm !== false && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button type="button" data-review-unchanged="" onClick={() => setUnchanged(true)} className={BTN}>Confirm cards whose stage wouldn’t change</button>
          </div>
        )}
        {read.loading && !q ? <LateSkeleton label="Loading the review queue" /> : read.error ? <ScreenError title="The review queue didn’t load." error={read.error} onRetry={() => read.refetch()} /> : (
          <>
            <nav aria-label="Batches" className="flex flex-wrap gap-1.5">
              {(q?.batches || []).map((b) => (
                <button key={b.batch} type="button" data-review-batch={b.batch} aria-pressed={batch === b.batch}
                  onClick={() => go({ batch: String(b.batch), page: null, card: null, pipe: null })}
                  className={`min-h-11 whitespace-nowrap rounded-lg border-[1.5px] px-3 text-[13px] font-semibold ${batch === b.batch ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-rule)] text-[var(--a-ink)]"} ${FOCUS}`}>
                  {reviewBatchButton(b)}
                </button>
              ))}
              {/* #4847 M29: host cards are people now (confirm or fix each rename). */}
              <PeopleBatchButton tick={tick} onPick={() => go({ batch: PEOPLE_BATCH, page: null, card: null, pipe: null, evidence: null })} />
            </nav>
            <span className="flex flex-wrap items-center gap-2">
              <Seg label="Show" items={SHOW} value={show} onChange={(v) => go({ show: v === "open" ? null : v, page: null })} />
              <Seg label="Evidence" items={EVIDENCE} value={evidence} onChange={(v) => go({ evidence: v === "any" ? null : v, page: null })} />
            </span>
            <Box title={show === "done" ? "Reviewed" : show === "all" ? "All in this batch" : "Needs review"} count={q?.total ?? 0}>
              {bulkStage && noEvidence.length > 0 && (
                <div data-review-page="" className="flex min-w-0 flex-wrap items-center gap-2 p-3">
                  <span className="min-w-0 flex-1 text-[13px]"><b>Page {page + 1} of {pages}</b> · {noEvidence.length} with no evidence · {ticked.size} ticked</span>
                  <button type="button" data-review-bulk="" disabled={!ticked.size || !q?.can_confirm} onClick={() => setBulk(true)} className={BTN}>Confirm {ticked.size} as {bulkStage.label}…</button>
                </div>
              )}
              {rows.length === 0 ? (
                <p className="p-3 text-[13px] text-[var(--a-text2)]">{show === "open" ? "Nothing left to review in this batch." : "No cards here."}</p>
              ) : rows.map((r) => {
                const tickable = bulkStage && r.review_state === "needs_review" && r.evidence_total === 0;
                return (
                  <div key={`${r.record_id}:${r.pipeline}`} data-review-row={r.record_id} className={`flex min-w-0 items-center gap-2 p-2.5 ${sel === r.record_id ? "bg-[var(--a-well)]" : ""}`}>
                    {tickable && (
                      <input type="checkbox" aria-label={`Tick ${r.name}`} checked={ticked.has(r.record_id)} className="h-5 w-5 shrink-0"
                        onChange={(e) => setTicked((s) => { const n = new Set(s); if (e.target.checked) n.add(r.record_id); else n.delete(r.record_id); return n; })} />
                    )}
                    <button type="button" onClick={() => openCard(r)}
                      className={`flex min-h-11 min-w-0 flex-1 flex-col items-start text-left ${FOCUS}`}>
                      <b className="break-words text-[14px] text-[var(--a-ink)]"><PersonName row={r} businessClassName="font-normal text-[var(--a-text2)]" /></b>
                      <span className="break-words text-[12.5px] text-[var(--a-text2)]">Old stage {r.old_label} · {evidenceSummary(r.counts)} · suggested {r.suggested?.label}</span>
                    </button>
                    {r.review_state === "reviewed" ? <Chip tone="live">{r.stage_label}</Chip> : <Chip dashed>Needs review</Chip>}
                  </div>
                );
              })}
            </Box>
            {pages > 1 && (
              <span className="flex items-center gap-2">
                <button type="button" disabled={page === 0} onClick={() => go({ page: page - 1 ? String(page - 1) : null })} className={BTN}>Previous</button>
                <span className="text-[13px]">Page {page + 1} of {pages}</span>
                <button type="button" disabled={page + 1 >= pages} onClick={() => go({ page: String(page + 1) })} className={BTN}>Next</button>
              </span>
            )}
          </>
        )}
      </div>
      
      <ReasonSheet open={bulk} title={`Confirm ${ticked.size} as ${bulkStage?.label || ""}?`}
        intro={`None of the ${ticked.size} has an email, call, WhatsApp, note, demo or order. Each keeps its old stage in a field, so this can be undone.`}
        saveLabel={`Confirm ${ticked.size}`} onCancel={() => setBulk(false)} onSave={runBulk} />
      <ReasonSheet open={unchanged} title="Confirm cards whose stage wouldn’t change?"
        intro="Every card in Needs review whose suggested stage is the stage it is in now is confirmed as it is (up to 500 at a time). Each can be undone from its card."
        saveLabel="Confirm them" onCancel={() => setUnchanged(false)} onSave={runUnchanged} />
    </div>
  );
}

// #4847 M29: the Batches row above the people batch (the stage batches, then the people batch, pressed).
function StageBatchNav({ go, tick }) {
  const read = useOpsPoll(() => crm.fetchReviewQueue(1, { limit: 1 }), { key: `review-batches|${tick}`, intervalMs: 300_000 });
  return (
    <nav aria-label="Batches" className="flex flex-wrap gap-1.5">
      {(read.data?.batches || []).map((b) => (
        <button key={b.batch} type="button" data-review-batch={b.batch} aria-pressed={false}
          onClick={() => go({ batch: String(b.batch), page: null, card: null, pipe: null, show: null })}
          className={`min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold text-[var(--a-ink)] ${FOCUS}`}>
          {reviewBatchButton(b)}
        </button>
      ))}
      <PeopleBatchButton active tick={tick} onPick={() => {}} />
    </nav>
  );
}

// ── Tools ─────────────────────────────────────────────────────────────────────
function MoveTool({ title, intro, dry, real, words, unclear = null }) {
  const { addToast } = useToast();
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState(false);
  const run = async (dryRun) => {
    setBusy(dryRun ? "dry" : "real");
    try {
      const r = dryRun ? await dry() : await real();
      setRes(r);
      if (!dryRun) addToast({ variant: "success", title: `${title}: done`, description: words(r) });
      return "";
    } catch (e) { const f = errorWords(e); addToast({ variant: "error", title: `${title} didn’t run`, description: f }); return f; }
    finally { setBusy(""); }
  };
  return (
    <Box title={title}>
      <div className="flex min-w-0 flex-col gap-2 p-3 text-[13px]">
        <p className="text-[var(--a-text2)]">{intro}</p>
        <span className="flex flex-wrap gap-1.5">
          <button type="button" data-tool-dry={title} disabled={!!busy} onClick={() => run(true)} className={BTN}>{busy === "dry" ? "Counting…" : "Dry run"}</button>
          <button type="button" data-tool-run={title} disabled={!!busy || !res?.dry_run} onClick={() => setAsk(true)} className={INK}>Run it</button>
        </span>
        {res && <p data-tool-result={title} role="status"><b>{res.dry_run ? "Dry run, nothing changed: " : "Done: "}</b>{words(res)}</p>}
        {unclear && res && unclear(res)}
      </div>
      <ReasonSheet open={ask} needReason={false} title={`Run: ${title}`} intro={`${words(res || {})} Every change can be undone below.`} saveLabel="Run it"
        onCancel={() => setAsk(false)} onSave={async () => { const f = await run(false); if (!f) setAsk(false); return f; }} />
    </Box>
  );
}

function LeadsToLink({ list, onLinked }) {
  const { addToast } = useToast();
  const [pick, setPick] = useState(null); // { lead, record, name }
  if (!list.length) return null;
  return (
    <div data-leads-unclear="" className="flex flex-col gap-1.5">
      <b>To link by hand ({list.length})</b>
      {list.map((l) => (
        <span key={l.lead_id} className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="min-w-0 break-words">{l.name || "A lead"} · {l.why}</span>
          {(l.matches || []).filter((m) => m && m.id).map((m) => (
            <button key={m.id} type="button" onClick={() => setPick({ lead: l.lead_id, record: m.id, name: m.name })} className={BTN}>Link to {m.name}</button>
          ))}
        </span>
      ))}
      <ReasonSheet open={!!pick} title={`Link to ${pick?.name || ""}`} saveLabel="Link" onCancel={() => setPick(null)}
        onSave={async (reason) => {
          try { await crm.linkLead(pick.lead, pick.record, reason); addToast({ variant: "success", title: `Linked to ${pick.name}` }); setPick(null); onLinked(); return ""; }
          catch (e) { return errorWords(e); }
        }} />
    </div>
  );
}

function Runs({ tick, onUndone }) {
  const { addToast } = useToast();
  const read = useOpsPoll(() => crm.fetchMoveRuns(), { key: `move-runs|${tick}`, intervalMs: 300_000 });
  const [undo, setUndo] = useState(null);
  const runs = Array.isArray(read.data) ? read.data : [];
  return (
    <Box title="Runs" count={runs.length}>
      {read.error ? <ScreenError title="The runs didn’t load." error={read.error} onRetry={() => read.refetch()} />
        : runs.length === 0 ? <p className="p-3 text-[13px] text-[var(--a-text2)]">Nothing has run yet.</p>
        : runs.map((r) => (
          <p key={r.id} data-move-run={r.kind} className="flex min-w-0 flex-wrap items-center gap-2 p-3 text-[13px]">
            <b>{r.kind === "demo_cards" ? "Demo Work cards" : "Leads into cards"}</b>
            <span className="text-[var(--a-text2)]">{new Date(r.at).toLocaleString("en-GB")} · {r.by}</span>
            <span className="min-w-0 flex-1 break-words">{Object.entries(r.counts || {}).map(([k, v]) => `${k.replaceAll("_", " ")} ${v}`).join(" · ")}</span>
            {r.undone_at ? <Chip>Undone by {r.undone_by}</Chip> : <button type="button" onClick={() => setUndo(r)} className={BTN}>Undo run</button>}
          </p>
        ))}
      <ReasonSheet open={!!undo} title="Undo this run" saveLabel="Undo run"
        intro={undo?.kind === "demo_cards" ? "The Work cards reopen as they were and the demo steps this run added clear." : "Its links come off and the cards it made are archived (never deleted)."}
        onCancel={() => setUndo(null)}
        onSave={async (reason) => {
          try {
            const r = await crm.undoMoveRun(undo.id, reason);
            addToast({ variant: "success", title: "Run undone", description: undo.kind === "demo_cards" ? `${r.reopened} reopened${r.left ? `, ${r.left} changed since and left` : ""}.` : `${r.unlinked} unlinked, ${r.archived} archived.` });
            setUndo(null); read.refetch({ quiet: true }); onUndone(); return "";
          } catch (e) { return errorWords(e); }
        }} />
    </Box>
  );
}

function UndoBatch({ batches }) {
  const { addToast } = useToast();
  const [batch, setBatch] = useState("1");
  const [since, setSince] = useState(() => new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState(null);
  const [typed, setTyped] = useState("");
  const look = async () => {
    try { setPreview(await crm.reviewUndoBatch(Number(batch), `${since}T00:00:00Z`, null, null)); setTyped(""); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t count", description: errorWords(e) }); }
  };
  return (
    <Box title="Put a batch back (admins)">
      <div className="flex min-w-0 flex-col gap-2 p-3 text-[13px]">
        <p className="text-[var(--a-text2)]">Every card in the batch reviewed since that day goes back to its old stage and needs review again.</p>
        <span className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 font-semibold">Batch
            <select value={batch} onChange={(e) => { setBatch(e.target.value); setPreview(null); }} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 font-normal">
              {(batches || []).map((b) => <option key={b.batch} value={b.batch}>{b.batch} · {b.label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 font-semibold">Reviewed since
            <CalendarInput mode="date" value={since} onChange={(e) => { setSince(e.target.value); setPreview(null); }} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 font-normal" />
          </label>
          <button type="button" data-undo-batch-count="" onClick={look} className={BTN}>Count</button>
        </span>
        {preview && (
          <>
            <p role="status"><b>{preview.count}</b> {preview.count === 1 ? "card" : "cards"} would go back. Type the number to undo them.</p>
            <input inputMode="numeric" aria-label="Type the number" value={typed} onChange={(e) => setTyped(e.target.value.replace(/\D/g, ""))}
              className="min-h-11 w-32 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px]" />
          </>
        )}
      </div>
      <ReasonSheet open={!!preview && typed !== "" && Number(typed) === preview.count && preview.count > 0 && preview.go === true}
        title={`Put ${preview?.count} back`} saveLabel="Put back" onCancel={() => setPreview({ ...preview, go: false })}
        onSave={async (reason) => {
          try {
            const r = await crm.reviewUndoBatch(Number(batch), `${since}T00:00:00Z`, Number(typed), reason);
            addToast({ variant: "success", title: `${r.undone} put back`, description: "They need review again." });
            setPreview(null); setTyped(""); return "";
          } catch (e) { return errorWords(e); }
        }} />
      {preview && preview.count > 0 && (
        <div className="px-3 pb-3">
          <button type="button" disabled={Number(typed) !== preview.count} onClick={() => setPreview({ ...preview, go: true })} className={BTN}>Put {preview.count} back…</button>
        </div>
      )}
    </Box>
  );
}

function Tools() {
  const [tick, setTick] = useState(0);
  const q = useOpsPoll(() => crm.fetchReviewQueue(1, { limit: 1 }), { key: "review-tools-batches", intervalMs: 300_000 });
  const admin = q.data?.is_admin === true;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!admin && q.data && <p className="text-[13px] text-[var(--a-text2)]">The moves and the batch undo are for admins. The WhatsApp import is for everyone.</p>}
      {admin && (
        <>
          {/* #4847 M28: the "Demo Work cards" move is retired: a demo's tasks stay Work cards, on the board and the host card. */}
          <MoveTool title="Leads into cards"
            intro="Each Host or Creator lead is matched to a card by email and the booking's phone. One match: linked. None: a New lead card with no owner (Up for grabs). More than one: listed below to link by hand."
            dry={() => crm.matchLeads(true)} real={async () => { const r = await crm.matchLeads(false); setTick((t) => t + 1); return r; }}
            words={(r) => `${r.leads ?? 0} leads · ${r.linked ?? 0} linked · ${r.cards_made ?? 0} new cards · ${r.unclear ?? 0} to link by hand.`}
            unclear={(r) => <LeadsToLink list={r.to_link || []} onLinked={() => setTick((t) => t + 1)} />} />
          <Runs tick={tick} onUndone={() => setTick((t) => t + 1)} />
          <UndoBatch batches={q.data?.batches} />
        </>
      )}
      <Box title="WhatsApp chat exports">
        <div className="p-3"><WhatsAppImport /></div>
      </Box>
    </div>
  );
}

export function WorkReviewPage() {
  const [search, setSearch] = useHashQuery("work-review");
  const query = useMemo(() => new URLSearchParams(search), [search]);
  const tab = query.get("tab") === "tools" ? "tools" : query.get("tab") === "duplicates" ? "duplicates" : "queue";
  const [dupTick, setDupTick] = useState(0);
  const dupCount = useDuplicateCount(dupTick);
  const go = (patch) => {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === "") next.delete(k); else next.set(k, v); }
    setSearch(next.toString(), { replace: true });
  };
  return (
    <div className="flex min-w-0 flex-col gap-4" data-review-page-root="">
      <PageHeader title="Review" description="Moving today’s data · cards keep their old stage until reviewed"
        back={{ label: "Back to Work", onClick: () => { window.location.hash = carryPanels("#/work-board", window.location.hash); } }} />
      <TabRow value={tab} counts={{ duplicates: dupCount }} onChange={(t) => go({ tab: t === "queue" ? null : t, card: null, pipe: null })} />
      {tab === "queue" ? (query.get("batch") === PEOPLE_BATCH
        ? <PeopleReviewBatch query={query} go={go} batchNav={(tick) => <StageBatchNav go={go} tick={tick} />} />
        : <Queue query={query} go={go} />) : tab === "duplicates" ? <DuplicatesView onChanged={() => setDupTick((n) => n + 1)} /> : <Tools />}
    </div>
  );
}
