// Issue #4931 — Push › Schedule: seven days, and one day in the order it
// happens. Pushes the team set and automatic alerts with a set time share the
// list; an event alert opens to its events, each of which can be skipped.
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Button } from "../ui/Button";
import { alertClock, alertSub, alertTime, clock, count, dayAgenda, dayCounts, dayKey, plural, pushSub, sendingProgress, shortDay, weekDays } from "../../lib/pushPage";
import { FOCUS, Note, ROW_BUTTON, RowName, SkeletonRows, Tag, WhoFilter } from "./parts";

const ROW = "relative grid grid-cols-[82px_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1 border-t border-[var(--a-line)] py-[11px] transition-colors duration-150 min-[700px]:grid-cols-[104px_minmax(0,1fr)_auto] min-[700px]:gap-x-3";
const ACTIONS = "relative z-10 flex flex-wrap items-center gap-1.5 max-[699.98px]:col-start-2";
const bar = (n, step) => (n ? Math.min(30, 4 + n * step) : 2);

function DayStrip({ days, counts, value, onChange }) {
  const box = useRef(null);
  // On a phone the chosen day may be off to the side.
  useEffect(() => {
    const strip = box.current;
    const chosen = strip?.querySelector("[aria-pressed=true]");
    if (chosen) strip.scrollLeft = chosen.offsetLeft - strip.offsetLeft - (strip.clientWidth - chosen.clientWidth) / 2;
  }, [value]);
  return (
    <div ref={box} role="group" aria-label="Day" className="admin-control-scroll -mx-1 grid grid-cols-[repeat(7,58px)] gap-1.5 overflow-x-auto px-1 pb-1.5 pt-3.5 min-[700px]:grid-cols-7">
      {days.map((d) => {
        const c = counts[d.key] || { pushes: 0, alerts: 0 };
        const on = d.key === value;
        return (
          <button
            key={d.key} type="button" data-day={d.key} aria-pressed={on} onClick={() => onChange(d.key)}
            aria-label={`${d.name}, ${plural(c.pushes, "push", "pushes")}, ${plural(c.alerts, "automatic alert")}`}
            className={`cursor-pointer rounded-[13px] border px-2 pb-2 pt-[7px] transition-colors duration-150 hover:bg-[var(--a-soft)] min-[700px]:px-2.5 ${FOCUS} ${on ? "border-[var(--a-text)] shadow-[inset_0_0_0_1px_var(--a-text)]" : "border-[var(--a-line)]"}`}
          >
            <span className="flex flex-col items-center text-[13px] leading-[18px] text-[var(--a-muted)] min-[700px]:flex-row min-[700px]:justify-between">{d.weekday} <b className="font-semibold text-[var(--a-text)]">{d.date}</b></span>
            <span aria-hidden="true" className="mt-1.5 flex h-[30px] items-end gap-0.5">
              <span className="flex-1 rounded-t-[3px] rounded-b-[1px] bg-[var(--a-text)] transition-[height] duration-300" style={{ height: bar(c.pushes, 6) }} />
              <span className="flex-1 rounded-t-[3px] rounded-b-[1px] bg-[var(--a-acc)] transition-[height] duration-300" style={{ height: bar(c.alerts, 4) }} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Progress({ push }) {
  const p = sendingProgress(push);
  if (!p) return null;
  return (
    <span className="block">
      <span className="block text-[13px] leading-[18px] tabular-nums text-[var(--a-muted)]">{count(p.done)} of {count(p.total)} so far</span>
      <span role="progressbar" aria-label="Sent so far" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} className="mt-[7px] block h-[5px] overflow-hidden rounded-[3px] bg-[var(--a-soft)]">
        <span className="block h-full rounded-[3px] bg-[var(--a-acc)] transition-[width] duration-300" style={{ width: `${p.percent}%` }} />
      </span>
    </span>
  );
}

function PushRow({ push, schedule, sending = false, later = false, busy, onEdit, onCancel, onStop }) {
  return (
    <div data-push={push.id} className={`${ROW} ${sending ? "" : "hover:bg-[var(--a-soft)]"}`}>
      <div className="text-sm font-semibold leading-5 tabular-nums text-[var(--a-text)]">
        {sending ? "Now" : clock(push.scheduled_for, schedule.zone)}
        <span className="block text-[13px] font-normal text-[var(--a-muted)]">{later ? shortDay(push.scheduled_for, schedule.zone, schedule.now) : `to ${clock(push.ends_at, schedule.zone)}`}</span>
      </div>
      <RowName name={push.title} sub={pushSub(push, schedule)} onClick={sending ? undefined : () => onEdit(push)} aria-label={sending ? undefined : `Edit ${push.title}`}>{sending ? <Progress push={push} /> : null}</RowName>
      <div className={ACTIONS}>
        {push.late ? <Tag tone="warn">Runs late</Tag> : null}
        {sending ? <Button variant="secondary" size="sm" className={ROW_BUTTON} aria-label={`Stop ${push.title}`} onClick={() => onStop(push)}>Stop</Button> : (
          <>
            <Button variant="secondary" size="sm" className={ROW_BUTTON} tabIndex={-1} aria-hidden="true" onClick={() => onEdit(push)}>Edit</Button>
            <Button variant="ghost" size="sm" className={ROW_BUTTON} loading={busy} aria-label={`Cancel ${push.title}`} onClick={() => onCancel(push)}>Cancel</Button>
          </>
        )}
      </div>
    </div>
  );
}

function AlertRow({ alert, open, busyDate, onOpen, onEdit, onSkip }) {
  const events = alert.events;
  const kids = `events-${alert.alert_id.replaceAll(".", "-")}`;
  return (
    <div data-alert={alert.alert_id} className={`${ROW} hover:bg-[var(--a-soft)]`}>
      <div className="text-sm font-semibold leading-5 tabular-nums text-[var(--a-text)]">
        {alertTime(alert)}
        <span className="block text-[13px] font-normal text-[var(--a-muted)]">{alertClock(alert)}</span>
      </div>
      <RowName name={alert.name} sub={alertSub(alert)} onClick={events ? onOpen : onEdit} aria-expanded={events ? open : undefined} aria-controls={events ? kids : undefined} />
      <div className={ACTIONS}>
        {events ? <ChevronDown aria-hidden="true" className={`pointer-events-none h-4 w-4 text-[var(--a-muted)] transition-transform duration-200 ${open ? "rotate-180" : ""}`} /> : null}
        <Button variant="secondary" size="sm" className={ROW_BUTTON} aria-label={`Edit alert ${alert.name}`} onClick={onEdit}>Edit alert</Button>
      </div>
      {events ? (
        <div id={kids} className={`relative z-10 col-start-2 col-end-[-1] grid transition-[grid-template-rows] duration-300 ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
          <ul className={`min-h-0 overflow-hidden ${open ? "" : "invisible"}`}>
            {events.map((e) => (
              <li key={e.event_date_id} className="flex items-center justify-between gap-2.5 border-t border-[var(--a-line)] py-1.5 text-[13.5px] leading-[18px] first:mt-2">
                <span className={`min-w-0 break-words ${e.skipped ? "text-[var(--a-muted)] line-through" : "text-[var(--a-text)]"}`}>{e.brand_name}: {e.title}</span>
                <Button variant="secondary" size="sm" className={ROW_BUTTON} loading={busyDate === `${alert.alert_id}:${e.event_date_id}`} aria-label={`${e.skipped ? "Put back" : "Skip"} ${e.brand_name}: ${e.title}`} onClick={() => onSkip(alert, e)}>{e.skipped ? "Put back" : "Skip this one"}</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function ScheduleTab({ read, day, who, onDay, onWho, onNew, onEdit, onCancel, onStop, onEditAlert, onSkip, busy }) {
  const [open, setOpen] = useState("");
  const schedule = read.data;
  if (!schedule) {
    if (read.status === "error") {
      return <Note role="alert" title="The schedule didn’t load" action={<Button variant="secondary" className="min-h-11" onClick={read.retry}>Try again</Button>}>Scheduled pushes still go out.</Note>;
    }
    return <div className="pt-3.5"><SkeletonRows label="Loading the schedule" /></div>;
  }
  const days = weekDays(schedule.now, schedule.zone);
  const chosen = days.find((d) => d.key === day) || days[0];
  const rows = dayAgenda(schedule, chosen.key, who);
  const counts = dayCounts(schedule);
  const noPushes = who === "everyone" && !counts[chosen.key]?.pushes;
  const newPush = <Button className="min-h-11" icon={Plus} onClick={onNew}>New push</Button>;
  return (
    <>
      <DayStrip days={days} counts={counts} value={chosen.key} onChange={(key) => { setOpen(""); onDay(key === days[0].key ? "" : key); }} />
      <p className="flex flex-wrap gap-x-4 gap-y-1 py-1.5 text-[13px] text-[var(--a-muted)]">
        <span className="whitespace-nowrap"><i aria-hidden="true" className="me-1.5 inline-block h-[9px] w-[9px] rounded-[3px] bg-[var(--a-text)]" />Pushes you scheduled</span>
        <span className="whitespace-nowrap"><i aria-hidden="true" className="me-1.5 inline-block h-[9px] w-[9px] rounded-[3px] bg-[var(--a-acc)]" />Automatic alerts at a set time</span>
      </p>
      <WhoFilter value={who} onChange={onWho} />
      {rows.map((r) => (r.kind === "alert" ? (
        <AlertRow
          key={r.key} alert={r.alert} open={open === r.key} busyDate={busy} onOpen={() => setOpen(open === r.key ? "" : r.key)}
          onEdit={() => onEditAlert(r.alert.alert_id)} onSkip={onSkip}
        />
      ) : <PushRow key={r.key} push={r.push} schedule={schedule} sending={r.kind === "sending"} busy={busy === r.push.id} onEdit={onEdit} onCancel={onCancel} onStop={onStop} />))}
      {rows.length && noPushes ? <Note title={`No pushes on ${chosen.key === dayKey(schedule.now, schedule.zone) ? "this day" : chosen.long}`} action={newPush}>Automatic alerts still go out.</Note> : null}
      {rows.length ? null : <Note title={who === "everyone" ? `No pushes on ${chosen.long}` : "Nothing at a set time for them"} action={who === "everyone" ? newPush : null}>{who === "everyone" ? "Automatic alerts still go out." : "Pick another day, or start a push."}</Note>}
      <p className="text-pretty border-t border-[var(--a-line)] py-4 text-[13.5px] text-[var(--a-muted)]">Sales, RSVPs and messages have no set time. They go the moment they happen, and are under Automatic.</p>
      {schedule.later.length ? (
        <section aria-label="After these seven days">
          <h2 className="pb-1.5 pt-2 text-[13.5px] font-semibold text-[var(--a-muted)]">After these seven days</h2>
          {schedule.later.map((p) => <PushRow key={p.id} push={p} schedule={schedule} later busy={busy === p.id} onEdit={onEdit} onCancel={onCancel} />)}
        </section>
      ) : null}
      {schedule.drafts.length ? (
        <section aria-label="Drafts">
          <h2 className="pb-1.5 pt-2 text-[13.5px] font-semibold text-[var(--a-muted)]">Drafts</h2>
          {schedule.drafts.map((d) => (
            <div key={d.id} data-push={d.id} className={`${ROW} hover:bg-[var(--a-soft)]`}>
              <div className="text-sm font-semibold text-[var(--a-muted)]">No time yet</div>
              <RowName name={d.title} sub={pushSub(d, schedule)} onClick={() => onEdit(d)} aria-label={`Edit draft ${d.title}`} />
              <div className={ACTIONS}>
                <Button variant="secondary" size="sm" className={ROW_BUTTON} tabIndex={-1} aria-hidden="true" onClick={() => onEdit(d)}>Edit</Button>
              </div>
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}
