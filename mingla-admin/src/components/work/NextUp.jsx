// Issue #4847 S2, S15, S16, S22, S32.3, S32.4 — Work › Next up.
//
// The sections come from work_next_up in its order (New A leads, Up for grabs,
// Confirm demos, Set the outcome, Grade, Calls due today, Answers gone stale,
// Back from park, Follow-ups, Build or check setup, Live not selling, Work
// cards due). Every section stays on screen even when empty ("Nothing
// waiting. Nice."), so the layout never jumps. Each row: name and what is
// due; under it grade, type, city, source and owner. Tapping the row opens
// the host card as a panel; the one verb on the right does the section's job.
// Mine is the default; Team shows everyone's; a person shows theirs (S2.10).
import { useEffect, useMemo, useState } from "react";
import { useNextUp, announceNextUpChange } from "../../hooks/useNextUp";
import { callByWords } from "../../lib/nextUp";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { Popover } from "../ops/Popover";
import { Box, Chip, DueChip, FOCUS, GradeDisc, LateSkeleton, NoOwner, OwnerAvatar, ReasonSheet, ScreenError, SourceChip } from "./WorkKit";
import { TranscriptToggle } from "./CallRow";
import { OutcomeSheet } from "./OutcomeSheet";
import { PersonName } from "../crm/PersonName";
import { askSetupSend } from "../../services/setupService";

const VERB_WORDS = { call: "Call", grade: "Grade", pick_icp: "Pick ICP", set_outcome: "Set outcome", pick_up: "Pick up", confirm_demo: "Confirm", ask_again: "Ask again", follow_up: "Open", open: "Open", review_setup: "Review", send_setup: "Send setup" };

function useNow(ms = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

function AssignMenu({ item, onDone }) {
  const { addToast } = useToast();
  const [loads, setLoads] = useState(null);
  const [error, setError] = useState("");
  return (
    <Popover label={`Assign ${item.name}`} width="w-64" align="right" dataAttr="assign" rootClassName="shrink-0"
      onOpenChange={(open) => { if (open && !loads) crm.ownerLoads().then((r) => setLoads(r.people || [])).catch((e) => setError(errorWords(e))); }}
      button={<span>Assign</span>}
      buttonClassName={`inline-flex h-11 items-center rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>
      {(close) => (
        <div className="flex flex-col p-1">
          {error && <p role="alert" className="p-2 text-[13px] text-[var(--color-error-700)]">{error}</p>}
          {!loads && !error && <p role="status" className="p-2 text-[13px]">Loading the team…</p>}
          {(loads || []).map((p) => (
            <button key={p.email} type="button" className={`flex min-h-11 items-center gap-2 rounded-md px-2 text-left text-[13.5px] hover:bg-[var(--a-well)] ${FOCUS}`}
              onClick={async () => {
                close();
                try {
                  await crm.assignTo(item.record_id, item.pipeline, p.email);
                  addToast({ variant: "success", title: `${item.name} is ${p.name}’s now`, description: "They were told in Messages." });
                  onDone();
                } catch (e) { addToast({ variant: "error", title: "Couldn’t assign it", description: errorWords(e) }); }
              }}>
              <span className="min-w-0 flex-1 break-words">{p.name}</span><span className="tabular-nums text-[12.5px] text-[var(--a-text2)]">{p.open} open</span>
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

function Row({ item, section, now, onOpen, onVerb, busy, onDone }) {
  const owner = Array.isArray(item.owners) && item.owners.length ? item.owners[0] : null;
  const isWork = item.kind === "work_card";
  // #4847 B2: a card in Setting up offers the setup request; the review task opens Review and apply.
  const verb = item.kind === "setup" ? "send_setup" : item.verb || "open";
  const brief = Array.isArray(item.meta?.brief) ? item.meta.brief : null;
  const aLead = section === "new_a_leads";
  // #4847 P9 (S29.7): an item about a call (its outcome to check, a promise made on it) reads its transcript inline.
  const callId = item.meta?.call_id || null;
  return (
    <div data-next-item="" className="flex min-w-0 flex-col">
    <div data-next-row={item.record_id || item.card_id} className="flex min-h-16 min-w-0 items-center gap-2 px-3 py-2">
      <button type="button" onClick={() => onOpen(item)} className={`flex min-w-0 flex-1 flex-col items-start gap-1 text-left ${FOCUS}`}>
        <span className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="break-words text-[15px] font-semibold text-[var(--a-ink)]"><PersonName row={item} businessClassName="font-normal text-[var(--a-text2)]" /></span>
          <span className="break-words text-[13px] text-[var(--a-text2)]">{aLead ? callByWords(item.due, now) : item.what}</span>
        </span>
        {!isWork && (
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <GradeDisc grade={item.grade} />
            {item.stage_label && <Chip>{item.stage_label}</Chip>}
            {item.city && <span className="text-[12.5px] text-[var(--a-text2)]">{item.city}</span>}
            <SourceChip source={item.source} />
            {owner ? <OwnerAvatar owner={owner} /> : <NoOwner />}
          </span>
        )}
        {isWork && <span className="text-[12.5px] text-[var(--a-text2)]">{item.hosts ? `${item.hosts} hosts` : ""}</span>}
      </button>
      {item.due && !aLead && <span className="hidden min-[600px]:inline"><DueChip due={item.due} today={new Date(now).toISOString().slice(0, 10)} /></span>}
      {verb === "pick_up" ? (
        <span className="flex shrink-0 gap-1.5">
          <button type="button" disabled={busy} onClick={() => onVerb(item, verb)} className={`h-11 rounded-lg bg-[var(--a-acc)] px-3 text-[13px] font-semibold text-[var(--a-ink)] disabled:opacity-60 ${FOCUS}`}>Pick up</button>
          <AssignMenu item={item} onDone={onDone} />
        </span>
      ) : (
        <button type="button" data-verb={verb} disabled={busy} onClick={() => onVerb(item, verb)}
          className={`h-11 shrink-0 rounded-lg px-3 text-[13px] font-semibold disabled:opacity-60 ${verb === "call" ? "bg-[var(--a-acc)] text-[var(--a-ink)]" : "border-[1.5px] border-[var(--a-rule)] text-[var(--a-ink)]"} ${FOCUS}`}>
          {VERB_WORDS[verb] || "Open"}
        </button>
      )}
    </div>
    {callId && <div className="px-3 pb-2"><TranscriptToggle callId={callId} /></div>}
    {brief && brief.length > 0 && (
      <details data-build-brief="" className="px-3 pb-2 text-[13px]">
        <summary className={`cursor-pointer font-semibold text-[var(--a-ink)] ${FOCUS}`}>Build brief · {brief.length}</summary>
        <dl className="mt-1 grid min-w-0 grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-1">
          {brief.map((b) => <div key={b.item} className="contents"><dt className="text-[var(--a-text2)]">{b.label}</dt><dd className="min-w-0 break-words">{b.text || (b.files ? `${b.files} file${b.files === 1 ? "" : "s"} (Library)` : "—")}</dd></div>)}
        </dl>
      </details>
    )}
    </div>
  );
}

export function NextUpView({ me }) {
  const ws = useWorkspacePanels();
  const people = usePeopleDirectory();
  const { addToast } = useToast();
  const [scope, setScope] = useState("mine");
  const [owner, setOwner] = useState("");
  const read = useNextUp({ scope: owner ? "person" : scope, owner: owner || null });
  const now = useNow();
  const [busy, setBusy] = useState("");
  const [outcomeFor, setOutcomeFor] = useState(null);
  const [demoFor, setDemoFor] = useState(null);
  const [demoOutcome, setDemoOutcome] = useState("yes");
  const sections = read.data?.sections || [];
  const today = read.data?.today || "";
  const zone = read.data?.time_zone || "";
  const team = useMemo(() => (people.people || []).filter((p) => !p.invited && p.email !== me), [people.people, me]);

  const openItem = (item) => {
    if (item.kind === "work_card") ws.open({ kind: "card", id: item.card_id });
    else ws.open({ kind: item.pipeline === "creators" ? "creator" : "host", id: item.record_id });
  };
  const refresh = () => { read.refetch({ quiet: true }); announceNextUpChange(); };
  const onVerb = async (item, verb) => {
    if (verb === "pick_up") {
      setBusy(item.record_id);
      try {
        await crm.pickUp(item.record_id, item.pipeline);
        addToast({ variant: "success", title: `${item.name} is yours`, description: "It left Up for grabs and is in your Next up." });
        refresh();
      } catch (e) { addToast({ variant: "error", title: "Couldn’t pick it up", description: errorWords(e) }); refresh(); }
      finally { setBusy(""); }
      return;
    }
    if (verb === "set_outcome" && item.kind === "demo_outcome") { setDemoOutcome("yes"); setDemoFor(item); return; }
    if (verb === "call" && item.kind !== "work_card") { openItem(item); setOutcomeFor(item); return; }
    if (verb === "review_setup") { openItem(item); ws.open({ kind: "setup", id: item.record_id }); return; }
    if (verb === "send_setup") { askSetupSend(item.record_id); openItem(item); return; }
    openItem(item);
  };

  return (
    <div data-next-up="" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div role="group" aria-label="Whose" className="flex rounded-lg border-[1.5px] border-[var(--a-rule)] p-0.5">
          {[["mine", "Mine"], ["team", "Team"]].map(([v, w]) => (
            <button key={v} type="button" aria-pressed={!owner && scope === v} onClick={() => { setOwner(""); setScope(v); }}
              className={`h-9 rounded-md px-3 text-[13px] font-semibold ${!owner && scope === v ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{w}</button>
          ))}
        </div>
        <label className="sr-only" htmlFor="nextup-person">A person</label>
        <select id="nextup-person" value={owner} onChange={(e) => setOwner(e.target.value)} className="h-9 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] text-[13px]">
          <option value="">A person…</option>
          {team.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}
        </select>
        {today && <span data-date-line="" className="ml-auto text-[13px] text-[var(--a-text2)]">{new Date(`${today}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}{zone ? ` · ${zone}` : ""}</span>}
      </div>
      {read.loading ? <LateSkeleton rows={6} label="Loading Next up" /> : read.error ? (
        <ScreenError title="Couldn’t load Next up" error={read.error} onRetry={read.refetch} />
      ) : (
        <div className="grid min-w-0 gap-4 min-[1200px]:grid-cols-2">
          {sections.map((s) => (
            <Box key={s.key} id={`next-${s.key}`} title={s.title} count={s.count}>
              {s.items.length === 0 ? <p className="px-3 py-4 text-[14px] text-[var(--a-text2)]">Nothing waiting. Nice.</p> : s.items.map((item, i) => (
                <Row key={`${item.alert_id || item.record_id || item.card_id}:${i}`} item={item} section={s.key} now={now} onOpen={openItem} onVerb={onVerb} busy={busy === item.record_id} onDone={refresh} />
              ))}
            </Box>
          ))}
        </div>
      )}
      <OutcomeSheet open={!!outcomeFor} row={outcomeFor} onClose={() => setOutcomeFor(null)} onLogged={refresh} onOpenCard={openItem} />
      <ReasonSheet open={!!demoFor} title={demoFor ? `Demo outcome · ${demoFor.name}` : ""} saveLabel="Set outcome"
        intro="Yes moves the card to Setting up."
        onCancel={() => setDemoFor(null)}
        onSave={async (reason) => {
          try { await crm.setDemoOutcome(demoFor.booking_id, demoOutcome, reason); setDemoFor(null); refresh(); addToast({ variant: "success", title: "Outcome set" }); return ""; }
          catch (e) { return errorWords(e); }
        }}>
        <div role="radiogroup" aria-label="Outcome" className="flex flex-col gap-2">
          {[["yes", "Yes, they want to go ahead"], ["not_now", "Not now"], ["no_show", "They did not come"], ["rescheduled", "Moved to another time"]].map(([v, w]) => (
            <label key={v} className="flex min-h-11 items-center gap-2 text-[14px]"><input type="radio" name="demo-outcome" checked={demoOutcome === v} onChange={() => setDemoOutcome(v)} />{w}</label>
          ))}
        </div>
      </ReasonSheet>
    </div>
  );
}
