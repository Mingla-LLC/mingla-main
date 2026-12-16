// Issue #4847 S10 — Work › Settings › Call schedule: "Review tool lead" for new free-tool cards.
// Every free-tool report with an email or phone makes or matches a card. Off (the default), a new tool card raises
// no task, so Next up is not flooded. On, each new tool card gets one low-priority "Review tool lead" task. Only the
// owner or an admin changes it, always with a reason (tool_cards_settings_set); turning it on is Seth's call.
import { useState } from "react";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { Box, Chip, FOCUS, LateSkeleton, ReasonSheet, ScreenError } from "./WorkKit";

export function ToolCardsSetting() {
  const { addToast } = useToast();
  const read = useOpsPoll(() => crm.fetchToolCardsSettings(), { key: "tool-cards-settings", intervalMs: 120_000 });
  const [asking, setAsking] = useState(null);   // true: turn on, false: turn off
  if (read.loading) return <LateSkeleton label="Loading the tool card setting" />;
  if (read.error) return <ScreenError title="Couldn’t load the tool card setting" error={read.error} onRetry={read.refetch} />;
  const d = read.data || {};
  const on = !!d.next_action_on;
  const can = !!d.can_edit;
  return (
    <Box title="Free-tool cards" action={<Chip tone={on ? "live" : "due"} data-tool-cards-state="">{on ? "Task on" : "No task"}</Chip>}>
      <div data-tool-cards-setting="" className="flex min-w-0 flex-wrap items-center gap-3 p-3">
        <span className="min-w-[12rem] flex-1">
          <span className="block text-[14px] font-semibold text-[var(--a-ink)]">Review tool lead</span>
          <span className="block text-[12.5px] text-[var(--a-text2)]">Each free-tool report makes or matches a card. When this is on, a new tool card gets one low-priority task to review it. Off, it waits quietly at New lead.</span>
          {d.updated_by && d.updated_by !== "system" && <span className="mt-1 block text-[12.5px] text-[var(--a-text2)]">Changed by {d.updated_by}{d.reason ? `: “${d.reason}”` : ""}</span>}
          {!can && <span className="mt-1 block text-[12.5px] text-[var(--a-text2)]">Only the owner or an admin can change this.</span>}
        </span>
        <button type="button" role="switch" aria-checked={on} aria-label="Review tool lead" disabled={!can}
          onClick={() => setAsking(!on)}
          className={`relative h-7 w-12 shrink-0 rounded-full border-[1.5px] border-[var(--a-rule)] transition-colors disabled:opacity-50 ${on ? "bg-[var(--a-ink)]" : "bg-[var(--a-well)]"} ${FOCUS}`}>
          <span aria-hidden="true" className={`absolute top-0.5 h-5 w-5 rounded-full transition-all ${on ? "left-[22px] bg-[var(--a-panel)]" : "left-0.5 bg-[var(--a-ink)]"}`} />
        </button>
      </div>
      <ReasonSheet open={asking !== null} title={asking ? "Turn on Review tool lead" : "Turn off Review tool lead"}
        intro={asking ? "New free-tool cards will each get one low-priority task." : "New free-tool cards will get no task."}
        saveLabel={asking ? "Turn on" : "Turn off"}
        onCancel={() => setAsking(null)}
        onSave={async (reason) => {
          try {
            await crm.setToolCardsNextAction(asking, reason);
            addToast({ variant: "success", title: asking ? "Review tool lead is on" : "Review tool lead is off" });
            setAsking(null);
            read.refetch({ quiet: true });
            return "";
          } catch (e) {
            return errorWords(e);
          }
        }} />
    </Box>
  );
}
