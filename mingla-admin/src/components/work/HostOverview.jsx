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
import { CardAutomations, DemoSteps } from "./CardAutomations";
import { CallRow } from "./CallRow";
import { historyDetail, historyWhat } from "../../lib/channelsModel";
import { UploadLinkBox } from "./UploadLinkBox";
import { CalendarInput } from "@mingla/calendar-web";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as crm from "../../services/crmService";
import { CALL_OUTCOMES, errorWords } from "../../lib/crmModel";
import { useToast } from "../../context/ToastContext";
import { announceNextUpChange } from "../../hooks/useNextUp";
import { Box, Chip, FOCUS, GradeDisc, ReasonSheet, SourceChip, shortDate } from "./WorkKit";
import { OutcomeSheet } from "./OutcomeSheet";
import { CardEmailSheet } from "./CardEmailSheet";

const TOUCHES = [
  ["whatsapp", "outbound", "WhatsApp sent"],
  ["instagram_dm", "outbound", "Instagram DM"],
  ["email", "outbound", "Email"],
  ["whatsapp", "inbound", "They replied"],
];
const SCRIPT = {
  NG: "Hi, this is {me} from Mingla in Lagos. We help hosts sell tickets and take bookings in naira. Do you have two minutes?",
  US: "Hi, this is {me} with Mingla. We help hosts sell tickets and take bookings with no monthly fee. Do you have two minutes?",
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
        <ReasonSheet open needReason={false} title="Log it first" saveLabel="OK" intro={`${name} can move to ${p.to_label} once it has ${p.proof_words}. Log it below, then move it.`} onCancel={() => setAsk(null)} onSave={async () => { setAsk(null); return ""; }} />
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
  if (card.needs_icp) return <p className="p-3 text-[13px] text-[var(--a-text2)]">Pick an ICP below. Its rubric gives the questions.</p>;
  // #4847 P5: grading_card_get returns each answer as {key, source, expires_at, ...}; the optimistic update sets the key.
  const picked = (q) => (q.answer && typeof q.answer === "object" ? q.answer.key : q.answer) || null;
  const live = (card.questions || []).reduce((n, q) => n + ((q.answers || []).find((a) => a.key === picked(q))?.points || 0), 0);
  return (
    <div className="flex flex-col">
      <p className="flex flex-wrap items-center gap-2 p-3 text-[13px]">
        <GradeDisc grade={card.grade} /> <span>Score {card.score ?? live} · {card.country === "US" ? "US" : "Nigerian"} bands · rubric v{card.version}</span>
        {card.grade_source === "hand" && <Chip tone="due">Set by hand</Chip>}
        <button type="button" onClick={() => setByHand(true)} className={`ml-auto min-h-11 rounded-lg border border-[var(--a-line)] px-3 text-[13px] font-semibold ${FOCUS}`}>Grade by hand</button>
      </p>
      {(card.questions || []).map((q) => (
        <div key={q.key} data-grade-question={q.key} className="flex flex-col gap-1.5 p-3">
          <span className="text-[13.5px] font-semibold text-[var(--a-ink)]">{q.call_wording || q.form_wording}</span>
          <span className="flex flex-wrap gap-1.5">
            {(q.answers || []).map((a) => (
              <button key={a.key} type="button" aria-pressed={picked(q) === a.key} onClick={() => answer(q, a)}
                className={`min-h-11 rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold ${picked(q) === a.key ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)]"} ${FOCUS}`}>{a.shown || a.label}</button>
            ))}
          </span>
        </div>
      ))}
      <ReasonSheet open={byHand} title="Grade by hand" saveLabel={`Set ${handGrade}`} intro="The score stays as answered; the card shows it was set by hand." onCancel={() => setByHand(false)}
        onSave={async (reason) => { try { await crm.gradeByHand(recordId, pipeline, handGrade, reason); setByHand(false); await load(); onChanged(); return ""; } catch (e) { return errorWords(e); } }}>
        <span role="radiogroup" aria-label="Grade" className="flex gap-2">{["A", "B", "C"].map((g) => <label key={g} className="flex min-h-11 items-center gap-1.5 text-[14px]"><input type="radio" checked={handGrade === g} onChange={() => setHandGrade(g)} />{g}</label>)}</span>
      </ReasonSheet>
    </div>
  );
}

function OwnersIcps({ record, row, config, def, onChanged }) {
  const [sheet, setSheet] = useState(null);
  const [pick, setPick] = useState("");
  const [newIcp, setNewIcp] = useState("");
  const owners = record.owners || [];
  const icps = def?.icps || [];
  const team = (config?.team || []).filter((t) => t.status === "active");
  const main = row?.main_owner || owners[0];
  const run = async (task) => { try { await task(); setSheet(null); onChanged(); return ""; } catch (e) { return errorWords(e); } };
  const ownerEmails = owners.map((o) => (typeof o === "string" ? o : o.email));
  return (
    <div className="flex flex-col gap-2 p-3">
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12.5px] font-semibold text-[var(--a-text2)]">Owners</span>
        {ownerEmails.map((e) => (
          <button key={e} type="button" title={e === main ? "Main owner" : "Make main"} onClick={() => e !== main && setSheet({ kind: "main", email: e })}
            className={`inline-flex min-h-9 items-center rounded-full border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>{e === main ? "★ " : ""}{e.split("@")[0]}{e === main ? " main" : ""}</button>
        ))}
        <button type="button" onClick={() => { setPick(team.find((t) => !ownerEmails.includes(t.email))?.email || ""); setSheet({ kind: "owner" }); }} className={`min-h-9 rounded-full border border-dashed border-[var(--a-ink)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>+ Owner</button>
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12.5px] font-semibold text-[var(--a-text2)]">ICP</span>
        {row?.main_icp ? <Chip tone="ink">★ {icps.find((i) => i.id === row.main_icp)?.label || row.main_icp}</Chip> : <Chip tone="due">No ICP</Chip>}
        <button type="button" onClick={() => { setPick(icps[0]?.id || ""); setSheet({ kind: "icp" }); }} className={`min-h-9 rounded-full border border-dashed border-[var(--a-ink)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>{row?.main_icp ? "Change ICP" : "+ ICP"}</button>
        <button type="button" onClick={() => { setNewIcp(""); setSheet({ kind: "newicp" }); }} className={`min-h-9 rounded-full px-2 text-[12.5px] font-semibold underline ${FOCUS}`}>+ New ICP…</button>
      </span>
      <ReasonSheet open={!!sheet} title={sheet?.kind === "owner" ? "Add an owner" : sheet?.kind === "main" ? "Make main owner" : sheet?.kind === "icp" ? "Main ICP" : "A new ICP"}
        extraValid={sheet?.kind === "newicp" ? newIcp.trim().length > 1 : sheet?.kind === "main" ? true : !!pick}
        intro={sheet?.kind === "main" ? "Automation emails come from the main owner, and A-lead alerts go to them." : sheet?.kind === "icp" ? "The main ICP's rubric gives the questions and the grade; answers both rubrics share carry over." : ""}
        onCancel={() => setSheet(null)}
        onSave={(reason) => {
          const pipe = row?.pipeline || record.pipeline;
          if (sheet.kind === "owner") return run(() => crm.setOwnersInPipeline(record.id, pipe, [...ownerEmails, pick], main, reason));
          if (sheet.kind === "main") return run(() => crm.setOwnersInPipeline(record.id, pipe, ownerEmails, sheet.email, reason));
          if (sheet.kind === "icp") return run(() => crm.setIcps(record.id, pipe, [pick], pick, reason));
          return run(() => crm.createIcpAndSet(record.id, pipe, newIcp.trim(), reason));
        }}>
        {sheet?.kind === "owner" && <select value={pick} onChange={(e) => setPick(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)]">{team.filter((t) => !ownerEmails.includes(t.email)).map((t) => <option key={t.email} value={t.email}>{t.display_name || t.email}</option>)}</select>}
        {sheet?.kind === "icp" && <select value={pick} onChange={(e) => setPick(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)]">{icps.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select>}
        {sheet?.kind === "newicp" && <input value={newIcp} maxLength={60} onChange={(e) => setNewIcp(e.target.value)} placeholder="Name of the ICP" className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2" />}
      </ReasonSheet>
    </div>
  );
}

export function HostOverview({ record, pipeline, def, config, me, onChanged, onLog }) {
  const { addToast } = useToast();
  const [tick, setTick] = useState(0);
  const pipes = usePipelines(record.id, tick);
  const [sheet, setSheet] = useState(null);
  const [until, setUntil] = useState("");
  const [addStage, setAddStage] = useState("");
  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const [mail, setMail] = useState("");   // #4847 E6: the address the email sheet is open for
  const changed = () => { setTick((n) => n + 1); onChanged?.(); };
  const here = useMemo(() => (pipes.rows || []).find((r) => r.pipeline === pipeline) || null, [pipes.rows, pipeline]);
  const other = pipeline === "hosts" ? "creators" : "hosts";
  const inOther = (pipes.rows || []).some((r) => r.pipeline === other);
  const otherDef = config?.pipelines?.[other];
  const country = record.region_id ? (config?.regions || []).find((r) => r.id === record.region_id)?.country_code : null;
  const touch = async ([channel, direction, words]) => {
    try {
      await crm.logActivity(record.id, { kind: "touch", channel, direction }, crm.newRequestKey());
      addToast({ variant: "success", title: `${words} · logged`, description: direction === "inbound" ? "Emails running on this card stopped in both pipelines." : undefined });
      changed(); announceNextUpChange();
    } catch (e) { addToast({ variant: "error", title: "That wasn’t logged", description: errorWords(e) }); }
  };
  const run = async (task, done) => { try { await task(); addToast({ variant: "success", title: done }); setSheet(null); changed(); return ""; } catch (e) { return errorWords(e); } };
  return (
    <section aria-label="Overview" data-record-section="overview" data-jump="overview" className="flex min-w-0 flex-col gap-3">
      {/* S6.1a-c, S32.8: Call, WhatsApp and Email, three equal one-line buttons. */}
      <span data-contact-buttons="" className="grid grid-cols-3 gap-1.5">
        {(() => {
          const ids = Array.isArray(record.identifiers) ? record.identifiers : [];
          const phone = ids.find((i) => i.kind === "phone")?.value || "";
          const email = ids.find((i) => i.kind === "email")?.value || "";
          const digits = phone.replace(/[^\d+]/g, "");
          const btn = `inline-flex h-11 items-center justify-center whitespace-nowrap rounded-lg px-2 text-[14px] font-semibold ${FOCUS}`;
          return (
            <>
              {phone ? <a href={`tel:${digits}`} onClick={() => { navigator.clipboard?.writeText(phone).catch(() => {}); }} className={`${btn} bg-[var(--a-acc)] text-[var(--a-ink)]`}>Call</a> : <span aria-disabled="true" title="No phone number on the card" className={`${btn} border border-[var(--a-line)] opacity-50`}>Call</span>}
              {phone ? <a href={`https://wa.me/${digits.replace("+", "")}`} target="_blank" rel="noreferrer" className={`${btn} border-[1.5px] border-[var(--a-rule)]`}>WhatsApp</a> : <span aria-disabled="true" title="No phone number on the card" className={`${btn} border border-[var(--a-line)] opacity-50`}>WhatsApp</span>}
              {/* #4847 E6: Email sends through Mingla, tracked on the card (CardEmailSheet). */}
              {email ? <button type="button" data-card-email-open="" onClick={() => setMail(email)} className={`${btn} border-[1.5px] border-[var(--a-rule)]`}>Email</button> : <span aria-disabled="true" title="No email on the card" className={`${btn} border border-[var(--a-line)] opacity-50`}>Email</span>}
            </>
          );
        })()}
      </span>
      <CardEmailSheet open={!!mail} recordId={record.id} pipeline={pipeline} email={mail} name={record.name} onClose={() => setMail("")} onSent={onChanged} />
      <span data-pipeline-pills="" className="flex flex-wrap gap-1.5">
        {(pipes.rows || []).map((r) => <Chip key={r.pipeline} tone={r.pipeline === pipeline ? "ink" : "plain"}>{PIPE_WORDS[r.pipeline]} · {r.stage_label}</Chip>)}
      </span>
      <Box title="Next step">
        <div className="flex flex-wrap items-center gap-2 p-3 text-[13px]">
          <span>Next call {record.due_on ? shortDate(record.due_on) : "today"}</span>
          <Chip>{here?.call_tries ?? 0} of 6 tries</Chip>
          <SourceChip source={record.source} />
          {country && <Chip>{country === "US" ? "United States" : "Nigeria"}</Chip>}
          {here?.parked_until
            ? <button type="button" onClick={() => setSheet({ kind: "unpark" })} className={`ml-auto min-h-11 rounded-lg border border-[var(--a-line)] px-3 font-semibold ${FOCUS}`}>Unpark now</button>
            : <button type="button" onClick={() => { setUntil(""); setSheet({ kind: "park" }); }} className={`ml-auto min-h-11 rounded-lg border border-[var(--a-line)] px-3 font-semibold ${FOCUS}`}>Park…</button>}
        </div>
        {country && <p data-call-script="" className="p-3 text-[13px] italic text-[var(--a-text2)]">{(SCRIPT[country] || SCRIPT.NG).replace("{me}", (me || "").split("@")[0] || "your name")}</p>}
        <div className="flex flex-col gap-2 p-3">
          <span className="text-[12.5px] font-semibold text-[var(--a-text2)]">Call outcome</span>
          <span className="flex flex-wrap gap-1.5">
            {CALL_OUTCOMES.map((o) => (
              <button key={o.value} type="button" data-overview-outcome={o.value} onClick={() => (o.value === "not_interested" || o.value === "wrong_number" ? onLog?.(o.value) : setOutcomeOpen(o.value))}
                className={`min-h-11 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[12.5px] font-semibold ${FOCUS}`}>{o.label}</button>
            ))}
          </span>
          <span className="flex flex-wrap gap-1.5">
            {TOUCHES.map((t) => <button key={t[2]} type="button" data-touch={t[2]} onClick={() => touch(t)} className={`min-h-11 rounded-full border border-[var(--a-line)] px-3 text-[12.5px] font-semibold ${FOCUS}`}>{t[2]}</button>)}
          </span>
        </div>
      </Box>
      <Box title="Pipelines" action={!inOther && otherDef ? <button type="button" onClick={() => { setAddStage(otherDef.stages?.[0]?.id || ""); setSheet({ kind: "add" }); }} className={`h-8 rounded-md bg-[var(--a-panel)] px-2.5 text-[12.5px] font-semibold text-[var(--a-ink)] ${FOCUS}`}>+ Add to {PIPE_WORDS[other]}</button> : null}>
        {pipes.error ? <p className="p-3 text-[13px]">{errorWords(pipes.error)}</p> : !pipes.rows ? <p role="status" className="p-3 text-[13px]">Loading…</p> : pipes.rows.map((r) => (
          <StageRow key={r.pipeline} row={r} def={config?.pipelines?.[r.pipeline]} recordId={record.id} name={record.name} onChanged={changed} />
        ))}
      </Box>
      <Box title="Grade"><GradeBox recordId={record.id} pipeline={pipeline} onChanged={changed} /></Box>
      {/* #4847 S6.7, S23.20: what is running on this card; S16.2: the demo steps. */}
      <Box title="Automation"><CardAutomations recordId={record.id} /></Box>
      <Box title="Demo steps"><DemoSteps recordId={record.id} /></Box>
      {pipeline === "hosts" && <UploadLinkBox record={record} />}
      <Box title="Owners and ICP"><OwnersIcps record={record} row={here} config={config} def={def} onChanged={changed} /></Box>
      <OutcomeSheet open={!!outcomeOpen} row={{ ...record, record_id: record.id }} onClose={() => setOutcomeOpen(false)} onLogged={changed} onOpenCard={() => onLog?.()} />
      <ReasonSheet open={!!sheet} title={sheet?.kind === "park" ? `Park in ${PIPE_WORDS[pipeline]}` : sheet?.kind === "unpark" ? "Unpark now" : `Add to ${PIPE_WORDS[other]}`}
        saveLabel={sheet?.kind === "park" ? "Park" : sheet?.kind === "unpark" ? "Unpark" : "Add"}
        intro={sheet?.kind === "park" ? "The card keeps its stage and comes back on the return date (90 days if you leave it empty)." : sheet?.kind === "add" ? "One card, two pipelines: it keeps one History." : ""}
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

const HISTORY_FILTERS = [["all", "All"], ["calls_messages", "Calls and messages"], ["changes", "Changes"], ["emails", "Emails"], ["automations", "Automations"]];

export function HistorySection({ recordId, tick, embedded = false }) {
  const [filter, setFilter] = useState("all");
  const [pipe, setPipe] = useState(null);
  const [pages, setPages] = useState({ items: [], next: null, error: null, loading: true });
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
      <span role="group" aria-label="Filter history" className="flex flex-wrap gap-1">
        {HISTORY_FILTERS.map(([k, w]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className={`min-h-9 rounded-full border px-2.5 text-[12px] font-semibold ${filter === k ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)]"} ${FOCUS}`}>{w}</button>)}
        {[[null, "Both"], ["hosts", "Hosts"], ["creators", "Creators"]].map(([k, w]) => <button key={w} type="button" aria-pressed={pipe === k} onClick={() => setPipe(k)} className={`min-h-9 rounded-full border px-2.5 text-[12px] font-semibold ${pipe === k ? "border-[var(--a-ink)]" : "border-transparent"} ${FOCUS}`}>{w}</button>)}
      </span>
      {pages.error ? <p role="alert" className="text-[13px]">History couldn’t load. {errorWords(pages.error)} <button type="button" className="underline" onClick={() => load()}>Try again</button></p>
        : pages.loading ? <p role="status" className="text-[13px]">Loading history…</p>
          : pages.items.length === 0 ? <p className="text-[13px] text-[var(--a-text2)]">Nothing logged yet.</p> : (
            <ol className="flex flex-col divide-y divide-[var(--a-line)] rounded-[10px] border-[1.5px] border-[var(--a-rule)]">
              {pages.items.map((h) => (
                <li key={h.id} data-history-row={h.kind} className="flex min-w-0 flex-col gap-0.5 p-2.5 text-[13px]">
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[var(--a-ink)]">{historyWhat(h)}</b><span className="text-[var(--a-text2)]">{h.who} · {new Date(h.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>{h.pipeline && <Chip>{h.pipeline}</Chip>}</span>
                  {/* #4847 P6: an edit's detail is the audit metadata (an object); only words are shown, never an object (it crashed the card). */}
                  {!h.call && historyDetail(h) && <span className="break-words text-[var(--a-text2)]">{historyDetail(h)}</span>}
                  {/* #4847 P9: a WhatsApp message opens its chat; never a raw message id. */}
                  {h.kind === "touch" && h.channel === "whatsapp" && !h.call && <a href="#/messages?tab=whatsapp" className={`self-start text-[12.5px] font-semibold underline ${FOCUS}`}>Open chat</a>}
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
