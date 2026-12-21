// Issue #4847 S2, S15, M41/M42 — Work › Next up: four boxes, one order (the next-action engine).
//
// Every open host card has one next action from the server (crm_next_actions); Next up shows them in
// four boxes: Overdue (oldest first), Due today (by time; replies by WhatsApp and email land here as
// "They replied"), Coming up (the next 5 working days, folded by day) and Needs an owner (Team: every
// card nobody owns) or Needs a date (mine or a person: my actions with no date). Work cards with a due
// date show in every scope, Team too. Every row: the card, the action, when it is due, the owner and
// one button that does it (the action's own verb; ink, never orange). Tapping the name opens the card.
// A row that just closed by itself fades out with "Closed: call logged" for 4 seconds.
// Team › Overdue is the stand-up view: grouped by person, most overdue first, with Talk through
// (one row at a time, big) and the three real answers: Do it, Push to… (asks why), Hand to….
import { listNav, openListRow } from "../../lib/listNav";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mail, MessageCircle } from "lucide-react";
import { useNextUp, announceNextUpChange } from "../../hooks/useNextUp";
import { byDay, closedRows, dueWords, leadToldWords, overdueSplit, standupGroups, verbWords } from "../../lib/nextAction";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { leadsWaiting } from "../../services/flowsService";
import { useServerRead } from "../../hooks/useServerRead";
import { errorWords } from "../../lib/crmModel";
import { Popover } from "../ops/Popover";
import { Box, Chip, FOCUS, GradeDisc, LateSkeleton, NoOwner, OwnerAvatar, ReasonSheet, ScreenError, SourceChip } from "./WorkKit";
import { DemoOutcomeSheet } from "./DemoOutcomeSheet";
import { LostSuggestionSheet } from "./LostSuggestionSheet";
import { NeedsOutcomeList } from "./NeedsOutcomeList";
import { TranscriptToggle } from "./CallRow";
import { OutcomeSheet } from "./OutcomeSheet";
import { PersonName } from "../crm/PersonName";
import { askSetupSend } from "../../services/setupService";
import { CalendarInput } from "@mingla/calendar-web";

const EMPTY = { overdue: "Nothing late. Nice.", today: "Nothing waiting. Nice.", soon: "Nothing booked yet.", need: "Every card has an owner and a date." };
// Seth 13 Dec: action buttons are ink (black on light, white on dark), never orange on black.
const INK_BTN = "bg-[var(--a-ink)] text-[var(--a-panel)]";
const LINE_BTN = "border-[1.5px] border-[var(--a-rule)] text-[var(--a-ink)]";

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
      buttonClassName={`inline-flex h-11 items-center rounded-lg ${LINE_BTN} px-3 text-[13px] font-semibold ${FOCUS}`}>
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

function ChannelChip({ item }) {
  const ch = item.meta?.channel === "email" ? "email" : item.verb === "whatsapp" || item.meta?.thread_id ? "whatsapp" : null;
  if (!ch) return null;
  return <Chip tone="info">{ch === "email" ? <Mail aria-hidden="true" className="h-3 w-3" /> : <MessageCircle aria-hidden="true" className="h-3 w-3" />}{ch === "email" ? "Email" : "WhatsApp"}</Chip>;
}

function Row({ item, now, zone, onOpen, onVerb, busy, onDone, big = false, extra = null }) {
  const owner = item.owner || (Array.isArray(item.owners) && item.owners.length ? item.owners[0] : null);
  const isWork = item.kind === "work_card";
  const verb = item.verb || "open";
  const brief = Array.isArray(item.meta?.brief) ? item.meta.brief : null;
  // #4847 P9 (S29.7): an item about a call (its outcome to check, a promise made on it) reads its transcript inline.
  const callId = item.meta?.call_id || null;
  const due = isWork ? dueWords(item.due ? `${String(item.due).slice(0, 10)}T17:00:00` : null, now, zone) : dueWords(item.due, now, item.zone || zone);
  const told = leadToldWords(item.lead_told, now, item.zone || zone);
  return (
    <div data-next-item="" data-next-action={item.action || item.kind} className={`flex min-w-0 flex-col ${due.overdue ? "border-l-[3px] border-l-[var(--a-due)]" : ""}`}>
      <div data-next-row={item.record_id || item.card_id} className={`flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 ${big ? "min-h-24 text-[17px]" : "min-h-16"}`}>
        <button type="button" onClick={() => onOpen(item)} className={`flex min-w-[12rem] flex-1 flex-col items-start gap-1 text-left ${FOCUS}`}>
          <span className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className={`break-words font-semibold text-[var(--a-ink)] ${big ? "text-[19px]" : "text-[15px]"}`}><PersonName row={item} businessClassName="font-normal text-[var(--a-text2)]" /></span>
            <span data-next-what="" className={`break-words font-semibold text-[var(--a-ink)] ${big ? "text-[16px]" : "text-[13px]"}`}>{item.what}</span>
          </span>
          {!isWork && (
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <GradeDisc grade={item.grade} />
              {item.stage_label && <Chip>{item.stage_label}</Chip>}
              {item.city && <span className="text-[12.5px] text-[var(--a-text2)]">{item.city}</span>}
              <SourceChip source={item.source} />
              <ChannelChip item={item} />
              {owner ? <OwnerAvatar owner={owner} /> : <NoOwner />}
              {item.auto && <Chip data-auto="">Auto</Chip>}
              {told && <Chip dashed data-lead-told="">{told}</Chip>}
              {item.pushed?.reason && <Chip title={`Pushed by ${item.pushed.by}: ${item.pushed.reason}`}>Pushed · {item.pushed.reason}</Chip>}
            </span>
          )}
          {isWork && <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[var(--a-text2)]">Work card #{item.number}{item.hosts ? ` · ${item.hosts} hosts` : ""}{owner && <OwnerAvatar owner={owner} />}</span>}
        </button>
        <span data-due-chip=""><Chip tone={due.tone}>{due.words}</Chip></span>
        {extra || (verb === "pick_up" ? (
          <span className="flex shrink-0 gap-1.5">
            <button type="button" disabled={busy} onClick={() => onVerb(item, verb)} className={`h-11 rounded-lg ${INK_BTN} px-3 text-[13px] font-semibold disabled:opacity-60 ${FOCUS}`}>Pick up</button>
            <AssignMenu item={item} onDone={onDone} />
          </span>
        ) : (
          <button type="button" data-verb={verb} disabled={busy} onClick={() => onVerb(item, verb)}
            className={`h-11 shrink-0 whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold disabled:opacity-60 ${isWork ? LINE_BTN : INK_BTN} ${FOCUS}`}>
            {verbWords(verb)}
          </button>
        ))}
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

/** Push to…: a new time and a reason (the reason shows to the lead). */
export function PushSheet({ item, onClose, onDone }) {
  const [when, setWhen] = useState("");
  useEffect(() => {
    if (!item) return;
    const d = new Date(Date.now() + 24 * 3_600_000);
    d.setMinutes(0, 0, 0);
    setWhen(new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  }, [item]);
  return (
    <ReasonSheet open={!!item} title={item ? `Push · ${item.what}` : ""} saveLabel="Push" extraValid={!!when}
      intro="An Auto task can't be deleted: it closes by itself. Push it to a new time; your reason shows to the team lead."
      onCancel={onClose}
      onSave={async (reason) => {
        try { await crm.pushNextAction(item.record_id, new Date(when).toISOString(), reason); onDone(`Pushed to ${new Date(when).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`); return ""; }
        catch (e) { return errorWords(e); }
      }}>
      <label className="flex flex-col gap-1 text-[13px] font-semibold">New time
        <CalendarInput aria-label="New time" mode="datetime" value={when} onChange={(e) => setWhen(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2" />
      </label>
    </ReasonSheet>
  );
}

/** Hand to…: someone else does this one action. */
export function HandSheet({ item, team, onClose, onDone }) {
  const [pick, setPick] = useState("");
  useEffect(() => { if (item) setPick(""); }, [item]);
  return (
    <ReasonSheet open={!!item} title={item ? `Hand to… · ${item.what}` : ""} saveLabel="Hand over" extraValid={!!pick}
      intro="They own this action now; the card's owners stay." onCancel={onClose}
      onSave={async (reason) => {
        try { await crm.handNextAction(item.record_id, pick, reason); onDone(`Handed to ${(team.find((p) => p.email === pick) || {}).name || pick}`); return ""; }
        catch (e) { return errorWords(e); }
      }}>
      <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Who
        <select value={pick} onChange={(e) => setPick(e.target.value)} className="min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] text-[14px] font-normal">
          <option value="">Pick someone…</option>
          {team.map((p) => <option key={p.email} value={p.email}>{p.name || p.email}</option>)}
        </select>
      </label>
    </ReasonSheet>
  );
}

function Standup({ items, now, zone, onOpen, onVerb, onPush, onHand }) {
  const groups = useMemo(() => standupGroups(items), [items]);
  const flat = useMemo(() => groups.flatMap((g) => g.rows.map((r) => ({ ...r, _person: g.name }))), [groups]);
  const [step, setStep] = useState(-1);
  const answers = (item) => (
    <span className="flex shrink-0 flex-wrap gap-1.5">
      <button type="button" data-standup="do" onClick={() => onVerb(item, item.verb || "open")} className={`h-11 rounded-lg ${INK_BTN} px-3 text-[13px] font-semibold ${FOCUS}`}>Do it</button>
      {item.kind === "next_action" && <button type="button" data-standup="push" onClick={() => onPush(item)} className={`h-11 rounded-lg ${LINE_BTN} px-3 text-[13px] font-semibold ${FOCUS}`}>Push to…</button>}
      {item.kind === "next_action" && <button type="button" data-standup="hand" onClick={() => onHand(item)} className={`h-11 rounded-lg ${LINE_BTN} px-3 text-[13px] font-semibold ${FOCUS}`}>Hand to…</button>}
    </span>
  );
  const cur = step >= 0 ? flat[Math.min(step, flat.length - 1)] : null;
  return (
    <Box title="Overdue · Team" count={flat.length} id="next-standup"
      action={flat.length > 0 && (step < 0
        ? <button type="button" data-talk-through="" onClick={() => setStep(0)} className={`h-8 rounded-md bg-[var(--a-head-ink)] px-3 text-[12.5px] font-semibold text-[var(--a-head)] ${FOCUS}`}>Talk through</button>
        : <button type="button" onClick={() => setStep(-1)} className={`h-8 rounded-md border border-[var(--a-head-ink)] px-3 text-[12.5px] font-semibold ${FOCUS}`}>Show all</button>)}>
      {flat.length === 0 ? <p className="px-3 py-4 text-[14px] text-[var(--a-text2)]">Nothing late. Nice.</p> : cur ? (
        <div data-talk-row="" className="flex flex-col gap-2 p-3">
          <p className="text-[13px] font-semibold text-[var(--a-text2)]">{step + 1} of {flat.length} · {cur._person}</p>
          <Row item={cur} now={now} zone={zone} onOpen={onOpen} onVerb={onVerb} big extra={answers(cur)} />
          <span className="flex gap-2">
            <button type="button" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))} className={`h-11 rounded-lg ${LINE_BTN} px-4 text-[13px] font-semibold disabled:opacity-50 ${FOCUS}`}>Back</button>
            <button type="button" disabled={step >= flat.length - 1} onClick={() => setStep((s) => Math.min(flat.length - 1, s + 1))} className={`h-11 rounded-lg ${INK_BTN} px-4 text-[13px] font-semibold disabled:opacity-50 ${FOCUS}`}>Next</button>
          </span>
        </div>
      ) : groups.map((g) => (
        <div key={g.email || "none"} data-standup-person={g.email || "none"} className="flex min-w-0 flex-col">
          <div className="flex min-h-10 items-center gap-2 bg-[var(--a-well)] px-3">
            {g.email ? <OwnerAvatar owner={{ name: g.name, email: g.email }} /> : <NoOwner />}
            <b className="min-w-0 flex-1 break-words text-[13.5px]">{g.name}</b>
            <span className="tabular-nums text-[12.5px] font-bold">{g.rows.length} late</span>
          </div>
          {g.rows.map((r, i) => <Row key={`${r.record_id || r.card_id}:${i}`} item={r} now={now} zone={zone} onOpen={onOpen} onVerb={onVerb} extra={answers(r)} />)}
        </div>
      ))}
    </Box>
  );
}

function hashParams() {
  if (typeof window === "undefined") return new URLSearchParams();
  const h = window.location.hash || "";
  return new URLSearchParams(h.includes("?") ? h.slice(h.indexOf("?") + 1) : "");
}

export function NextUpView({ me }) {
  const ws = useWorkspacePanels();
  const people = usePeopleDirectory();
  const { addToast } = useToast();
  const asked = useMemo(() => hashParams(), []);
  const [scope, setScope] = useState(asked.get("scope") === "team" ? "team" : "mine");
  const [owner, setOwner] = useState("");
  const [standup, setStandup] = useState(asked.get("box") === "overdue" && asked.get("scope") === "team");
  const read = useNextUp({ scope: owner ? "person" : scope, owner: owner || null });
  const now = useNow();
  const [busy, setBusy] = useState("");
  const [outcomeFor, setOutcomeFor] = useState(null);
  const [demoFor, setDemoFor] = useState(null);
  const [lostFor, setLostFor] = useState(null);
  // #4847 S8: Needs an outcome (past demos with no outcome) shows instead of the boxes while it is on.
  const [needsOutcome, setNeedsOutcome] = useState(asked.get("box") === "needs_outcome");
  const [pushFor, setPushFor] = useState(null);
  const [handFor, setHandFor] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const seen = useRef({});
  const [, setFadeTick] = useState(0);
  const allBoxes = read.data?.boxes || read.data?.sections || [];
  // #4847 S4: "Leads waiting" is pinned above everything: A-lead and follow-up alerts on cards that came in through a flow, sorted by due.
  const waiting = useServerRead(useCallback(() => leadsWaiting(scope === "team" ? "team" : "mine"), [scope]));
  const waitingItems = waiting.data?.items || [];
  // An alert shown in Leads waiting is not shown again below it.
  const boxes = useMemo(() => {
    const ids = new Set(waitingItems.map((w) => w.alert_id).filter(Boolean));
    if (!ids.size) return allBoxes;
    return allBoxes.map((b) => { const items = (b.items || []).filter((it) => !ids.has(it.alert_id)); return { ...b, items, count: Math.max(0, (b.count ?? items.length) - ((b.items || []).length - items.length)) }; });
  }, [allBoxes, waitingItems]);
  const today = read.data?.today || "";
  const zone = read.data?.time_zone || "Africa/Lagos";
  const team = useMemo(() => (people.people || []).filter((p) => !p.invited && p.email !== me), [people.people, me]);
  const everyone = useMemo(() => (people.people || []).filter((p) => !p.invited), [people.people]);
  useEffect(() => { crm.fetchCallSchedule().then(setSchedule, () => setSchedule(null)); }, []);

  // Rows that just closed by themselves fade out with the reason, 4 seconds.
  const closed = read.data?.closed || [];
  useEffect(() => {
    const t0 = Date.now();
    let fresh = false;
    for (const c of closed) if (seen.current[c.card_id] == null) { seen.current[c.card_id] = t0; fresh = true; }
    if (!fresh) return undefined;
    const t = setTimeout(() => setFadeTick((n) => n + 1), 4_100);
    return () => clearTimeout(t);
  }, [closed]);
  const fading = closedRows(closed, Date.now(), 4_000, seen.current);

  // #4847 M60: every box is a list; an item opens bound to it (the shared Previous / Next strip).
  const itemRow = (item) => (item.kind === "work_card" ? { kind: "card", id: item.card_id } : { kind: item.pipeline === "creators" ? "creator" : "host", id: item.record_id });
  const boxOf = (item) => (boxes.find((b) => (b.items || []).includes(item)) || {}).id || "all";
  const openItem = (item) => openListRow(`nextup:${boxOf(item)}`, itemRow(item), ws.open);
  // Leads waiting is its own list: a card opened from it steps through it, never through a box that holds the same card.
  const openWaiting = (item) => openListRow("nextup:waiting", itemRow(item), ws.open);
  useEffect(() => {
    for (const b of boxes) listNav.publish(`nextup:${b.id || "all"}`, { key: `${b.id}`, rows: (b.items || []).filter((it) => it.card_id || it.record_id).map(itemRow), label: b.label || b.title || "Next up" });
    listNav.publish("nextup:waiting", { key: "waiting", rows: waitingItems.filter((it) => it.card_id || it.record_id).map(itemRow), label: "Leads waiting" });
  }, [boxes, waitingItems.map((it) => it.alert_id || it.record_id || it.card_id).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { read.refetch({ quiet: true }); announceNextUpChange(); };
  const onVerb = async (item, verb) => {
    if (verb === "pick_up") {
      setBusy(item.record_id);
      try {
        await crm.pickUp(item.record_id, item.pipeline);
        addToast({ variant: "success", title: `${item.name} is yours`, description: "It left Needs an owner and is in your Next up." });
        refresh();
      } catch (e) { addToast({ variant: "error", title: "Couldn’t pick it up", description: errorWords(e) }); refresh(); }
      finally { setBusy(""); }
      return;
    }
    if (verb === "set_outcome" && (item.meta?.booking_id || item.booking_id)) { setDemoFor(item); return; }
    if (verb === "suggest_lost" && item.record_id) { setLostFor(item); return; }
    if (verb === "call" && item.kind !== "work_card") { openItem(item); setOutcomeFor(item); return; }
    if (verb === "review_setup") { openItem(item); ws.open({ kind: "setup", id: item.record_id }); return; }
    // Decision B: one click opens the setup request already filled in; the owner checks the preview and sends.
    if (verb === "send_setup") { askSetupSend(item.record_id); openItem(item); return; }
    if (verb === "confirm_demo" && item.card_id) { ws.open({ kind: "card", id: item.card_id }); return; }
    openItem(item);
  };
  const done = (words) => { setPushFor(null); setHandFor(null); refresh(); addToast({ variant: "success", title: words }); };
  const cfg = schedule?.config;
  const overdueItems = (boxes.find((b) => b.key === "overdue") || {}).items || [];

  return (
    <div data-next-up="" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div role="group" aria-label="Whose" className="flex rounded-lg border-[1.5px] border-[var(--a-rule)] p-0.5">
          {[["mine", "Mine"], ["team", "Team"]].map(([v, w]) => (
            <button key={v} type="button" aria-pressed={!owner && scope === v} onClick={() => { setOwner(""); setScope(v); if (v !== "team") setStandup(false); }}
              className={`h-9 rounded-md px-3 text-[13px] font-semibold ${!owner && scope === v ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{w}</button>
          ))}
        </div>
        <label className="sr-only" htmlFor="nextup-person">A person</label>
        <select id="nextup-person" value={owner} onChange={(e) => { setOwner(e.target.value); setStandup(false); }} className="h-9 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] text-[13px]">
          <option value="">A person…</option>
          {team.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}
        </select>
        {!owner && scope === "team" && (
          <button type="button" data-standup-toggle="" aria-pressed={standup} onClick={() => setStandup((s) => !s)}
            className={`h-9 rounded-lg px-3 text-[13px] font-semibold ${standup ? INK_BTN : LINE_BTN} ${FOCUS}`}>Overdue · stand-up</button>
        )}
        <button type="button" data-needs-outcome-toggle="" aria-pressed={needsOutcome} onClick={() => setNeedsOutcome((v) => !v)}
          className={`h-9 rounded-lg px-3 text-[13px] font-semibold ${needsOutcome ? INK_BTN : LINE_BTN} ${FOCUS}`}>Needs an outcome</button>
        {today && <span data-date-line="" className="ml-auto text-[13px] text-[var(--a-text2)]">{new Date(`${today}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}{zone ? ` · ${zone}` : ""}</span>}
      </div>
      {cfg && !cfg.on && cfg.off_at && (
        <p data-schedule-off="" role="status" className="rounded-[10px] border-[1.5px] border-dashed border-[var(--a-rule)] px-3 py-2 text-[13px] text-[var(--a-ink)]">
          The call schedule is off since {new Date(cfg.off_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
          {cfg.off_by_name ? ` (${cfg.off_by_name}${cfg.off_reason ? `: “${cfg.off_reason}”` : ""})` : ""}. No new rounds. <a className="font-semibold underline" href="#/work-settings?tab=calls">Turn on</a>
        </p>
      )}
      {read.data && read.data.tasks_on === false && (
        <p data-tasks-off="" role="status" className="rounded-[10px] border-[1.5px] border-dashed border-[var(--a-rule)] px-3 py-2 text-[13px] text-[var(--a-text2)]">
          Tasks are off: every card shows its next action here, but no Work cards are made and the team lead is not told. <a className="font-semibold text-[var(--a-ink)] underline" href="#/work-settings?tab=calls">Call schedule settings</a>
        </p>
      )}
      {needsOutcome ? (
        <NeedsOutcomeList scope={owner || scope === "team" ? "team" : "mine"} zone={zone} onOpen={openItem} />
      ) : read.loading ? <LateSkeleton rows={6} label="Loading Next up" /> : read.error ? (
        <ScreenError title="Couldn’t load Next up" error={read.error} onRetry={read.refetch} />
      ) : standup && !owner && scope === "team" ? (
        <Standup items={overdueItems} now={now} zone={zone} onOpen={openItem} onVerb={onVerb} onPush={setPushFor} onHand={setHandFor} />
      ) : (
        <div className="grid min-w-0 gap-4 min-[1200px]:grid-cols-2">
          {waitingItems.length > 0 && (
            <div className="min-[1200px]:col-span-2" data-leads-waiting="">
              <Box id="next-leads-waiting" title="Leads waiting" count={waitingItems.length}>
                {waitingItems.map((item, i) => <Row key={`${item.alert_id}:${i}`} item={item} now={now} zone={zone} onOpen={openWaiting} onVerb={onVerb} busy={busy === item.record_id} onDone={refresh} />)}
              </Box>
            </div>
          )}
          {boxes.map((s) => (
            <Box key={s.key} id={`next-${s.key}`} title={s.key === "soon" ? "Coming up · next 5 working days" : s.title} count={s.count}>
              {s.key === "today" && fading.map((c) => (
                <div key={c.card_id} data-closed-row="" className="flex min-h-12 items-center gap-2 px-3 py-2 text-[13px] text-[var(--a-text2)] opacity-60 transition-opacity duration-700">
                  <span className="min-w-0 flex-1 break-words line-through">{c.what}</span>
                  <Chip>{c.words}</Chip>
                </div>
              ))}
              {s.items.length === 0 && !(s.key === "today" && fading.length) ? <p className="px-3 py-4 text-[14px] text-[var(--a-text2)]">{EMPTY[s.key] || "Nothing waiting. Nice."}</p>
                : s.key === "soon" ? byDay(s.items, zone).map((d) => (
                  <details key={d.day} open className="min-w-0" data-soon-day={d.day}>
                    <summary className={`flex min-h-9 cursor-pointer items-center gap-2 bg-[var(--a-well)] px-3 text-[12.5px] font-semibold ${FOCUS}`}>{d.label}<span className="tabular-nums text-[var(--a-text2)]">· {d.items.length}</span></summary>
                    {d.items.map((item, i) => <Row key={`${item.alert_id || item.record_id || item.card_id}:${i}`} item={item} now={now} zone={zone} onOpen={openItem} onVerb={onVerb} busy={busy === item.record_id} onDone={refresh} />)}
                  </details>
                ))
                : s.key === "overdue" ? (() => {
                  // #4847 M47: newest overdue first; more than 14 days overdue folds into "Older (N)".
                  const { recent, older } = overdueSplit(s.items, now);
                  const row = (item, i, pre) => <Row key={`${pre}${item.alert_id || item.record_id || item.card_id}:${i}`} item={item} now={now} zone={zone} onOpen={openItem} onVerb={onVerb} busy={busy === item.record_id} onDone={refresh} />;
                  return (
                    <>
                      {recent.map((item, i) => row(item, i, ""))}
                      {older.length > 0 && (
                        <details data-overdue-older={older.length} className="min-w-0">
                          <summary className={`flex min-h-9 cursor-pointer items-center gap-2 bg-[var(--a-well)] px-3 text-[12.5px] font-semibold ${FOCUS}`}>Older ({older.length})<span className="font-normal text-[var(--a-text2)]">· more than 14 days overdue</span></summary>
                          {older.map((item, i) => row(item, i, "old:"))}
                        </details>
                      )}
                    </>
                  );
                })()
                : s.items.map((item, i) => (
                  <Row key={`${item.alert_id || item.record_id || item.card_id}:${i}`} item={item} now={now} zone={zone} onOpen={openItem} onVerb={onVerb} busy={busy === item.record_id} onDone={refresh} />
                ))}
              {s.count > s.items.length && <p className="px-3 py-2 text-[12.5px] text-[var(--a-text2)]">Showing {s.items.length} of {s.count}.</p>}
            </Box>
          ))}
        </div>
      )}
      <OutcomeSheet open={!!outcomeFor} row={outcomeFor} onClose={() => setOutcomeFor(null)} onLogged={refresh} onOpenCard={openItem} />
      <PushSheet item={pushFor} onClose={() => setPushFor(null)} onDone={done} />
      <HandSheet item={handFor} team={everyone} onClose={() => setHandFor(null)} onDone={done} />
      {/* #4847 S8: how the demo went (three choices, an optional note) and the six-touch "mark Lost?". */}
      <DemoOutcomeSheet open={!!demoFor} bookingId={demoFor?.meta?.booking_id || demoFor?.booking_id} name={demoFor?.name || ""} onClose={() => setDemoFor(null)}
        onSaved={(w) => { setDemoFor(null); refresh(); addToast({ variant: "success", title: `Outcome set: ${w}` }); }} />
      <LostSuggestionSheet open={!!lostFor} recordId={lostFor?.record_id} name={lostFor?.name || ""} meta={lostFor?.meta} onClose={() => setLostFor(null)}
        onDone={(w) => { setLostFor(null); refresh(); addToast({ variant: "success", title: w }); }} />
    </div>
  );
}
