// Issue #4847 M42 — Work › Settings › Call schedule (crm_call_schedule_get / _set).
//
// On/off for the schedule on the server (turning off asks why; off stops new rounds and emails, tasks
// already made stay) and for the engine's tasks. Last run says what the nightly sweep and the 5-minute
// runner did, so a stopped schedule is visible, never silent. Rounds (6), gap (2 working days), park
// (60 days, then one more round; Lost only by hand), daily calls, the team and the one team lead who is
// told about late tasks. Tomorrow's calls per person, and one card through the schedule.
// #4847 M43: the follow-up emails (round 1 to 6, in Automations): waiting for approval until a person publishes
// them, with a link to review and publish; the round emails a day per sender (the cap).
import { useMemo, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { followUpLine, lastRunWords, scheduleTimeline, stepSetting } from "../../lib/nextAction";
import { Box, Chip, FOCUS, LateSkeleton, OwnerAvatar, ReasonSheet, ScreenError } from "./WorkKit";
import { TouchRulesSection } from "./TouchRulesSection";

function Switch({ on, label, onClick, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
      className={`relative h-7 w-12 shrink-0 rounded-full border-[1.5px] border-[var(--a-rule)] transition-colors disabled:opacity-50 ${on ? "bg-[var(--a-ink)]" : "bg-[var(--a-well)]"} ${FOCUS}`}>
      <span aria-hidden="true" className={`absolute top-0.5 h-5 w-5 rounded-full transition-all ${on ? "left-[22px] bg-[var(--a-panel)]" : "left-0.5 bg-[var(--a-ink)]"}`} />
    </button>
  );
}

function Stepper({ k, label, hint, value, words, disabled, onSet }) {
  return (
    <div data-setting={k} className="flex min-w-0 flex-wrap items-center gap-3 p-3">
      <span className="min-w-[12rem] flex-1">
        <span className="block text-[14px] font-semibold text-[var(--a-ink)]">{label}</span>
        <span className="block text-[12.5px] text-[var(--a-text2)]">{hint}</span>
      </span>
      <span className="flex items-center gap-1">
        <button type="button" aria-label={`Less: ${label}`} disabled={disabled} onClick={() => onSet(stepSetting(k, value, -1))}
          className={`grid h-11 w-11 place-items-center rounded-lg border-[1.5px] border-[var(--a-rule)] disabled:opacity-40 ${FOCUS}`}><Minus className="h-4 w-4" aria-hidden="true" /></button>
        <span className="min-w-[5.5rem] text-center text-[14px] font-semibold tabular-nums">{words(value)}</span>
        <button type="button" aria-label={`More: ${label}`} disabled={disabled} onClick={() => onSet(stepSetting(k, value, 1))}
          className={`grid h-11 w-11 place-items-center rounded-lg border-[1.5px] border-[var(--a-rule)] disabled:opacity-40 ${FOCUS}`}><Plus className="h-4 w-4" aria-hidden="true" /></button>
      </span>
    </div>
  );
}

/** #4847 M43: the follow-up emails: waiting for approval (nothing sends), on, or off; one link to Automations. */
function FollowUpEmails({ fu }) {
  const line = followUpLine(fu);
  return (
    <div data-follow-up-emails={line.state} className="flex min-w-0 flex-wrap items-center gap-3 p-3">
      <span className="min-w-[12rem] flex-1">
        <span className="flex flex-wrap items-center gap-2 text-[14px] font-semibold text-[var(--a-ink)]">
          Follow-up emails <Chip tone={line.tone} data-follow-up-state="">{line.chip}</Chip>
        </span>
        <span className="block text-[12.5px] text-[var(--a-text2)]">{line.words}</span>
      </span>
      {line.href && (
        <a href={line.href} data-follow-up-open=""
          className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold ${line.state === "waiting" ? "bg-[var(--a-acc)] text-[var(--a-ink)]" : "border-[1.5px] border-[var(--a-rule)] text-[var(--a-ink)]"} ${FOCUS}`}>
          {line.button}
        </a>
      )}
    </div>
  );
}

export function CallScheduleSection() {
  const { addToast } = useToast();
  const people = usePeopleDirectory();
  const read = useOpsPoll(() => crm.fetchCallSchedule(), { key: "call-schedule", intervalMs: 60_000 });
  const [off, setOff] = useState(null);     // "on" | "tasks_on" being turned off (asks why)
  const [teamOpen, setTeamOpen] = useState(false);
  const [pick, setPick] = useState([]);
  const [lead, setLead] = useState("");
  const [busy, setBusy] = useState(false);
  const d = read.data;
  const cfg = d?.config || {};
  const can = !!d?.can_edit;
  const everyone = useMemo(() => (people.people || []).filter((p) => !p.invited), [people.people]);
  const save = async (patch, reason = null, words = "Saved") => {
    setBusy(true);
    try { await crm.setCallSchedule(patch, reason); read.refetch({ quiet: true }); addToast({ variant: "success", title: words }); return ""; }
    catch (e) { addToast({ variant: "error", title: "Couldn’t save it", description: errorWords(e) }); return errorWords(e); }
    finally { setBusy(false); }
  };
  if (read.loading) return <LateSkeleton label="Loading the call schedule" />;
  if (read.error) return <ScreenError title="Couldn’t load the call schedule" error={read.error} onRetry={read.refetch} />;
  const tl = scheduleTimeline({ rounds: cfg.rounds, gap: cfg.gap_days, park: cfg.park_days });
  const tomorrow = d?.tomorrow || {};
  const total = (tomorrow.people || []).reduce((a, p) => a + Number(p.count || 0), 0);
  return (
    <div data-call-schedule="" className="flex min-w-0 flex-col gap-4">
      <Box title="Call schedule" action={<Chip tone={cfg.on ? "live" : "due"} data-schedule-state="">{cfg.on ? "Running" : "Off"}</Chip>}>
        <div className="flex min-w-0 flex-wrap items-center gap-3 p-3">
          <span className="min-w-[12rem] flex-1">
            <span className="block text-[14px] font-semibold text-[var(--a-ink)]">Run the schedule on the server</span>
            <span className="block text-[12.5px] text-[var(--a-text2)]">Nightly it dates every round. Every 5 minutes the runner sends the round emails and setup reminders, and makes tasks for stale answers and new A-leads.</span>
            {!cfg.on && cfg.off_at && <span data-off-why="" className="mt-1 block text-[12.5px] text-[var(--a-ink)]">Off since {new Date(cfg.off_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{cfg.off_by_name ? ` (${cfg.off_by_name}${cfg.off_reason ? `: “${cfg.off_reason}”` : ""})` : ""}. No new rounds; tasks already made stay.</span>}
          </span>
          <Switch on={!!cfg.on} label="Run the schedule on the server" disabled={!can || busy}
            onClick={() => (cfg.on ? setOff("on") : save({ on: true }, null, "The call schedule is running"))} />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-3 p-3">
          <span className="min-w-[12rem] flex-1">
            <span className="block text-[14px] font-semibold text-[var(--a-ink)]">Make tasks</span>
            <span className="block text-[12.5px] text-[var(--a-text2)]">Every open host card's next action becomes a Work card (Auto) that closes by itself, and the team lead hears about tasks a working day late.</span>
          </span>
          <Switch on={!!cfg.tasks_on} label="Make tasks" disabled={!can || busy}
            onClick={() => (cfg.tasks_on ? setOff("tasks_on") : save({ tasks_on: true }, null, "Tasks are on"))} />
        </div>
        <div data-last-run="" className="p-3 text-[13px] text-[var(--a-text2)]">
          <b className="text-[var(--a-ink)]">Last run</b> {lastRunWords(d)}
          {!d?.runner_on && <span className="block">The 5-minute runner is off, so nothing is swept or sent between nightly runs.</span>}
          {d?.nightly?.summary && (
            <details className="mt-1"><summary className={`cursor-pointer font-semibold text-[var(--a-ink)] ${FOCUS}`}>See the log</summary><p className="mt-1 break-words font-mono text-[12px]">{d.nightly.summary}</p></details>
          )}
        </div>
        <Stepper k="rounds" label="Rounds" hint="Each round is a call, then the follow-up email if they don't pick up." value={cfg.rounds} words={(v) => String(v)} disabled={!can || busy} onSet={(v) => save({ rounds: v })} />
        <Stepper k="gap_days" label="Gap between rounds" hint="Working days." value={cfg.gap_days} words={(v) => `${v} day${v === 1 ? "" : "s"}`} disabled={!can || busy} onSet={(v) => save({ gap_days: v })} />
        <Stepper k="park_days" label="After the last round" hint="Park the card, then one more round. Lost only by hand, with a reason." value={cfg.park_days} words={(v) => `${v} days`} disabled={!can || busy} onSet={(v) => save({ park_days: v })} />
        <Stepper k="daily_calls" label="Calls a day each" hint="Undated rounds are dated within this (or a person's weekly target)." value={cfg.daily_calls} words={(v) => String(v)} disabled={!can || busy} onSet={(v) => save({ daily_calls: v })} />
        <div className="flex min-w-0 flex-wrap items-center gap-3 p-3">
          <span className="min-w-[12rem] flex-1">
            <span className="block text-[14px] font-semibold text-[var(--a-ink)]">Team</span>
            <span className="block text-[12.5px] text-[var(--a-text2)]">Who gets rounds, and the lead who hears about late tasks.</span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            {(d?.team || []).map((t) => (
              <span key={t.email} data-team-person={t.email} className="inline-flex items-center gap-1 rounded-full border border-[var(--a-line)] py-0.5 pl-0.5 pr-2 text-[12.5px] font-semibold">
                <OwnerAvatar owner={t} />{t.name}{t.lead ? " · lead" : ""}
              </span>
            ))}
            {cfg.lead && !(d?.team || []).some((t) => t.lead) && <Chip tone="ink" data-team-lead="">Lead · {cfg.lead_name || cfg.lead}</Chip>}
            {!cfg.lead && <Chip tone="due">No lead yet</Chip>}
            {can && <button type="button" data-edit-team="" onClick={() => { setPick((d?.team || []).map((t) => t.email)); setLead(cfg.lead || ""); setTeamOpen(true); }}
              className={`h-9 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Edit team</button>}
          </span>
        </div>
        <FollowUpEmails fu={d?.follow_up} />
        <Stepper k="email_cap" label="Round emails a day" hint="From each sender, so Gmail is never flooded. The rest go the next working day." value={cfg.email_cap ?? 40} words={(v) => String(v)} disabled={!can || busy} onSet={(v) => save({ email_cap: v })} />
      </Box>

      <Box title={`Tomorrow's calls${tomorrow.day ? ` · ${new Date(`${tomorrow.day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}` : ""}`} count={total}>
        {(tomorrow.people || []).length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">No rounds dated for tomorrow yet.</p> : tomorrow.people.map((p) => (
          <div key={p.email || "none"} data-tomorrow-person={p.email || "none"} className="flex min-w-0 flex-wrap items-center gap-2 p-3">
            <OwnerAvatar owner={p.email ? p : null} />
            <b className="min-w-[8rem] flex-1 text-[14px]">{p.name} · {p.count}</b>
            <span className="text-[12.5px] tabular-nums text-[var(--a-text2)]">{Object.entries(p.rounds || {}).sort(([a], [b]) => Number(a) - Number(b)).map(([r, n]) => `R${r} ×${n}`).join(" · ")}</span>
          </div>
        ))}
      </Box>

      <Box title="One card through the schedule">
        <ol data-schedule-timeline="" className="flex min-w-0 flex-col gap-1 p-3">
          {tl.map((t, i) => (
            <li key={i} className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
              <b className="w-20 shrink-0 tabular-nums">{t.day}</b>
              {t.pips.map((p) => <Chip key={p} tone={t.kind === "park" ? "due" : t.kind === "lost" ? "plain" : "ink"}>{p}</Chip>)}
            </li>
          ))}
        </ol>
      </Box>

      <ReasonSheet open={!!off} title={off === "on" ? "Turn the call schedule off" : "Turn tasks off"} saveLabel="Turn off"
        intro={off === "on" ? "No new rounds or emails while it is off; tasks already made stay. Your reason shows to the team." : "No new Work cards and the lead is not told while tasks are off. Your reason shows to the team."}
        onCancel={() => setOff(null)}
        onSave={async (reason) => { const f = await save({ [off]: false }, reason, off === "on" ? "The call schedule is off" : "Tasks are off"); if (!f) setOff(null); return f; }} />
      <ReasonSheet open={teamOpen} title="Edit team" saveLabel="Save" needReason={false} extraValid={pick.length > 0}
        intro="Rounds go to the team. The lead hears about tasks a working day late, one message per person each morning."
        onCancel={() => setTeamOpen(false)}
        onSave={async () => { const f = await save({ team: pick, lead: lead || null }, null, "Team saved"); if (!f) setTeamOpen(false); return f; }}>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-[13px] font-semibold">Team</legend>
          {everyone.map((p) => (
            <label key={p.email} className="flex min-h-11 items-center gap-2 text-[14px]">
              <input type="checkbox" checked={pick.includes(p.email)} onChange={(e) => setPick((x) => e.target.checked ? [...x, p.email] : x.filter((y) => y !== p.email))} />{p.name || p.email}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold">Team lead
          <select value={lead} onChange={(e) => setLead(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] text-[14px] font-normal">
            <option value="">Nobody yet</option>
            {everyone.map((p) => <option key={p.email} value={p.email}>{p.name || p.email}</option>)}
          </select>
        </label>
      </ReasonSheet>
      {/* #4847 S8 (M55): the touch rules (suggest Lost after, snooze, automatic reply senders) sit under the schedule. */}
      <TouchRulesSection />
    </div>
  );
}
