// Issue #4847 S4.1 — Team dashboard › Weekly call targets. Pick a person, see
// their target and this week's calls (crm_calls_list), and change the target
// with a reason (outreach_call_target_set). Calls on Work reads the same number.
import { useState } from "react";
import { useCrmConfig } from "../../hooks/useCrmConfig";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { Box, FOCUS, ReasonSheet } from "./WorkKit";

export function CallTargets() {
  const cfg = useCrmConfig();
  const { addToast } = useToast();
  const team = cfg.config?.team || [];
  const [who, setWho] = useState("");
  const email = who || team[0]?.email || "";
  const read = useOpsPoll(() => (email ? crm.fetchCalls("team", email, null) : Promise.resolve(null)), { key: `call-target|${email}`, intervalMs: 300_000, enabled: !!email });
  const week = read.data?.week || null;
  const [target, setTarget] = useState("");
  const [saving, setSaving] = useState(false);
  if (!team.length) return null;
  const value = target === "" ? String(week?.target ?? 60) : target;
  return (
    <Box title="Weekly call targets">
      <div data-call-targets="" className="flex flex-wrap items-end gap-3 p-3 text-[13px]">
        <label className="flex flex-col gap-1 font-semibold">Person
          <select value={email} onChange={(e) => { setWho(e.target.value); setTarget(""); }} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal">
            {team.map((t) => <option key={t.email} value={t.email}>{t.display_name || t.email}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-semibold">Calls a week
          <input data-call-target="" type="number" min={1} max={1000} value={value} onChange={(e) => setTarget(e.target.value)} className="min-h-11 w-28 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal tabular-nums" />
        </label>
        <span className="pb-3 text-[var(--a-text2)]">{week ? `${week.done ?? 0} of ${week.target ?? 60} this week` : read.loading ? "Loading…" : ""}</span>
        <button type="button" data-save-call-target="" disabled={!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > 1000 || String(week?.target) === value}
          onClick={() => setSaving(true)} className={`min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 font-semibold disabled:opacity-50 ${FOCUS}`}>Save target…</button>
      </div>
      <ReasonSheet open={saving} title="Change the weekly call target" saveLabel="Save" onCancel={() => setSaving(false)}
        onSave={async (reason) => {
          try { await crm.setCallTarget(email, Number(value), reason); setSaving(false); setTarget(""); read.refetch({ quiet: true }); addToast({ variant: "success", title: `Target set to ${value} calls a week` }); return ""; }
          catch (e) { return errorWords(e); }
        }} />
    </Box>
  );
}
