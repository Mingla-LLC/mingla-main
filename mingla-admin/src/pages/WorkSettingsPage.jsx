// Issue #4847 S35, S38, M42 — Work › Settings: Stages, Lead rotation, Call schedule (components/work/CallScheduleSection)
// and Email senders (the shared From
// addresses for a card email; components/work/EmailSendersSection).
//
// Stages (S35): one tab per pipeline. Each row: order, name, short id (never
// changes), what proves a move into it, the automations that start on it,
// and the cards in it now. Rename, move up or down, + Add stage and Retire all
// ask a reason (the server refuses without one). Parked and Lost are states:
// greyed, never renamed or retired. Versions: who, when, what and why, with
// Restore (also with a reason).
//
// Lead rotation (S38): Nigeria and United States, each its own list: order,
// person, status, leads this week, and ▶ on whoever gets the next lead.
// Pause, Remove, Move and + Add person, each with a reason. Anyone on the
// team can edit (Q21). Changes: who, what, when and why.
import { CalendarInput } from "@mingla/calendar-web";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Play } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { useHashQuery } from "../hooks/useHashQuery";
import { useOpsPoll } from "../hooks/useOpsWork";
import { usePeopleDirectory } from "../hooks/usePeopleDirectory";
import { useToast } from "../context/ToastContext";
import * as crm from "../services/crmService";
import { errorWords } from "../lib/crmModel";
import { carryPanels } from "../lib/workspacePanels";
import { Box, Chip, FOCUS, LateSkeleton, ReasonSheet, ScreenError } from "../components/work/WorkKit";
import { StageSheet } from "../components/work/StageSheet";
import { stageAbilities, stageOrderAfterMove } from "../lib/stageEdits";
import { refreshStages } from "../hooks/useCrmConfig";
import { EmailSendersSection } from "../components/work/EmailSendersSection";
import { SetupPacksSection } from "../components/setup/SetupPacksSection";
import { CallScheduleSection } from "../components/work/CallScheduleSection";
import { ToolCardsSetting } from "../components/work/ToolCardsSetting";

const TABS = [["stages", "Stages"], ["rotation", "Lead rotation"], ["calls", "Call schedule"], ["senders", "Email senders"], ["setup", "Setup packs"]];
const PIPES = [["hosts", "Hosts"], ["creators", "Creators"], ["locals", "Locals"]];
const COUNTRIES = [["NG", "Nigeria"], ["US", "United States"]];

function TabRow({ tabs, value, onChange, label }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b-[1.5px] border-[var(--a-rule)]">
      {tabs.map(([id, words]) => (
        <button key={id} role="tab" type="button" aria-selected={value === id} onClick={() => onChange(id)}
          className={`min-h-11 shrink-0 px-3 text-[14px] font-semibold ${value === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{words}</button>
      ))}
    </div>
  );
}

function StagesTab() {
  const { addToast } = useToast();
  const [pipeline, setPipeline] = useState("hosts");
  const read = useOpsPoll(() => crm.fetchStagesAdmin(pipeline), { key: `stages-admin|${pipeline}`, intervalMs: 120_000 });
  const [sheet, setSheet] = useState(null); // { kind, stage, ids, dir, version }
  const stages = read.data?.stages || [];
  const editable = pipeline !== "locals";
  // #4847 P9: the same rules and calls as the Pipeline column menu (lib/stageEdits, StageSheet).
  const move = (s, dir) => {
    const ids = stageOrderAfterMove(stages, s.id, dir);
    if (ids) setSheet({ kind: "move", stage: s, ids, dir });
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TabRow tabs={PIPES} value={pipeline} onChange={setPipeline} label="Pipeline" />
      {read.loading ? <LateSkeleton label="Loading stages" /> : read.error ? <ScreenError title="Couldn’t load the stages" error={read.error} onRetry={read.refetch} /> : (
        <>
          <Box title="Stages" count={stages.length} action={editable ? <Button size="sm" className="min-h-9" onClick={() => setSheet({ kind: "add" })}>+ Add stage</Button> : null}>
            {stages.map((s) => {
              const greyed = s.built_in || s.status === "retired" || s.status === "legacy";
              const can = stageAbilities(stages, s.id);
              return (
                <div key={s.id} data-stage-row={s.id} className={`flex min-w-0 flex-wrap items-center gap-2 p-3 ${greyed ? "greyed opacity-60" : ""}`}>
                  <span className="w-6 shrink-0 tabular-nums text-[13px] text-[var(--a-text2)]">{s.position}</span>
                  <span className="min-w-[140px] flex-1">
                    <span className="block text-[14px] font-semibold text-[var(--a-ink)]">{s.label}</span>
                    <span className="block font-mono text-[11.5px] text-[var(--a-text2)]">{s.id}{s.status === "legacy" ? ` · shown in ${s.shown_in} until reviewed` : s.status === "retired" ? " · retired" : s.auto ? " · moves by itself" : s.built_in ? " · built in" : ""}</span>
                  </span>
                  <span className="text-[12.5px] text-[var(--a-text2)]">Proof: {s.proof_rule === "none" || s.proof_rule === "reason" ? (s.proof_rule === "reason" ? "a reason" : "nothing") : s.proof_words}</span>
                  {s.automations.map((a) => <Chip key={a.id} tone={a.on ? "live" : "plain"}>{a.name}</Chip>)}
                  <Chip>{s.cards} {s.cards === 1 ? "card" : "cards"}</Chip>
                  {editable && s.status !== "retired" && (
                    <span className="flex gap-1">
                      {!greyed && <button type="button" aria-label={`Move ${s.label} up`} disabled={!can.left} onClick={() => move(s, -1)} className={`grid h-11 w-11 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>}
                      {!greyed && <button type="button" aria-label={`Move ${s.label} down`} disabled={!can.right} onClick={() => move(s, 1)} className={`grid h-11 w-11 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>}
                      <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setSheet({ kind: "rename", stage: s })}>Rename</Button>
                      {can.proof && <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setSheet({ kind: "proof", stage: s })}>Proof</Button>}
                      {!greyed && <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setSheet({ kind: "retire", stage: s })}>Retire</Button>}
                    </span>
                  )}
                </div>
              );
            })}
          </Box>
          <Box title="Versions" count={(read.data?.versions || []).length}>
            {(read.data?.versions || []).length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">No changes yet.</p> : read.data.versions.map((v) => (
              <div key={v.id} className="flex min-w-0 flex-wrap items-center gap-2 p-3 text-[13px]">
                <span className="font-semibold capitalize text-[var(--a-ink)]">{v.action}</span>
                <span className="text-[var(--a-text2)]">{v.actor_email} · {new Date(v.at).toLocaleString("en-GB")}</span>
                <span className="min-w-0 flex-1 truncate text-[var(--a-text2)]">“{v.reason}”</span>
                {editable && v.action !== "seed" && <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setSheet({ kind: "restore", version: v })}>Restore</Button>}
              </div>
            ))}
          </Box>
        </>
      )}
      <StageSheet pipeline={pipeline} stages={stages} sheet={sheet} onCancel={() => setSheet(null)}
        onDone={(words) => { setSheet(null); read.refetch({ quiet: true }); refreshStages(); addToast({ variant: "success", title: words }); }} />
    </div>
  );
}

function RotationTab() {
  const { addToast } = useToast();
  const people = usePeopleDirectory();
  const [country, setCountry] = useState("NG");
  const read = useOpsPoll(() => crm.fetchRotation(country), { key: `rotation|${country}`, intervalMs: 120_000 });
  const [sheet, setSheet] = useState(null);
  const [pick, setPick] = useState("");
  const [until, setUntil] = useState("");
  const list = read.data?.people || [];
  const team = useMemo(() => (people.people || []).filter((p) => !p.invited && !list.some((x) => x.email === p.email)), [people.people, list]);
  const run = async (task, done) => {
    try { await task(); setSheet(null); read.refetch({ quiet: true }); addToast({ variant: "success", title: done }); return ""; }
    catch (e) { return errorWords(e); }
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TabRow tabs={COUNTRIES.map(([id, w]) => [id, `${w}${read.data?.country === id ? ` · ${list.length}` : ""}`])} value={country} onChange={setCountry} label="Country" />
      <p className="text-[13px] text-[var(--a-text2)]">A lead with no owner goes to the next person on its country’s list. An A lead skips anyone off shift; if everyone is paused or off shift it goes to Up for grabs and everyone here is told.</p>
      {read.loading ? <LateSkeleton label="Loading the rotation" /> : read.error ? <ScreenError title="Couldn’t load the rotation" error={read.error} onRetry={read.refetch} /> : (
        <>
          <Box title="The list" count={list.length} action={<Button size="sm" className="min-h-9" onClick={() => { setPick(team[0]?.email || ""); setSheet({ kind: "add" }); }} disabled={!team.length}>+ Add person</Button>}>
            {list.length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">Nobody is on this list yet. Leads with no owner go to Up for grabs.</p> : list.map((p, i) => (
              <div key={p.email} data-rotation-row={p.email} className="flex min-w-0 flex-wrap items-center gap-2 p-3">
                <span className="w-6 tabular-nums text-[13px]">{p.position}</span>
                {p.next ? <Play aria-label="Gets the next lead" className="h-4 w-4 text-[var(--a-acc)]" /> : <span className="w-4" />}
                <span className="min-w-[120px] flex-1 text-[14px] font-semibold text-[var(--a-ink)]">{p.name || p.email}</span>
                {p.status === "paused" ? <Chip tone="due">Paused{p.paused_until ? ` until ${p.paused_until}` : ""}{p.pause_reason ? ` · ${p.pause_reason}` : ""}</Chip> : <Chip tone="live">In rotation</Chip>}
                <Chip>{p.leads_this_week} this week</Chip>
                <span className="flex flex-wrap gap-1">
                  <button type="button" aria-label={`Move ${p.name} up`} disabled={i === 0} onClick={() => setSheet({ kind: "move", p, position: p.position - 1 })} className={`grid h-11 w-11 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
                  <button type="button" aria-label={`Move ${p.name} down`} disabled={i === list.length - 1} onClick={() => setSheet({ kind: "move", p, position: p.position + 1 })} className={`grid h-11 w-11 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
                  {p.status === "paused"
                    ? <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setSheet({ kind: "unpause", p })}>Unpause</Button>
                    : <Button variant="secondary" size="sm" className="min-h-11" onClick={() => { setUntil(""); setSheet({ kind: "pause", p }); }}>Pause</Button>}
                  <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setSheet({ kind: "remove", p })}>Remove</Button>
                </span>
              </div>
            ))}
          </Box>
          <Box title="Changes" count={(read.data?.changes || []).length}>
            {(read.data?.changes || []).length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">No changes yet.</p> : read.data.changes.map((c, i) => (
              <p key={i} className="p-3 text-[13px] text-[var(--a-text2)]"><b className="capitalize text-[var(--a-ink)]">{c.action}</b> {c.email} · by {c.by} · {new Date(c.at).toLocaleString("en-GB")} · “{c.reason}”</p>
            ))}
          </Box>
        </>
      )}
      <ReasonSheet open={!!sheet} title={sheet?.kind === "add" ? "Add to the rotation" : sheet?.kind === "pause" ? `Pause ${sheet.p.name}` : sheet?.kind === "unpause" ? `Unpause ${sheet.p.name}` : sheet?.kind === "remove" ? `Remove ${sheet.p.name}` : sheet?.kind === "move" ? `Move ${sheet.p.name}` : ""}
        intro={sheet?.kind === "remove" ? "Leads they already own stay with them." : sheet?.kind === "pause" ? "They are skipped until then." : ""}
        saveLabel={sheet?.kind === "remove" ? "Remove" : "Save"}
        extraValid={sheet?.kind === "add" ? !!pick : true}
        onCancel={() => setSheet(null)}
        onSave={(reason) => {
          if (!sheet) return "";
          if (sheet.kind === "add") return run(() => crm.rotationAdd(country, pick, reason), "Added to the rotation");
          if (sheet.kind === "pause") return run(() => crm.rotationPause(country, sheet.p.email, until || null, reason), `Paused ${sheet.p.name}`);
          if (sheet.kind === "unpause") return run(() => crm.rotationUnpause(country, sheet.p.email, reason), `${sheet.p.name} is back in rotation`);
          if (sheet.kind === "remove") return run(() => crm.rotationRemove(country, sheet.p.email, reason), `Removed ${sheet.p.name}`);
          if (sheet.kind === "move") return run(() => crm.rotationMove(country, sheet.p.email, sheet.position, reason), `Moved ${sheet.p.name}`);
          return "";
        }}>
        {sheet?.kind === "add" && (
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Who
            <select value={pick} onChange={(e) => setPick(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] text-[14px] font-normal">
              {team.map((p) => <option key={p.email} value={p.email}>{p.name || p.email}</option>)}
            </select>
          </label>
        )}
        {sheet?.kind === "pause" && (
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Until (leave empty: until unpaused)
            <CalendarInput mode="date" value={until} onChange={(e) => setUntil(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal" />
          </label>
        )}
      </ReasonSheet>
    </div>
  );
}

export function WorkSettingsPage() {
  const [search, setSearch] = useHashQuery("work-settings");
  const asked = new URLSearchParams(search).get("tab");
  const tab = asked === "rotation" || asked === "senders" || asked === "setup" || asked === "calls" ? asked : "stages";
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <PageHeader title="Work settings" description="Stages, the lead rotation, the call schedule, the email senders and the setup packs. Every change is kept." back={{ label: "Back to Work", onClick: () => { window.location.hash = carryPanels("#/work-board", window.location.hash); } }} />
      <TabRow tabs={TABS} value={tab} onChange={(t) => setSearch(t === "stages" ? "" : `tab=${t}`, { replace: true })} label="Settings" />
      {tab === "stages" ? <StagesTab /> : tab === "rotation" ? <RotationTab /> : tab === "calls" ? <div className="flex min-w-0 flex-col gap-4"><CallScheduleSection /><ToolCardsSetting /></div> : tab === "setup" ? <SetupPacksSection /> : <EmailSendersSection />}
      <p className="text-[13px] text-[var(--a-text2)]">ICPs are edited in <a className="font-semibold underline" href="#/grading">Grading</a>.</p>
    </div>
  );
}
