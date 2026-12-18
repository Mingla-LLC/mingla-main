// Issue #4847 S6, S22, S24, S26, S27, S32.8-S32.11, S33, S34 — the host
// card's Overview (first on the card) and its History.
//
// Overview: one row per pipeline (its stage as pills, owner, grade; S33.3),
// the next step (owner, next call, tries of 6, source, country), the country
// call script, the six call outcomes and the one-tap touches (each logged, the
// stage follows on the server, S24), the grade questions with a live score
// and Grade by hand with a reason (S22), Owners and ICPs (★ main, + Owner,
// + ICP, + New ICP…; S26, S34), + Add to Creators and Close in one pipeline
// (S33.5, S33.6), and Park (S6.3b). Every edit asks a reason.
// History: crm_history with filters, paging and pipeline tags (S28.3, S33.7).
// On a phone the card is full screen (the workspace panel) with a sticky
// "Log what happened" that opens the outcome sheet (S32.11).
import { CardAutomations } from "./CardAutomations";
import { CallRow } from "./CallRow";
import { historyDetail, historyWhat, withoutRawIds } from "../../lib/channelsModel";
import { CalendarInput } from "@mingla/calendar-web";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Mail, MessageCircle, Phone } from "lucide-react";
import * as crm from "../../services/crmService";
import { CALL_OUTCOMES, errorWords } from "../../lib/crmModel";
import { useToast } from "../../context/ToastContext";
import { announceNextUpChange } from "../../hooks/useNextUp";
import { Box, Chip, FOCUS, GradeDisc, ReasonSheet, shortDate } from "./WorkKit";
import { OutcomeSheet } from "./OutcomeSheet";
import { NextLine } from "./NextLine";
import { Popover } from "../ops/Popover";
import { OwnerFaces } from "../crm/RecordCard";
import { CardEmailSheet } from "./CardEmailSheet";
import { proofIntro } from "../../lib/personCardModel";
import { emailRowWhat, emailsChipWords, historyEmailId, threadStateWords, withoutEmailTouchTwins } from "../../lib/emailThreadModel";
import { sideHref } from "../../lib/panelStack";
import { newMessageHash } from "../../lib/whatsappLines"; // #4847 M48: the card's WhatsApp opens Admin's New message

const TOUCHES = [
  ["whatsapp", "outbound", "WhatsApp sent"],
  ["instagram_dm", "outbound", "Instagram DM"],
  ["email", "outbound", "Email"],
  ["whatsapp", "inbound", "They replied"],
];
const SCRIPT = {
  NG: "Hi, this is {me} from Mingla{city}. We help hosts sell tickets and take bookings in naira. Do you have two minutes?",
  US: "Hi, this is {me} with Mingla{city}. We help hosts sell tickets and take bookings with no monthly fee. Do you have two minutes?",
};
/** Seth 12 Dec: the first name, not the email ("ada.owner@…" says "Ada"). */
function firstName(me) {
  const w = String(me || "").split("@")[0].split(/[._\-\s]+/)[0];
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : "your name";
}
function callScript(country, name, city) {
  return (SCRIPT[country] || SCRIPT.NG).replace("{me}", name).replace("{city}", city ? ` in ${city}` : "");
}
/** Which Next step the stage asks for. */
function nextStepMode(stage) {
  if (stage === "lost") return "none";
  if (stage === "meeting") return "demo";
  // Seth 13 Dec: the two stages between the demo and signing up had fallen through to "Call".
  if (stage === "demo_held") return "followup";
  if (stage === "setup") return "setup";
  if (stage === "onboarded") return "onboard";
  if (stage === "live") return "live";
  return "call";
}
const NEXT_STEP = {
  call: { title: "Call", hint: "After the call, log how it went.", log: "Log the call",
    help: "When to call next, and how many unanswered calls so far (the card parks itself after 6).",
    logHelp: "Open the Log sheet on Call: pick how it went (Demo booked, Call back, No answer…). The outcome sets the next call." },
  demo: { title: "Demo", hint: "After the demo, log how it went.", log: "Log the demo",
    help: "A demo is booked. Run it, then log how it went; the demo steps are below.",
    logHelp: "Open the Log sheet: note how the demo went and what happens next." },
  followup: { title: "Follow up", hint: "Send the setup request, or call to agree it.", log: "Log a touch",
    help: "The demo happened. Get a yes and send their setup request.",
    logHelp: "Open the Log sheet: log the follow-up call, WhatsApp or email and what they said." },
  setup: { title: "Finish setup", hint: "Chase what is still missing on their setup page.", log: "Log a touch",
    help: "They are filling in their setup page. Chase what is missing, then review and apply it.",
    logHelp: "Open the Log sheet: log the chase and what they still owe." },
  onboard: { title: "Get them live", hint: "Help them publish their first event.", log: "Log a touch",
    help: "They signed up. Help them get their first event or booking page live.",
    logHelp: "Open the Log sheet: log a call, WhatsApp or note about getting them live." },
  live: { title: "Check in", hint: "Keep them selling: check on their sales.", log: "Log a touch",
    help: "They are live. Check in on their sales and what they need next.",
    logHelp: "Open the Log sheet: log a check-in call, WhatsApp or note." },
};
const PIPE_WORDS = { hosts: "Hosts", creators: "Creators" };

function usePipelines(recordId, tick) {
  const [state, setState] = useState({ rows: null, error: null });
  useEffect(() => {
    let live = true;
    crm.fetchRecordPipelines(recordId).then((rows) => live && setState({ rows: Array.isArray(rows) ? rows : [], error: null }), (error) => live && setState({ rows: null, error }));
    return () => { live = false; };
  }, [recordId, tick]);
  return state;
}

function StageRow({ row, def, recordId, name, onChanged }) {
  const { addToast } = useToast();
  const [ask, setAsk] = useState(null); // { to, preview }
  const stages = (def?.stages || []).filter((s) => !s.legacy && s.kind !== "state");
  const at = stages.findIndex((s) => s.id === row.stage);
  const move = async (to, opts = {}) => {
    try {
      await crm.moveInPipeline(recordId, row.pipeline, to, { reason: opts.reason || null, expectedFrom: row.stage, skipAutomations: !!opts.skip });
      addToast({ variant: "success", title: `${name} moved to ${def?.stages?.find((s) => s.id === to)?.label || to} in ${PIPE_WORDS[row.pipeline]}` });
      announceNextUpChange(); onChanged(); setAsk(null); return "";
    } catch (e) { return errorWords(e); }
  };
  const pick = async (to) => {
    try {
      const preview = await crm.previewMove(recordId, row.pipeline, to);
      if (preview.proof_missing || preview.terminal || (preview.starts || []).length) { setAsk({ to, preview }); return; }
      const f = await move(to);
      if (f) addToast({ variant: "error", title: `${name} didn’t move`, description: f });
    } catch (e) { addToast({ variant: "error", title: `${name} didn’t move`, description: errorWords(e) }); }
  };
  const p = ask?.preview;
  return (
    <div data-pipeline-row={row.pipeline} className="flex min-w-0 flex-col gap-2 p-3">
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <b className="text-[14px] text-[var(--a-ink)]">{PIPE_WORDS[row.pipeline]} · {row.stage_label}</b>
        <GradeDisc grade={row.grade} />
        {row.main_owner && <Chip>★ {row.main_owner.split("@")[0]}</Chip>}
        {row.parked_until && <Chip tone="due">Parked until {shortDate(row.parked_until)}</Chip>}
        {row.review_state === "needs_review" && <Chip dashed>Needs review · was {row.legacy_label || row.legacy_stage}</Chip>}
        {/* #4847 S41.12: after a review the old stage shows struck through until its batch closes; S41.9: Undo from the card. */}
        {row.review_state === "reviewed" && row.review_batch_open && row.legacy_stage && row.legacy_stage !== row.stage && (
          <span data-review-old="" className="text-[12.5px] text-[var(--a-text2)] line-through">{row.legacy_label || row.legacy_stage}</span>
        )}
        {row.review_state === "reviewed" && <ReviewUndoButton recordId={recordId} pipeline={row.pipeline} name={name} oldLabel={row.legacy_label || row.legacy_stage} onDone={onChanged} />}
        {/* #4847 S6 (Close in one pipeline): Lost here only; the card stays in the other pipeline. */}
        {row.stage !== "lost" && (def?.stages || []).some((s) => s.id === "lost") && (
          <button type="button" data-lost-in={row.pipeline} onClick={() => pick("lost")}
            className={`ml-auto min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>Lost in {PIPE_WORDS[row.pipeline]}…</button>
        )}
      </span>
      <ol aria-label={`${PIPE_WORDS[row.pipeline]} stages`} className="flex min-w-0 gap-1 overflow-x-auto pb-1">
        {stages.map((s, i) => (
          <li key={s.id} className="shrink-0">
            <button type="button" data-step={s.id} aria-current={s.id === row.stage ? "step" : undefined} onClick={() => s.id !== row.stage && pick(s.id)}
              className={`h-11 whitespace-nowrap rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${s.id === row.stage ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : i < at ? "border-[var(--a-line)] bg-[var(--a-well)] text-[var(--a-text2)]" : "border-[var(--a-line)] text-[var(--a-ink)]"} ${FOCUS}`}>{s.label}</button>
          </li>
        ))}
      </ol>
      {ask && p?.proof_missing && (
        <ReasonSheet open needReason={false} title="Log it first" saveLabel="OK" intro={proofIntro(name, { ...p, contacted_label: (def?.stages || []).find((s) => s.id === "contacted")?.label }, { after: "Log it below, then move it." })} onCancel={() => setAsk(null)} onSave={async () => { setAsk(null); return ""; }} />
      )}
      {ask && !p?.proof_missing && p?.terminal && (
        <ReasonSheet open title={`${p.to_label} in ${PIPE_WORDS[row.pipeline]}`} saveLabel={`Move to ${p.to_label}`} intro="The card stays in the other pipeline and keeps its History." onCancel={() => setAsk(null)} onSave={(reason) => move(ask.to, { reason })} />
      )}
      {ask && !p?.proof_missing && !p?.terminal && (
        <ReasonSheet open needReason={false} title={`Move to ${p.to_label}`} saveLabel="Move" intro={(p.starts || []).map((s) => `This starts ${s.name} (${s.first}).`).join(" ")} onCancel={() => setAsk(null)}
          onSave={() => move(ask.to)}>
          <button type="button" onClick={async () => { const f = await move(ask.to, { skip: true }); if (f) addToast({ variant: "error", title: "Didn’t move", description: f }); }} className={`h-11 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Move without automations</button>
        </ReasonSheet>
      )}
    </div>
  );
}

function GradeBox({ recordId, pipeline, onChanged }) {
  const { addToast } = useToast();
  const [card, setCard] = useState(null);
  const [error, setError] = useState(null);
  const [byHand, setByHand] = useState(false);
  const [handGrade, setHandGrade] = useState("A");
  const load = useCallback(() => crm.gradeCard(recordId, pipeline).then(setCard, setError), [recordId, pipeline]);
  useEffect(() => { void load(); }, [load]);
  const answer = async (q, a) => {
    setCard((c) => c && { ...c, questions: c.questions.map((x) => (x.key === q.key ? { ...x, answer: a.key } : x)) });
    try { await crm.saveAnswers(recordId, pipeline, { [q.key]: a.key }); await load(); onChanged(); }
    catch (e) { addToast({ variant: "error", title: "That answer wasn’t saved", description: errorWords(e) }); void load(); }
  };
  if (error) return <p className="p-3 text-[13px] text-[var(--a-text2)]">{errorWords(error)}</p>;
  if (!card) return <p role="status" className="p-3 text-[13px]">Loading the questions…</p>;
  // Seth 11 Dec: the ICP is picked in the header now; this opens that menu.
  if (card.needs_icp) return (
    <div className="flex items-center justify-between gap-2 p-3">
      <span className="text-[13px] text-[var(--a-text2)]">Pick an ICP first. Its rubric gives the questions.</span>
      <button type="button" data-help="Open the ICP menu at the top of the card." onClick={() => document.querySelector('[data-popover-button="header-icp"]')?.click()}
        className={`h-8 shrink-0 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[12.5px] font-semibold max-sm:h-11 ${FOCUS}`}>Pick an ICP</button>
    </div>
  );
  // #4847 P5: grading_card_get returns each answer as {key, source, expires_at, ...}; the optimistic update sets the key.
  const picked = (q) => (q.answer && typeof q.answer === "object" ? q.answer.key : q.answer) || null;
  const live = (card.questions || []).reduce((n, q) => n + ((q.answers || []).find((a) => a.key === picked(q))?.points || 0), 0);
  return (
    <div className="flex flex-col gap-3 p-3">
      {/* Seth 11 Dec: one summary line, then each question as a slim segmented control. */}
      <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
        <GradeDisc grade={card.grade} />
        <span className="min-w-0 truncate text-[var(--a-text2)]" data-help={`Score from the answers, on the ${card.country === "US" ? "US" : "Nigerian"} bands of rubric v${card.version}.`}>
          <b className="font-semibold tabular-nums text-[var(--a-ink)]">{card.score ?? live}</b> pts · {(card.questions || []).filter((q) => picked(q)).length} of {(card.questions || []).length} answered
        </span>
        {card.grade_source === "hand" && <Chip tone="due">Set by hand</Chip>}
        <button type="button" onClick={() => setByHand(true)} className={`ml-auto h-7 shrink-0 whitespace-nowrap rounded-md px-2 text-[12px] font-semibold text-[var(--a-text2)] underline-offset-2 hover:text-[var(--a-ink)] hover:underline max-sm:h-11 ${FOCUS}`}>Grade by hand</button>
      </div>
      {/* Seth 11 Dec: one line per question; the answer is a small menu on the right. */}
      <div className="-mx-3 -mb-3 flex flex-col divide-y divide-[var(--a-line)] border-t border-[var(--a-line)]">
        {(card.questions || []).map((q) => {
          const answers = q.answers || [];
          const words = q.call_wording || q.form_wording;
          const cur = answers.find((a) => a.key === picked(q));
          return (
            <label key={q.key} data-grade-question={q.key} className="flex min-h-10 min-w-0 items-center gap-2 px-3 py-1">
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--a-text2)]" data-help={words}>{words}</span>
              <span className="relative shrink-0">
                <select value={picked(q) || ""} aria-label={words} onChange={(e) => { const a = answers.find((x) => x.key === e.target.value); if (a) answer(q, a); }}
                  className={`h-7 w-[10.5rem] cursor-pointer appearance-none truncate rounded-md border py-0 pl-2.5 pr-7 text-[12px] font-semibold max-sm:h-11 ${cur ? "border-transparent bg-[var(--a-well)] text-[var(--a-ink)]" : "border-dashed border-[var(--a-rule)] bg-transparent text-[var(--a-text2)]"} ${FOCUS}`}>
                  {!cur && <option value="" disabled>Answer</option>}
                  {answers.map((a) => <option key={a.key} value={a.key}>{a.shown || a.label}</option>)}
                </select>
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--a-text2)]" />
              </span>
            </label>
          );
        })}
      </div>
      <ReasonSheet open={byHand} title="Grade by hand" saveLabel={`Set ${handGrade}`} intro="The score stays as answered; the card shows it was set by hand." onCancel={() => setByHand(false)}
        onSave={async (reason) => { try { await crm.gradeByHand(recordId, pipeline, handGrade, reason); setByHand(false); await load(); onChanged(); return ""; } catch (e) { return errorWords(e); } }}>
        <span role="radiogroup" aria-label="Grade" className="flex gap-2">{["A", "B", "C"].map((g) => <label key={g} className="flex min-h-11 items-center gap-1.5 text-[14px]"><input type="radio" checked={handGrade === g} onChange={() => setHandGrade(g)} />{g}</label>)}</span>
      </ReasonSheet>
    </div>
  );
}

export function HostOverview({ record, pipeline, config, me, onChanged, onLog }) {
  const { addToast } = useToast();
  const [tick, setTick] = useState(0);
  const pipes = usePipelines(record.id, tick);
  const [sheet, setSheet] = useState(null);
  const [until, setUntil] = useState("");
  const [addStage, setAddStage] = useState("");
  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const changed = () => { setTick((n) => n + 1); onChanged?.(); };
  const [gradeTick, setGradeTick] = useState(0);
  useEffect(() => {
    const on = (e) => { if (e.detail?.recordId === record.id) setGradeTick((n) => n + 1); };
    window.addEventListener("crm:icp-changed", on);
    return () => window.removeEventListener("crm:icp-changed", on);
  }, [record.id]);
  const here = useMemo(() => (pipes.rows || []).find((r) => r.pipeline === pipeline) || null, [pipes.rows, pipeline]);
  const other = pipeline === "hosts" ? "creators" : "hosts";
  const otherDef = config?.pipelines?.[other];
  const country = record.region_id ? (config?.regions || []).find((r) => r.id === record.region_id)?.country_code : null;
  const run = async (task, done) => { try { await task(); addToast({ variant: "success", title: done }); setSheet(null); changed(); return ""; } catch (e) { return errorWords(e); } };
  return (
    <section aria-label="Overview" data-record-section="overview" data-jump="overview" className="flex min-w-0 flex-col gap-3">
      {/* Seth 12 Dec: Call, WhatsApp and Email are icons in the card header (HeaderContactIcons). */}
      {/* Seth 12 Dec: the Next step box follows the card's stage (calling, demo, getting live, live); hidden on Lost. */}
      {(() => {
        const mode = nextStepMode(record.stage);
        if (mode === "none") return null;
        const parked = !!here?.parked_until;
        const due = record.due_on ? shortDate(record.due_on) : "today";
        const m = NEXT_STEP[mode];
        const region = record.region_id ? (config?.regions || []).find((r) => r.id === record.region_id) : null;
        const parkBtn = parked
          ? <button type="button" onClick={() => setSheet({ kind: "unpark" })} className={`h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-semibold underline-offset-2 hover:underline ${FOCUS}`}>Unpark</button>
          : <button type="button" onClick={() => { setUntil(""); setSheet({ kind: "park" }); }} className={`h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-semibold underline-offset-2 hover:underline ${FOCUS}`}>Park</button>;
        return (
          // Seth 13 Dec: Next step is one line (what's next, the date and tries, Park, the Log button); the card's
          // own next action and the country call script sit under it only when there is one.
          <div data-next-step="" className="min-w-0 overflow-hidden rounded-xl border border-[var(--a-line)] bg-[var(--a-panel)]">
            {/* #4847 M41: on a host card the line is the next-action engine's (one action, due, owner, its own verb). */}
            {pipeline === "hosts" ? (
              <NextLine record={record} here={here} tick={tick} onLog={() => onLog?.()}
                onPark={() => { setUntil(""); setSheet({ kind: "park" }); }} onUnpark={() => setSheet({ kind: "unpark" })} />
            ) : (
            <div data-next-step-line="" data-next-step-mode={mode} className="flex min-h-12 min-w-0 items-center gap-2 px-3 py-1.5 text-[13px]">
              <span className="min-w-0 flex-1 truncate" data-help={parked ? `Parked until ${shortDate(here.parked_until)}. The card comes back on its own then.` : `${m.help} ${m.hint}`}>
                <span className="mr-1.5 text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[var(--a-text2)]">Next</span>
                {parked
                  ? <span className="font-semibold">Parked until {shortDate(here.parked_until)}</span>
                  : <>
                      <span className="font-semibold">{m.title} {due}</span>
                      {mode === "call" && <span className="text-[var(--a-text2)]"> · {here?.call_tries ?? 0} of 6 tries</span>}
                    </>}
              </span>
              {parkBtn}
              <button type="button" data-log-call="" onClick={() => onLog?.()} data-help={m.logHelp}
                className={`h-8 shrink-0 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-3 text-[12.5px] font-semibold text-[var(--a-panel)] max-sm:h-11 ${FOCUS}`}>{m.log}</button>
            </div>
            )}
            {record.next_action && !parked && <p data-next-action="" className="border-t border-[var(--a-line)] px-3 py-2 text-[13px] font-medium text-[var(--a-ink)]">{record.next_action}</p>}
            {mode === "call" && !parked && country && (
              <p data-call-script="" className="border-t border-[var(--a-line)] px-3 py-2 text-[13px] italic text-[var(--a-text2)]">{callScript(country, firstName(me), region?.name)}</p>
            )}
          </div>
        );
      })()}
      <Box title="Grade" id={`grade-${record.id}`}><GradeBox key={`${record.id}:${record.icp || ""}:${gradeTick}`} recordId={record.id} pipeline={pipeline} onChanged={changed} /></Box>
      {/* #4847 S6.7, S23.20: what is running on this card; S16.2: the demo steps. */}
      <Box title="Automation"><CardAutomations recordId={record.id} /></Box>
      {/* Seth 12 Dec: Demo steps moved into the card's Demo section. */}
      <OutcomeSheet open={!!outcomeOpen} row={{ ...record, record_id: record.id }} onClose={() => setOutcomeOpen(false)} onLogged={changed} onOpenCard={() => onLog?.()} />
      <ReasonSheet open={!!sheet} title={sheet?.kind === "park" ? `Park in ${PIPE_WORDS[pipeline]}` : sheet?.kind === "unpark" ? "Unpark now" : `Add to ${PIPE_WORDS[other]}`}
        saveLabel={sheet?.kind === "park" ? "Park" : sheet?.kind === "unpark" ? "Unpark" : "Add"}
        intro={sheet?.kind === "park" ? "The card keeps its stage and comes back on the return date (90 days if you leave it empty). No action while parked." : sheet?.kind === "add" ? "One card, two pipelines: it keeps one History." : ""}
        onCancel={() => setSheet(null)}
        onSave={(reason) => {
          if (sheet.kind === "park") return run(() => crm.parkRecord(record.id, pipeline, until || null, reason), `${record.name} is parked`);
          if (sheet.kind === "unpark") return run(() => crm.unparkRecord(record.id, pipeline, reason), `${record.name} is back`);
          return run(() => crm.addToPipeline(record.id, other, addStage, reason), `${record.name} is in ${PIPE_WORDS[other]} too`);
        }}>
        {sheet?.kind === "park" && <label className="flex flex-col gap-1 text-[13px] font-semibold">Return date<CalendarInput mode="date" value={until} onChange={(e) => setUntil(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2" /></label>}
        {sheet?.kind === "add" && <label className="flex flex-col gap-1 text-[13px] font-semibold">Starting stage<select value={addStage} onChange={(e) => setAddStage(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)]">{(otherDef?.stages || []).filter((s) => !s.legacy && s.kind !== "state").map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>}
      </ReasonSheet>
      {/* S32.11: a sticky "Log what happened" in the thumb zone on a phone. */}
      <div className="sticky bottom-0 z-[1] -mx-1 bg-[var(--a-panel)] px-1 py-2 min-[600px]:hidden">
        <button type="button" data-log-what-happened="" onClick={() => setOutcomeOpen(true)} className={`h-12 w-full rounded-[10px] bg-[var(--a-ink)] text-[15px] font-semibold text-[var(--a-panel)] ${FOCUS}`}>Log what happened</button>
      </div>
    </section>
  );
}

/** #4847 S41.9: Undo a review (the old stage comes back and the card needs review again), with a reason. */
export function ReviewUndoButton({ recordId, pipeline, name, oldLabel = "", onDone }) {
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-review-undo="" onClick={() => setOpen(true)}
        className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>Undo review</button>
      <ReasonSheet open={open} title="Undo this review" saveLabel="Undo"
        intro={`${name} goes back to ${oldLabel || "its old stage"} and needs review again.`}
        onCancel={() => setOpen(false)}
        onSave={async (reason) => {
          try {
            const r = await crm.reviewUndo(recordId, pipeline, reason);
            addToast({ variant: "success", title: `Back at ${r.label}`, description: "It needs review again." });
            setOpen(false); announceNextUpChange(); onDone?.(); return "";
          } catch (e) { return errorWords(e); }
        }} />
    </>
  );
}

const HISTORY_FILTERS = [["all", "All"], ["calls_messages", "Calls and messages"], ["changes", "Changes"], ["emails", "Emails"], ["automations", "Automations"], ["flows", "Flows"]];

export function HistorySection({ recordId, tick, embedded = false, onOpenSide = null }) {
  const [filter, setFilter] = useState("all");
  const [pipe, setPipe] = useState(null);
  const [pages, setPages] = useState({ items: [], next: null, error: null, loading: true });
  // #4847 M38: the card's email threads (the Emails chip), and an email line opens its thread in a side panel.
  const [threads, setThreads] = useState(null);
  const [showThreads, setShowThreads] = useState(false);
  const loadThreads = useCallback(() => {
    crm.fetchCardEmailThreads(recordId).then((r) => setThreads(r?.threads || [])).catch(() => setThreads((t) => t || []));
  }, [recordId]);
  useEffect(() => { loadThreads(); }, [loadThreads, tick]);
  useEffect(() => {
    const on = (e) => { if (!e?.detail?.recordId || e.detail.recordId === recordId) loadThreads(); };
    window.addEventListener("mingla:email-threads-changed", on);
    return () => window.removeEventListener("mingla:email-threads-changed", on);
  }, [recordId, loadThreads]);
  const openThread = (emailId) => {
    if (!emailId) return;
    if (typeof onOpenSide === "function") onOpenSide("email-thread", emailId);
    else window.location.assign(sideHref({ kind: "email-thread", id: emailId }));
  };
  const chip = emailsChipWords(threads);
  const load = useCallback(async (before = null) => {
    try {
      const r = await crm.fetchHistory(recordId, { filter: filter === "all" ? null : filter, pipeline: pipe, before, limit: 30 });
      setPages((p) => ({ items: before ? [...p.items, ...(r.items || [])] : r.items || [], next: r.next_before || null, error: null, loading: false }));
    } catch (error) { setPages((p) => ({ ...p, error, loading: false })); }
  }, [recordId, filter, pipe]);
  useEffect(() => { setPages({ items: [], next: null, error: null, loading: true }); void load(); }, [load, tick]);
  return (
    <section aria-label={embedded ? "History list" : "History"} data-record-section="history" data-jump={embedded ? undefined : "history"} className="flex min-w-0 flex-col gap-2">
      {!embedded && <h3 className="text-[15px] font-semibold text-[var(--a-ink)]">History</h3>}
      {/* Seth 11 Dec: one quiet filter instead of two rows of chips. */}
      <span className="flex items-center gap-2 text-[12.5px] text-[var(--a-text2)]">
        <label htmlFor={`history-filter-${recordId}`} className="font-semibold">Show</label>
        <select id={`history-filter-${recordId}`} value={`${filter}|${pipe || ""}`} onChange={(e) => { const [f, p] = e.target.value.split("|"); setFilter(f); setPipe(p || null); }}
          data-help="Filter what History shows: everything, only calls and messages, only changes, emails or automation sends; or one pipeline."
          className={`h-8 rounded-lg border border-[var(--a-line)] bg-transparent px-2 text-[12.5px] font-semibold text-[var(--a-ink)] ${FOCUS}`}>
          {HISTORY_FILTERS.map(([k, w]) => <option key={k} value={`${k}|`}>{w === "All" ? "Everything" : w}</option>)}
          <option disabled>──────────</option>
          <option value="all|hosts">Hosts only</option>
          <option value="all|creators">Creators only</option>
        </select>
        {chip.count > 0 && (
          <button type="button" data-emails-chip="" aria-expanded={showThreads} onClick={() => setShowThreads((v) => !v)}
            data-help="This card's email threads, newest first: the last message, who and when, and whether they replied. Open one to read it all and reply in the same thread."
            className={`ml-auto inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-full border-[1.5px] px-2.5 text-[12.5px] font-semibold ${chip.fresh ? "border-[var(--a-ink)] text-[var(--a-ink)]" : "border-[var(--a-rule)] text-[var(--a-text2)]"} ${FOCUS}`}>
            <Mail aria-hidden="true" className="h-3.5 w-3.5" />{chip.label}{chip.fresh && <span className="text-[var(--a-ink)]">· {chip.fresh}</span>}
            <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition-transform ${showThreads ? "rotate-180" : ""}`} />
          </button>
        )}
      </span>
      {showThreads && chip.count > 0 && (
        <ul data-email-threads="" aria-label="Email threads" className="flex min-w-0 flex-col divide-y divide-[var(--a-line)] rounded-[10px] border-[1.5px] border-[var(--a-rule)]">
          {threads.map((t) => {
            const st = threadStateWords(t.state);
            return (
              <li key={t.open_id} className="min-w-0">
                <button type="button" data-email-thread-row={t.state} onClick={() => openThread(t.open_id)} className={`flex w-full min-w-0 flex-col gap-0.5 p-2.5 text-left text-[13px] hover:bg-[var(--a-well)] ${FOCUS}`}>
                  <span className="flex min-w-0 items-center gap-2">
                    <b className="min-w-0 flex-1 truncate text-[var(--a-ink)]">{withoutRawIds(t.subject)}</b>
                    <span className={`shrink-0 whitespace-nowrap rounded-full px-2 text-[11.5px] font-semibold ${st.strong ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "border border-[var(--a-line)] text-[var(--a-text2)]"}`}>{st.label}</span>
                  </span>
                  <span className="min-w-0 truncate text-[12.5px] text-[var(--a-text2)]">{t.last_direction === "inbound" ? "They wrote" : "We wrote"} · {t.last_who} · {new Date(t.last_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {t.count} {t.count === 1 ? "message" : "messages"}</span>
                  {t.last_line && <span className="min-w-0 truncate text-[12.5px] text-[var(--a-text2)]">{withoutRawIds(t.last_line)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {pages.error ? <p role="alert" className="text-[13px]">History couldn’t load. {errorWords(pages.error)} <button type="button" className="underline" onClick={() => load()}>Try again</button></p>
        : pages.loading ? <p role="status" className="text-[13px]">Loading history…</p>
          : pages.items.length === 0 ? <p className="text-[13px] text-[var(--a-text2)]">Nothing logged yet.</p> : (
            <ol className="flex flex-col divide-y divide-[var(--a-line)] rounded-[10px] border-[1.5px] border-[var(--a-rule)]">
              {withoutEmailTouchTwins(pages.items).map((h) => (
                <li key={h.id} data-history-row={h.kind} className="flex min-w-0 flex-col gap-0.5 p-2.5 text-[13px]">
                  <span className="flex flex-wrap items-center gap-1.5">{historyEmailId(h)
                    ? <button type="button" data-history-email="" onClick={() => openThread(historyEmailId(h))} className={`text-left font-bold text-[var(--a-ink)] hover:underline ${FOCUS}`}>{emailRowWhat(h)}</button>
                    : <b className="text-[var(--a-ink)]">{historyWhat(h)}</b>}<span className="text-[var(--a-text2)]">{h.who} · {new Date(h.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>{h.pipeline && <Chip>{h.pipeline}</Chip>}</span>
                  {/* #4847 P6: an edit's detail is the audit metadata (an object); only words are shown, never an object (it crashed the card). */}
                  {!h.call && historyDetail(h) && <span className="break-words text-[var(--a-text2)]">{historyDetail(h)}</span>}
                  {/* #4847 P9: a WhatsApp message opens its chat; never a raw message id. */}
                  {h.kind === "touch" && h.channel === "whatsapp" && !h.call && <a href="#/messages?tab=whatsapp" className={`self-start text-[12.5px] font-semibold underline ${FOCUS}`}>Open chat</a>}
                  {/* #4847 M38: an email opens its whole thread beside the card. */}
                  {historyEmailId(h) && <button type="button" data-history-open-thread="" onClick={() => openThread(historyEmailId(h))} className={`self-start text-[12.5px] font-semibold underline ${FOCUS}`}>Open thread</button>}
                  {h.call && <CallRow call={h.call} onChanged={() => load()} />}
                  {/* #4847 S41.9: a review can be put back later, from History. */}
                  {h.review_id && <span><ReviewUndoButton recordId={recordId} pipeline={h.pipeline && h.pipeline !== "Both" ? h.pipeline.toLowerCase() : null} name="This card" onDone={() => load()} /></span>}
                </li>
              ))}
            </ol>
          )}
      {pages.next && <button type="button" onClick={() => load(pages.next)} className={`min-h-11 self-start rounded-lg border border-[var(--a-line)] px-3 text-[13px] font-semibold ${FOCUS}`}>Older</button>}
    </section>
  );
}

/** Seth 11 Dec: ICP and owners live in the card header. The ICP chip and the owner faces each open a small menu. */
export function HeaderOwnersIcp({ record, pipeline, def, config, team: people, onChanged, part = "meta" }) {
  const [tick, setTick] = useState(0);
  const pipes = usePipelines(record.id, tick);
  const row = useMemo(() => (pipes.rows || []).find((r) => r.pipeline === pipeline) || null, [pipes.rows, pipeline]);
  const [sheet, setSheet] = useState(null);
  const [pick, setPick] = useState("");
  const [newIcp, setNewIcp] = useState("");
  const owners = (record.owners || []).map((o) => (typeof o === "string" ? o : o.email));
  const icps = def?.icps || [];
  const team = (config?.team || []).filter((t) => t.status === "active");
  const main = row?.main_owner || owners[0];
  const icpLabel = row?.main_icp ? icps.find((i) => i.id === row.main_icp)?.label || row.main_icp : "";
  const nameOf = (e) => team.find((t) => t.email === e)?.display_name || e.split("@")[0];
  // Seth 11 Dec: tell the Grade box an ICP changed, so it loads that ICP's questions.
  const run = async (task) => { try { await task(); setSheet(null); setTick((n) => n + 1); onChanged?.(); window.dispatchEvent(new CustomEvent("crm:icp-changed", { detail: { recordId: record.id } })); return ""; } catch (e) { return errorWords(e); } };
  const ITEM = `flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-[var(--gray-50)] ${FOCUS}`;
  const other = pipeline === "hosts" ? "creators" : "hosts";
  const otherRow = (pipes.rows || []).find((r) => r.pipeline === other) || null;
  const otherDef = config?.pipelines?.[other];
  const [addStage, setAddStage] = useState("");
  const PILL = `inline-flex h-6 items-center whitespace-nowrap rounded-full border px-2 text-[12px] font-semibold ${FOCUS}`;
  return (
    <>
      {part === "meta" && (<>
      {row?.parked_until && <span className={`${PILL} border-transparent bg-[var(--color-warning-50)] text-[var(--color-warning-700)]`}>Parked until {shortDate(row.parked_until)}</span>}
      {row?.review_state === "needs_review" && <span data-header-review="" data-help={`This card came over from the old Work board as ${row.legacy_label || row.legacy_stage}. A person confirms or changes its stage in Work › Review; until then it keeps the old stage.`} className={`${PILL} border-dashed border-[var(--gray-300)] font-medium text-[var(--color-text-tertiary)]`}>Stage to confirm</span>}
      {row?.review_state === "reviewed" && <ReviewUndoButton recordId={record.id} pipeline={pipeline} name={record.name} oldLabel={row.legacy_label || row.legacy_stage} onDone={() => { setTick((n) => n + 1); onChanged?.(); }} />}
      {otherRow ? (
        <span data-header-other-pipeline="" data-help={`This card is also in ${PIPE_WORDS[other]}, at this stage. One card, one History; each pipeline has its own stage and automations.`} className={`${PILL} border-[var(--gray-300)] text-[var(--color-text-secondary)]`}>{PIPE_WORDS[other]} · {otherRow.stage_label}</span>
      ) : otherDef ? (
        <button type="button" data-header-add-pipeline="" data-help={`Add this card to ${PIPE_WORDS[other]} as well, for example when a host also creates content. It keeps one History.`} onClick={() => { setAddStage((otherDef.stages || []).find((st) => !st.legacy && st.kind !== "state")?.id || ""); setSheet({ kind: "add" }); }}
          className={`${PILL} border-dashed border-[var(--gray-300)] text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)]`}>+ {PIPE_WORDS[other]}</button>
      ) : null}
      <Popover label="ICP" align="left" width="w-64" dataAttr="header-icp" help="The kind of host this is (venue, promoter, party series…). It picks the grading questions, the grade cut-offs and which automations apply."
        button={icpLabel ? <span className="whitespace-nowrap">{icpLabel}</span> : <span className="whitespace-nowrap font-semibold text-[var(--color-warning-700)]">No ICP</span>}
        buttonClassName={`inline-flex h-6 items-center rounded-full border px-2 text-[12px] font-semibold ${icpLabel ? "border-[var(--gray-300)] text-[var(--color-text-secondary)]" : "border-transparent bg-[var(--color-warning-50)]"} hover:bg-[var(--gray-100)] ${FOCUS}`}>
        {(close) => (
          <div className="flex flex-col gap-0.5 p-1">
            <p className="px-2 pb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Main ICP</p>
            {icps.map((i) => (
              <button key={i.id} type="button" aria-pressed={row?.main_icp === i.id} disabled={row?.main_icp === i.id}
                onClick={() => { close(); setPick(i.id); setSheet({ kind: "icp" }); }} className={`${ITEM} disabled:font-semibold`}>
                <span className="w-3">{row?.main_icp === i.id ? "✓" : ""}</span>{i.label}
              </button>
            ))}
            <button type="button" onClick={() => { close(); setNewIcp(""); setSheet({ kind: "newicp" }); }} className={`${ITEM} font-semibold`}>+ New ICP…</button>
          </div>
        )}
      </Popover>
      </>)}
      {part === "owners" && (
      <Popover label="Owners" align="right" width="w-64" dataAttr="header-owners" help="Owners follow up on this card. The ★ main owner sends its automation emails and gets the A-lead alerts. Up to 10."
        button={<OwnerFaces emails={owners} team={people || config?.team} max={3} />}
        buttonClassName={`inline-flex min-h-7 items-center rounded-full px-1 hover:bg-[var(--gray-100)] ${FOCUS}`}>
        {(close) => (
          <div className="flex flex-col gap-0.5 p-1">
            <p className="px-2 pb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Owners · up to 10</p>
            {owners.map((e) => (
              <span key={e} className="flex items-center gap-1">
                <button type="button" title={e === main ? "Main owner" : "Make main owner"} disabled={e === main}
                  onClick={() => { close(); setSheet({ kind: "main", email: e }); }} className={`${ITEM} min-w-0 flex-1 disabled:opacity-100`}>
                  <span className="w-3 text-[var(--color-text-primary)]">{e === main ? "★" : ""}</span>
                  <span className="truncate">{nameOf(e)}</span>
                  {e === main && <span className="ml-auto text-[11.5px] text-[var(--color-text-tertiary)]">Main</span>}
                </button>
                {owners.length > 1 && (
                  <button type="button" aria-label={`Remove ${nameOf(e)}`} title="Remove"
                    onClick={() => { close(); setSheet({ kind: "remove", email: e }); }}
                    className={`grid h-9 w-9 shrink-0 place-items-center rounded-md text-[var(--color-text-tertiary)] hover:bg-[var(--gray-50)] hover:text-[var(--color-text-primary)] ${FOCUS}`}>×</button>
                )}
              </span>
            ))}
            {owners.length < 10 && (
              <button type="button" onClick={() => { close(); setPick(team.find((t) => !owners.includes(t.email))?.email || ""); setSheet({ kind: "owner" }); }} className={`${ITEM} font-semibold`}>+ Add owner</button>
            )}
          </div>
        )}
      </Popover>
      )}
      <ReasonSheet open={!!sheet}
        title={sheet?.kind === "add" ? `Add to ${PIPE_WORDS[other]}` : sheet?.kind === "owner" ? "Add an owner" : sheet?.kind === "main" ? `Make ${nameOf(sheet.email)} main owner` : sheet?.kind === "remove" ? `Remove ${nameOf(sheet.email)}` : sheet?.kind === "icp" ? "Change the main ICP" : "A new ICP"}
        saveLabel={sheet?.kind === "remove" ? "Remove" : "Save"}
        extraValid={sheet?.kind === "newicp" ? newIcp.trim().length > 1 : sheet?.kind === "owner" ? !!pick : true}
        intro={sheet?.kind === "add" ? "One card, two pipelines: it keeps one History." : sheet?.kind === "main" ? "Automation emails come from the main owner, and A-lead alerts go to them." : sheet?.kind === "icp" ? `Set to ${icps.find((i) => i.id === pick)?.label || ""}. Its rubric gives the questions and the grade.` : sheet?.kind === "remove" && sheet.email === main ? "They are the main owner, so the next owner becomes main." : ""}
        onCancel={() => setSheet(null)}
        onSave={(reason) => {
          const pipe = row?.pipeline || pipeline;
          if (sheet.kind === "add") return run(() => crm.addToPipeline(record.id, other, addStage, reason));
          if (sheet.kind === "owner") return run(() => crm.setOwnersInPipeline(record.id, pipe, [...owners, pick], main, reason));
          if (sheet.kind === "main") return run(() => crm.setOwnersInPipeline(record.id, pipe, owners, sheet.email, reason));
          if (sheet.kind === "remove") { const rest = owners.filter((o) => o !== sheet.email); return run(() => crm.setOwnersInPipeline(record.id, pipe, rest, sheet.email === main ? rest[0] : main, reason)); }
          if (sheet.kind === "icp") return run(() => crm.setIcps(record.id, pipe, [pick], pick, reason));
          return run(() => crm.createIcpAndSet(record.id, pipe, newIcp.trim(), reason));
        }}>
        {sheet?.kind === "owner" && <select aria-label="Teammate" value={pick} onChange={(e) => setPick(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)]">{team.filter((t) => !owners.includes(t.email)).map((t) => <option key={t.email} value={t.email}>{t.display_name || t.email}</option>)}</select>}
        {sheet?.kind === "add" && <label className="flex flex-col gap-1 text-[13px] font-semibold">Starting stage<select value={addStage} onChange={(e) => setAddStage(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)]">{(otherDef?.stages || []).filter((st) => !st.legacy && st.kind !== "state").map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}</select></label>}
        {sheet?.kind === "newicp" && <input aria-label="Name of the ICP" value={newIcp} maxLength={60} onChange={(e) => setNewIcp(e.target.value)} placeholder="Name of the ICP" className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2" />}
      </ReasonSheet>
    </>
  );
}

/** Seth 11 Dec: a stage move from the card header always asks first, and says what it will start. */
export function StageMoveConfirm({ ask, record, pipeline, def, onConfirm, onCancel, onMovedQuietly }) {
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    let live = true;
    if (!ask) { setPreview(null); return undefined; } // eslint-disable-line react-hooks/set-state-in-effect
    setPreview({ loading: true });
    if (pipeline !== "hosts" && pipeline !== "creators") { setPreview({}); return undefined; }
    crm.previewMove(record.id, pipeline, ask.to).then((p) => { if (live) setPreview(p || {}); }, () => { if (live) setPreview({}); });
    return () => { live = false; };
  }, [ask?.to, ask?.tick, record.id, pipeline]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ask) return null;
  const label = (def?.stages || []).find((st) => st.id === ask.to)?.label || ask.to;
  const from = (def?.stages || []).find((st) => st.id === record.stage)?.label || record.stage;
  const starts = preview?.starts || [];
  if (preview?.proof_missing) {
    return <ReasonSheet open needReason={false} title="Log it first" saveLabel="OK" intro={proofIntro(record.name, { ...preview, to_label: label, contacted_label: (def?.stages || []).find((s) => s.id === "contacted")?.label }, { after: "Log it, then move it." })} onCancel={onCancel} onSave={async () => { onCancel(); return ""; }} />;
  }
  return (
    <ReasonSheet open needReason={false} title={`Move to ${label}?`} saveLabel={preview?.loading ? "Checking…" : "Move"}
      intro={preview?.loading ? `${from} → ${label}` : `${from} → ${label}. ${starts.length ? starts.map((st) => `This starts ${st.name}${st.first ? ` (${st.first})` : ""}.`).join(" ") : "No automations start."}`}
      extraValid={!preview?.loading} onCancel={onCancel}
      onSave={async () => { onConfirm(ask.to); return ""; }}>
      {starts.length > 0 && (
        <button type="button" onClick={async () => {
          try { await crm.moveInPipeline(record.id, pipeline, ask.to, { reason: null, expectedFrom: record.stage, skipAutomations: true }); announceNextUpChange(); onMovedQuietly?.(); }
          catch { onConfirm(ask.to); }
        }} className={`h-11 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Move without automations</button>
      )}
    </ReasonSheet>
  );
}

/**
 * Seth 12 Dec: Call, WhatsApp and Email as three icons in the card header.
 * Call dials the card's first phone (and copies it, for PressOne); WhatsApp opens their chat in a new tab;
 * Email opens the card email sheet (rich editor, From picker, Preview; sent through Gmail and tracked here).
 */
export function HeaderContactIcons({ record, pipeline, onChanged }) {
  const [mail, setMail] = useState("");
  const ids = Array.isArray(record?.identifiers) ? record.identifiers : [];
  const phone = ids.find((i) => i.kind === "phone")?.value || "";
  const email = ids.find((i) => i.kind === "email")?.value || "";
  const digits = phone.replace(/[^\d+]/g, "");
  const icon = `inline-flex h-8 w-8 items-center justify-center rounded-lg max-sm:h-11 max-sm:w-11 ${FOCUS}`;
  const on = `${icon} text-[var(--color-text-primary)] hover:bg-[var(--gray-100)]`;
  const off = `${icon} cursor-not-allowed text-[var(--color-text-tertiary)] opacity-40`;
  return (
    <>
      {phone
        ? <a href={`tel:${digits}`} data-contact-icon="call" aria-label={`Call ${phone}`} data-help={`Call ${phone}. The number is also copied, to paste into PressOne.`} onClick={() => { navigator.clipboard?.writeText(phone).catch(() => {}); }} className={`${icon} bg-[var(--a-acc)] text-[var(--a-ink)] hover:opacity-90`}><Phone aria-hidden="true" className="h-4 w-4" /></a>
        : <span aria-disabled="true" data-contact-icon="call" aria-label="Call" data-help="No phone number on the card." className={off}><Phone aria-hidden="true" className="h-4 w-4" /></span>}
      {phone
        ? <a href={newMessageHash(digits, record.id)} data-contact-icon="whatsapp" aria-label="WhatsApp" data-help={`Message ${phone} on WhatsApp from Admin: pick Mingla US or Mingla Nigeria.`} className={on}><MessageCircle aria-hidden="true" className="h-4 w-4" /></a>
        : <span aria-disabled="true" data-contact-icon="whatsapp" aria-label="WhatsApp" data-help="No phone number on the card." className={off}><MessageCircle aria-hidden="true" className="h-4 w-4" /></span>}
      {email
        ? <button type="button" data-contact-icon="email" data-card-email-open="" aria-label={`Email ${email}`} data-help={`Write to ${email}. It sends from your Gmail and is tracked on this card.`} onClick={() => setMail(email)} className={on}><Mail aria-hidden="true" className="h-4 w-4" /></button>
        : <span aria-disabled="true" data-contact-icon="email" aria-label="Email" data-help="No email on the card." className={off}><Mail aria-hidden="true" className="h-4 w-4" /></span>}
      <CardEmailSheet open={!!mail} recordId={record.id} pipeline={pipeline} email={mail} name={record.name} onClose={() => setMail("")} onSent={onChanged} />
    </>
  );
}
