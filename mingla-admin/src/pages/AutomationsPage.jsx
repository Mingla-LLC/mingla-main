// Issue #4847 S23 — Outreach › Automations. In P4 it lists every automation
// (what starts it, on or off, live version) with the system booking reminders
// last, which have no off switch (Q27). The builder, Sends and Health are U7
// in the next build; a form's own automations still edit in Forms.
import { PageHeader } from "../components/ui/PageHeader";
import { useOpsPoll } from "../hooks/useOpsWork";
import { fetchAutomations } from "../services/crmService";
import { Box, Chip, LateSkeleton, ScreenError } from "../components/work/WorkKit";

function startsOn(t) {
  if (!t) return "";
  if (t.kind === "stage_entered") return `${t.pipeline === "creators" ? "Creators" : "Hosts"} enters ${t.stage}`;
  if (t.kind === "grade_set") return `Graded ${t.grade}`;
  if (t.kind === "call_outcome") return `Call outcome ${t.outcome}`;
  if (t.kind === "booking") return "A demo is booked";
  if (t.kind === "form_submitted") return "A form is sent";
  return t.kind;
}

export function AutomationsPage() {
  const read = useOpsPoll(() => fetchAutomations(), { key: "automations", intervalMs: 120_000 });
  const rows = read.data?.automations || [];
  const mine = rows.filter((a) => !a.system);
  const system = rows.filter((a) => a.system);
  const row = (a) => (
    <div key={a.id} className="flex min-w-0 flex-wrap items-center gap-2 p-3">
      <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-[var(--a-ink)]">{a.name}</span>
      <span className="text-[13px] text-[var(--a-text2)]">{startsOn(a.trigger)}</span>
      {a.system ? <Chip tone="ink">Always on</Chip> : a.on ? <Chip tone="live">On</Chip> : <Chip>{a.status === "draft" ? "Draft" : "Off"}</Chip>}
      {a.failing_since && <Chip tone="due">Failing</Chip>}
      {a.live_version ? <Chip>v{a.live_version}</Chip> : null}
    </div>
  );
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <PageHeader title="Automations" description="Everything that runs by itself: what starts it, and whether it is on." />
      {read.loading ? <LateSkeleton label="Loading automations" /> : read.error ? (
        <ScreenError title="Couldn’t load the automations" error={read.error} onRetry={read.refetch} />
      ) : (
        <>
          <Box title="All automations" count={mine.length}>{mine.length ? mine.map(row) : <p className="p-3 text-[14px] text-[var(--a-text2)]">Nothing runs on a stage, a grade or a call yet.</p>}</Box>
          <Box title="Booking reminders (always on)" count={system.length}>{system.map(row)}</Box>
        </>
      )}
    </div>
  );
}
