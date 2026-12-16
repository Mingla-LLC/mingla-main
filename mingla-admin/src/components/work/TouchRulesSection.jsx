// Issue #4847 S8 (M55) — Work › Settings › Calls › Touches: after how many touches with no reply "mark Lost?" is
// suggested (6), how many more touches a dismissal waits (3), and the senders whose mail is an automatic reply
// (out of office, tickets, meeting recaps), one pattern per line. The owner, an admin or the team lead may change
// them, always with a reason (kept in the audit and the ops log). Nothing here ever moves a card to Lost.
import { useEffect, useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { touchRulesPatch } from "../../lib/touchesModel";
import { useToast } from "../../context/ToastContext";
import { Box, FOCUS, LateSkeleton, ReasonSheet, ScreenError } from "./WorkKit";

const INPUT = "h-11 w-24 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] tabular-nums";

export function TouchRulesSection() {
  const { addToast } = useToast();
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [form, setForm] = useState({ lost_after: 6, snooze_touches: 3, senders: "" });
  const [ask, setAsk] = useState(null);
  const [problem, setProblem] = useState("");
  const load = () => {
    crm.fetchTouchRules().then((d) => {
      setState({ data: d, error: null, loading: false });
      const c = d?.config || {};
      setForm({ lost_after: c.lost_after ?? 6, snooze_touches: c.snooze_touches ?? 3, senders: (c.auto_reply?.senders || []).join("\n") });
    }, (e) => setState({ data: null, error: e, loading: false }));
  };
  useEffect(load, []);
  if (state.loading && !state.data) return <LateSkeleton label="Loading the touch rules" />;
  if (state.error) return <ScreenError title="Couldn’t load the touch rules" error={state.error} onRetry={() => { setState((s) => ({ ...s, loading: true, error: null })); load(); }} />;
  const cfg = state.data?.config || {};
  const can = !!state.data?.can_edit;
  const review = () => {
    const { patch, problem: p } = touchRulesPatch(form, cfg);
    setProblem(p && p !== "Nothing changed." ? p : "");
    if (patch) setAsk(patch);
    else if (p === "Nothing changed.") addToast({ variant: "info", title: "Nothing changed" });
  };
  return (
    <div data-touch-rules="" className="min-w-0">
      <Box title="Touches">
        <p className="p-3 text-[12.5px] text-[var(--a-text2)]">
          Every call, email and WhatsApp message to a host is one touch; a reply resets the count. Touches count from{" "}
          {cfg.counting_since ? new Date(cfg.counting_since).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "the day this was switched on"}.
          After this many with no reply, the card's next action asks “mark Lost?”. A person always decides.
        </p>
        <label className="flex min-w-0 flex-wrap items-center gap-3 p-3 text-[14px] font-semibold text-[var(--a-ink)]">
          <span className="min-w-[12rem] flex-1">Suggest Lost after<span className="block text-[12.5px] font-normal text-[var(--a-text2)]">Touches with no reply (2 to 30).</span></span>
          <input type="number" min={2} max={30} data-lost-after="" disabled={!can} value={form.lost_after} onChange={(e) => setForm({ ...form, lost_after: e.target.value })} className={INPUT} />
        </label>
        <label className="flex min-w-0 flex-wrap items-center gap-3 p-3 text-[14px] font-semibold text-[var(--a-ink)]">
          <span className="min-w-[12rem] flex-1">“Not yet” waits<span className="block text-[12.5px] font-normal text-[var(--a-text2)]">More touches before it asks again (1 to 20).</span></span>
          <input type="number" min={1} max={20} data-snooze-touches="" disabled={!can} value={form.snooze_touches} onChange={(e) => setForm({ ...form, snooze_touches: e.target.value })} className={INPUT} />
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 p-3 text-[14px] font-semibold text-[var(--a-ink)]">
          Automatic reply senders
          <span className="text-[12.5px] font-normal text-[var(--a-text2)]">Mail from these never counts as a reply (one pattern per line). Out-of-office headers are always read.</span>
          <textarea data-auto-senders="" rows={4} disabled={!can} value={form.senders} onChange={(e) => setForm({ ...form, senders: e.target.value })}
            className="min-h-24 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] p-2 font-mono text-[12.5px] font-normal" />
        </label>
        <div className="flex min-w-0 flex-wrap items-center gap-2 p-3">
          {problem && <p role="alert" className="flex-1 text-[13px] text-[var(--color-error-700)]">{problem}</p>}
          {state.data?.updated_by_name && <span className="flex-1 text-[12.5px] text-[var(--a-text2)]">Last changed by {state.data.updated_by_name}</span>}
          {can ? <button type="button" data-save-touch-rules="" onClick={review} className={`ml-auto h-11 rounded-lg bg-[var(--a-ink)] px-4 text-[13px] font-semibold text-[var(--a-panel)] ${FOCUS}`}>Save…</button>
            : <span className="ml-auto text-[12.5px] text-[var(--a-text2)]">Only the owner, an admin or the team lead can change these.</span>}
        </div>
      </Box>
      <ReasonSheet open={!!ask} title="Change the touch rules" saveLabel="Save" intro="Say why. The reason is kept with the change."
        onCancel={() => setAsk(null)}
        onSave={async (reason) => {
          try { await crm.setTouchRules(ask, reason); setAsk(null); load(); addToast({ variant: "success", title: "Touch rules saved" }); return ""; }
          catch (e) { return errorWords(e); }
        }} />
    </div>
  );
}
