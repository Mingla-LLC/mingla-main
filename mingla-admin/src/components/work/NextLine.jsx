// Issue #4847 M41 — the host card's Next line, from the next-action engine (crm_next_action_get).
//
// Still one line (Seth's 13 Dec ruling): the action, when it is due, who owns it, then one button that
// does the action (its own verb: Send setup, Call, Log the demo; ink, never orange). Park stays beside it.
// Overdue adds the due-orange edge and "Overdue 1 day" (never colour alone). Under the line: what closes
// it, whether the team lead was told, and Push… (a new time with a reason; an Auto task is never deleted).
// Parked: "Parked until 11 Feb · then one more round" and Unpark (and Mark Lost? when six touches made it due: final
// gate 4 P3-F5-3). No owner: "Assign it", Pick up, Assign.
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock, Flag, PauseCircle } from "lucide-react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { dueWords, leadToldWords, parkedActions, verbWords } from "../../lib/nextAction";
import { NEXT_UP_CHANGED, announceNextUpChange } from "../../hooks/useNextUp";
import { useToast } from "../../context/ToastContext";
import { askSetupSend } from "../../services/setupService";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { Chip, FOCUS, NoOwner, OwnerAvatar, shortDate } from "./WorkKit";
import { PushSheet } from "./NextUp";
import { DemoOutcomeSheet } from "./DemoOutcomeSheet";
import { LostSuggestionSheet } from "./LostSuggestionSheet";
import { TouchesLine } from "./TouchesLine";

const INK = "bg-[var(--a-ink)] text-[var(--a-panel)]";

export function useNextAction(recordId, tick = 0) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const load = useCallback(() => {
    let live = true;
    crm.fetchNextAction(recordId).then((d) => live && setState({ data: d, error: null, loading: false }), (e) => live && setState({ data: null, error: e, loading: false }));
    return () => { live = false; };
  }, [recordId]);
  useEffect(() => load(), [load, tick]);
  useEffect(() => {
    const again = () => load();
    window.addEventListener(NEXT_UP_CHANGED, again);
    return () => window.removeEventListener(NEXT_UP_CHANGED, again);
  }, [load]);
  return { ...state, reload: load };
}

export function NextLine({ record, here, onLog, onPark, onUnpark, tick = 0 }) {
  const { addToast } = useToast();
  const ws = useWorkspacePanels();
  const next = useNextAction(record.id, tick);
  const [push, setPush] = useState(null);
  const [demoFor, setDemoFor] = useState(false);
  const [lostFor, setLostFor] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const n = next.data;
  const changed = () => { next.reload(); announceNextUpChange(); };

  if (next.loading && !n) return <div data-next-step-line="" data-next-loading="" className="min-h-12 px-3 py-3 text-[13px] text-[var(--a-text2)]">Working out what's next…</div>;
  if (next.error) return <div data-next-step-line="" role="alert" className="min-h-12 px-3 py-3 text-[13px] text-[var(--a-text2)]">Couldn’t work out the next action. {errorWords(next.error)}</div>;
  if (!n?.action) return null;

  const parked = n.action === "parked" || !!here?.parked_until;
  // #4847 final gate 4 P3-F5-3: a parked card waiting on "mark Lost?" offers the decision here too (as Next up does).
  const lostDue = parkedActions(n).includes("suggest_lost");
  const noOwner = n.action === "assign";
  const due = dueWords(n.due, now, n.zone);
  const told = leadToldWords(n.lead_told, now, n.zone);
  const doIt = async () => {
    const v = n.verb;
    if (v === "send_setup") { askSetupSend(record.id); return; }
    if (v === "set_outcome" && n.meta?.booking_id) { setDemoFor(true); return; }
    if (v === "suggest_lost") { setLostFor(true); return; }
    if (v === "review_setup") { ws.open({ kind: "setup", id: record.id }); return; }
    if (v === "confirm_demo" && n.card_id) { ws.open({ kind: "card", id: n.card_id }); return; }
    if (v === "pick_up") {
      try { await crm.pickUp(record.id, "hosts"); addToast({ variant: "success", title: `${record.name} is yours` }); changed(); }
      catch (e) { addToast({ variant: "error", title: "Couldn’t pick it up", description: errorWords(e) }); }
      return;
    }
    if (v === "grade") { document.getElementById(`grade-${record.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }); return; }
    onLog?.();
  };
  const SubIcon = parked ? PauseCircle : told ? Flag : n.action === "none" ? CheckCircle2 : Clock;
  return (
    <>
      <div data-next-step-line="" data-next-action={n.action} data-overdue={due.overdue ? "" : undefined}
        className={`flex min-h-12 min-w-0 flex-wrap items-center gap-2 px-3 py-1.5 text-[13px] ${due.overdue && !parked ? "border-l-[3px] border-l-[var(--a-due)]" : ""}`}>
        <span className="min-w-0 flex-1 basis-[14rem]">
          <span className="mr-1.5 text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[var(--a-text2)]">Next</span>
          <span data-next-what="" className="font-semibold text-[var(--a-ink)]">{parked ? `Parked until ${shortDate(here?.parked_until || n.meta?.until)}` : n.what}</span>
          {parked && n.meta?.one_more_round && <span className="text-[var(--a-text2)]"> · then one more round</span>}
        </span>
        {!parked && n.action !== "none" && <span data-next-due=""><Chip tone={noOwner ? "due" : due.tone}>{noOwner ? "No owner" : due.words}</Chip></span>}
        {!parked && (n.owner ? <OwnerAvatar owner={n.owner} /> : n.action !== "none" ? <NoOwner /> : null)}
        {n.auto && !parked && n.action !== "none" && <Chip data-auto="">Auto</Chip>}
        {parked
          ? <>
              {lostDue && (
                <button type="button" data-next-do="suggest_lost" onClick={() => setLostFor(true)}
                  className={`h-8 shrink-0 whitespace-nowrap rounded-lg ${INK} px-3 text-[12.5px] font-semibold max-sm:h-11 ${FOCUS}`}>{verbWords("suggest_lost")}</button>
              )}
              <button type="button" onClick={onUnpark} className={`h-8 shrink-0 whitespace-nowrap ${lostDue ? "rounded-md px-2.5 underline-offset-2 hover:underline" : `rounded-lg ${INK} px-3`} text-[12.5px] font-semibold max-sm:h-11 ${FOCUS}`}>Unpark</button>
            </>
          : <>
              {n.action !== "none" && <button type="button" onClick={onPark} className={`h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-semibold underline-offset-2 hover:underline ${FOCUS}`}>Park</button>}
              {n.action !== "none" && (
                <button type="button" data-next-do={n.verb} data-log-call={n.verb === "call" ? "" : undefined} onClick={doIt}
                  className={`h-8 shrink-0 whitespace-nowrap rounded-lg ${INK} px-3 text-[12.5px] font-semibold max-sm:h-11 ${FOCUS}`}>{verbWords(n.verb)}</button>
              )}
            </>}
      </div>
      <p data-next-sub="" className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-[var(--a-line)] px-3 py-1.5 text-[12.5px] text-[var(--a-text2)]">
        <SubIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 break-words">
          {told ? `${n.lead?.name || "The team lead"} (team lead) was told ${told.replace(/^Lead told /, "")} · ` : ""}
          {n.pushed?.reason ? `Pushed by ${n.pushed.by}: “${n.pushed.reason}” · ` : ""}
          {n.closes}
          {n.tasks_on === false && n.auto ? " (Tasks are off: no Work card yet.)" : ""}
        </span>
        {!parked && n.action !== "none" && !noOwner && (
          <button type="button" data-next-push="" onClick={() => setPush({ ...n, record_id: record.id })} className={`h-7 shrink-0 rounded-md px-2 text-[12px] font-semibold text-[var(--a-ink)] underline-offset-2 hover:underline ${FOCUS}`}>Push…</button>
        )}
      </p>
      <TouchesLine recordId={record.id} tick={tick} zone={n.zone || "Africa/Lagos"} />
      <PushSheet item={push} onClose={() => setPush(null)} onDone={(w) => { setPush(null); changed(); addToast({ variant: "success", title: w }); }} />
      {/* #4847 S8: how the demo went (three choices, an optional note) and the six-touch "mark Lost?". */}
      <DemoOutcomeSheet open={demoFor} bookingId={n.meta?.booking_id} name={record.name} onClose={() => setDemoFor(false)}
        onSaved={(w) => { setDemoFor(false); changed(); addToast({ variant: "success", title: `Outcome set: ${w}` }); }} />
      <LostSuggestionSheet open={lostFor} recordId={record.id} name={record.name} meta={n.meta} onClose={() => setLostFor(false)}
        onDone={(w) => { setLostFor(false); changed(); addToast({ variant: "success", title: w }); }} />
    </>
  );
}
