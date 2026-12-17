// Issue #4847 U7 (S23, S25, S31.5 to S31.10) — Outreach › Automations.
//
// Every email, task and alert that runs by itself, in one list. Tabs: All
// automations · Sends · Health.
//   All      filter by what starts it (with counts); each row says what starts
//            it, who it is for, its status (On, Off, Draft, Failing) and where it
//            was made. A card automation opens the builder: name, what starts it,
//            filters, stop rules and the steps (email, wait, task for the owner,
//            team alert, move in the pipeline). Every save, publish and on/off
//            asks a reason (Seth's answer 2). Under each email step, "Exactly what
//            goes out" fills the real email from a picked card, or the sample
//            card (Harmattan Club, labelled Sample), through the sender's own
//            renderer (forms-admin "preview"): To, From, Subject, desktop and
//            phone widths, blanks listed (a blank holds the send, S25.5). A
//            form's automations open in the form; system booking reminders
//            change words and timing only, never off (Q27).
//   Sends    every send: status, the card, why it was skipped or stopped, and
//            View email (the stored copy, S25.8).
//   Health   failing automations first, then sending health per kind, 30 days.
// #4847 M43: the call schedule's follow-up emails (trigger call_round) open in the same builder with their six
//            emails fixed (round 1 to 6, from the card's owner): only the words change. They ship waiting for
//            approval; "Approve and publish" makes them live (publishing switches them on).
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader";
import { Modal, ModalBody } from "../components/ui/Modal";
import { EmailBodyEditor } from "../components/email/EmailBodyEditor";
import { TokenLine } from "../components/email/TokenLine";
import { tokenWords } from "../lib/mergeTokens";
import { useHashQuery } from "../hooks/useHashQuery";
import { useOpsPoll } from "../hooks/useOpsWork";
import { useCrmConfig } from "../hooks/useCrmConfig";
import { useToast } from "../context/ToastContext";
import * as crm from "../services/crmService";
import { errorWords } from "../lib/crmModel";
import { CARD_BRANCH_MAX_DEPTH, CARD_BRANCH_ON, CARD_FROM_OPTIONS, CARD_STEP_TYPES, STOP_RULES, TASK_VERBS, TEAM_TO, WAIT_UNITS, cardBranchLine, insertStep, moveStepInList, newCardBranch, newStep, removeStep, updateStep } from "../lib/flowModel";
import { CARD_TOKENS, DEMO_OUTCOMES, EDITABLE_STARTS, OUTCOMES, STARTS, blankAutomation, emailStepsOf, isRetiredSystem, isRoundEmails, madeIn, roundEmailsState, sendsHealth, startsCounts, startsGroup, startsOnStage, startsWords, statusOf } from "../lib/automationModel";
import { Box, Chip, FOCUS, LateSkeleton, ReasonSheet, ScreenError } from "../components/work/WorkKit";
import { ChannelsHealth } from "../components/work/ChannelsHealth";

const TABS = [["all", "All automations"], ["sends", "Sends"], ["health", "Health"]];
const BTN = `inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold disabled:opacity-50 ${FOCUS}`;
const INK_BTN = `${BTN} bg-[var(--a-ink)] text-[var(--a-panel)]`;
const LINE_BTN = `${BTN} border-[1.5px] border-[var(--a-rule)] text-[var(--a-ink)] hover:bg-[var(--a-well)]`;
const PILL = (on) => `inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${on ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-rule)] text-[var(--a-ink)] hover:bg-[var(--a-well)]"} ${FOCUS}`;
const INPUT = "min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] text-[var(--a-ink)]";
const STATUS_TONE = { On: "live", Off: "plain", Draft: "plain", Failing: "due", Retired: "plain" };
// The builder adds every card step kind. #4847 P7: a branch splits into Yes and No on the card's own data
// (a reply, a demo booked, the five uploads, the grade, the last email), nested at most three deep.
const ADDABLE = CARD_STEP_TYPES.map((t) => (t.type === "branch" ? { ...t, hint: "Split on a reply, a demo, the uploads or the grade" } : t));

export function AutomationsPage() {
  const [search, setSearch] = useHashQuery("automations");
  const params = useMemo(() => new URLSearchParams(search || ""), [search]);
  const tab = TABS.some(([id]) => id === params.get("tab")) ? params.get("tab") : "all";
  const set = (patch) => {
    const q = new URLSearchParams(search || "");
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === "") q.delete(k); else q.set(k, v); }
    setSearch(q.toString(), { replace: true });
  };
  const list = useOpsPoll(() => crm.fetchAutomations(), { key: "automations", intervalMs: 120_000 });
  const rows = list.data?.automations || [];
  const open = params.get("id") || "";
  return (
    <div className="flex min-w-0 flex-col gap-4" data-automations-page="">
      <PageHeader title="Automations" description="Every email, task and alert that runs by itself, from every part of Admin, in one list." />
      <div role="tablist" aria-label="Automations" className="flex min-w-0 gap-1 overflow-x-auto border-b-[1.5px] border-[var(--a-rule)]">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => set({ tab: id === "all" ? null : id, id: null })}
            className={`min-h-11 shrink-0 whitespace-nowrap px-3 text-[14px] font-semibold ${tab === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>
            {label}{id === "health" && rows.some((a) => a.failing_since) ? ` · ${rows.filter((a) => a.failing_since).length}` : ""}
          </button>
        ))}
      </div>
      {tab === "all" && open ? (
        <AutomationEditor key={open} id={open === "new" ? null : open} row={rows.find((a) => a.id === open) || null} startKind={params.get("starts") || "stage_entered"}
          startAt={params.get("stage") ? { pipeline: params.get("pipeline"), stage: params.get("stage") } : null}
          onClose={() => set({ id: null })} onSaved={(id) => { list.refetch({ quiet: true }); if (id && open === "new") set({ id }); }} />
      ) : tab === "all" ? (
        <AllTab list={list} rows={rows} starts={params.get("starts") || ""} onStarts={(k) => set({ starts: k, pipeline: null, stage: null })} onOpen={(id) => set({ id })}
          stageAt={params.get("starts") === "stage_entered" && params.get("stage") ? { pipeline: params.get("pipeline") === "creators" ? "creators" : "hosts", stage: params.get("stage") } : null}
          onClearStage={() => set({ pipeline: null, stage: null })} />
      ) : tab === "sends" ? (
        <SendsTab />
      ) : (
        <HealthTab rows={rows} loading={list.loading} error={list.error} onOpen={(id) => set({ tab: null, id })} />
      )}
    </div>
  );
}

function AllTab({ list, rows, starts, onStarts, onOpen, stageAt = null, onClearStage }) {
  const cfg = useCrmConfig();
  const counts = startsCounts(rows);
  const stageLabel = (p, s) => cfg.config?.pipelines?.[p]?.stages?.find((x) => x.id === s)?.label || s;
  // #4847 P9: from a Pipeline column, "Stage entered: <stage>" (only the automations that start on it).
  const shown = stageAt ? startsOnStage(rows, stageAt.pipeline, stageAt.stage) : starts ? rows.filter((a) => startsGroup(a) === starts) : rows;
  const startsLabel = stageAt ? `Stage entered: ${stageLabel(stageAt.pipeline, stageAt.stage)}` : STARTS.find((s) => s.id === starts)?.label || "";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="Starts when">
        <span className="mr-1 text-[13px] font-semibold text-[var(--a-text2)]">Starts when</span>
        {STARTS.map((s) => (
          <button key={s.id} type="button" data-starts={s.id} aria-pressed={starts === s.id} onClick={() => onStarts(starts === s.id ? "" : s.id)} className={PILL(starts === s.id)}>
            {s.label} <span className="tabular-nums">{list.loading ? "–" : counts[s.id]}</span>
          </button>
        ))}
        <button type="button" data-new-automation="" onClick={() => onOpen(`new${starts && EDITABLE_STARTS.includes(starts) ? "" : ""}`)} className={`${INK_BTN} ml-auto`}>+ New automation</button>
      </div>
      {stageAt && (
        <p data-stage-filter={`${stageAt.pipeline}:${stageAt.stage}`} className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-[var(--a-text2)]">
          <span className="rounded-full border-[1.5px] border-[var(--a-ink)] bg-[var(--a-ink)] px-3 py-1 font-semibold text-[var(--a-panel)]">{stageAt.pipeline === "creators" ? "Creators" : "Hosts"} · {startsLabel}</span>
          <button type="button" onClick={onClearStage} className={LINE_BTN}>Every stage</button>
        </p>
      )}
      {list.loading ? <LateSkeleton rows={5} label="Loading automations" /> : list.error ? (
        <ScreenError title="Only this page failed to load. Automations keep running and sending on the server." error={list.error} onRetry={list.refetch} />
      ) : shown.length === 0 ? (
        <div data-automations-empty="" className="flex flex-col items-start gap-2 rounded-[10px] border-[1.5px] border-dashed border-[var(--a-line)] p-5">
          <p className="text-[14px] text-[var(--a-ink)]">Nothing starts on {startsLabel ? (stageAt ? startsLabel : startsLabel.toLowerCase()) : "anything"} yet.</p>
          <span className="flex flex-wrap gap-2">
            {EDITABLE_STARTS.includes(starts) && <button type="button" onClick={() => onOpen("new")} className={INK_BTN}>+ New automation</button>}
            {starts && <button type="button" onClick={() => onStarts("")} className={LINE_BTN}>Clear filter</button>}
          </span>
        </div>
      ) : (
        <Box title={startsLabel || "All automations"} count={shown.length}>
          {shown.map((a) => {
            const status = statusOf(a);
            const isForm = !!a.form_id;
            return (
              <div key={a.id} data-automation-row={a.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-[14px] font-semibold text-[var(--a-ink)]">{a.name || "Untitled"}</span>
                  <span className="block text-[12.5px] text-[var(--a-text2)]">{startsWords(a, stageLabel)} · made in {madeIn(a)}{a.live_version ? ` · v${a.live_version}` : ""}</span>
                </span>
                <Chip tone={STATUS_TONE[status]}>{status}</Chip>
                {isForm ? <a href={`#/forms?form=${a.form_id}&tab=automations`} className={LINE_BTN}>Open in the form</a>
                  : <button type="button" onClick={() => onOpen(a.id)} className={LINE_BTN}>Open</button>}
              </div>
            );
          })}
        </Box>
      )}
    </div>
  );
}

/** The builder for one card or system automation (S23.7 to S23.12, S25). */
function AutomationEditor({ id, row, startKind, startAt = null, onClose, onSaved }) {
  const { addToast } = useToast();
  const cfg = useCrmConfig();
  const read = useOpsPoll(() => (id ? crm.fetchAutomation(id) : Promise.resolve(null)), { key: `automation|${id || "new"}`, intervalMs: 300_000 });
  const [draft, setDraft] = useState(null);
  const [sel, setSel] = useState("");
  const [sheet, setSheet] = useState(null); // save | publish | on | off | system
  useEffect(() => {
    if (draft) return;
    if (!id) { setDraft(blankAutomation(startKind, startAt)); return; }
    const a = read.data;
    if (!a) return;
    setDraft({ id: a.id, name: a.name || "", origin: a.origin, trigger: a.trigger || {}, filters: a.filters || {}, stops: a.stops || {}, flow: a.draft || { v: 1, steps: [] }, draft_rev: a.draft_rev ?? 0, system_key: a.system_key, live: a.live, enabled: a.enabled, status: a.status, steps_stats: a.steps || null, in_it_now: a.in_it_now, versions: a.versions || [] });
  }, [id, read.data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (id && read.loading && !draft) return <LateSkeleton rows={5} label="Loading the automation" />;
  if (id && read.error && !draft) return <ScreenError title="That automation didn’t load. It keeps running on the server." error={read.error} onRetry={read.refetch} />;
  if (!draft) return null;
  if (draft.system_key) return <SystemEditor draft={draft} onClose={onClose} onSaved={() => { read.refetch({ quiet: true }); onSaved(id); }} />;
  const pipeline = draft.trigger?.pipeline === "creators" ? "creators" : "hosts";
  const stages = (cfg.config?.pipelines?.[pipeline]?.stages || []).filter((s) => !s.retired && !s.legacy);
  const steps = draft.flow?.steps || [];
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const setTrigger = (t) => set({ trigger: t, origin: t.kind === "grade_set" ? "grading" : "pipeline" });
  // path: [] for the top level, [branchId, "yes" | "no"] for a branch's path.
  const addStep = (type, path = [], at = null) => {
    const s = type === "branch" ? newCardBranch(draft.flow) : newStep(type, draft.flow, { from: "owner", teamTo: "owner" });
    const step = type === "stage" ? { ...s, stage: stages[0]?.id || "" } : s;
    setDraft((d) => ({ ...d, flow: insertStep(d.flow, path, at ?? Number.MAX_SAFE_INTEGER, step) }));
    setSel(step.id);
  };
  const move = (sid, by) => setDraft((d) => ({ ...d, flow: moveStepInList(d.flow, sid, by) }));
  const selected = steps.find((s) => s.id === sel) || null;
  const canSave = draft.name.trim().length > 0 && steps.length > 0;
  const rounds = isRoundEmails(draft);   // #4847 M43: the call schedule's follow-up emails
  const roundState = rounds ? roundEmailsState({ ...row, status: draft.status ?? row?.status, on: draft.enabled, live_version: row?.live_version ?? (draft.versions?.[0]?.version ?? null) }) : null;
  // automation_get returns step numbers keyed by step id (an object), or as a list.
  const statsOf = (sid) => {
    const st = draft.steps_stats;
    if (Array.isArray(st)) return st.find((x) => x.id === sid || x.step_id === sid) || null;
    return st && typeof st === "object" ? st[sid] || null : null;
  };
  return (
    <section data-automation-editor={id || "new"} className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" onClick={onClose} className={LINE_BTN}>Back to the list</button>
        <h2 className="min-w-0 flex-1 break-words font-serif text-[26px] leading-tight text-[var(--a-ink)]">{draft.name || "New automation"}</h2>
        {id && (rounds
          ? <Chip tone={roundState.key === "on" ? "live" : roundState.key === "waiting" ? "due" : "plain"} data-round-emails-state={roundState.key}>{roundState.words}</Chip>
          : <Chip tone={STATUS_TONE[statusOf({ ...row, on: draft.enabled })]}>{statusOf({ ...row, on: draft.enabled })}</Chip>)}
        {id && !(rounds && roundState.key === "waiting") && <button type="button" data-automation-onoff="" onClick={() => setSheet(draft.enabled ? "off" : "on")} className={LINE_BTN} disabled={!row?.live_version && !draft.enabled}>{draft.enabled ? "Switch off" : "Switch on"}</button>}
        <button type="button" data-save-automation="" disabled={!canSave} onClick={() => setSheet("save")} className={LINE_BTN}>Save draft</button>
        {id && <button type="button" data-publish-automation="" onClick={() => setSheet("publish")} className={`${BTN} bg-[var(--a-acc)] text-[var(--a-ink)]`}>{rounds && roundState.key === "waiting" ? "Approve and publish" : "Publish"}</button>}
      </div>
      {rounds && roundState.key === "waiting" && (
        <p data-round-emails-waiting="" role="status" className="rounded-lg border-l-[4px] border-[var(--a-due)] bg-[var(--a-well)] px-3 py-2 text-[13.5px] text-[var(--a-ink)]">
          Waiting for approval. Nothing goes to a host until these words are published. Read each round&rsquo;s email and its preview below, change the words if needed, then Approve and publish.
        </p>
      )}
      {rounds ? <RoundEmailsAbout /> : (
      <div className="grid min-w-0 gap-4 min-[1000px]:grid-cols-2">
        <Box title="What starts it">
          <div className="flex flex-col gap-3 p-3 text-[13px]">
            <label className="flex flex-col gap-1 font-semibold">Name
              <input data-automation-name="" value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} className={INPUT} placeholder="What we need" />
            </label>
            <span className="flex flex-wrap gap-1.5">
              {STARTS.filter((x) => EDITABLE_STARTS.includes(x.id)).map((s) => <button key={s.id} type="button" data-trigger={s.id} aria-pressed={draft.trigger?.kind === s.id} onClick={() => setTrigger(blankAutomation(s.id).trigger)} className={PILL(draft.trigger?.kind === s.id)}>{s.label}</button>)}
            </span>
            {draft.trigger?.kind === "stage_entered" && (
              <span className="flex flex-wrap gap-2">
                <select aria-label="Pipeline" value={pipeline} onChange={(e) => setTrigger({ ...draft.trigger, pipeline: e.target.value, stage: "" })} className={INPUT}><option value="hosts">Hosts</option><option value="creators">Creators</option></select>
                <select aria-label="Stage" data-trigger-stage="" value={draft.trigger.stage || ""} onChange={(e) => setTrigger({ ...draft.trigger, stage: e.target.value })} className={INPUT}>
                  <option value="">Pick a stage…</option>{stages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </span>
            )}
            {draft.trigger?.kind === "grade_set" && (
              <span className="flex gap-1.5">{["A", "B", "C"].map((g) => <button key={g} type="button" aria-pressed={draft.trigger.grade === g} onClick={() => setTrigger({ ...draft.trigger, grade: g })} className={PILL(draft.trigger.grade === g)}>Graded {g}</button>)}</span>
            )}
            {draft.trigger?.kind === "demo_outcome" && (
              <select aria-label="Demo outcome" data-trigger-demo-outcome="" value={draft.trigger.outcome} onChange={(e) => setTrigger({ ...draft.trigger, pipeline: "hosts", outcome: e.target.value })} className={INPUT}>{DEMO_OUTCOMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            )}
            {draft.trigger?.kind === "call_outcome" && (
              <select aria-label="Call outcome" value={draft.trigger.outcome} onChange={(e) => setTrigger({ ...draft.trigger, outcome: e.target.value })} className={INPUT}>{OUTCOMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            )}
            <span className="font-semibold">Only for</span>
            <span className="flex flex-wrap gap-1.5">
              {[["", "Every country"], ["NG", "Nigeria"], ["US", "United States"]].map(([v, l]) => <button key={v || "all"} type="button" aria-pressed={(draft.filters.country || "") === v} onClick={() => set({ filters: { ...draft.filters, country: v || undefined } })} className={PILL((draft.filters.country || "") === v)}>{l}</button>)}
              <button type="button" aria-pressed={draft.filters.consent === "required"} onClick={() => set({ filters: { ...draft.filters, consent: draft.filters.consent === "required" ? undefined : "required" } })} className={PILL(draft.filters.consent === "required")}>Only with email consent</button>
            </span>
            <p className="text-[12.5px] text-[var(--a-text2)]">Once per card. Emails go from the card&rsquo;s owner, in its city&rsquo;s time.</p>
          </div>
        </Box>
        <Box title="Stops when">
          <div className="flex flex-col p-1">
            {STOP_RULES.map((r) => (
              <label key={r.id} className="flex min-h-11 items-center gap-2 px-2 text-[13.5px]">
                <input type="checkbox" disabled={r.locked} checked={r.always ? true : draft.stops?.[r.id] !== false} onChange={(e) => set({ stops: { ...draft.stops, [r.id]: e.target.checked } })} className="h-4 w-4 accent-[var(--a-ink)]" />
                {r.label}{r.locked ? " (always)" : ""}
              </label>
            ))}
            {draft.in_it_now != null && <p className="px-2 pb-2 text-[12.5px] text-[var(--a-text2)]">{Array.isArray(draft.in_it_now) ? draft.in_it_now.length : draft.in_it_now} cards in it now.</p>}
          </div>
        </Box>
      </div>)}
      <Box title="Steps" count={steps.length}>
        {steps.length === 0 && <p className="p-3 text-[14px] text-[var(--a-text2)]">No steps yet. Add the first one.</p>}
        <StepTree list={steps} path={[]} depth={0} number="" sel={sel} setSel={setSel} statsOf={statsOf} stages={stages} fixed={rounds}
          onMove={move} onRemove={(sid) => setDraft((d) => ({ ...d, flow: removeStep(d.flow, sid) }))}
          onChange={(sid, patch) => setDraft((d) => ({ ...d, flow: updateStep(d.flow, sid, patch) }))}
          onAdd={addStep} preview={(st) => (st.type === "email" ? <EmailPreview automationId={id} step={st} pipeline={pipeline} saved={!!id} /> : null)} />
      </Box>
      {draft.versions?.length > 0 && (
        <Box title="Versions" count={draft.versions.length}>
          {draft.versions.map((v) => <p key={v.version} className="px-3 py-2 text-[13px]"><b>v{v.version}</b> <span className="text-[var(--a-text2)]">{v.at ? new Date(v.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}</span> {v.reason ? `“${v.reason}”` : ""}</p>)}
        </Box>
      )}
      <ReasonSheet open={!!sheet} title={sheet === "save" ? "Save the draft" : sheet === "publish" ? (rounds ? "Approve and publish the follow-up emails" : "Publish this automation") : sheet === "on" ? "Switch it on" : "Switch it off"}
        saveLabel={sheet === "save" ? "Save draft" : sheet === "publish" ? (rounds ? "Approve and publish" : "Publish") : sheet === "on" ? "Switch on" : "Switch off"}
        intro={sheet === "publish" ? (rounds
          ? "Publishing is the approval: from now on, when a round's call is logged as No answer, that round's email goes by itself from the card owner's Gmail, in working hours. Calls logged before stay as they were."
          : "Saving makes a version. Cards already in it keep what they were sent and get new steps from their next step.")
          : sheet === "off" ? (rounds ? "No round email goes while they are off. Emails waiting for their time do not go." : "Cards in it stop getting new steps until it is on again.") : ""}
        onCancel={() => setSheet(null)}
        onSave={async (reason) => {
          try {
            if (sheet === "save") {
              const res = await crm.saveAutomation(id, { ...draft, name: draft.name.trim() }, draft.draft_rev, reason);
              setDraft((d) => ({ ...d, id: res?.id || d.id, draft_rev: res?.draft_rev ?? d.draft_rev }));
              addToast({ variant: "success", title: "Draft saved", description: "Publish it to make it live." });
              setSheet(null); onSaved(res?.id || id); return "";
            }
            if (sheet === "publish") {
              const res = await crm.publishCardAutomation(id, draft.draft_rev, reason);
              addToast({ variant: "success", title: `Published as v${res?.version ?? ""}`, description: rounds ? "The follow-up emails are on: each round's email goes after a call with no answer." : "Cards in it get new steps from their next step." });
              if (rounds) setDraft((d) => ({ ...d, enabled: true, status: "on" }));
            } else {
              await crm.setAutomationOn(id, sheet === "on", reason);
              setDraft((d) => ({ ...d, enabled: sheet === "on" }));
              addToast({ variant: "success", title: sheet === "on" ? "Switched on" : "Switched off" });
            }
            setSheet(null); read.refetch({ quiet: true }); onSaved(id); return "";
          } catch (e) { return errorWords(e); }
        }} />
    </section>
  );
}

/**
 * #4847 P7: the steps as a tree. A branch shows its question, then a Yes path and a No path, each with its own steps
 * and its own "+ add" row (a branch inside a branch up to three deep). Up and down move a step within its own list.
 */
function StepTree({ list, path, depth, number, sel, setSel, statsOf, stages, onMove, onRemove, onChange, onAdd, preview, fixed = false }) {
  const addable = fixed ? [] : ADDABLE.filter((t) => t.type !== "branch" || depth < CARD_BRANCH_MAX_DEPTH);
  return (
    <div data-step-list={path.length ? path.join(":") : "top"} className={depth ? "ml-3 border-l-[1.5px] border-[var(--a-rule)] pl-2" : ""}>
      {list.map((s, i) => {
        const st = statsOf(s.id);
        const n = `${number}${i + 1}`;
        return (
          <div key={s.id} data-automation-step={s.id} className={`flex min-w-0 flex-col ${sel === s.id ? "bg-[var(--a-well)]" : ""}`}>
            <div className="flex min-w-0 items-center gap-2 px-3 py-2">
              <button type="button" onClick={() => setSel(sel === s.id ? "" : s.id)} className={`flex min-w-0 flex-1 flex-col items-start text-left ${FOCUS}`}>
                <span className="break-words text-[14px] font-semibold text-[var(--a-ink)]">{fixed ? `Round ${i + 1}: ${tokenWords(s.subject, CARD_TOKENS) || s.name}` : `${n}. ${s.type === "branch" ? `Branch: ${cardBranchLine(s.cond)}` : stepLine(s)}`}</span>
                {st && <span className="font-mono text-[11.5px] text-[var(--a-text2)]">{st.sent ?? 0} sent · {st.opened ?? 0} opened · {st.clicked ?? 0} clicked{st.held ? ` · ${st.held} held` : ""}</span>}
              </button>
              {!fixed && <>
              <button type="button" aria-label={`Move step ${n} up`} disabled={i === 0} onClick={() => onMove(s.id, -1)} className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
              <button type="button" aria-label={`Move step ${n} down`} disabled={i === list.length - 1} onClick={() => onMove(s.id, 1)} className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
              <button type="button" aria-label={`Remove step ${n}`} onClick={() => onRemove(s.id)} className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-[var(--a-line)] ${FOCUS}`}><X aria-hidden="true" className="h-4 w-4" /></button>
              </>}
            </div>
            {sel === s.id && s.type !== "branch" && (
              <div className="flex flex-col gap-3 px-3 pb-3">
                <StepFields step={s} stages={stages} fixed={fixed} onChange={(patch) => onChange(s.id, patch)} />
                {preview(s)}
              </div>
            )}
            {s.type === "branch" && (
              <div className="flex flex-col gap-2 px-3 pb-3">
                {sel === s.id && <BranchFields step={s} onChange={(patch) => onChange(s.id, patch)} />}
                {["yes", "no"].map((side) => (
                  <div key={side} data-branch-path={`${s.id}:${side}`} className="flex flex-col">
                    <span className="px-1 text-[12.5px] font-semibold text-[var(--a-text2)]">{side === "yes" ? "Yes" : "No"}</span>
                    <StepTree list={s[side] || []} path={[s.id, side]} depth={depth + 1} number={`${n}.${side === "yes" ? "Y" : "N"}`} sel={sel} setSel={setSel}
                      statsOf={statsOf} stages={stages} onMove={onMove} onRemove={onRemove} onChange={onChange} onAdd={onAdd} preview={preview} />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {addable.length > 0 && <div className="flex flex-wrap gap-1.5 p-3">
        {addable.map((t) => <button key={t.type} type="button" data-add-step={t.type} data-add-in={path.length ? path.join(":") : "top"} onClick={() => onAdd(t.type, path)} className={PILL(false)}>+ {t.label}</button>)}
      </div>}
    </div>
  );
}

/** #4847 P7: what a card branch asks (automation_validate_flow checks the same list). */
function BranchFields({ step, onChange }) {
  const c = step.cond || {};
  return (
    <div data-branch-fields="" className="flex flex-wrap items-end gap-2 text-[13px]">
      <select aria-label="Yes or not" value={c.op || "is"} onChange={(e) => onChange({ cond: { ...c, op: e.target.value } })} className={INPUT}>
        <option value="is">Yes when</option><option value="is_not">Yes when not</option>
      </select>
      <select aria-label="Branch on" value={c.on || "replied"} onChange={(e) => onChange({ cond: e.target.value === "grade" ? { on: "grade", op: c.op || "is", value: "A" } : { on: e.target.value, op: c.op || "is" } })} className={INPUT}>
        {CARD_BRANCH_ON.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
      </select>
      {c.on === "grade" && (
        <select aria-label="Grade" value={c.value || "A"} onChange={(e) => onChange({ cond: { ...c, value: e.target.value } })} className={INPUT}>
          {["A", "B", "C"].map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
      )}
      <p className="w-full text-[12.5px] text-[var(--a-text2)]">Checked when the card reaches this step, so a reply or an upload that comes later changes the path from there.</p>
    </div>
  );
}

function stepLine(s) {
  if (s.type === "email") return `Email: ${tokenWords(s.subject, CARD_TOKENS) || s.name}`;
  if (s.type === "wait") return `Wait ${s.n} ${s.unit}${s.at10 ? ", then at 10:00 their time" : ""}${s.skip_weekends ? ", weekdays only" : ""}`;
  if (s.type === "task") return `Task for the owner: ${s.title || s.name}`;
  if (s.type === "team") return `Team alert to ${(TEAM_TO.find((t) => t.id === s.to) || {}).label || s.to}`;
  if (s.type === "stage") return `Move the card to ${s.stage || "…"}`;
  return s.name || s.type;
}

function StepFields({ step, stages, onChange, fixed = false }) {
  const [us, setUs] = useState(!!step.versions?.us);
  if (step.type === "wait") {
    return (
      <div className="flex flex-wrap items-end gap-2 text-[13px]">
        <label className="flex flex-col gap-1 font-semibold">How long<input type="number" min={1} max={60} value={step.n} onChange={(e) => onChange({ n: Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 1))) })} className={`${INPUT} w-20`} /></label>
        <select aria-label="Unit" value={step.unit} onChange={(e) => onChange({ unit: e.target.value })} className={INPUT}>{WAIT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</select>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={!!step.at10} onChange={(e) => onChange({ at10: e.target.checked })} />Then at 10:00 in the card&rsquo;s city</label>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={!!step.skip_weekends} onChange={(e) => onChange({ skip_weekends: e.target.checked })} />Weekdays only</label>
      </div>
    );
  }
  if (step.type === "task") {
    return (
      <div className="flex flex-wrap items-end gap-2 text-[13px]">
        <label className="flex min-w-[16rem] flex-1 flex-col gap-1 font-semibold">What to do<input value={step.title || ""} maxLength={120} onChange={(e) => onChange({ title: e.target.value, name: e.target.value.slice(0, 60) || "Task" })} className={INPUT} /></label>
        <select aria-label="Kind of task" value={step.verb || "call"} onChange={(e) => onChange({ verb: e.target.value })} className={INPUT}>{TASK_VERBS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select>
        <label className="flex flex-col gap-1 font-semibold">Due in (hours)<input type="number" min={0} max={720} value={step.due_hours ?? 0} onChange={(e) => onChange({ due_hours: Math.max(0, Math.min(720, Math.round(Number(e.target.value) || 0))) })} className={`${INPUT} w-24`} /></label>
      </div>
    );
  }
  if (step.type === "team") {
    return (
      <div className="flex flex-wrap items-end gap-2 text-[13px]">
        <select aria-label="Send to" value={step.to} onChange={(e) => onChange({ to: e.target.value })} className={INPUT}>{TEAM_TO.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={!!step.include_answers} onChange={(e) => onChange({ include_answers: e.target.checked })} />Include their answers</label>
      </div>
    );
  }
  if (step.type === "stage") {
    return <select aria-label="Move the card to" value={step.stage || ""} onChange={(e) => onChange({ stage: e.target.value })} className={INPUT}><option value="">Pick a stage…</option>{stages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>;
  }
  // Email: From the card's owner by default; a Nigeria and a US version, picked by the card's city (S23.11).
  const version = us ? step.versions?.us || { subject: step.subject, doc: step.doc } : null;
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      {fixed ? <p className="text-[12.5px] text-[var(--a-text2)]">From the card&rsquo;s owner, from their own Mingla Gmail with their signature. Replies go to them.</p> : <span className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 font-semibold">From<select value={step.from} onChange={(e) => onChange({ from: e.target.value })} className={INPUT}>{CARD_FROM_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label className="flex flex-col gap-1 font-semibold">Replies go to<select value={step.reply_to} onChange={(e) => onChange({ reply_to: e.target.value })} className={INPUT}><option value="owner">The card owner</option><option value="team">The team inbox</option></select></label>
      </span>}
      <span className="flex gap-1.5">
        <button type="button" aria-pressed={!us} onClick={() => setUs(false)} className={PILL(!us)}>Nigeria version</button>
        <button type="button" data-us-version="" aria-pressed={us} onClick={() => { setUs(true); if (!step.versions?.us) onChange({ versions: { ...(step.versions || {}), us: { subject: step.subject, doc: step.doc } } }); }} className={PILL(us)}>US version</button>
      </span>
      {/* #4847 M44: short codes are chips in the subject and the words; a click sets the words for a blank. */}
      <div className="flex flex-col gap-1 font-semibold"><span>Subject</span>
        <TokenLine data-email-subject="" label="Subject" value={us ? version.subject : step.subject} maxLength={80} tokens={CARD_TOKENS} fallbacks
          onChange={(text) => (us ? onChange({ versions: { ...(step.versions || {}), us: { ...version, subject: text } } }) : onChange({ subject: text }))} className={INPUT} />
      </div>
      <EmailBodyEditor value={(us ? version.doc : step.doc) || []} tokens={CARD_TOKENS} fallbacks
        onChange={(next) => {
          const cur = (us ? version.doc : step.doc) || [];
          const doc = typeof next === "function" ? next(cur) : next;
          if (us) onChange({ versions: { ...(step.versions || {}), us: { ...version, doc } } }); else onChange({ doc });
        }} />
    </div>
  );
}

/** S25: exactly what goes out, from the sender's own renderer, filled from a card. */
function EmailPreview({ automationId, step, pipeline, saved }) {
  const board = useOpsPoll(() => crm.fetchBoard(pipeline), { key: `board|${pipeline}`, intervalMs: 300_000 });
  const [record, setRecord] = useState("");
  const [width, setWidth] = useState("desktop");
  const [state, setState] = useState({ status: "idle" });
  const run = async (rec) => {
    setState({ status: "loading", rec });
    try { setState({ status: "ok", rec, data: await crm.previewAutomationEmail(automationId, step.id, rec || null) }); }
    catch (e) { setState({ status: "error", rec, error: e }); }
  };
  const { addToast } = useToast();
  const [testing, setTesting] = useState(false);
  const sendTest = async () => {
    setTesting(true);
    try { const r = await crm.sendCardAutomationTest(automationId, step.id, record || null); addToast({ variant: "success", title: "Test sent", description: `To ${r.to}. Check your inbox.` }); }
    catch (e) { addToast({ variant: "error", title: "No test sent", description: errorWords(e) }); }
    finally { setTesting(false); }
  };
  const cards = (board.data?.records || []).slice(0, 200);
  const name = cards.find((c) => c.id === state.rec)?.name;
  return (
    <section data-email-preview={step.id} className="flex min-w-0 flex-col gap-2 rounded-[10px] border-[1.5px] border-[var(--a-rule)] p-3">
      <span className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px]">Exactly what goes out</b>
        <select aria-label="Preview as" value={record} onChange={(e) => setRecord(e.target.value)} className={INPUT}>
          <option value="">The sample card (Harmattan Club)</option>
          {cards.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button type="button" data-preview-run="" disabled={!saved} onClick={() => run(record)} className={INK_BTN}>Preview</button>
        {/* #4847 P6 (S25): Send me a test, to my own address, "[Test]" first; a blank is refused. */}
        <button type="button" data-send-test="" disabled={!saved || testing} onClick={sendTest} className={LINE_BTN}>{testing ? "Sending…" : "Send me a test"}</button>
        <span className="ml-auto flex gap-1">{["desktop", "phone"].map((w) => <button key={w} type="button" aria-pressed={width === w} onClick={() => setWidth(w)} className={PILL(width === w)}>{w === "desktop" ? "Desktop" : "Phone"}</button>)}</span>
      </span>
      {!saved && <p className="text-[12.5px] text-[var(--a-text2)]">Save the draft first: the preview fills the saved email.</p>}
      {state.status === "loading" && (
        <div role="status" aria-busy="true" className="flex flex-col gap-2" data-preview-loading="">
          <p className="text-[12.5px] text-[var(--a-text2)]">Filling it from {state.rec ? name || "the card" : "the sample card"}…</p>
          {[0, 1, 2].map((i) => <div key={i} className="skeleton-shimmer h-6 rounded" />)}
        </div>
      )}
      {state.status === "error" && (
        <p role="alert" className="rounded-lg border-l-[4px] border-[var(--a-due)] bg-[var(--a-well)] p-2 text-[13px]">{state.error?.message || errorWords(state.error)} This step is held until it can be filled; nothing goes out with a blank.</p>
      )}
      {state.status === "ok" && (
        <div className="flex min-w-0 flex-col gap-2" data-preview-ready="">
          {state.data?.sample && <Chip tone="info">Sample</Chip>}
          <dl className="grid grid-cols-[5rem_1fr] gap-x-2 gap-y-1 text-[13px]">
            <dt className="font-semibold">To</dt><dd className="break-words">{state.data?.to || (state.rec ? name : "Harmattan Club")}</dd>
            <dt className="font-semibold">From</dt><dd className="break-words">{state.data?.from}</dd>
            <dt className="font-semibold">Subject</dt><dd className="break-words">{((state.data?.blanks || []).length > 0 && state.data?.marked_subject) || state.data?.subject}</dd>
          </dl>
          {(state.data?.blanks || []).length > 0 && (
            <p role="status" data-preview-blanks="" className="text-[13px] text-[var(--a-due)]">Blank for this card: {state.data.blanks.join(", ")}, highlighted in the email below. It waits, and the owner gets a task to fill it.</p>
          )}
          <iframe title="Email preview" sandbox="" data-preview-marked={state.data?.marked_html && (state.data?.blanks || []).length > 0 ? "true" : "false"} srcDoc={((state.data?.blanks || []).length > 0 && state.data?.marked_html) || state.data?.html || ""} className={`h-[520px] rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] ${width === "phone" ? "w-[375px]" : "w-full"}`} />
        </div>
      )}
    </section>
  );
}

/** #4847 M43: what starts the follow-up emails and what stops them (fixed: the call schedule decides). */
function RoundEmailsAbout() {
  return (
    <div data-round-emails-about="" className="grid min-w-0 gap-4 min-[1000px]:grid-cols-2">
      <Box title="What starts it">
        <div className="flex flex-col gap-2 p-3 text-[13.5px] text-[var(--a-ink)]">
          <p>A call round logged as <b>No answer</b> (busy, switched off and a wrong time are logged as No answer too). Round 1&rsquo;s call sends email 1, round 2&rsquo;s sends email 2, up to round 6.</p>
          <p className="text-[12.5px] text-[var(--a-text2)]">From the card owner&rsquo;s own Gmail with their signature, Monday to Friday 09:00 to 18:00 in the card&rsquo;s time zone (it waits otherwise), and at most the day&rsquo;s cap per sender (Work › Settings › Call schedule). Once per round. The one more round after a park sends none.</p>
        </div>
      </Box>
      <Box title="Stops when">
        <ul className="flex list-disc flex-col gap-1 py-3 pl-8 pr-3 text-[13.5px] text-[var(--a-ink)]">
          <li>The card is Do not contact or Warm intro only</li>
          <li>They unsubscribed, their address bounced, or the card has no email</li>
          <li>They replied, a demo is booked, or the card moved on or was parked</li>
          <li>The call schedule or these emails are switched off</li>
        </ul>
      </Box>
    </div>
  );
}

/** Q27: a system booking reminder changes its words and timing, never off. */
function SystemEditor({ draft, onClose, onSaved }) {
  const { addToast } = useToast();
  const step = draft.live?.steps?.[0] || draft.flow?.steps?.[0] || {};
  const timing = draft.live?.timing || draft.flow?.timing || {};
  const [subject, setSubject] = useState(step.subject || "");
  const [line, setLine] = useState(Array.isArray(step.doc) ? step.doc.map((b) => b.text || "").join(" ").trim() : "");
  const [title, setTitle] = useState(step.title || "");
  const [mins, setMins] = useState(timing);
  const [saving, setSaving] = useState(false);
  const retired = isRetiredSystem(draft);  // #4847 M28
  return (
    <section data-system-editor={draft.system_key} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onClose} className={LINE_BTN}>Back to the list</button>
        <h2 className="min-w-0 flex-1 break-words font-serif text-[26px] leading-tight text-[var(--a-ink)]">{draft.name}</h2>
        {retired ? <Chip tone="plain">Retired</Chip> : <Chip tone="ink">Always on</Chip>}
        {!retired && <button type="button" onClick={() => setSaving(true)} className={`${BTN} bg-[var(--a-acc)] text-[var(--a-ink)]`}>Save…</button>}
      </div>
      {retired && (
        <p data-retired-system="" className="rounded-lg border border-[var(--a-line)] px-3 py-2 text-[13px] text-[var(--a-text2)]">
          Replaced. “Confirm new demo” and “Reconfirm demo” are Work cards now: on the Work board and on the host card’s Tasks and plans. Nothing here runs or can be edited; it stays for its history.
        </p>
      )}
      <Box title="Words and timing">
        <div className="flex flex-col gap-3 p-3 text-[13px]">
          {step.type === "email" && <label className="flex flex-col gap-1 font-semibold">Subject<input value={subject} maxLength={80} onChange={(e) => setSubject(e.target.value)} className={INPUT} /></label>}
          {step.type === "email" && <label className="flex flex-col gap-1 font-semibold">The line<textarea value={line} maxLength={400} rows={3} onChange={(e) => setLine(e.target.value)} className={`${INPUT} py-2`} /></label>}
          {step.type === "task" && <label className="flex flex-col gap-1 font-semibold">Step title<input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} className={INPUT} /></label>}
          {Object.keys(timing).map((k) => (
            <label key={k} className="flex items-center gap-2 font-semibold">{k === "minutes_before" ? "Minutes before the call" : "Minutes after"}
              <input type="number" min={0} max={10080} value={mins[k]} onChange={(e) => setMins({ ...mins, [k]: Number(e.target.value) })} className={`${INPUT} w-28`} />
            </label>
          ))}
          <p className="text-[12.5px] text-[var(--a-text2)]">Booking reminders cannot be switched off. Waiting reminders are re-timed when you save.</p>
        </div>
      </Box>
      <ReasonSheet open={saving} title={`Save ${draft.name}`} saveLabel="Save" onCancel={() => setSaving(false)}
        onSave={async (reason) => {
          try {
            const words = step.type === "email" ? { subject: subject.trim(), lead: line.trim() } : step.type === "task" ? { title: title.trim() } : {};
            await crm.saveSystemAutomation(draft.system_key, words, mins, reason);
            setSaving(false); addToast({ variant: "success", title: "Saved", description: "A new version; waiting reminders follow it." }); onSaved(); return "";
          } catch (e) { return errorWords(e); }
        }} />
    </section>
  );
}

const WHY_WORDS = { consent: "No consent", unsubscribed: "Unsubscribed", replied: "They replied", stage: "Moved stage", paused: "Paused by a person", booked: "They booked", lost: "Lost" };

function SendsTab() {
  const read = useOpsPoll(() => crm.fetchAutomationSends(null, null, 200), { key: "automation-sends", intervalMs: 120_000 });
  const rows = Array.isArray(read.data) ? read.data : read.data?.sends || [];
  const [view, setView] = useState(null);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {read.loading ? <LateSkeleton rows={5} label="Loading the sends" /> : read.error ? <ScreenError title="The sends didn’t load. Nothing is lost; sending carries on." error={read.error} onRetry={read.refetch} /> : rows.length === 0 ? (
        <p className="text-[14px] text-[var(--a-text2)]">Nothing has been sent yet.</p>
      ) : (
        <Box title="Every send" count={rows.length}>
          {rows.map((r) => (
            <div key={`${r.kind}:${r.id}`} data-send-row={r.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1">
                <span className="block break-words font-semibold text-[var(--a-ink)]">{r.automation || "Booking reminder"}{r.subject ? ` · ${r.subject}` : ""}</span>
                <span className="block break-words text-[12.5px] text-[var(--a-text2)]">{r.card?.name || ""}{r.sent_at ? ` · sent ${new Date(r.sent_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : r.due_at ? ` · due ${new Date(r.due_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}{r.why ? ` · ${typeof r.why === "string" ? WHY_WORDS[r.why] || r.why : r.why.words || ""}` : ""}</span>
              </span>
              <Chip tone={r.status === "sent" ? "live" : r.status === "held" || r.status === "failed" ? "due" : "plain"}>{r.status}</Chip>
              {r.opened && <Chip>Opened</Chip>}{r.clicked && <Chip>Clicked</Chip>}
              {r.has_copy && <button type="button" data-view-email={r.id} onClick={() => setView(r)} className={LINE_BTN}>View email</button>}
            </div>
          ))}
        </Box>
      )}
      {view && <StoredEmail send={view} onClose={() => setView(null)} />}
    </div>
  );
}

function StoredEmail({ send, onClose }) {
  const read = useOpsPoll(() => crm.viewAutomationSend(send.id), { key: `send|${send.id}`, intervalMs: 600_000 });
  return (
    <Modal open onClose={onClose} title={read.data?.subject || send.subject || "The email that went out"} size="lg">
      <ModalBody>
        {read.loading ? <LateSkeleton rows={3} label="Loading the email" /> : read.error ? <ScreenError title="That copy didn’t load." error={read.error} onRetry={read.refetch} /> : (
          <iframe title="The email that went out" sandbox="" srcDoc={read.data?.html || ""} className="h-[60vh] w-full rounded-lg border border-[var(--a-line)]" />
        )}
      </ModalBody>
    </Modal>
  );
}

function HealthTab({ rows, loading, error, onOpen }) {
  const sends = useOpsPoll(() => crm.fetchAutomationSends(null, null, 500), { key: "automation-sends-500", intervalMs: 300_000 });
  const failing = rows.filter((a) => a.failing_since).sort((a, b) => String(a.failing_since).localeCompare(String(b.failing_since)));
  const health = sendsHealth(Array.isArray(sends.data) ? sends.data : sends.data?.sends || []);
  if (loading) return <LateSkeleton rows={4} label="Loading health" />;
  if (error) return <ScreenError title="Health didn’t load. Automations keep running." error={error} onRetry={() => sends.refetch()} />;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Box title="Failing" count={failing.length}>
        {failing.length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">Nothing is failing.</p> : failing.map((a) => (
          <div key={a.id} data-failing={a.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
            <span className="min-w-0 flex-1 break-words"><b>{a.name}</b> · failing since {new Date(a.failing_since).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
            {!a.form_id && <button type="button" onClick={() => onOpen(a.id)} className={LINE_BTN}>Open</button>}
          </div>
        ))}
      </Box>
      <Box title="Sending health, last 30 days">
        {Object.keys(health).length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">No sends in the last 30 days.</p> : Object.entries(health).map(([kind, h]) => (
          <p key={kind} data-health-kind={kind} className="flex flex-wrap gap-3 px-3 py-2 text-[13px]"><b className="min-w-[10rem]">{kind}</b><span>{h.sent} sent</span><span>{h.skipped} skipped</span><span>{h.stopped} stopped</span><span>{h.held} held</span><span>{h.waiting} waiting</span></p>
        ))}
      </Box>
      {/* #4847 P6: storage, cron, PressOne (with the back-fill), Gmail mailboxes, WhatsApp, webhooks. */}
      <ChannelsHealth />
    </div>
  );
}
