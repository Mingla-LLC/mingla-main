// Issue #4847 U6 (S8, S19.13, S26, S27, S31.1 to S31.4, S37) — Outreach › Grading.
//
// One rubric per ICP, edited here without code. Tabs: ICPs · Rubrics · Question
// bank · Not graded yet · Every door · Unfinished forms · How grades did.
//
// Rubrics: pick a rubric on the left; edit its questions (points per answer,
// order, remove, add from the bank, + New question), its cut-offs, its rules
// (rules beat points) and what each grade does (S37: where they are sent, the
// automation it starts, who is told, park); "Try a lead" scores answers in the
// browser exactly as the server does (lib/gradingModel scoreDraft), and saves
// nothing. Save asks a reason and makes version n+1: cards graded earlier keep
// the version they were graded on (SC-23). Anyone with the Hosts and creators
// area edits, with a reason, logged (Seth's answer 2, replacing S8.9).
//
// The address keeps the tab and the rubric (#/grading?tab=rubrics&rubric=
// hosts:restaurant_bar), which is how a form's qualifier block opens "Edit in
// Grading" (S20.3).
import { listNav, openListRow } from "../lib/listNav";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader";
import { useHashQuery } from "../hooks/useHashQuery";
import { useOpsPoll } from "../hooks/useOpsWork";
import { useCrmConfig } from "../hooks/useCrmConfig";
import { useServerRead } from "../hooks/useServerRead";
import { useWorkspacePanels } from "../hooks/useWorkspacePanels";
import { useToast } from "../context/ToastContext";
import * as crm from "../services/crmService";
import { getSchedulerProfiles, listFormSessions } from "../services/formsService";
import { copyQuestionSet, hostTypesBooksAs, questionSetReach, setBooksAs } from "../services/flowsService";
import { BOOKING_ICPS, cardsWord } from "../lib/flowsModel";
import { errorWords } from "../lib/crmModel";
import { GRADES, draftChanged, draftFromVersion, draftProblems, gradeSentence, maxScore, moveItem, savePayload, scoreDraft } from "../lib/gradingModel";
import { Box, Chip, FOCUS, GradeDisc, LateSkeleton, ReasonSheet, ScreenError, SOURCE_WORDS } from "../components/work/WorkKit";
import { UnfinishedTab } from "../components/forms/UnfinishedTab";

const TABS = [["icps", "ICPs"], ["rubrics", "Rubrics"], ["bank", "Question bank"], ["ungraded", "Not graded yet"], ["doors", "Every door"], ["unfinished", "Unfinished forms"], ["outcomes", "How grades did"]];
const PIPES = [["hosts", "Hosts"], ["creators", "Creators"]];
const BTN = `inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold disabled:opacity-50 ${FOCUS}`;
const INK_BTN = `${BTN} bg-[var(--a-ink)] text-[var(--a-panel)]`;
const LINE_BTN = `${BTN} border-[1.5px] border-[var(--a-rule)] text-[var(--a-ink)] hover:bg-[var(--a-well)]`;
const PILL = (on) => `inline-flex min-h-9 items-center whitespace-nowrap rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${on ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-rule)] text-[var(--a-ink)] hover:bg-[var(--a-well)]"} ${FOCUS}`;
const INPUT = "min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] text-[var(--a-ink)]";

function useRubrics() {
  const hosts = useOpsPoll(() => crm.fetchRubrics("hosts"), { key: "grading|hosts", intervalMs: 120_000 });
  const creators = useOpsPoll(() => crm.fetchRubrics("creators"), { key: "grading|creators", intervalMs: 120_000 });
  const rows = useMemo(() => [
    ...(Array.isArray(hosts.data) ? hosts.data : []).map((r) => ({ ...r, pipeline: "hosts" })),
    ...(Array.isArray(creators.data) ? creators.data : []).map((r) => ({ ...r, pipeline: "creators" })),
  ], [hosts.data, creators.data]);
  return {
    rows,
    loading: hosts.loading || creators.loading,
    error: hosts.error || creators.error,
    refetch: () => { hosts.refetch({ quiet: true }); creators.refetch({ quiet: true }); },
  };
}

export function GradingPage() {
  const [search, setSearch] = useHashQuery("grading");
  const params = useMemo(() => new URLSearchParams(search || ""), [search]);
  const tab = TABS.some(([id]) => id === params.get("tab")) ? params.get("tab") : "rubrics";
  const set = (patch) => {
    const q = new URLSearchParams(search || "");
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === "") q.delete(k); else q.set(k, v); }
    setSearch(q.toString(), { replace: true });
  };
  return (
    <div className="flex min-w-0 flex-col gap-4" data-grading-page="">
      <PageHeader title="Grading" description="One rubric per ICP. A lead graded on a form, on the scheduler, on a call or by the connector means the same thing." />
      <div role="tablist" aria-label="Grading" className="flex min-w-0 gap-1 overflow-x-auto border-b-[1.5px] border-[var(--a-rule)]">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => set({ tab: id })}
            className={`min-h-11 shrink-0 whitespace-nowrap px-3 text-[14px] font-semibold ${tab === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{label}</button>
        ))}
      </div>
      <GradingSection tab={tab} params={params} set={set} />
    </div>
  );
}


/**
 * #4847 S4: the body of one Grading tab, so Flows can show the same screens
 * (Host types = icps, Question sets = rubrics + bank, Results = doors and
 * outcomes) and a side panel can show one question set (`rubricId`).
 */
export function GradingSection({ tab, params, set, rubricId = "" }) {
  const rubrics = useRubrics();
  const questions = useOpsPoll(() => crm.fetchQuestions(), { key: "grading|bank", intervalMs: 300_000 });
  const cfg = useCrmConfig();
  const failures = useFailures(rubrics.error);
  const byId = rubricId ? rubrics.rows.find((r) => r.rubric?.id === rubricId || r.rubric?.live?.rubric_id === rubricId) : null;
  return (
    <>
      {rubrics.loading ? <LateSkeleton rows={5} label="Loading the rubrics" /> : rubrics.error ? (
        <ScreenError title="Grading didn’t load. Nothing saved is lost." error={rubrics.error} onRetry={() => { failures.bump(); rubrics.refetch(); }} />
      ) : tab === "rubrics" ? (
        <RubricsTab rows={rubrics.rows} bank={Array.isArray(questions.data) ? questions.data : []} picked={byId ? keyOf(byId) : (params.get("rubric") || "")}
          onPick={(key) => set({ rubric: key })} onSaved={() => { rubrics.refetch(); questions.refetch({ quiet: true }); }} team={cfg.config?.team || []} />
      ) : tab === "bank" ? (
        <BankTab bank={Array.isArray(questions.data) ? questions.data : []} loading={questions.loading} error={questions.error} onChanged={() => { questions.refetch({ quiet: true }); rubrics.refetch(); }} />
      ) : tab === "icps" ? (
        <IcpsTab rows={rubrics.rows} onChanged={() => { rubrics.refetch(); cfg.retry(); }} onOpenRubric={(key) => set({ tab: "rubrics", rubric: key })} />
      ) : tab === "ungraded" ? (
        <UngradedTab config={cfg.config} />
      ) : tab === "doors" ? (
        <DoorsTab mode="doors" />
      ) : tab === "outcomes" ? (
        <DoorsTab mode="outcomes" />
      ) : (
        <UnfinishedFormsTab />
      )}
      {failures.count >= 3 && <p role="status" className="text-[13px] text-[var(--a-text2)]">Engineering has been told.</p>}
    </>
  );
}

/** S31.4: after three failures in a row, say that engineering has been told. */
function useFailures(error) {
  const [count, setCount] = useState(0);
  useEffect(() => { if (!error) setCount(0); }, [error]);
  return { count, bump: () => setCount((n) => n + 1) };
}

const keyOf = (r) => `${r.pipeline}:${r.icp}`;

function RubricsTab({ rows, bank, picked, onPick, onSaved, team }) {
  const current = rows.find((r) => keyOf(r) === picked) || rows.find((r) => r.rubric) || rows[0] || null;
  const schedulers = useServerRead(getSchedulerProfiles);
  const autos = useOpsPoll(() => crm.fetchAutomations(), { key: "automations", intervalMs: 300_000 });
  const lists = {
    schedulers: Array.isArray(schedulers.data) ? schedulers.data : Array.isArray(schedulers.data?.profiles) ? schedulers.data.profiles : [],
    automations: (autos.data?.automations || []).filter((a) => !a.system),
    team,
  };
  return (
    <div className="grid min-w-0 gap-4 min-[1100px]:grid-cols-[280px_minmax(0,1fr)]">
      {/* Seth 13 Dec: the ICP list stays put and fits the screen; only the rubric scrolls. */}
      <div data-sticky-list="" className="min-w-0 min-[1100px]:sticky min-[1100px]:top-3 min-[1100px]:max-h-[calc(100dvh-7rem)] min-[1100px]:self-start min-[1100px]:overflow-y-auto">
      <Box title="Rubrics, one per ICP" count={rows.length}>
        {rows.map((r) => (
          <button key={keyOf(r)} type="button" data-rubric-pick={keyOf(r)} aria-current={current && keyOf(r) === keyOf(current) ? "true" : undefined} onClick={() => onPick(keyOf(r))}
            className={`flex min-h-11 w-full min-w-0 flex-col items-start justify-center px-3 py-1.5 text-left ${current && keyOf(r) === keyOf(current) ? "bg-[var(--a-well)]" : "hover:bg-[var(--a-well)]"} ${FOCUS}`}>
            <span className="break-words text-[13.5px] font-semibold leading-5 text-[var(--a-ink)]">{r.pipeline === "creators" ? `Creators: ${r.label}` : r.label}</span>
            <span className="text-[12px] leading-4 text-[var(--a-text2)]">{cardsWord(r.cards)} · {r.pipeline} · {r.rubric?.live ? `v${r.rubric.live.version}` : "no rubric yet"}</span>
          </button>
        ))}
      </Box>
      </div>
      {current ? <RubricEditor key={`${keyOf(current)}|${current.rubric?.live?.id || "none"}`} row={current} rows={rows} bank={bank} lists={lists} onSaved={onSaved} /> : (
        <p className="text-[14px] text-[var(--a-text2)]">No ICPs yet. Add one in the ICPs tab.</p>
      )}
    </div>
  );
}

function RubricEditor({ row, rows, bank, lists, onSaved }) {
  const { addToast } = useToast();
  const live = row.rubric?.live || null;
  const original = useMemo(() => draftFromVersion(live), [live]);
  const [draft, setDraft] = useState(original);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copyName, setCopyName] = useState("");
  const [reach, setReach] = useState(null);
  const [adding, setAdding] = useState(false);
  const [trial, setTrial] = useState({});
  // #4847 S4b: Save for all says who it reaches (cards graded by this set, flows that ask it).
  useEffect(() => {
    if (!saving) return undefined;
    let gone = false;
    questionSetReach(row.pipeline, row.icp).then((r) => { if (!gone) setReach(r); }).catch(() => { if (!gone) setReach({ failed: true }); });
    return () => { gone = true; };
  }, [saving, row.pipeline, row.icp]);
  const changed = draftChanged(draft, original) || (!live && draft.questions.length > 0);
  const problems = draftProblems(draft);
  const result = scoreDraft(draft, trial);
  const nextVersion = (live?.version || 0) + 1;
  const name = row.pipeline === "creators" ? `Creators: ${row.label}` : row.label;
  const setQ = (i, q) => setDraft((d) => ({ ...d, questions: d.questions.map((x, j) => (j === i ? q : x)) }));

  if (!live && draft.questions.length === 0) {
    // S31.2: no rubric yet for this ICP.
    const copyable = rows.filter((r) => r.pipeline === row.pipeline && r.rubric?.live && keyOf(r) !== keyOf(row));
    return (
      <section data-rubric-empty="" className="flex min-w-0 flex-col items-start gap-3 rounded-[10px] border-[1.5px] border-[var(--a-rule)] p-5">
        <h2 className="font-serif text-[26px] leading-tight text-[var(--a-ink)]">{name} has no rubric yet</h2>
        <p className="max-w-[60ch] text-[14px] text-[var(--a-text2)]">Its cards show Pick an ICP or Not graded yet, and cannot be routed by grade until it has one.</p>
        <span className="flex flex-wrap gap-2">
          <button type="button" className={INK_BTN} onClick={() => setAdding(true)}>Start from the question bank</button>
          {copyable.length > 0 && (
            <label className="flex items-center gap-2 text-[13px] font-semibold">Copy a rubric
              <select className={INPUT} defaultValue="" onChange={(e) => { const src = copyable.find((r) => keyOf(r) === e.target.value); if (src) setDraft(draftFromVersion(src.rubric.live)); }}>
                <option value="">Pick one…</option>
                {copyable.map((r) => <option key={keyOf(r)} value={keyOf(r)}>{r.label}</option>)}
              </select>
            </label>
          )}
        </span>
        <BankPicker open={adding} bank={bank} taken={[]} onClose={() => setAdding(false)}
          onPick={(q) => { setDraft((d) => ({ ...d, questions: [...d.questions, fromBank(q)] })); setAdding(false); }} />
      </section>
    );
  }

  return (
    <section data-rubric-editor={keyOf(row)} className="flex min-w-0 flex-col gap-4">
      <div data-version-banner="" className="flex min-w-0 flex-wrap items-center gap-2 rounded-[10px] border-[1.5px] border-[var(--a-rule)] border-l-[4px] border-l-[var(--a-acc)] px-3 py-2.5 text-[13.5px]">
        <b className="text-[var(--a-ink)]">{name} · {live ? `version ${live.version} live` : "not saved yet"}</b>
        <span className="text-[var(--a-text2)]">Used on forms, the scheduler, calls and the connector. Saving makes version {nextVersion}; cards graded before keep theirs.</span>
        <span className="ml-auto flex shrink-0 gap-2">
          {changed && <button type="button" className={LINE_BTN} onClick={() => setDraft(original)}>Undo changes</button>}
          {live && <button type="button" data-save-copy="" className={LINE_BTN} disabled={problems.length > 0} onClick={() => { setCopyName(`${row.label} (copy)`.slice(0, 60)); setCopying(true); }}>Save as a copy…</button>}
          <button type="button" data-save-rubric="" className={`${BTN} bg-[var(--a-acc)] text-[var(--a-ink)]`} disabled={!changed || problems.length > 0} onClick={() => { setReach(null); setSaving(true); }}>Save as v{nextVersion}…</button>
        </span>
      </div>
      {changed && problems.length > 0 && <ul role="alert" className="list-disc pl-5 text-[13px] text-[var(--a-due)]">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}

      <Box title="Questions, answers and points" count={draft.questions.length}>
        {draft.questions.map((q, i) => (
          <div key={q.key} data-rubric-question={q.key} className="flex min-w-0 flex-col gap-2 p-3">
            <div className="flex min-w-0 items-start gap-2">
              <span className="w-6 shrink-0 pt-0.5 text-[13px] tabular-nums text-[var(--a-text2)]">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-[14px] font-semibold text-[var(--a-ink)]">{q.form_wording}</span>
                <span className="block break-words text-[12.5px] text-[var(--a-text2)]">On calls: {q.call_wording}</span>
              </span>
              <span className="flex shrink-0 gap-1">
                <button type="button" aria-label={`Move ${q.form_wording} up`} disabled={i === 0} onClick={() => setDraft((d) => ({ ...d, questions: moveItem(d.questions, i, -1) }))} className={`grid h-11 w-11 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
                <button type="button" aria-label={`Move ${q.form_wording} down`} disabled={i === draft.questions.length - 1} onClick={() => setDraft((d) => ({ ...d, questions: moveItem(d.questions, i, 1) }))} className={`grid h-11 w-11 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
                <button type="button" aria-label={`Remove ${q.form_wording}`} onClick={() => setDraft((d) => ({ ...d, questions: d.questions.filter((_, j) => j !== i), rules: d.rules.filter((r) => r.if?.question !== q.key) }))} className={`grid h-11 w-11 place-items-center rounded-lg border border-[var(--a-line)] ${FOCUS}`}><X aria-hidden="true" className="h-4 w-4" /></button>
              </span>
            </div>
            <div className="ml-8 grid min-w-0 gap-1.5 sm:grid-cols-3">
              {q.answers.map((a, k) => (
                <label key={a.key} className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--a-line)] px-2 py-1.5 text-[13px]">
                  <span className="min-w-0 flex-1 break-words">{a.label}{a.ng_band ? <span className="block text-[11.5px] text-[var(--a-text2)]">{a.ng_band} · {a.us_band}</span> : null}</span>
                  <input type="number" min={0} max={100} step={1} aria-label={`Points for ${a.label}`} data-points={`${q.key}:${a.key}`} value={a.points}
                    onChange={(e) => setQ(i, { ...q, answers: q.answers.map((x, m) => (m === k ? { ...x, points: e.target.value === "" ? "" : Number(e.target.value) } : x)) })}
                    className={`${INPUT} w-16 text-right tabular-nums`} />
                </label>
              ))}
            </div>
          </div>
        ))}
        <div className="flex flex-wrap gap-2 p-3">
          <button type="button" className={INK_BTN} onClick={() => setAdding(true)}>+ Add from the bank</button>
          <a href="#/grading?tab=bank&new=1" className={LINE_BTN}>+ New question</a>
        </div>
      </Box>
      <BankPicker open={adding} bank={bank} taken={draft.questions.map((q) => q.key)} onClose={() => setAdding(false)}
        onPick={(q) => { setDraft((d) => ({ ...d, questions: [...d.questions, fromBank(q)] })); setAdding(false); }} />

      <div className="grid min-w-0 gap-4 min-[900px]:grid-cols-2">
        <Box title="Cut-offs">
          <div className="flex flex-col gap-2 p-3 text-[14px]">
            {["A", "B"].map((g) => (
              <label key={g} className="flex items-center gap-3"><span className="w-6 font-semibold">{g}</span>from
                <input type="number" min={0} step={1} data-cutoff={g} value={draft.cutoffs[g]} onChange={(e) => setDraft((d) => ({ ...d, cutoffs: { ...d.cutoffs, [g]: e.target.value === "" ? "" : Number(e.target.value) } }))} className={`${INPUT} w-24 tabular-nums`} />
              </label>
            ))}
            <p className="flex items-center gap-3"><span className="w-6 font-semibold">C</span>below B</p>
            <p className="text-[12.5px] text-[var(--a-text2)]">The most a lead can score here is {maxScore(draft)}.</p>
          </div>
        </Box>
        <RulesBox draft={draft} setDraft={setDraft} />
      </div>

      <GradeActions draft={draft} setDraft={setDraft} lists={lists} name={name} />

      <Box title="Try a lead">
        <div className="flex flex-col gap-3 p-3" data-try-lead="">
          <p className="text-[13px] text-[var(--a-text2)]">Tap answers to see the score and grade before saving. Nothing is saved.</p>
          {draft.questions.map((q) => (
            <div key={q.key} className="flex min-w-0 flex-col gap-1.5">
              <span className="break-words text-[13.5px] font-semibold text-[var(--a-ink)]">{q.form_wording}</span>
              <span className="flex flex-wrap gap-1.5">
                {q.answers.map((a) => (
                  <button key={a.key} type="button" data-try={`${q.key}:${a.key}`} aria-pressed={trial[q.key] === a.key} onClick={() => setTrial((t) => ({ ...t, [q.key]: t[q.key] === a.key ? undefined : a.key }))} className={PILL(trial[q.key] === a.key)}>{a.label} · {a.points}</button>
                ))}
              </span>
            </div>
          ))}
          <p data-try-result="" className="flex flex-wrap items-center gap-2 text-[14px]">
            Score <b className="tabular-nums">{result.score}</b> · {result.answered} of {draft.questions.length} answered ·
            {result.grade ? <GradeDisc grade={result.grade} /> : <span className="text-[var(--a-text2)]">no grade yet</span>}
            {result.rule && <Chip tone="due">{result.rule}</Chip>}
          </p>
          <button type="button" className={`${LINE_BTN} self-start`} onClick={() => setTrial({})}>Clear the answers</button>
        </div>
      </Box>

      {row.rubric?.versions?.length > 0 && (
        <Box title="Versions" count={row.rubric.versions.length}>
          {row.rubric.versions.map((v) => (
            <p key={v.id} data-version-row={v.version} className="flex flex-wrap items-baseline gap-2 px-3 py-2 text-[13px]">
              <b className="text-[var(--a-ink)]">v{v.version}</b>{v.version === live?.version && <Chip tone="ink">live</Chip>}
              <span className="text-[var(--a-text2)]">{v.created_by} · {new Date(v.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
              <span className="min-w-0 break-words">“{v.reason}”</span>
            </p>
          ))}
        </Box>
      )}

      <ReasonSheet open={copying} title={`Save ${name} as a copy`} saveLabel="Save the copy" extraValid={copyName.trim().length > 0}
        intro="The copy is a new host type with these questions. This set and the cards and flows that use it do not change."
        onCancel={() => setCopying(false)}
        onSave={async (reason) => {
          try {
            const res = await copyQuestionSet(row.pipeline, row.icp, copyName.trim(), reason, changed ? savePayload(draft) : null);
            setCopying(false);
            addToast({ variant: "success", title: `Saved as ${res?.label || copyName.trim()}`, description: changed ? "Your changes went to the copy. This set is unchanged." : "Open it from Host types." });
            onSaved();
            return "";
          } catch (e) { return errorWords(e); }
        }}>
        <label className="flex flex-col gap-1 text-[13px] font-semibold">Name of the copy
          <input data-copy-name="" value={copyName} maxLength={60} onChange={(e) => setCopyName(e.target.value)} className={INPUT} />
        </label>
      </ReasonSheet>

      <ReasonSheet open={saving} title={`Save ${name} for all as version ${nextVersion}`} saveLabel="Save for all"
        intro="New grades use it. Cards graded before keep the version they were graded on."
        onCancel={() => setSaving(false)}
        onSave={async (reason) => {
          try {
            const res = await crm.saveRubric(row.pipeline, row.icp, savePayload(draft), reason);
            setSaving(false);
            addToast({ variant: "success", title: `${name} is on version ${res?.version ?? nextVersion}`, description: "Cards graded before keep their version and grade." });
            onSaved();
            return "";
          } catch (e) { return errorWords(e); }
        }}>
        <p role="status" data-save-reach="" className="text-[13px] text-[var(--a-text2)]">
          {reach === null ? "Counting who this reaches…" : reach.failed ? "Couldn't count who this reaches. It still saves for every card and flow that uses it."
            : `This changes it for ${reach.cards} ${reach.cards === 1 ? "card" : "cards"} and ${reach.flows} ${reach.flows === 1 ? "flow" : "flows"} that use it.`}
        </p>
      </ReasonSheet>
    </section>
  );
}

function fromBank(q) {
  return {
    key: q.key, form_wording: q.form_wording, call_wording: q.call_wording,
    answers: (q.answers || []).map((a) => ({ key: a.key, label: a.label, points: Number(a.points) || 0, ng_band: a.ng_band || "", us_band: a.us_band || "" })),
  };
}

function BankPicker({ open, bank, taken, onPick, onClose }) {
  if (!open) return null;
  const free = bank.filter((q) => !q.retired && !taken.includes(q.key));
  return (
    <ReasonSheet open needReason={false} title="Add a question from the bank" saveLabel="Done" onCancel={onClose} onSave={async () => { onClose(); return ""; }}>
      <div className="flex max-h-[50vh] flex-col gap-1.5 overflow-y-auto">
        {free.length === 0 ? <p className="text-[14px] text-[var(--a-text2)]">Every question in the bank is already in this rubric.</p> : free.map((q) => (
          <button key={q.key} type="button" data-bank-pick={q.key} onClick={() => onPick(q)} className={`flex min-h-11 flex-col items-start rounded-lg border border-[var(--a-line)] px-3 py-2 text-left hover:bg-[var(--a-well)] ${FOCUS}`}>
            <span className="break-words text-[14px] font-semibold">{q.form_wording}</span>
            <span className="text-[12px] text-[var(--a-text2)]">{(q.answers || []).map((a) => a.label).join(" · ")}</span>
          </button>
        ))}
      </div>
    </ReasonSheet>
  );
}

function RulesBox({ draft, setDraft }) {
  const [q, setQ] = useState("");
  const [a, setA] = useState("");
  const [kind, setKind] = useState("max");
  const [g, setG] = useState("C");
  const [label, setLabel] = useState("");
  const question = draft.questions.find((x) => x.key === q);
  const add = () => {
    if (!question || !a || !label.trim()) return;
    setDraft((d) => ({ ...d, rules: [...d.rules, { if: { question: q, answer: a }, [kind]: g, label: label.trim().slice(0, 80) }] }));
    setQ(""); setA(""); setLabel("");
  };
  return (
    <Box title="Rules (they beat points)" count={draft.rules.length}>
      {draft.rules.map((r, i) => {
        const qq = draft.questions.find((x) => x.key === r.if?.question);
        const aa = qq?.answers.find((x) => x.key === r.if?.answer);
        return (
          <div key={i} data-rule={i} className="flex min-w-0 items-start gap-2 px-3 py-2 text-[13px]">
            <span className="min-w-0 flex-1 break-words"><b>{r.label}</b>: {qq ? `“${aa?.label || r.if?.answer}”` : r.if?.answer} → {r.max ? `never above ${r.max}` : `never below ${r.min}`}</span>
            <button type="button" aria-label={`Remove the rule ${r.label}`} onClick={() => setDraft((d) => ({ ...d, rules: d.rules.filter((_, j) => j !== i) }))} className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-[var(--a-line)] ${FOCUS}`}><X aria-hidden="true" className="h-4 w-4" /></button>
          </div>
        );
      })}
      <div className="flex min-w-0 flex-wrap items-end gap-2 p-3 text-[13px]">
        <label className="flex min-w-0 flex-col gap-1">When the answer to
          <select value={q} onChange={(e) => { setQ(e.target.value); setA(""); }} className={`${INPUT} max-w-[16rem]`}><option value="">a question…</option>{draft.questions.map((x) => <option key={x.key} value={x.key}>{x.form_wording}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1">is
          <select value={a} disabled={!question} onChange={(e) => setA(e.target.value)} className={INPUT}><option value="">an answer…</option>{(question?.answers || []).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1">the grade is
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={INPUT}><option value="max">never above</option><option value="min">never below</option></select>
        </label>
        <select aria-label="Grade" value={g} onChange={(e) => setG(e.target.value)} className={INPUT}>{GRADES.map((x) => <option key={x} value={x}>{x}</option>)}</select>
        <label className="flex flex-col gap-1">Label
          <input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="No paid sales" className={INPUT} />
        </label>
        <button type="button" className={LINE_BTN} disabled={!question || !a || !label.trim()} onClick={add}>Add rule</button>
      </div>
    </Box>
  );
}

const DEST = [["scheduler", "A scheduler"], ["page", "A page"], ["message", "A message"]];

/** S37: what each grade does, one column per grade, saved with the rubric's version. */
function GradeActions({ draft, setDraft, lists, name }) {
  const setG = (g, next) => setDraft((d) => ({ ...d, grade_actions: { ...d.grade_actions, [g]: next } }));
  const bands = { A: `${draft.cutoffs.A}+ points`, B: `${draft.cutoffs.B} to ${Number(draft.cutoffs.A) - 1}`, C: `under ${draft.cutoffs.B}, or a rule` };
  return (
    <Box title={`What each grade does · ${name}`} action={<span className="hidden text-[12.5px] font-semibold sm:inline">shown after the form or the scheduler questions</span>}>
      <div className="grid min-w-0 gap-3 p-3 min-[1000px]:grid-cols-3">
        {GRADES.map((g) => {
          const a = draft.grade_actions[g] || { notify: { to: "none" } };
          const kind = a.dest?.kind || "";
          return (
            <section key={g} data-grade-action={g} className="flex min-w-0 flex-col overflow-hidden rounded-[10px] border-[1.5px] border-[var(--a-rule)]">
              <header className="flex min-h-10 items-center justify-between gap-2 bg-[var(--a-head)] px-3 text-[13.5px] font-semibold text-[var(--a-head-ink)]"><span>Grade {g}</span><span>{bands[g]}</span></header>
              <div className="flex flex-col gap-2 border-b border-[var(--a-line)] p-3">
                <span className="text-[13px] font-semibold">Send them to</span>
                <span className="flex flex-wrap gap-1.5">
                  {DEST.map(([id, label]) => <button key={id} type="button" data-dest={`${g}:${id}`} aria-pressed={kind === id} onClick={() => setG(g, { ...a, dest: kind === id ? null : { kind: id } })} className={PILL(kind === id)}>{label}</button>)}
                </span>
                {kind === "scheduler" && (
                  <select aria-label={`Scheduler for grade ${g}`} value={a.dest.scheduler_key || ""} onChange={(e) => setG(g, { ...a, dest: { kind, scheduler_key: e.target.value } })} className={INPUT}>
                    <option value="">Pick a scheduler…</option>
                    {lists.schedulers.map((s) => <option key={s.key} value={s.key} title={(s.teammates || []).map((t) => t.teammate_email || t.email).join(", ")}>{s.name}{s.duration_minutes ? ` · ${s.duration_minutes}-minute` : ""}</option>)}
                  </select>
                )}
                {kind === "page" && (
                  <span className="flex gap-1.5">
                    <input aria-label={`Page for grade ${g}`} value={a.dest.url || ""} placeholder="https://usemingla.com/host/get" onChange={(e) => setG(g, { ...a, dest: { kind, url: e.target.value.trim() } })} className={`${INPUT} min-w-0 flex-1`} />
                    {/^https:\/\//.test(a.dest.url || "") && <a href={a.dest.url} target="_blank" rel="noreferrer" className={LINE_BTN}>Check link</a>}
                  </span>
                )}
                {kind === "message" && (
                  <select aria-label={`Message for grade ${g}`} value={a.dest.template || ""} onChange={(e) => setG(g, { ...a, dest: { kind, template: e.target.value } })} className={INPUT}>
                    <option value="">Pick a message…</option>
                    {lists.automations.map((x) => <option key={x.id} value={`automation:${x.id}`}>{x.name}</option>)}
                  </select>
                )}
              </div>
              <div className="flex flex-col gap-2 border-b border-[var(--a-line)] p-3">
                <span className="text-[13px] font-semibold">Starts</span>
                <select aria-label={`Automation for grade ${g}`} value={a.automation_id || ""} onChange={(e) => setG(g, { ...a, automation_id: e.target.value || null })} className={INPUT}>
                  <option value="">None</option>
                  {lists.automations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </div>
              <div className="flex flex-col gap-2 border-b border-[var(--a-line)] p-3">
                <span className="text-[13px] font-semibold">Who is told</span>
                <span className="flex flex-wrap gap-1.5">
                  {[["owner", "Card owner"], ["rotation", "Lead rotation"], ["none", "Nobody"]].map(([to, label]) => (
                    <button key={to} type="button" data-notify={`${g}:${to}`} aria-pressed={a.notify?.to === to} onClick={() => setG(g, { ...a, notify: { to } })} className={PILL(a.notify?.to === to)}>{label}</button>
                  ))}
                  {lists.team.map((t) => (
                    <button key={t.email} type="button" aria-pressed={a.notify?.to === "person" && a.notify.email === t.email} onClick={() => setG(g, { ...a, notify: { to: "person", email: t.email } })} className={PILL(a.notify?.to === "person" && a.notify.email === t.email)}>{(t.display_name || t.email).split(" ")[0]}</button>
                  ))}
                </span>
              </div>
              <div className="flex flex-col gap-2 p-3">
                <label className="flex min-h-11 items-center gap-2 text-[13px] font-semibold">
                  <input type="checkbox" data-park={g} checked={!!a.park} onChange={(e) => setG(g, { ...a, park: e.target.checked ? { days: 90, until_next_paid: true } : null })} className="h-4 w-4 accent-[var(--a-ink)]" />Park the card
                </label>
                {a.park && (
                  <label className="flex items-center gap-2 text-[13px]">for
                    <input type="number" min={1} max={366} value={a.park.days} onChange={(e) => setG(g, { ...a, park: { ...a.park, days: Number(e.target.value) || 90 } })} className={`${INPUT} w-20 tabular-nums`} />days, or their next paid date if sooner
                  </label>
                )}
                {g === "A" && (
                  <label className="flex items-center gap-2 text-[13px]">Call within
                    <input type="number" min={1} max={1440} value={a.call_by_minutes || ""} onChange={(e) => setG(g, { ...a, call_by_minutes: e.target.value ? Number(e.target.value) : null })} className={`${INPUT} w-20 tabular-nums`} />minutes
                  </label>
                )}
              </div>
              <p data-grade-sentence={g} className="mt-auto border-t border-[var(--a-line)] p-3 text-[12.5px] text-[var(--a-text2)]">{gradeSentence(g, a, lists)}</p>
            </section>
          );
        })}
      </div>
    </Box>
  );
}

function BankTab({ bank, loading, error, onChanged }) {
  const { addToast } = useToast();
  const [search] = useHashQuery("grading");
  const [editing, setEditing] = useState(() => (new URLSearchParams(search || "").get("new") ? blankQuestion() : null));
  const [retiring, setRetiring] = useState(null);
  if (loading) return <LateSkeleton rows={5} label="Loading the question bank" />;
  if (error) return <ScreenError title="The question bank didn’t load. Nothing saved is lost." error={error} onRetry={onChanged} />;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div><button type="button" className={INK_BTN} onClick={() => setEditing(blankQuestion())}>+ New question</button></div>
      <Box title="Question bank" count={bank.length}>
        {bank.map((q) => (
          <div key={q.key} data-bank-question={q.key} className={`flex min-w-0 flex-wrap items-start gap-2 p-3 ${q.retired ? "opacity-60" : ""}`}>
            <span className="min-w-0 flex-1">
              <span className="block break-words text-[14px] font-semibold text-[var(--a-ink)]">{q.form_wording}{q.retired ? " (retired)" : ""}</span>
              <span className="block break-words text-[12.5px] text-[var(--a-text2)]">On calls: {q.call_wording}</span>
              <span className="mt-1 flex flex-wrap gap-1">{(q.answers || []).map((a) => <Chip key={a.key}>{a.label} · {a.points}</Chip>)}</span>
              <span className="mt-1 block text-[12px] text-[var(--a-text2)]">Used by {(q.used_by || []).length ? q.used_by.map((u) => `${u.pipeline}/${u.icp}`).join(", ") : "no rubric"}</span>
            </span>
            {!q.retired && <span className="flex shrink-0 gap-1.5">
              <button type="button" className={LINE_BTN} onClick={() => setEditing({ ...q, answers: q.answers.map((a) => ({ ...a })) })}>Edit</button>
              <button type="button" className={LINE_BTN} onClick={() => setRetiring(q)}>Retire</button>
            </span>}
          </div>
        ))}
      </Box>
      {editing && <QuestionSheet q={editing} onCancel={() => setEditing(null)} onSaved={(n) => { setEditing(null); onChanged(); addToast({ variant: "success", title: "Question saved", description: n ? `${n} rubrics that ask it got a new version.` : "It is in the bank for any rubric." }); }} />}
      <ReasonSheet open={!!retiring} title={`Retire “${retiring?.form_wording || ""}”`} saveLabel="Retire" intro="Rubrics that ask it keep their versions; new rubrics cannot add it."
        onCancel={() => setRetiring(null)} onSave={async (reason) => { try { await crm.retireQuestion(retiring.key, reason); setRetiring(null); onChanged(); return ""; } catch (e) { return errorWords(e); } }} />
    </div>
  );
}

function blankQuestion() {
  return { key: "", form_wording: "", call_wording: "", answers: [0, 1, 2].map((i) => ({ key: ["high", "mid", "low"][i], label: "", points: [10, 5, 0][i], ng_band: "", us_band: "" })), isNew: true };
}

function QuestionSheet({ q, onCancel, onSaved }) {
  const [d, setD] = useState(q);
  const keyOk = /^[a-z][a-z0-9_]{1,39}$/.test(d.key);
  const ok = keyOk && d.form_wording.trim() && d.call_wording.trim() && d.answers.every((a) => a.label.trim() && Number.isInteger(Number(a.points)));
  return (
    <ReasonSheet open title={q.isNew ? "New question" : "Change this question"} saveLabel="Save question" extraValid={!!ok}
      intro={q.isNew ? "It goes into the bank for any rubric." : "Every rubric that asks it gets a new version; cards keep the version they were graded on."}
      onCancel={onCancel}
      onSave={async (reason) => {
        try {
          const answers = d.answers.map((a) => {
            const row = { key: a.key, label: a.label.trim(), points: Number(a.points) };
            if (a.ng_band?.trim()) row.ng_band = a.ng_band.trim();
            if (a.us_band?.trim()) row.us_band = a.us_band.trim();
            return row;
          });
          const res = await crm.saveQuestion(d.key, d.form_wording.trim(), d.call_wording.trim(), answers, null, reason);
          onSaved(Array.isArray(res?.reversioned) ? res.reversioned.length : Number(res?.rubrics_reversioned) || 0);
          return "";
        } catch (e) { return errorWords(e); }
      }}>
      <div className="flex flex-col gap-2 text-[13px] font-semibold">
        {q.isNew && <label className="flex flex-col gap-1">Short id (never changes)<input value={d.key} maxLength={40} onChange={(e) => setD({ ...d, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} className={INPUT} placeholder="monthly_takings" /></label>}
        <label className="flex flex-col gap-1">Form wording<input value={d.form_wording} maxLength={200} onChange={(e) => setD({ ...d, form_wording: e.target.value })} className={INPUT} /></label>
        <label className="flex flex-col gap-1">Call wording<input value={d.call_wording} maxLength={300} onChange={(e) => setD({ ...d, call_wording: e.target.value })} className={INPUT} /></label>
        {d.answers.map((a, i) => (
          <span key={a.key} className="grid grid-cols-[1fr_4rem] gap-1.5">
            <input aria-label={`Answer ${i + 1}`} value={a.label} maxLength={80} placeholder={`Answer ${i + 1}`} onChange={(e) => setD({ ...d, answers: d.answers.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} className={INPUT} />
            <input aria-label={`Points for answer ${i + 1}`} type="number" min={0} max={100} value={a.points} onChange={(e) => setD({ ...d, answers: d.answers.map((x, j) => (j === i ? { ...x, points: e.target.value } : x)) })} className={`${INPUT} text-right`} />
            <input aria-label={`Naira band for answer ${i + 1}`} value={a.ng_band || ""} placeholder="Naira band (optional)" onChange={(e) => setD({ ...d, answers: d.answers.map((x, j) => (j === i ? { ...x, ng_band: e.target.value } : x)) })} className={`${INPUT} font-normal`} />
            <input aria-label={`Dollar band for answer ${i + 1}`} value={a.us_band || ""} placeholder="$ band" onChange={(e) => setD({ ...d, answers: d.answers.map((x, j) => (j === i ? { ...x, us_band: e.target.value } : x)) })} className={`${INPUT} font-normal`} />
          </span>
        ))}
      </div>
    </ReasonSheet>
  );
}

function IcpsTab({ rows, onChanged, onOpenRubric }) {
  const [sheet, setSheet] = useState(null);
  const [label, setLabel] = useState("");
  const [copyFrom, setCopyFrom] = useState("");
  const [moveTo, setMoveTo] = useState("");
  const [similar, setSimilar] = useState([]);
  useEffect(() => {
    if (sheet?.kind !== "add" || label.trim().length < 3) { setSimilar([]); return undefined; }
    const t = setTimeout(() => { crm.similarIcps(sheet.pipeline, label.trim()).then((r) => setSimilar(Array.isArray(r) ? r : r?.matches || [])).catch(() => setSimilar([])); }, 300);
    return () => clearTimeout(t);
  }, [sheet, label]);
  const [booksAs, setBooksAsPick] = useState("");
  const books = useServerRead(useCallback(() => hostTypesBooksAs("hosts"), []));
  const open = (s) => { setSheet(s); setLabel(s.label || ""); setCopyFrom(""); setMoveTo(""); setBooksAsPick(s.books_as || ""); };
  const bookWord = (v) => BOOKING_ICPS.find((b) => b.value === v)?.label;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {PIPES.map(([pipeline, words]) => {
        const list = rows.filter((r) => r.pipeline === pipeline);
        return (
          <Box key={pipeline} title={`${words} ICPs`} count={list.length} action={<button type="button" onClick={() => open({ kind: "add", pipeline })} className={`min-h-9 rounded-md px-2 text-[13px] font-semibold underline ${FOCUS}`}>+ New ICP…</button>}>
            {list.map((r) => (
              <div key={r.icp} data-icp-row={`${pipeline}:${r.icp}`} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1"><b className="break-words text-[14px] text-[var(--a-ink)]">{r.label}</b> <span className="font-mono text-[12px] text-[var(--a-text2)]">{r.icp}</span>
                  <span className="block text-[12.5px] text-[var(--a-text2)]">{cardsWord(r.cards)} · {r.graded ?? 0} graded · {r.rubric?.live ? `rubric v${r.rubric.live.version}` : "no rubric yet"}</span>
                  {pipeline === "hosts" && books.data && <span data-books-as={r.icp} className="block text-[12.5px] text-[var(--a-text2)]">Books as: {bookWord(books.data?.[r.icp]) || "asks them"}</span>}</span>
                <button type="button" className={LINE_BTN} onClick={() => onOpenRubric(`${pipeline}:${r.icp}`)}>Rubric</button>
                {pipeline === "hosts" && <button type="button" data-books-as-edit={r.icp} className={LINE_BTN} disabled={!books.data} onClick={() => open({ kind: "books_as", pipeline, id: r.icp, label: r.label, books_as: books.data?.[r.icp] || "" })}>Books as</button>}
                <button type="button" className={LINE_BTN} onClick={() => open({ kind: "rename", pipeline, id: r.icp, label: r.label })}>Rename</button>
                <button type="button" className={LINE_BTN} onClick={() => open({ kind: "retire", pipeline, id: r.icp, label: r.label })}>Retire</button>
              </div>
            ))}
          </Box>
        );
      })}
      <ReasonSheet open={!!sheet} title={sheet?.kind === "add" ? `New ${sheet.pipeline === "creators" ? "creator" : "host"} ICP` : sheet?.kind === "rename" ? `Rename ${sheet?.label}` : sheet?.kind === "books_as" ? `What ${sheet?.label} books as` : `Retire ${sheet?.label}`}
        saveLabel={sheet?.kind === "add" ? "Add ICP" : sheet?.kind === "rename" ? "Rename" : sheet?.kind === "books_as" ? "Save" : "Retire"}
        extraValid={sheet?.kind === "retire" || sheet?.kind === "books_as" ? true : label.trim().length > 0}
        intro={sheet?.kind === "retire" ? "Its cards move to the ICP you pick. A form or the scheduler still using it stops the retire and says which."
          : sheet?.kind === "books_as" ? "A flow booking from this host type is booked as this, so the scheduler doesn't ask what they run." : ""}
        onCancel={() => setSheet(null)}
        onSave={async (reason) => {
          try {
            if (sheet.kind === "add") await crm.icpAdd(sheet.pipeline, label.trim(), copyFrom, reason);
            else if (sheet.kind === "rename") await crm.icpRename(sheet.pipeline, sheet.id, label.trim(), reason);
            else if (sheet.kind === "books_as") { await setBooksAs(sheet.pipeline, sheet.id, booksAs, reason); books.retry(); }
            else await crm.icpRetire(sheet.pipeline, sheet.id, moveTo, reason);
            setSheet(null); onChanged(); return "";
          } catch (e) { return errorWords(e); }
        }}>
        {sheet?.kind === "books_as" && (
          <label className="flex flex-col gap-1 text-[13px] font-semibold">Books as
            <select data-books-as-pick="" value={booksAs} onChange={(e) => setBooksAsPick(e.target.value)} className={INPUT}>
              <option value="">Ask them on the booking page</option>
              {BOOKING_ICPS.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
            </select>
          </label>
        )}
        {sheet && sheet.kind !== "retire" && sheet.kind !== "books_as" && (
          <label className="flex flex-col gap-1 text-[13px] font-semibold">Name
            <input data-icp-label="" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className={INPUT} />
          </label>
        )}
        {similar.length > 0 && <p role="status" className="text-[13px] text-[var(--a-due)]">Did you mean {similar.map((s) => s.label || s).join(", ")}?</p>}
        {sheet?.kind === "add" && (
          <label className="flex flex-col gap-1 text-[13px] font-semibold">Start its rubric from
            <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} className={INPUT}>
              <option value="">Nothing (it shows Pick an ICP until a rubric is made)</option>
              {rows.filter((r) => r.pipeline === sheet.pipeline && r.rubric?.live).map((r) => <option key={r.icp} value={r.icp}>{r.label}</option>)}
            </select>
          </label>
        )}
        {sheet?.kind === "retire" && (
          <label className="flex flex-col gap-1 text-[13px] font-semibold">Move its cards to
            <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className={INPUT}>
              <option value="">Leave them with no ICP (Pick an ICP)</option>
              {rows.filter((r) => r.pipeline === sheet.pipeline && r.icp !== sheet.id).map((r) => <option key={r.icp} value={r.icp}>{r.label}</option>)}
            </select>
          </label>
        )}
      </ReasonSheet>
    </div>
  );
}

const CUSTOMER_STAGES = ["selling", "first_sale", "live"];

/** S8.19 to S8.22: every card with no grade, by stage, customers first. */
function UngradedTab({ config }) {
  const [pipeline, setPipeline] = useState("hosts");
  const board = useOpsPoll(() => crm.fetchBoard(pipeline), { key: `board|${pipeline}`, intervalMs: 120_000 });
  const ws = useWorkspacePanels();
  const { addToast } = useToast();
  const [sending, setSending] = useState(null);
  const stages = (config?.pipelines?.[pipeline]?.stages || []).filter((s) => !s.retired);
  const rows = (board.data?.records || []).filter((r) => !r.grade && r.stage !== "lost" && r.stage !== "passed");
  const order = [...stages].sort((a, b) => {
    const ia = CUSTOMER_STAGES.indexOf(a.id); const ib = CUSTOMER_STAGES.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const groups = order.map((s) => ({ ...s, cards: rows.filter((r) => (r.column || r.stage) === s.id) })).filter((g) => g.cards.length);
  // #4847 M60: grading one by one steps through that group with the shared Previous / Next strip.
  const publishGrading = (g) => listNav.publish("grading", { key: `${pipeline}|${g.id}`, rows: g.cards.map((r) => ({ kind: pipeline === "creators" ? "creator" : "host", id: r.id, label: r.name })), label: `${g.label}: not graded` });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <span className="flex gap-1.5">{PIPES.map(([id, w]) => <button key={id} type="button" aria-pressed={pipeline === id} onClick={() => setPipeline(id)} className={PILL(pipeline === id)}>{w}</button>)}</span>
      {board.loading ? <LateSkeleton label="Loading the cards" /> : board.error ? <ScreenError title="The cards didn’t load." error={board.error} onRetry={board.refetch} /> : groups.length === 0 ? (
        <p className="text-[14px] text-[var(--a-text2)]">Every {pipeline === "creators" ? "creator" : "host"} card has a grade.</p>
      ) : groups.map((g) => (
        <Box key={g.id} title={`${g.label}: not graded`} count={g.cards.length} action={
          <span className="flex gap-1">
            <button type="button" data-grade-one-by-one={g.id} onClick={() => { publishGrading(g); openListRow("grading", { kind: pipeline === "creators" ? "creator" : "host", id: g.cards[0].id }, ws.open); }} className={`min-h-9 whitespace-nowrap rounded-md px-2 text-[13px] font-semibold underline ${FOCUS}`}>Grade one by one</button>
            <button type="button" data-send-to-owners={g.id} onClick={() => setSending(g)} className={`min-h-9 whitespace-nowrap rounded-md px-2 text-[13px] font-semibold underline ${FOCUS}`}>Send to owners</button>
          </span>}>
          {g.cards.map((r) => (
            <button key={r.id} type="button" onClick={() => { publishGrading(g); openListRow("grading", { kind: pipeline === "creators" ? "creator" : "host", id: r.id }, ws.open); }} className={`flex w-full min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-[var(--a-well)] ${FOCUS}`}>
              <span className="min-w-0 flex-1 break-words text-[14px] font-semibold text-[var(--a-ink)]">{r.name}</span>
              {r.source && <Chip>{SOURCE_WORDS[r.source] || r.source}</Chip>}
              {r.owners?.[0] ? <Chip>{r.owners[0].name || r.owners[0].email}</Chip> : <Chip tone="due">No owner</Chip>}
            </button>
          ))}
        </Box>
      ))}
      <ReasonSheet open={!!sending} title={`Send ${sending?.label || ""} to owners`} saveLabel="Send to owners"
        intro="Each owner gets a Grade item in Next up. Cards with no owner go to Up for grabs."
        onCancel={() => setSending(null)}
        onSave={async (reason) => {
          try {
            const res = await crm.sendToOwners(pipeline, sending.id, reason);
            setSending(null);
            addToast({ variant: "success", title: `${res?.sent ?? res?.count ?? sending.cards.length} Grade items sent`, description: "They are in each owner’s Next up." });
            return "";
          } catch (e) { return errorWords(e); }
        }} />
    </div>
  );
}

/** S19.1 to S19.9 (Every door) and S8.6 (How grades did), from grading_doors. */
function DoorsTab({ mode }) {
  const [pipeline, setPipeline] = useState("hosts");
  const read = useOpsPoll(() => crm.gradingDoors(pipeline), { key: `doors|${pipeline}`, intervalMs: 300_000 });
  const rows = mode === "doors" ? read.data?.doors || [] : read.data?.grades || [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <span className="flex gap-1.5">{PIPES.map(([id, w]) => <button key={id} type="button" aria-pressed={pipeline === id} onClick={() => setPipeline(id)} className={PILL(pipeline === id)}>{w}</button>)}</span>
      <p className="text-[13px] text-[var(--a-text2)]">{mode === "doors" ? "Every way a lead comes in, with how many cards it made in the last 90 days and how they graded." : "Cards graded at least 4 weeks ago, by grade and by door: how many reached First sale. It says whether the cut-offs are right."}</p>
      {read.loading ? <LateSkeleton label="Loading" /> : read.error ? <ScreenError title="This didn’t load." error={read.error} onRetry={read.refetch} /> : rows.length === 0 ? (
        <p className="text-[14px] text-[var(--a-text2)]">{mode === "doors" ? "No cards came in through any door yet." : "No card was graded 4 weeks ago or more yet."}</p>
      ) : (
        <Box title={mode === "doors" ? "Every door" : "How grades did"} count={rows.length}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[13px]">
              <thead><tr className="text-[var(--a-text2)]">{(mode === "doors" ? ["Door", "Cards", "A", "B", "C", "Not graded"] : ["Grade", "Door", "Graded", "Reached First sale", "Share"]).map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} data-door-row={r.source || r.grade} className="border-t border-[var(--a-line)]">
                    {mode === "doors" ? (
                      <><td className="px-3 py-2 font-semibold">{SOURCE_WORDS[r.source] || r.source || "Not known"}</td><td className="px-3 py-2 tabular-nums">{r.cards}</td><td className="px-3 py-2 tabular-nums">{r.a}</td><td className="px-3 py-2 tabular-nums">{r.b}</td><td className="px-3 py-2 tabular-nums">{r.c}</td><td className="px-3 py-2 tabular-nums">{r.ungraded}</td></>
                    ) : (
                      <><td className="px-3 py-2"><GradeDisc grade={r.grade} /></td><td className="px-3 py-2">{SOURCE_WORDS[r.source] || r.source || "Every door"}</td><td className="px-3 py-2 tabular-nums">{r.graded}</td><td className="px-3 py-2 tabular-nums">{r.first_sale}</td><td className="px-3 py-2 tabular-nums">{r.graded ? `${Math.round((r.first_sale / r.graded) * 100)}%` : "–"}</td></>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Box>
      )}
    </div>
  );
}

/** S19.13: unfinished forms (the Forms page's own list, read here too). */
function UnfinishedFormsTab() {
  const sessions = useServerRead(listFormSessions);
  return <UnfinishedTab sessions={sessions} forms={[]} />;
}
