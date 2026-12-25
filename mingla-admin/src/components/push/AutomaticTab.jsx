// Issue #4931 — Push › Automatic: every alert Mingla sends by itself, in
// groups, with what it did in the last 30 days and its switch.
import { Button } from "../ui/Button";
import { alertGoes, groupAlerts, openedShare, phoneShare } from "../../lib/pushAlerts";
import { pausedWords, sayAlert } from "../../lib/customAlerts";
import { count, recorded } from "../../lib/pushPage";
import { HINT, Note, ROW_BUTTON, RowName, SkeletonRows, Switch, Tag, WhoFilter } from "./parts";

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 min-[900px]:grid-cols-[minmax(0,1fr)_92px_92px_92px_64px]";
const ROW = `relative ${COLUMNS} items-center border-t border-[var(--a-line)] py-[11px] transition-colors duration-150 hover:bg-[var(--a-soft)]`;
const NUMBER = "hidden text-end text-sm tabular-nums min-[900px]:block";
const GROUP = "pb-1.5 pt-4 text-[13.5px] font-semibold text-[var(--a-muted)]";

function Num({ value, quiet }) {
  return <span className={`${NUMBER} ${quiet ? "text-[var(--a-muted)]" : ""}`}>{value === null ? <span className="text-[13px] text-[var(--a-muted)]">No count yet</span> : value}</span>;
}

function Row({ alert, id, sub, note, switchable = true, onOpen, onSwitch, children }) {
  const off = switchable && !alert.on;
  const sent = recorded(alert.sent_30d) ? count(alert.sent_30d) : null;
  const quiet = off && !note; // said in words and in Admin's quiet ink, never faded
  return (
    <div data-alert={id} className={ROW}>
      <div className="min-w-0">
        <RowName name={alert.name} sub={quiet ? `Off · ${sub}` : sub} quiet={quiet} onClick={onOpen}>
          {note ? <span className="block text-[13px] leading-[18px] text-[var(--color-error-700)]">{note}</span> : null}
          <span className="block text-[13px] leading-[18px] text-[var(--a-muted)] min-[900px]:hidden">{sent === null ? "No count yet" : `${sent} in 30 days`}</span>
        </RowName>
      </div>
      <Num value={sent} quiet={quiet} /><Num value={phoneShare(alert)} quiet={quiet} /><Num value={openedShare(alert)} quiet={quiet} />
      <div className="relative z-10 flex justify-end">
        {children || <Switch label={alert.name} data-switch={id} checked={alert.on} disabled={alert.always_on} title={alert.always_on ? "Always on" : undefined} onChange={(on) => onSwitch(on)} />}
      </div>
    </div>
  );
}

export function AutomaticTab({ read, custom, stopped, who, search, onWho, onOpen, onSwitch, onOpenCustom, onSwitchCustom, onClear }) {
  if (!read.data) {
    if (read.status === "error") {
      return <Note role="alert" title="The alerts didn’t load" action={<Button variant="secondary" className="min-h-11" onClick={read.retry}>Try again</Button>}>They still go out as normal.</Note>;
    }
    return <div className="pt-3.5"><SkeletonRows label="Loading the alerts" rows={8} /></div>;
  }
  const groups = groupAlerts(read.data, who, search);
  const mine = groupAlerts({ groups: ["Made by you"], alerts: custom.map((c) => ({ ...c, group: "Made by you", audience: c.app === "host" ? "Hosts" : "Explorers", goes: sayAlert(c), words: [{ title: c.title, body: c.body }], on: c.state === "on" })) }, who, search)[0]?.alerts || [];
  // With none built yet it still says so, before someone builds one.
  const saysStopped = stopped && who === "everyone" && !search.trim();
  return (
    <>
      <WhoFilter value={who} onChange={onWho} />
      <div className={`${COLUMNS} hidden py-2 text-[13px] text-[var(--a-muted)] min-[900px]:grid`}>
        <span>Alert</span><span className="text-end">Last 30 days</span><span className="text-end">On a phone</span><span className="text-end">Opened</span><span className="sr-only">On or off</span>
      </div>
      <p className={`${HINT} pb-1`}>Opened includes rows cleared with “Mark all as read”.</p>
      {mine.length || saysStopped ? (
        <section aria-label="Made by you">
          <h2 className={GROUP}>Made by you</h2>
          {stopped ? <p role="status" className="text-pretty mb-2.5 rounded-md bg-[var(--color-error-50)] px-3.5 py-2.5 text-[13.5px] leading-[19px] text-[var(--color-error-700)]"><b className="font-semibold">All of these are stopped.</b> None go out, even the ones that are on. Mingla’s own alerts still do.</p> : null}
          {mine.map((c) => (
            <Row key={c.id} id={c.id} alert={c} sub={`${c.audience} · ${c.goes}`} note={c.state === "needs_fixing" ? pausedWords(c) : null} switchable onOpen={() => onOpenCustom(c.id)} onSwitch={(on) => onSwitchCustom(c.id, on)}>
              {c.state === "needs_fixing" ? <Button variant="secondary" size="sm" className={ROW_BUTTON} aria-label={`Fix ${c.name}`} onClick={() => onOpenCustom(c.id)}>Fix it</Button> : null}
            </Row>
          ))}
        </section>
      ) : null}
      {groups.map((g) => (
        <section key={g.name} aria-label={g.name}>
          <h2 className={GROUP}>{g.name}</h2>
          {g.alerts.map((a) => (
            <Row key={a.id} id={a.id} alert={a} sub={alertGoes(a)} switchable={a.released} onOpen={() => onOpen(a.id)} onSwitch={(on) => onSwitch(a, on)}>
              {a.released ? null : <Tag>Not released yet</Tag>}
            </Row>
          ))}
        </section>
      ))}
      {groups.length || mine.length ? null : <Note title="No alert matches" action={<Button variant="secondary" className="min-h-11" onClick={onClear}>Clear</Button>}>Try another word, or clear the filter.</Note>}
    </>
  );
}
