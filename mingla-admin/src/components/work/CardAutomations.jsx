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
  const read = useOpsPoll(() => crm.fetchAutomationSends(null, recordId, 50), { key: `card-sends|${recordId}`, intervalMs: 120_000 });
  const rows = Array.isArray(read.data) ? read.data : read.data?.sends || [];
  if (read.loading) return <p role="status" className="p-3 text-[13px]">Loading…</p>;
  if (read.error) return <p className="p-3 text-[13px] text-[var(--a-text2)]">{errorWords(read.error)}</p>;
  const waiting = rows.filter((r) => ["scheduled", "held", "sending"].includes(r.status)).sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)));
  const sent = rows.filter((r) => r.status === "sent");
  const byAuto = [...new Map(waiting.map((r) => [r.automation_id || r.automation || r.kind, r])).values()];
  return (
    <div data-card-automations="" className="flex flex-col">
      {byAuto.length === 0 && <p className="p-3 text-[13px] text-[var(--a-text2)]">Nothing is running on this card.</p>}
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
