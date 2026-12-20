// Issue #4847 S4, S32.5, S32.6 — Work › Calls.
//
// Weekly progress ("23 of 60 calls") with a bar, then Due today (every open,
// unparked card, all stages until Lost; no date means today), Place pool new,
// Win-back, and Live not selling / at risk. Call copies the number and opens
// the phone's dialer (tel:; opening the PressOne app from a link is
// unverified, S32.6); the row then shows Set outcome until one is logged.
// Filters: Owner and Country. Sheets: Add from place pool and Bring back Lost,
// each confirming the exact number it will add.
import { listNav, openListRow } from "../../lib/listNav";
import { useEffect, useMemo, useState } from "react";
import { useHashQuery } from "../../hooks/useHashQuery";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { parseFilters, withFilters } from "../../lib/workFilters";
import { Box, Chip, FOCUS, GradeDisc, LateSkeleton, NoOwner, OwnerAvatar, ReasonSheet, ScreenError, SourceChip } from "./WorkKit";
import { CardPicker } from "../messages/CardPicker";
import { callLine, newCardNameForCall, sameNumberCalls } from "../../lib/channelsModel";
import { OutcomeSheet } from "./OutcomeSheet";
import { FilterBar } from "./FilterBar";
import { TranscriptToggle } from "./CallRow";
import { Button } from "../ui/Button";

const OUTCOME_WORDS = { no_answer: "No answer", call_back: "Call back", spoke_follow_up: "Spoke", demo_booked: "Demo booked", not_interested: "Not interested", wrong_number: "Wrong number" };

export function PlacePoolSheet({ open, onClose, onDone }) {
  const { addToast } = useToast();
  const [city, setCity] = useState("");
  const [score, setScore] = useState(120);
  const [n, setN] = useState(20);
  const read = useOpsPoll(() => crm.placePoolLoad(city || null, score, n, null, true), { key: `pool|${city}|${score}|${n}`, intervalMs: 600_000, enabled: open });
  const cities = read.data?.cities || [];
  const will = city ? Number(read.data?.will_add || 0) : 0;
  return (
    <ReasonSheet open={open} title="Add from place pool" saveLabel={will ? `Add ${will} ${will === 1 ? "card" : "cards"}` : "Add"} extraValid={will > 0}
      intro="Places with a phone that are not on a card yet, best first. They come to you as New leads."
      onCancel={onClose}
      onSave={async (reason) => {
        try {
          const r = await crm.placePoolLoad(city, score, n, reason, false);
          addToast({ variant: "success", title: `Added ${r.added} from the place pool`, description: r.duplicates ? `${r.duplicates} were already cards.` : undefined });
          onDone(); onClose(); return "";
        } catch (e) { return errorWords(e); }
      }}>
      <div role="group" aria-label="City" className="flex flex-wrap gap-1.5">
        {cities.map((c) => (
          <button key={c.id} type="button" aria-pressed={city === c.id} onClick={() => setCity(c.id)}
            className={`min-h-11 rounded-lg border-[1.5px] px-3 text-[13px] font-semibold ${city === c.id ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)]"} ${FOCUS}`}>
            {c.name} {c.available} ({c.at_score} at {score}+)
          </button>
        ))}
        {!read.loading && !cities.length && <p className="text-[13px] text-[var(--a-text2)]">No places with a phone are waiting.</p>}
      </div>
      <label className="flex flex-col gap-1 text-[13px] font-semibold">Minimum score: {score}
        <input type="range" min={0} max={200} step={10} value={score} onChange={(e) => setScore(Number(e.target.value))} className="h-11" />
      </label>
      <label className="flex flex-col gap-1 text-[13px] font-semibold">How many this week: {n}
        <input type="range" min={1} max={100} value={n} onChange={(e) => setN(Number(e.target.value))} className="h-11" />
      </label>
    </ReasonSheet>
  );
}

export function WinbackSheet({ open, onClose, onDone }) {
  const { addToast } = useToast();
  const [reasons, setReasons] = useState([]);
  const [n, setN] = useState(20);
  const read = useOpsPoll(() => crm.winback(reasons, n, null, true), { key: `winback|${reasons.join("|")}|${n}`, intervalMs: 600_000, enabled: open });
  const will = Number(read.data?.will_bring_back || 0);
  return (
    <ReasonSheet open={open} title="Bring back Lost" saveLabel={will ? `Bring back ${will}` : "Bring back"} extraValid={will > 0}
      intro="Lost cards with a phone come back as New leads from Win-back."
      onCancel={onClose}
      onSave={async (reason) => {
        try {
          const r = await crm.winback(reasons, n, reason, false);
          addToast({ variant: "success", title: `Brought back ${r.brought_back}` });
          onDone(); onClose(); return "";
        } catch (e) { return errorWords(e); }
      }}>
      <div role="group" aria-label="Lost reasons" className="flex flex-col gap-1">
        {(read.data?.reasons || []).map((r) => (
          <label key={r.reason} className="flex min-h-11 items-center gap-2 text-[14px]">
            <input type="checkbox" checked={reasons.includes(r.reason)} onChange={(e) => setReasons(e.target.checked ? [...reasons, r.reason] : reasons.filter((x) => x !== r.reason))} />
            <span className="min-w-0 flex-1">{r.reason}</span><span className="tabular-nums text-[12.5px] text-[var(--a-text2)]">{r.count} · {r.with_phone} with a phone</span>
          </label>
        ))}
        {!read.loading && !(read.data?.reasons || []).length && <p className="text-[13px] text-[var(--a-text2)]">Nothing is Lost.</p>}
      </div>
      <label className="flex flex-col gap-1 text-[13px] font-semibold">How many: {n}
        <input type="range" min={1} max={100} value={n} onChange={(e) => setN(Number(e.target.value))} className="h-11" />
      </label>
    </ReasonSheet>
  );
}

export function CallsView({ me }) {
  const [search, setSearch] = useHashQuery("work-board");
  const filters = useMemo(() => parseFilters(search), [search]);
  const ws = useWorkspacePanels();
  const people = usePeopleDirectory();
  const { addToast } = useToast();
  const owner = filters.owner.length === 1 && filters.owner[0] !== "me" ? filters.owner[0] : null;
  const scope = owner ? "person" : filters.owner.includes("all") ? "team" : "mine";
  const country = filters.country.length === 1 ? filters.country[0] : null;
  const read = useOpsPoll(() => crm.fetchCalls(scope, owner, country), { key: `calls|${scope}|${owner || ""}|${country || ""}`, intervalMs: 60_000 });
  const [called, setCalled] = useState(() => new Set());
  const [outcomeFor, setOutcomeFor] = useState(null);
  const [sheet, setSheet] = useState("");
  const sections = read.data?.sections || [];
  const week = read.data?.week;
  const rows = sections.flatMap((s) => s.items);
  // #4847 M60: the calls list steps with the shared Previous / Next strip.
  const callRow = (r) => ({ kind: r.pipeline === "creators" ? "creator" : "host", id: r.record_id, label: r.name });
  const open = (r) => openListRow("calls", callRow(r), ws.open);
  useEffect(() => { listNav.publish("calls", { key: `${scope}|${owner || ""}|${country || ""}`, rows: rows.map(callRow), label: "Calls" }); }, [read.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const call = async (r) => {
    if (r.phone) {
      try { await navigator.clipboard.writeText(r.phone); } catch { /* copying is a help, the dialer still opens */ }
      addToast({ variant: "info", title: `Calling ${r.name}`, description: `${r.phone} is copied. Paste it into PressOne, or use the phone’s dialer.` });
      window.location.href = `tel:${String(r.phone).replace(/[^\d+]/g, "")}`;
    } else {
      addToast({ variant: "warning", title: `${r.name} has no phone number`, description: "Add one on the card." });
      open(r);
    }
    setCalled((prev) => new Set(prev).add(r.record_id));
  };
  const setF = (next) => setSearch(withFilters(search, next), { replace: true });
  const pct = week ? Math.min(100, Math.round((Number(week.done) / Math.max(1, Number(week.target))) * 100)) : 0;
  const team = (people.people || []).filter((p) => !p.invited);
  return (
    <div data-calls="" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {week && (
          <div data-week-progress="" className="flex min-w-[14rem] flex-1 flex-col gap-1">
            <span className="text-[15px] font-semibold text-[var(--a-ink)]">{week.done} of {week.target} calls this week</span>
            <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[var(--a-well)]"><span className="block h-full bg-[var(--a-ink)]" style={{ width: `${pct}%` }} /></span>
          </div>
        )}
        <span className="flex flex-wrap gap-1.5">
          <Button variant="secondary" className="min-h-11" onClick={() => setSheet("pool")}>Add from place pool</Button>
          <Button variant="secondary" className="min-h-11" onClick={() => setSheet("winback")}>Bring back Lost</Button>
        </span>
      </div>
      <FilterBar scope="calls" rows={rows} filters={filters} onChange={setF} shown={rows.length} total={rows.length} noun="calls" me={me}
        fields={[
          { key: "owner", label: "Owner", options: [{ value: "me", label: "Me" }, { value: "all", label: "Everyone" }, ...team.filter((p) => p.email !== me).map((p) => ({ value: p.email, label: p.name }))] },
          { key: "country", label: "Country", options: [{ value: "NG", label: "Nigeria" }, { value: "US", label: "United States" }] },
        ]}
        onApplyView={(params) => setF(params)} />
      {read.loading ? <LateSkeleton rows={5} label="Loading calls" /> : read.error ? <ScreenError title="Couldn’t load the calls" error={read.error} onRetry={read.refetch} /> : (
        <div className="flex min-w-0 flex-col gap-4">
          {sections.map((s) => (
            <Box key={s.key} title={s.title} count={s.count}>
              {s.items.length === 0 ? <p className="px-3 py-4 text-[14px] text-[var(--a-text2)]">Nothing waiting. Nice.</p> : s.items.map((r) => {
                const o = r.owners?.[0];
                const waiting = called.has(r.record_id);
                return (
                  <div key={r.record_id} data-call-row={r.record_id} className="flex min-h-16 min-w-0 items-center gap-2 px-3 py-2">
                    <button type="button" onClick={() => open(r)} className={`flex min-w-0 flex-1 flex-col items-start gap-1 text-left ${FOCUS}`}>
                      <span className="flex w-full min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="break-words text-[15px] font-semibold text-[var(--a-ink)]">{r.name}</span>
                        <span className="break-words text-[13px] text-[var(--a-text2)]">{r.last?.outcome ? `${OUTCOME_WORDS[r.last.outcome] || r.last.outcome} last time` : r.last ? "Touched before" : "Never called"}</span>
                      </span>
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <GradeDisc grade={r.grade} />
                        {r.city && <span className="text-[12.5px] text-[var(--a-text2)]">{r.city}</span>}
                        <SourceChip source={r.source} />
                        <Chip>{r.tries || 0} of 6 tries</Chip>
                        {o ? <OwnerAvatar owner={o} /> : <NoOwner />}
                      </span>
                    </button>
                    {waiting ? (
                      <button type="button" data-set-outcome="" onClick={() => setOutcomeFor(r)} className={`h-11 shrink-0 rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`}>Set outcome</button>
                    ) : (
                      <button type="button" data-call="" onClick={() => call(r)} className={`h-11 shrink-0 rounded-lg bg-[var(--a-acc)] px-4 text-[13px] font-semibold text-[var(--a-ink)] ${FOCUS}`}>Call</button>
                    )}
                  </div>
                );
              })}
            </Box>
          ))}
        </div>
      )}
      <UnlinkedCalls />
      <OutcomeSheet open={!!outcomeFor} row={outcomeFor} onClose={() => setOutcomeFor(null)} onOpenCard={open}
        onLogged={(r) => { setCalled((prev) => { const n = new Set(prev); n.delete(r.record_id); return n; }); read.refetch({ quiet: true }); }} />
      <PlacePoolSheet open={sheet === "pool"} onClose={() => setSheet("")} onDone={() => read.refetch({ quiet: true })} />
      <WinbackSheet open={sheet === "winback"} onClose={() => setSheet("")} onDone={() => read.refetch({ quiet: true })} />
    </div>
  );
}

// #4847 S29.8: calls to or from a number that is on no card, to link to one (or make one with + New).
// M50: the name the team saved in PressOne shows beside the number, and New card makes a host card
// with that name and number, then puts every unlinked call with that number on it.
function UnlinkedCalls() {
  const { addToast } = useToast();
  const read = useOpsPoll(() => crm.fetchUnlinkedCalls(50), { key: "calls-unlinked", intervalMs: 120_000 });
  const [pick, setPick] = useState(null);
  const [making, setMaking] = useState(null);
  const items = Array.isArray(read.data?.items) ? read.data.items : [];
  const makeCard = async (c) => {
    setMaking(c.id);
    try {
      const res = await crm.createRecord("hosts", { name: newCardNameForCall(c), identifiers: [{ kind: "phone", value: c.number }] }, crm.newRequestKey());
      const rec = res?.status === "duplicate" ? res.existing : res?.record;
      if (!rec?.id) throw new Error("The server did not return the card.");
      const all = await crm.fetchUnlinkedCalls(200);
      const same = sameNumberCalls(all?.items, c.number);
      for (const x of same) await crm.linkCall(x.id, rec.id);
      read.refetch({ quiet: true });
      addToast({ variant: res?.status === "duplicate" ? "info" : "success",
        title: res?.status === "duplicate" ? `Already on ${rec.name}: ${same.length} call${same.length === 1 ? "" : "s"} linked` : `Card made: ${rec.name}`,
        description: res?.status === "duplicate" ? undefined : `${same.length} call${same.length === 1 ? "" : "s"} on it. Grade it to start the calls.` });
    } catch (e) {
      addToast({ variant: "error", title: "No card made", description: errorWords(e) });
    } finally { setMaking(null); }
  };
  if (read.loading || read.error || items.length === 0) return null;
  return (
    <Box title="Needs linking" count={read.data?.count ?? items.length}>
      {items.map((c) => (
        <div key={c.id} data-unlinked-call={c.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1 break-words">{c.saved_name && <b data-saved-name="">{c.saved_name} · </b>}<b>{c.number || "Unknown number"}</b> · {callLine(c)}{c.summary ? ` · ${c.summary}` : ""}</span>
          <button type="button" onClick={() => setPick(c)} className={`min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 font-semibold ${FOCUS}`}>Link to a card</button>
          {c.number && <button type="button" data-call-new-card="" disabled={!!making} onClick={() => makeCard(c)}
            className={`min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 font-semibold disabled:opacity-50 ${FOCUS}`}>{making === c.id ? "Making…" : "New card"}</button>}
          {c.has_transcript && c.can_hear && <div className="basis-full"><TranscriptToggle callId={c.id} /></div>}
        </div>
      ))}
      <CardPicker open={!!pick} title={`Link the call with ${pick?.number || "this number"}`} onClose={() => setPick(null)}
        onPick={async (rec) => { await crm.linkCall(pick.id, rec.id); setPick(null); read.refetch({ quiet: true }); addToast({ variant: "success", title: `Logged on ${rec.name}` }); }} />
    </Box>
  );
}
