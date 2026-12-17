// Issue #4847 S8 (M55) — Next up › Needs an outcome: every demo linked to a card whose end time has passed with no
// outcome (mine: cards I own; team: everyone's), newest first, so the team can say how each went. Set outcome opens the
// same three choices as the card. Read from demo_outcome_needing; nothing is back-filled by itself.
import { useCallback, useEffect, useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { useToast } from "../../context/ToastContext";
import { announceNextUpChange } from "../../hooks/useNextUp";
import { Box, FOCUS, LateSkeleton } from "./WorkKit";
import { DemoOutcomeSheet } from "./DemoOutcomeSheet";

const when = (iso, zone) => {
  const t = Date.parse(iso || "");
  return Number.isNaN(t) ? "" : new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(t);
};

export function NeedsOutcomeList({ scope = "mine", zone = "Africa/Lagos", onOpen }) {
  const { addToast } = useToast();
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [setFor, setSetFor] = useState(null);
  const load = useCallback(() => {
    let live = true;
    crm.fetchDemosNeedingOutcome(scope).then((d) => live && setState({ data: d, error: null, loading: false }), (e) => live && setState({ data: null, error: e, loading: false }));
    return () => { live = false; };
  }, [scope]);
  useEffect(() => load(), [load]);
  const items = state.data?.items || [];
  return (
    <div data-needs-outcome="" className="min-w-0">
      <Box id="next-needs-outcome" title={scope === "team" ? "Needs an outcome · team" : "Needs an outcome · mine"} count={state.loading && !state.data ? null : items.length}>
        {state.loading && !state.data ? <LateSkeleton rows={3} label="Loading demos with no outcome" />
          : state.error ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 px-3 py-4 text-[14px] text-[var(--a-text2)]">
              Couldn’t load the demos. {errorWords(state.error)}
              <button type="button" onClick={() => { setState((s) => ({ ...s, loading: true, error: null })); load(); }} className={`h-9 rounded-lg border border-[var(--a-line)] px-3 text-[13px] font-semibold text-[var(--a-ink)] ${FOCUS}`}>Try again</button>
            </p>
          ) : items.length === 0 ? (
            <p className="px-3 py-4 text-[14px] text-[var(--a-text2)]">Every past demo has an outcome. Nice.</p>
          ) : items.map((it) => (
            <div key={it.booking_id} data-needs-outcome-row="" className="flex min-h-12 min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
              <button type="button" onClick={() => onOpen?.({ record_id: it.record_id, pipeline: "hosts", name: it.name })}
                className={`min-w-0 flex-1 basis-[12rem] break-words text-left font-semibold text-[var(--a-ink)] underline-offset-2 hover:underline ${FOCUS}`}>{it.name}</button>
              <span className="text-[var(--a-text2)]">Demo {when(it.call_at, zone)} · {it.stage_label || it.stage}{it.owner_name ? ` · ${it.owner_name}` : " · no owner"}</span>
              <button type="button" data-set-outcome="" onClick={() => setSetFor(it)}
                className={`h-8 shrink-0 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-3 text-[12.5px] font-semibold text-[var(--a-panel)] max-sm:h-11 ${FOCUS}`}>Set outcome</button>
            </div>
          ))}
      </Box>
      <DemoOutcomeSheet open={!!setFor} bookingId={setFor?.booking_id} name={setFor?.name || ""} onClose={() => setSetFor(null)}
        onSaved={(w) => { setSetFor(null); load(); announceNextUpChange(); addToast({ variant: "success", title: `Outcome set: ${w}` }); }} />
    </div>
  );
}
