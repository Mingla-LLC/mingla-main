// Issue #4847 S6.7, S23.20, S16.2 — two sections of the host card.
//
// Automation: what is running on this card (the automations with a send
// waiting or held), the next send and when, and each email it already got with
// opened and clicked; Open automation goes to the builder (S23.23).
// Demo steps: Take the demo, Confirm the booking, Build their page first (A),
// Reconfirm 1 hour before, Set the outcome. Each ticks itself when the host
// confirms in the reminder email; a person can tick one, with a reason.
import { useState } from "react";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { Chip, FOCUS, ReasonSheet } from "./WorkKit";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

export function CardAutomations({ recordId }) {
  const { addToast } = useToast();
  const read = useOpsPoll(() => crm.fetchAutomationSends(null, recordId, 50), { key: `card-sends|${recordId}`, intervalMs: 120_000 });
  // #4847 P6 (S6.7, S23.20): the runs on this card, each with Pause, Skip the next email and Stop.
  const runs = useOpsPoll(() => crm.fetchCardRuns(recordId), { key: `card-runs|${recordId}`, intervalMs: 120_000 });
  const [ask, setAsk] = useState(null);   // {run, action}
  const rows = Array.isArray(read.data) ? read.data : read.data?.sends || [];
  const runRows = Array.isArray(runs.data) ? runs.data : [];
  if (read.loading) return <p role="status" className="p-3 text-[13px]">Loading…</p>;
  if (read.error) return <p className="p-3 text-[13px] text-[var(--a-text2)]">{errorWords(read.error)}</p>;
  const waiting = rows.filter((r) => ["scheduled", "held", "sending"].includes(r.status)).sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)));
  const sent = rows.filter((r) => r.status === "sent");
  const runAutos = new Set(runRows.map((r) => r.automation_id));
  const byAuto = [...new Map(waiting.filter((r) => !runAutos.has(r.automation_id)).map((r) => [r.automation_id || r.automation || r.kind, r])).values()];
  const act = async (run, action, reason = null) => {
    try {
      await crm.actOnCardRun(run.run_id, action, { days: 7, reason });
      runs.refetch({ quiet: true }); read.refetch({ quiet: true });
      addToast({ variant: "success", title: { pause: "Paused for 7 days", resume: "Running again", skip: "Next email skipped", stop: "Stopped on this card" }[action] });
      return "";
    } catch (e) { return errorWords(e); }
  };
  return (
    <div data-card-automations="" className="flex flex-col">
      {runRows.length === 0 && byAuto.length === 0 && <p className="p-3 text-[13px] text-[var(--a-text2)]">Nothing is running on this card.</p>}
      {runRows.map((r) => (
        <div key={r.run_id} data-card-run={r.run_id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1 break-words"><b>{r.automation}</b>{r.next ? ` · next ${r.next.subject ? `“${r.next.subject}”` : "email"} ${when(r.next.due_at)}` : " · nothing waiting"}</span>
          {r.paused_until && <Chip tone="due">Paused until {when(r.paused_until)}</Chip>}
          {r.next?.status === "held" && <Chip tone="due">Held: a field is blank</Chip>}
          {r.paused_until
            ? <button type="button" data-run-act="resume" onClick={async () => { const f = await act(r, "resume"); if (f) addToast({ variant: "error", title: "Not resumed", description: f }); }} className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>Resume</button>
            : <button type="button" data-run-act="pause" onClick={async () => { const f = await act(r, "pause"); if (f) addToast({ variant: "error", title: "Not paused", description: f }); }} className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>Pause 7 days</button>}
          {r.next && <button type="button" data-run-act="skip" onClick={() => setAsk({ run: r, action: "skip" })} className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>Skip next…</button>}
          <button type="button" data-run-act="stop" onClick={() => setAsk({ run: r, action: "stop" })} className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>Stop…</button>
          {r.automation_id && <a href={`#/automations?id=${r.automation_id}`} className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 py-1.5 text-[12.5px] font-semibold ${FOCUS}`}>Open automation</a>}
        </div>
      ))}
      {byAuto.map((r) => (
        <div key={r.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1 break-words"><b>{r.automation || "Booking reminder"}</b> · next {r.subject ? `“${r.subject}”` : "send"} {when(r.due_at)}</span>
          {r.status === "held" && <Chip tone="due">Held: a field is blank</Chip>}
          {r.automation_id && <a href={`#/automations?id=${r.automation_id}`} className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 py-1.5 text-[12.5px] font-semibold ${FOCUS}`}>Open automation</a>}
        </div>
      ))}
      {sent.length > 0 && (
        <div className="px-3 pb-3 pt-1 text-[12.5px] text-[var(--a-text2)]">
          Sent so far: {sent.map((r) => `${r.subject || r.automation}${r.opened ? " (opened" + (r.clicked ? ", clicked)" : ")") : ""}`).join(" · ")}
        </div>
      )}
      <ReasonSheet open={!!ask} title={ask?.action === "skip" ? `Skip the next email of “${ask?.run?.automation || ""}”` : `Stop “${ask?.run?.automation || ""}” on this card`}
        saveLabel={ask?.action === "skip" ? "Skip it" : "Stop it"}
        intro={ask?.action === "skip" ? "Only the next email is skipped; the rest still go." : "Nothing more from this automation goes to this card. It is logged in History."}
        onCancel={() => setAsk(null)} onSave={async (reason) => { const f = await act(ask.run, ask.action, reason); if (!f) setAsk(null); return f; }} />
    </div>
  );
}

export function DemoSteps({ recordId }) {
  const { addToast } = useToast();
  const read = useOpsPoll(() => crm.fetchDemoSteps(recordId), { key: `demo-steps|${recordId}`, intervalMs: 120_000 });
  const [tick, setTick] = useState(null);
  const steps = Array.isArray(read.data) ? read.data : [];
  if (read.loading) return <p role="status" className="p-3 text-[13px]">Loading…</p>;
  if (read.error) return <p className="p-3 text-[13px] text-[var(--a-text2)]">{errorWords(read.error)}</p>;
  return (
    <div data-demo-steps="" className="flex flex-col">
      {steps.length === 0 && <p className="p-3 text-[13px] text-[var(--a-text2)]">No demo booked yet. Its steps show here once a booking is linked.</p>}
      {steps.map((s) => (
        <div key={s.id} data-demo-step={s.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
          <span aria-hidden="true" className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border-[1.5px] border-[var(--a-ink)] text-[11px] font-bold ${s.done ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : ""}`}>{s.done ? "✓" : ""}</span>
          <span className={`min-w-0 flex-1 break-words ${s.done ? "text-[var(--a-text2)] line-through" : ""}`}>{s.title}{s.due_by ? ` · by ${when(s.due_by)}` : ""}</span>
          {s.done ? <span className="text-[12px] text-[var(--a-text2)]">{s.done_by ? `Ticked by ${String(s.done_by).split("@")[0]}` : "Done"}</span>
            : <button type="button" onClick={() => setTick(s)} className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>Tick…</button>}
        </div>
      ))}
      <ReasonSheet open={!!tick} title={`Tick “${tick?.title || ""}”`} saveLabel="Tick it" onCancel={() => setTick(null)}
        onSave={async (reason) => {
          try { await crm.clearAlert(tick.id, reason); setTick(null); read.refetch({ quiet: true }); addToast({ variant: "success", title: "Step ticked" }); return ""; }
          catch (e) { return errorWords(e); }
        }} />
    </div>
  );
}
