// #4847 S4 — the Flows builder: header, the eight tabs (Build, Design, Where it
// shows, Ads and tracking, Preview, Publish, Results, History) and the draft's
// autosave.
//
// Build is a step rail (Route splits into paths), the open step's editor and a
// live preview. The side panels (Host types, Question sets, Calendars,
// Automations) open beside the builder through the workspace panels, so they
// stack and survive a tab change.
//
// Autosave: 1.2 s after the last change, admin_flow_save_draft with the rev
// the draft was read at. The server answers with its checks; a PT409 means
// someone else saved first and the local edit is kept until the person chooses.
// A form that has not become a flow yet opens in the Forms builder, unchanged.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, GitBranch, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "../ui/PageHeader";
import { Button } from "../ui/Button";
import { Badge } from "../ui/Badge";
import { Tabs } from "../ui/Tabs";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { useAuth } from "../../context/AuthContext";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { autosaveReducer, CONFLICT_COPY } from "../../lib/formsModel";
import {
  FLOW_BUILDER_TABS, STEP_TYPES, STEP_TYPE_LIST, addStep, canOpenCalendars, describeProblems, moveStep, previewDefFromFlow, removeStep, stepLabel, stepSummary, updateStep,
} from "../../lib/flowsModel";
import * as crm from "../../services/crmService";
import { getSchedulerProfiles } from "../../services/formsService";
import { AUTOSAVE_REASON, getFlow, problemsOf, saveFlowDraft } from "../../services/flowsService";
import { formsErrorWords } from "../../services/formsService";
import { ReadOnlyHint } from "../forms/formsUi";
import { DesignTab } from "../forms/DesignTab";
import { FormPreviewFrame } from "../forms/FormPreviewFrame";
import { FormBuilder } from "../forms/FormBuilder";
import { StepEditor } from "./StepEditors";
import { AdsTab, FlowResultsTab, HistoryTab, PreviewTab, PublishTab, WhereShowsTab } from "./FlowTabs";

export const FLOW_AUTOSAVE_MS = 1200;
const LEGACY_TAB = Object.freeze({ build: "fields", design: "design", where: "where", publish: "publish", results: "results" });

/** The question sets and calendars a step can pick, from the shared Grading and Booking reads. */
function useChoices() {
  const [choices, setChoices] = useState({ questionSets: [], calendars: [] });
  useEffect(() => {
    let live = true;
    Promise.all([crm.fetchRubrics("hosts"), crm.fetchRubrics("creators"), getSchedulerProfiles()]).then(([hosts, creators, cals]) => {
      if (!live) return;
      const sets = [...(Array.isArray(hosts) ? hosts : []), ...(Array.isArray(creators) ? creators : [])]
        .filter((r) => r.rubric?.id && r.rubric?.live)
        .map((r) => ({ id: r.rubric.id, rubricId: r.rubric.id, version: r.rubric.live.version, name: r.label, cards: r.cards ?? 0 }));
      setChoices({ questionSets: sets, calendars: Array.isArray(cals) ? cals : [] });
    }).catch(() => { /* the pickers stay empty; the step editors say "Pick one" and the server still checks */ });
    return () => { live = false; };
  }, []);
  return choices;
}

function StepRail({ draft, selected, onSelect, onMove, onRemove, onAdd, canEdit, problemsByStep }) {
  const [menu, setMenu] = useState(null);
  const steps = draft.steps || [];
  return (
    <nav aria-label="Steps" data-step-rail="" className="grid min-w-0 content-start gap-2">
      <ol className="grid min-w-0 gap-2">
        {steps.map((s, i) => {
          const bad = problemsByStep[s.id]?.length > 0;
          return (
            <li key={s.id} className="grid min-w-0 gap-1">
              <div className={`flex min-w-0 items-center gap-1 overflow-hidden rounded-xl border-[1.5px] ${selected === s.id ? "border-[var(--a-text)] bg-[var(--a-soft)]" : "border-[var(--a-line)]"}`}>
                <button type="button" aria-current={selected === s.id ? "step" : undefined} data-rail-step={s.id} onClick={() => onSelect(s.id)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2 text-left">
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[var(--a-text)] text-[11px] font-bold text-[var(--a-panel)]">{i + 1}</span>
                  <span className="min-w-0"><span className="block truncate text-sm font-semibold text-[var(--color-text-primary)]">{stepLabel(s)}{bad && <span aria-label="Needs attention" className="ml-1.5 inline-block h-2 w-2 rounded-full bg-[var(--a-acc)]" />}</span>
                    <span className="block truncate text-xs text-[var(--a-text2)]">{s.type === "route" ? <span className="inline-flex items-center gap-1"><GitBranch aria-hidden="true" className="h-3 w-3" />{stepSummary(s)}</span> : stepSummary(s)}</span></span>
                </button>
                {selected === s.id && canEdit && (
                  <span className="flex shrink-0 pr-1">
                    <Button variant="ghost" size="sm" icon={ArrowUp} aria-label={`Move ${stepLabel(s)} up`} disabled={i === 0} onClick={() => onMove(s.id, -1)} />
                    <Button variant="ghost" size="sm" icon={ArrowDown} aria-label={`Move ${stepLabel(s)} down`} disabled={i === steps.length - 1} onClick={() => onMove(s.id, 1)} />
                    <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Remove ${stepLabel(s)}`} disabled={steps.length <= 1} onClick={() => onRemove(s.id)} />
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="relative">
        <Button variant="secondary" icon={Plus} disabled={!canEdit} aria-expanded={menu !== null} onClick={() => setMenu(menu === null ? "open" : null)}>Add a step</Button>
        {menu && (
          <div role="menu" data-add-step-menu="" className="absolute left-0 top-12 z-20 w-64 rounded-xl border border-[var(--a-line)] bg-[var(--a-panel)] p-1 shadow-[var(--shadow-lg)]">
            {STEP_TYPE_LIST.map((t) => (
              <button key={t} type="button" role="menuitem" onClick={() => { setMenu(null); onAdd(t); }} className="block min-h-11 w-full rounded-lg px-2.5 py-2 text-left text-sm hover:bg-[var(--a-soft)]">
                <span className="block font-medium text-[var(--color-text-primary)]">{STEP_TYPES[t].label}</span>
                <span className="block text-xs text-[var(--color-text-tertiary)]">{STEP_TYPES[t].hint}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </nav>
  );
}

function PhonePreview({ form, draft, step }) {
  const def = useMemo(() => previewDefFromFlow(draft, form.audience, form.name), [draft, form]);
  if (step?.type === "details") return <FormPreviewFrame form={{ id: form.id, key: form.key, name: form.name }} def={def} device="phone" />;
  return (
    <div data-phone-mock={step?.type || ""} className="mx-auto w-full max-w-[300px] rounded-[32px] border-[8px] border-[var(--a-ink)] bg-[var(--color-background-primary)] p-4" style={{ minHeight: 380 }}>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--a-text2)]">{stepLabel(step)}</p>
      {step?.type === "page" && (step.blocks || []).map((b, i) => (
        <p key={i} className={b.type === "heading" ? "mt-3 font-serif text-[22px] leading-tight" : b.type === "button" ? "mt-4 rounded-full bg-[var(--a-text)] px-4 py-2.5 text-center text-sm font-semibold text-[var(--a-panel)]" : "mt-2 text-sm text-[var(--a-text2)]"}>
          {b.type === "button" ? (b.label || "Button") : b.type === "list" ? (b.items || []).filter(Boolean).join(" · ") : b.type === "video" ? "Video" : b.text}
        </p>
      ))}
      {step?.type === "questions" && <p className="mt-3 text-sm text-[var(--a-text2)]">One question at a time. The score is never shown.</p>}
      {step?.type === "booking" && <p className="mt-3 text-sm text-[var(--a-text2)]">Pick a time on the shared calendar.</p>}
      {step?.type === "route" && <p className="mt-3 text-sm text-[var(--a-text2)]">The visitor never sees this step. It only decides where they go next.</p>}
      {step?.type === "handoff" && <p className="mt-3 text-sm text-[var(--a-text2)]">Opens Mingla with their details carried over.</p>}
    </div>
  );
}

export function FlowBuilder({ flowId, tab, onTab, onBack, initialStep = null }) {
  const { addToast } = useToast();
  const panels = useWorkspacePanels();
  // #4820: Calendars (booking settings) are owners and admins only.
  const { access } = useAuth();
  const canCalendars = canOpenCalendars(access);
  const choices = useChoices();
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState(null);
  const [meta, setMeta] = useState(null);
  const [s, setS] = useState({ draft: null, rev: 1, dirty: false, saving: false, conflict: false, saveError: null });
  const [problems, setProblems] = useState([]);
  const [selected, setSelected] = useState(initialStep);
  const [leaving, setLeaving] = useState(null);
  const timer = useRef(null);
  const stateRef = useRef(s);
  useEffect(() => { stateRef.current = s; }, [s]);
  const dispatch = useCallback((e) => setS((cur) => autosaveReducer(cur, e)), []);

  const load = useCallback(async () => {
    setStatus((cur) => (cur === "ready" ? "refreshing" : "loading"));
    setError(null);
    try {
      const f = await getFlow(flowId);
      setMeta({ form: f.form, live_version: f.live_version, versions: f.versions, own_page: f.own_page });
      dispatch({ type: "load", draft: f.draft, rev: f.draft_rev });
      setSelected((cur) => cur || f.draft?.steps?.[0]?.id || null);
      setStatus("ready");
    } catch (e) { setError(e); setStatus("error"); }
  }, [dispatch, flowId]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const canEdit = Boolean(meta?.form?.can_edit) && meta?.form?.status !== "archived";

  const save = useCallback(async () => {
    const cur = stateRef.current;
    if (!cur.dirty || cur.saving || cur.conflict) return;
    const sent = cur.draft;
    dispatch({ type: "saving" });
    try {
      const res = await saveFlowDraft(flowId, cur.rev, sent, AUTOSAVE_REASON);
      dispatch({ type: "saved", rev: res.draft_rev, sent });
      setProblems(Array.isArray(res.problems) ? res.problems : []);
    } catch (e) {
      if (e.code === "PT409") dispatch({ type: "conflict" });
      else if (e.code === "22023" && /flow_definition_invalid/.test(e.message)) { setProblems(problemsOf(e)); dispatch({ type: "error", message: "A step has a value the server cannot keep. See the marked step." }); }
      else dispatch({ type: "error", message: formsErrorWords(e) });
    }
  }, [dispatch, flowId]);

  const edit = useCallback((next) => {
    if (!canEdit) return;
    dispatch({ type: "edit", draft: typeof next === "function" ? next(stateRef.current.draft) : next });
  }, [canEdit, dispatch]);

  useEffect(() => {
    if (!s.dirty || s.conflict) return undefined;
    clearTimeout(timer.current);
    timer.current = setTimeout(save, FLOW_AUTOSAVE_MS);
    return () => clearTimeout(timer.current);
  }, [s.draft, s.dirty, s.conflict, save]);

  const unsaved = s.dirty || s.saving;
  useEffect(() => {
    const before = (e) => { if (unsaved) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [unsaved]);
  const guard = (fn) => () => (unsaved ? setLeaving(() => fn) : fn());

  const draft = s.draft;
  const described = useMemo(() => (draft ? describeProblems(problems, draft) : []), [problems, draft]);
  const problemsByStep = useMemo(() => described.reduce((acc, p) => { if (p.stepId) (acc[p.stepId] ||= []).push(p); return acc; }, {}), [described]);
  const step = draft?.steps?.find((x) => x.id === selected) || draft?.steps?.[0] || null;
  const openSide = (kind, id) => panels.open({ kind, id });

  if (status === "loading") return <div className="flex flex-col gap-6" data-builder-loading=""><PageHeader title="Flow" back={{ label: "Flows", onClick: onBack }} /><Skeleton height={44} /><Skeleton height={420} rounded="16px" /></div>;
  if (status === "error") return <div className="flex flex-col gap-6"><PageHeader title="Flow" back={{ label: "Flows", onClick: onBack }} /><LoadError message={formsErrorWords(error)} onRetry={load} /></div>;

  // A form that is not a flow yet (S6 turns each into one): its own builder, with the same address.
  if (draft?.schema !== "flow/1") {
    return <FormBuilder formId={flowId} tab={LEGACY_TAB[tab] || "fields"} onTab={(t) => onTab(Object.entries(LEGACY_TAB).find(([, v]) => v === t)?.[0] || "build")} onBack={onBack} />;
  }

  const form = meta.form;
  const pill = form.status === "live" ? ["live", `Live v${meta.live_version?.version}`] : form.status === "paused" ? ["draft", "Paused"] : form.status === "archived" ? ["stop", "Archived"] : ["draft", "Draft"];
  const canIssue = canEdit; // the server checks the CRM area again; the button states why when it refuses
  const common = { form, draft, edit, canEdit };

  return (
    <div className="flex min-w-0 flex-col gap-6" data-flow-builder={flowId}>
      <div className="flex flex-col gap-3">
        <PageHeader
          back={{ label: "Flows", onClick: guard(onBack) }}
          title={form.name}
          meta={<Badge variant={pill[0]}>{pill[1]}</Badge>}
          description="Build the steps, then publish. Every check comes from the server."
          actions={(
            <>
              <span className="text-xs text-[var(--color-text-tertiary)]" aria-live="polite" data-save-state="">{s.saving ? "Saving…" : s.conflict || s.saveError ? "Not saved" : s.dirty ? "Unsaved changes" : "Saved"}</span>
              <Button variant="secondary" onClick={() => openSide("flowauto", flowId)}>Automations</Button>
              <Button onClick={() => onTab("publish")} disabled={!canEdit}>Review and publish</Button>
            </>
          )}
          tabs={<Tabs tabs={FLOW_BUILDER_TABS.map((t) => ({ ...t, label: t.id === "publish" && described.length ? <span className="inline-flex items-center gap-1.5">Publish <span aria-label="Some checks fail" className="h-2 w-2 rounded-full bg-[var(--a-acc)]" /></span> : t.label }))} activeTab={tab} onChange={onTab} />}
        />
        {!form.can_edit && <ReadOnlyHint />}
        {s.conflict && (
          <div role="alert" data-builder-conflict="" className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--a-line)] bg-[var(--a-stop-bg)] px-3 py-2 text-sm text-[var(--a-stop-ink)]">
            <span>{CONFLICT_COPY} Your edit is kept here until you choose.</span>
            <Button size="sm" variant="secondary" onClick={load}>Load their version</Button>
          </div>
        )}
        {s.saveError && !s.conflict && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-[var(--color-error-100)] px-3 py-2 text-sm text-[var(--color-brand-800)]">
            <span>{s.saveError}</span><Button size="sm" variant="secondary" onClick={save}>Try again</Button>
          </div>
        )}
      </div>

      <div role="tabpanel" id={`tabpanel-${tab}`} aria-labelledby={`tab-${tab}`} className="min-w-0">
        {tab === "build" && (
          <div className="grid min-w-0 gap-4 min-[900px]:grid-cols-[minmax(220px,280px)_minmax(0,1fr)] min-[1500px]:grid-cols-[280px_minmax(0,1fr)_320px]" data-flow-build="">
            <div className="grid min-w-0 content-start gap-3">
              <StepRail draft={draft} selected={step?.id} onSelect={setSelected} canEdit={canEdit} problemsByStep={problemsByStep}
                onMove={(id, by) => edit(moveStep(draft, id, by))}
                onRemove={(id) => { edit(removeStep(draft, id)); setSelected(null); }}
                onAdd={(type) => { const r = addStep(draft, type, step?.id); if (r.id) { edit(r.draft); setSelected(r.id); } else addToast({ variant: "warning", title: "A flow can have up to 40 steps." }); }} />
              <div className="grid gap-2" data-panel-buttons="">
                <Button variant="secondary" onClick={() => openSide("flowpanel", "host-types")}>Host types</Button>
                {canCalendars && <Button variant="secondary" onClick={() => openSide("flowpanel", "calendars")}>Calendars</Button>}
                <Button variant="secondary" onClick={() => openSide("flowpanel", "new-host-type")}>New host type</Button>
              </div>
            </div>
            <div className="min-w-0">
              <StepEditor step={step} draft={draft} audience={form.audience} canEdit={canEdit} choices={choices} openSide={openSide} canCalendars={canCalendars} problems={problemsByStep[step?.id]}
                onPatch={(patch) => edit(updateStep(draft, step.id, patch))}
                onStep={(next) => edit({ ...draft, steps: draft.steps.map((x) => (x.id === step.id ? next : x)) })} />
            </div>
            <div className="min-w-0 min-[900px]:col-span-2 min-[1500px]:col-span-1" data-live-preview=""><PhonePreview form={form} draft={draft} step={step} /></div>
          </div>
        )}
        {tab === "design" && <DesignTab def={draft} edit={edit} canEdit={canEdit} form={form} />}
        {tab === "where" && <WhereShowsTab {...common} canIssue={canIssue} />}
        {tab === "ads" && <AdsTab draft={draft} />}
        {tab === "preview" && <PreviewTab form={form} draft={draft} />}
        {tab === "publish" && <PublishTab form={form} draft={draft} rev={s.rev} dirty={s.dirty || s.saving} flush={save} canEdit={canEdit} reload={load} onGoToStep={(id) => { setSelected(id); onTab("build"); }} />}
        {tab === "results" && <FlowResultsTab form={form} />}
        {tab === "history" && <HistoryTab form={form} draft={draft} rev={s.rev} canEdit={canEdit} reload={load} />}
      </div>

      {leaving && (
        <div role="alertdialog" aria-label="Unsaved changes" data-leave-prompt="" className="fixed inset-x-0 bottom-4 z-50 mx-auto flex w-[min(560px,calc(100vw-32px))] flex-wrap items-center gap-3 rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)] p-3 shadow-[var(--shadow-lg)]">
          <span className="flex-1 text-sm text-[var(--color-text-primary)]">You have changes that are not saved yet.</span>
          <Button size="sm" variant="secondary" onClick={() => setLeaving(null)}>Keep editing</Button>
          <Button size="sm" variant="danger" onClick={() => { const go = leaving; setLeaving(null); dispatch({ type: "load", draft: s.draft, rev: s.rev }); go(); }}>Discard</Button>
        </div>
      )}
    </div>
  );
}
