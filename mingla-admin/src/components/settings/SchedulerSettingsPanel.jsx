// #4820 — Outreach › Booking: one card per scheduler (Host demo, Creators
// call, Locals call). Owners and admins only (the page is gated in
// lib/access.js and every RPC checks scheduler_settings_can_edit again).
//
// A card holds: on/off; teammates who take calls (round-robin) with their
// calendar's read status; bookable hours and their time zone; the booker's
// own hours; call length; calls at the same time; notice, how far ahead and
// open days; the daily cap; who gets the "New Mingla call" email; and Save
// with "Last changed by …". Teammates save as soon as they are added or
// removed; everything else saves with Save. The words are the design's
// (#4820 design addenda 2 and 3, and the calls-at-the-same-time addition).
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { SectionCard } from "../ui/Card";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { TimeZoneCombobox } from "../ui/TimeZoneCombobox";
import { useToast } from "../../context/ToastContext";
import { useOnline } from "../../hooks/useCrmPipeline";
import {
  DAYS, LENGTH_OPTIONS, MAX_EXTRA_RECIPIENTS, MAX_TEAMMATES, SERVER_FIELD, allTeammatesUnreadable, capLine, capMinutesOf,
  changedSettings, draftErrors, draftFrom, hoursSummary, lastChangedLine, minuteOptions, schedulerPath, teammateStatus,
} from "../../lib/schedulerSettings";
import {
  addSchedulerTeammate, probeCalendars, removeSchedulerTeammate, saveSchedulerSettings,
} from "../../services/schedulerSettingsService";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const GROUP = "flex min-w-0 flex-col gap-3 border-t border-[var(--a-line)] pt-4 first:border-t-0 first:pt-0";
const HEAD = "text-[13px] font-semibold text-[var(--color-text-primary)]";
const HELP = "text-[12.5px] text-[var(--color-text-tertiary)]";
const ERR = "text-xs text-[var(--color-error-500)]";
const HOUR_OPTIONS = Array.from({ length: 25 }, (_, h) => ({ value: String(h), label: String(h) }));
const CAP_MINUTE_OPTIONS = [0, 10, 20, 30, 40, 50].map((m) => ({ value: String(m), label: String(m) }));
const FIELD_ORDER = ["days", "from", "to", "tz", "bookerTo", "length", "concurrent", "noticeHours", "lookahead", "openDays", "cap", "notifyTo",
  "extra0", "extra1", "extra2", "extra3", "extra4"];
const serverWords = (err) => String(err?.message || "").replace(/^[a-z_]+:\s*/, "");

/** A switch with its own accessible name (the card's on/off and the two section toggles). */
function Switch({ checked, onChange, label, children, disabled = false }) {
  return (
    <span className="inline-flex min-h-11 items-center gap-3">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors duration-150 ${checked ? "bg-[var(--a-text)]" : "bg-[var(--gray-300)]"} ${FOCUS}`}
      >
        <span className={`pointer-events-none mt-0.5 inline-block h-5 w-5 rounded-full bg-[var(--a-panel)] shadow-sm transition-transform duration-150 ${checked ? "translate-x-[22px]" : "translate-x-0.5"}`} />
      </button>
      {children ? <span className="text-sm text-[var(--color-text-primary)]">{children}</span> : null}
    </span>
  );
}

export function SchedulerCard({ card: initial, eligible = [], onReload }) {
  const ids = useId();
  const { addToast } = useToast();
  const online = useOnline();
  const [card, setCard] = useState(initial);
  const [draft, setDraft] = useState(() => draftFrom(initial));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [checking, setChecking] = useState({});
  const [probeFailed, setProbeFailed] = useState({});
  const [add, setAdd] = useState({ email: "", cal: "", busy: false, error: null, field: null });
  const rootRef = useRef(null);

  useEffect(() => { setCard(initial); setDraft(draftFrom(initial)); setErrors({}); setStale(false); }, [initial]);

  const teammates = Array.isArray(card.teammates) ? card.teammates : [];
  const path = schedulerPath(card.key);
  const changes = useMemo(() => changedSettings(card, draft), [card, draft]);
  const dirty = Object.keys(changes).length > 0;
  const len = Number(draft.length) || 20;
  const set = (patch) => { setDraft((d) => ({ ...d, ...patch })); setJustSaved(false); };
  const focusField = (field) => window.requestAnimationFrame(() => rootRef.current?.querySelector(`[data-field="${field}"]`)?.focus());
  const errorProps = (field) => ({
    "data-field": field,
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? `${ids}-${field}-err` : undefined,
  });
  const fieldError = (field) => (errors[field] ? <p role="alert" id={`${ids}-${field}-err`} className={ERR}>{errors[field]}</p> : null);

  async function doSave() {
    setConfirmOff(false);
    setSaving(true);
    try {
      const next = await saveSchedulerSettings(card.key, changes, card.updated_at);
      setCard(next);
      setDraft(draftFrom(next));
      setErrors({});
      setJustSaved(true);
      addToast({ variant: "success", title: next.enabled === false ? `${card.name} saved: off` : `${card.name} saved` });
    } catch (err) {
      if (err?.code === "PT409") {
        setStale(true);
      } else if (err?.code === "22023" && err.field) {
        const field = SERVER_FIELD[err.field] || err.field;
        setErrors({ [field]: serverWords(err) });
        focusField(field);
      } else if (err?.code === "42501") {
        addToast({ variant: "error", title: "Only owners and admins can change booking settings." });
      } else {
        console.error("[booking] save failed:", err?.code || err?.message || err);
        addToast({ variant: "error", title: "Couldn’t save. Check your connection and try again." });
      }
    } finally {
      setSaving(false);
    }
  }

  function onSave() {
    const found = draftErrors(draft, teammates.length);
    setErrors(found);
    const first = FIELD_ORDER.find((f) => found[f]);
    if (first) { focusField(first); return; }
    if (card.enabled !== false && draft.enabled === false) { setConfirmOff(true); return; }
    void doSave();
  }

  // ── Teammates ─────────────────────────────────────────────────────────────
  const onCard = teammates.map((t) => t.teammate_email);
  const options = eligible.filter((p) => !onCard.includes(p.email));
  const nameOf = (email) => eligible.find((p) => p.email === email)?.name || email;
  const applyCard = (next) => {
    setCard(next);
    // Removing the last teammate resets calls at the same time to 1 on the server.
    setDraft((d) => ({ ...d, concurrent: next.teammates?.length ? d.concurrent : String(next.max_concurrent_calls ?? 1) }));
  };

  async function addTeammate() {
    const email = add.email;
    const cal = add.cal.trim();
    if (!email) { setAdd((a) => ({ ...a, error: "Choose a teammate.", field: "email" })); return; }
    if (!cal) { setAdd((a) => ({ ...a, error: "Add their calendar address.", field: "cal" })); return; }
    if (onCard.includes(email)) { setAdd((a) => ({ ...a, error: `Already taking ${card.name} calls.`, field: "email" })); return; }
    setAdd((a) => ({ ...a, busy: true, error: null, field: null }));
    const person = nameOf(email);
    let readable = false;
    try {
      const [result] = await probeCalendars(card.key, [cal]);
      readable = result?.readable === true;
    } catch (err) {
      console.error("[booking] calendar check failed:", err?.code || err?.message || err);
      setAdd((a) => ({ ...a, busy: false, error: "Couldn’t check this calendar. Try again.", field: "cal" }));
      return;
    }
    if (!readable) {
      setAdd((a) => ({ ...a, busy: false, error: `Mingla can’t read ${person}’s calendar. Share it with the connected Google account, then try again. Nothing was added.`, field: "cal" }));
      return;
    }
    try {
      const next = await addSchedulerTeammate(card.key, email, cal);
      // Record "Can read" on the saved row (best effort; the row shows Not checked otherwise).
      const saved = next.teammates?.find((t) => t.teammate_email === email);
      if (saved) {
        saved.readable = true;
        saved.last_checked_at = new Date().toISOString();
        probeCalendars(card.key, [saved.calendar_id]).catch((err) => console.error("[booking] status record failed:", err?.code || err?.message || err));
      }
      applyCard(next);
      setAdd({ email: "", cal: "", busy: false, error: null, field: null });
      addToast({ variant: "success", title: `${person} added to ${card.name}` });
    } catch (err) {
      setAdd((a) => ({ ...a, busy: false, error: serverWords(err) || "Couldn’t add this teammate. Try again.", field: err?.field === "calendar_id" ? "cal" : "email" }));
    }
  }

  async function checkAgain(t) {
    setChecking((c) => ({ ...c, [t.teammate_email]: true }));
    setProbeFailed((p) => ({ ...p, [t.teammate_email]: false }));
    try {
      const [result] = await probeCalendars(card.key, [t.calendar_id]);
      setCard((c) => ({
        ...c,
        teammates: c.teammates.map((x) => (x.teammate_email === t.teammate_email
          ? { ...x, readable: result?.readable === true, last_error: result?.reason || null, last_checked_at: new Date().toISOString() }
          : x)),
      }));
    } catch (err) {
      console.error("[booking] calendar check failed:", err?.code || err?.message || err);
      setProbeFailed((p) => ({ ...p, [t.teammate_email]: true }));
    } finally {
      setChecking((c) => ({ ...c, [t.teammate_email]: false }));
    }
  }

  async function removeTeammate() {
    const t = removing;
    setRemoving(null);
    try {
      const next = await removeSchedulerTeammate(card.key, t.teammate_email);
      applyCard(next);
      addToast({ variant: "success", title: `${t.name || t.teammate_email} removed from ${card.name}` });
    } catch (err) {
      console.error("[booking] remove failed:", err?.code || err?.message || err);
      addToast({ variant: "error", title: `Couldn’t remove ${t.name || "this teammate"}.`, description: serverWords(err) || "Try again." });
    }
  }

  const hourOptions = minuteOptions(20, 0, 1440);
  const capMins = capMinutesOf(draft);
  const noTeam = teammates.length === 0;
  const concurrent = Number(draft.concurrent) || 1;

  return (
    <div ref={rootRef} data-scheduler-card={card.key}>
      <SectionCard
        title={card.name}
        subtitle={`${path} · ${card.duration_minutes}-minute calls`}
        badge={(
          <>
            {card.enabled === false && <Badge variant="error">Off</Badge>}
            {dirty && <Badge variant="warning">Unsaved changes</Badge>}
          </>
        )}
        action={(
          <Switch checked={draft.enabled} onChange={(v) => set({ enabled: v })} label={`${card.name} takes bookings`}>
            {draft.enabled ? "Taking bookings" : "Off"}
          </Switch>
        )}
      >
        <div className="flex min-w-0 flex-col gap-4">
          {card.enabled === false && (
            <div role="note" className="rounded-xl bg-[var(--a-stop-bg)] px-4 py-3 text-[13px] text-[var(--a-stop-ink)]" data-scheduler-off="">
              <b>Off.</b> {path} shows “Let’s find a time by email.” and the after-form scheduler says Kunle will call. Calls already booked, their reminders and Admin stay as they are.
            </div>
          )}
          {allTeammatesUnreadable(card) && (
            <div role="alert" className="rounded-xl bg-[var(--color-error-50)] px-4 py-3 text-[13px] text-[var(--color-error-700)]" data-scheduler-all-unreadable="">
              No teammate’s calendar can be read, so {path} offers no times. Fix one below.
            </div>
          )}
          {stale && (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-[var(--color-error-50)] px-4 py-3 text-[13px] text-[var(--color-error-700)]" data-scheduler-stale="">
              <span className="min-w-0 flex-1">Someone else changed this. Reload to see it.</span>
              <Button type="button" variant="secondary" size="sm" className="min-h-11" onClick={() => onReload?.()}>Reload</Button>
            </div>
          )}

          {/* 1. Teammates who take calls */}
          <section className={GROUP} aria-labelledby={`${ids}-team`} data-scheduler-teammates="">
            <h4 id={`${ids}-team`} className={HEAD}>Teammates who take calls</h4>
            <p className={HELP}>A time shows when any one teammate is free. The call goes to the free teammate with the fewest calls in the last 14 days, and lands in their calendar.</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[var(--a-line)] px-3.5 py-3">
              <span className="font-semibold text-[var(--color-text-primary)]">Shared booking calendar</span>
              <Badge>Always read</Badge>
              <span className={HELP}>Blocks every scheduler · new calls are created here</span>
            </div>
            {noTeam && <p className="text-[13px] text-[var(--color-text-secondary)]">No teammates yet. Times show whenever the shared calendar is free, and someone picks the call up in Admin.</p>}
            {teammates.map((t) => {
              const s = teammateStatus(t, { checking: checking[t.teammate_email], probeFailed: probeFailed[t.teammate_email] });
              const name = t.name || t.teammate_email;
              return (
                <div key={t.teammate_email} className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--a-line)] px-3.5 py-3" data-teammate-row={s.variant}>
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-[var(--color-text-primary)]">{name}</p>
                      <p className={`${HELP} truncate`} title={t.calendar_id}>Calendar: {t.calendar_id}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-2"><Badge variant={s.variant}>{s.label}</Badge>{s.time && <span className={HELP}>{s.time}</span>}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="secondary" size="sm" className="min-h-11 whitespace-nowrap" disabled={checking[t.teammate_email] || !online} onClick={() => void checkAgain(t)}>Check again</Button>
                      <Button type="button" variant="ghost" size="sm" className="min-h-11 whitespace-nowrap" aria-label={`Remove ${name}`} onClick={() => setRemoving(t)}>Remove</Button>
                    </div>
                  </div>
                  {s.fix && <p className="text-[12.5px] text-[var(--color-text-secondary)]">{s.fix}</p>}
                </div>
              );
            })}
            {teammates.length >= MAX_TEAMMATES ? (
              <p className={HELP}>Up to 10 teammates. Remove one to add another.</p>
            ) : (
              <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" data-teammate-add="">
                <Select
                  label="Teammate"
                  placeholder="Choose a teammate"
                  value={add.email}
                  options={options.map((p) => ({ value: p.email, label: `${p.name} · ${p.email}` }))}
                  error={add.field === "email" ? add.error : undefined}
                  onChange={(e) => {
                    const email = e.target.value;
                    setAdd({ email, cal: email, busy: false, error: null, field: null });
                    window.requestAnimationFrame(() => rootRef.current?.querySelector(`#${CSS.escape(`${ids}-cal`)}`)?.focus());
                  }}
                />
                <Input id={`${ids}-cal`} label="Their calendar" value={add.cal} error={add.field === "cal" ? add.error : undefined}
                  onChange={(e) => setAdd((a) => ({ ...a, cal: e.target.value, error: null, field: null }))} />
                <Button type="button" variant="secondary" className="min-h-11 whitespace-nowrap" loading={add.busy} disabled={add.busy || !online} onClick={() => void addTeammate()}>
                  {add.busy ? "Checking…" : "Check and add"}
                </Button>
                <p className={`${HELP} sm:col-span-3`}>Only teammates who can take calls (the Leads area) are listed.</p>
              </div>
            )}
            <p className={HELP}>Teammates save as soon as you add or remove them.</p>
          </section>

          {/* 2. Bookable hours */}
          <section className={GROUP} aria-labelledby={`${ids}-hours`}>
            <h4 id={`${ids}-hours`} className={HEAD}>Bookable hours</h4>
            <div role="group" aria-label="Days" className="flex flex-wrap gap-2" {...errorProps("days")} tabIndex={-1}>
              {DAYS.map(([n, label]) => {
                const on = draft.days.includes(n);
                return (
                  <button key={n} type="button" aria-pressed={on} data-day={n}
                    onClick={() => set({ days: on ? draft.days.filter((x) => x !== n) : [...draft.days, n] })}
                    className={`min-h-11 min-w-11 rounded-xl border px-2 text-[13px] font-semibold ${on ? "border-[var(--a-text)] bg-[var(--a-text)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--color-text-primary)]"} ${FOCUS}`}>
                    {label}
                  </button>
                );
              })}
            </div>
            {fieldError("days")}
            <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-[1fr_1fr_2fr]">
              <Select label="From" value={draft.from} options={hourOptions.slice(0, -1)} onChange={(e) => set({ from: e.target.value })} {...errorProps("from")} />
              <div>
                <Select label="To" value={draft.to} options={hourOptions.slice(1)} onChange={(e) => set({ to: e.target.value })} {...errorProps("to")} />
                {fieldError("to")}
              </div>
              <div className="col-span-2 md:col-span-1">
                <span id={`${ids}-tz`} className="mb-1.5 block text-[12.5px] font-semibold text-[var(--a-text2)]">Time zone of these hours</span>
                <TimeZoneCombobox id={`${ids}-tzi`} labelId={`${ids}-tz`} value={draft.tz} onChange={(tz) => set({ tz })} invalid={Boolean(errors.tz)} describedBy={errors.tz ? `${ids}-tz-err` : undefined} />
                {fieldError("tz")}
              </div>
            </div>
            <p className="text-[13px] text-[var(--color-text-secondary)]" data-hours-summary="">{hoursSummary(draft)}</p>
          </section>

          {/* 3. Booker's own time */}
          <section className={GROUP} aria-labelledby={`${ids}-booker`}>
            <h4 id={`${ids}-booker`} className={HEAD}>Booker’s own time</h4>
            <Switch checked={draft.bookerOn} onChange={(v) => set({ bookerOn: v })} label="Only offer times that fall in set hours for the booker">
              Only offer times that fall in set hours for the booker
            </Switch>
            {draft.bookerOn && (
              <div className="grid min-w-0 grid-cols-2 gap-3 md:max-w-md">
                <Select label="From (their time)" value={draft.bookerFrom} options={hourOptions.slice(0, -1)} onChange={(e) => set({ bookerFrom: e.target.value })} />
                <div>
                  <Select label="To (their time)" value={draft.bookerTo} options={hourOptions.slice(1)} onChange={(e) => set({ bookerTo: e.target.value })} {...errorProps("bookerTo")} />
                  {fieldError("bookerTo")}
                </div>
              </div>
            )}
            <p className={HELP}>Stops someone abroad being offered a call at 6 AM their time.</p>
          </section>

          {/* 4. Call length */}
          <section className={GROUP} aria-labelledby={`${ids}-len`}>
            <h4 id={`${ids}-len`} className={HEAD}>Call length</h4>
            <div className="md:max-w-xs">
              <Select label="Length" value={draft.length} options={LENGTH_OPTIONS} onChange={(e) => set({ length: e.target.value })} {...errorProps("length")} />
              {fieldError("length")}
            </div>
            <p className={HELP}>Times start every {len} minutes. Calls already booked keep their length.</p>
          </section>

          {/* 5. Calls at the same time */}
          <section className={GROUP} aria-labelledby={`${ids}-conc`}>
            <h4 id={`${ids}-conc`} className={HEAD}>Calls at the same time</h4>
            <div className="flex items-center gap-2" role="group" aria-labelledby={`${ids}-conc`}>
              <Button type="button" variant="secondary" className="min-h-11 min-w-11" aria-label="One fewer" disabled={noTeam || concurrent <= 1} onClick={() => set({ concurrent: String(Math.max(1, concurrent - 1)) })} icon={Minus} />
              <input type="number" min={1} max={5} step={1} inputMode="numeric" aria-labelledby={`${ids}-conc`} disabled={noTeam}
                value={noTeam ? "1" : draft.concurrent} onChange={(e) => set({ concurrent: e.target.value })} {...errorProps("concurrent")}
                className={`h-11 w-[72px] rounded-xl border-[1.5px] bg-[var(--color-background-primary)] px-3 text-center text-sm text-[var(--color-text-primary)] ${errors.concurrent ? "border-[var(--color-error-500)]" : "border-[var(--a-line)]"} ${FOCUS}`} />
              <Button type="button" variant="secondary" className="min-h-11 min-w-11" aria-label="One more" disabled={noTeam || concurrent >= 5} onClick={() => set({ concurrent: String(Math.min(5, concurrent + 1)) })} icon={Plus} />
            </div>
            {fieldError("concurrent")}
            <p className={HELP}>How many calls can run at once. Each one goes to a different free teammate.{noTeam ? " Add teammates to allow more than one." : ""}</p>
          </section>

          {/* 6. Notice, how far ahead, open days */}
          <section className={GROUP} aria-labelledby={`${ids}-ahead`}>
            <h4 id={`${ids}-ahead`} className={HEAD}>Notice and how far ahead</h4>
            <div className="grid min-w-0 gap-3 md:grid-cols-3">
              <Input type="number" min={0} max={168} label="Minimum notice (hours)" value={draft.noticeHours} onChange={(e) => set({ noticeHours: e.target.value })} error={errors.noticeHours} helper="0 to 168 hours." data-field="noticeHours" />
              <Input type="number" min={1} max={180} label="How far ahead (days)" value={draft.lookahead} onChange={(e) => set({ lookahead: e.target.value })} error={errors.lookahead} helper="Up to 180 days." data-field="lookahead" />
              <Input type="number" min={1} max={120} label="Open days" value={draft.openDays} onChange={(e) => set({ openDays: e.target.value })} error={errors.openDays} helper="Most bookable days shown at once, 1 to 120." data-field="openDays" />
            </div>
          </section>

          {/* 7. Daily cap */}
          <section className={GROUP} aria-labelledby={`${ids}-cap`}>
            <h4 id={`${ids}-cap`} className={HEAD}>Daily cap</h4>
            <Switch checked={draft.capOn} onChange={(v) => set({ capOn: v })} label="Limit how much call time a day can hold">Limit how much call time a day can hold</Switch>
            {draft.capOn ? (
              <>
                <div className="grid min-w-0 grid-cols-2 gap-3 md:max-w-md">
                  <Select label="Hours" value={draft.capHours} options={HOUR_OPTIONS} onChange={(e) => set({ capHours: e.target.value })} {...errorProps("cap")} />
                  <Select label="Minutes" value={draft.capMinutes} options={CAP_MINUTE_OPTIONS} onChange={(e) => set({ capMinutes: e.target.value })} />
                </div>
                {fieldError("cap")}
                {Number.isFinite(capMins) && capMins >= len && <p className="text-[13px] text-[var(--color-text-secondary)]" data-cap-line="">{capLine(capMins, len)}</p>}
              </>
            ) : (
              <p className="text-[13px] text-[var(--color-text-secondary)]" data-cap-off="">Off: a day can fill every open time.</p>
            )}
          </section>

          {/* 8. Who gets the "New Mingla call" email */}
          <section className={GROUP} aria-labelledby={`${ids}-mail`}>
            <h4 id={`${ids}-mail`} className={HEAD}>Who gets the “New Mingla call” email</h4>
            <div className="md:max-w-md">
              <Input type="email" label="First recipient" value={draft.notifyTo} onChange={(e) => set({ notifyTo: e.target.value })} error={errors.notifyTo} helper="Moved and cancelled notices go to this address and info@usemingla.com only." data-field="notifyTo" />
            </div>
            {draft.extras.length > 0 && <p className="text-[12.5px] font-semibold text-[var(--a-text2)]">Also send to</p>}
            {draft.extras.map((value, i) => (
              <div key={i} className="flex min-w-0 items-start gap-2 md:max-w-md">
                <div className="min-w-0 flex-1">
                  <Input type="email" aria-label={`Extra recipient ${i + 1}`} value={value} error={errors[`extra${i}`]} data-field={`extra${i}`}
                    onChange={(e) => set({ extras: draft.extras.map((x, j) => (j === i ? e.target.value : x)) })} />
                </div>
                <Button type="button" variant="ghost" className="min-h-11 whitespace-nowrap" aria-label={`Remove extra recipient ${i + 1}`} onClick={() => set({ extras: draft.extras.filter((_, j) => j !== i) })}>Remove</Button>
              </div>
            ))}
            {draft.extras.length < MAX_EXTRA_RECIPIENTS ? (
              <div><Button type="button" variant="secondary" className="min-h-11 whitespace-nowrap" icon={Plus} onClick={() => set({ extras: [...draft.extras, ""] })}>Add a recipient</Button></div>
            ) : (
              <p className={HELP}>Up to 5 extra addresses.</p>
            )}
            <p className={HELP}>Team addresses only (@usemingla.com). info@usemingla.com always gets it too.</p>
          </section>
        </div>
        <div className="-mx-4 -mb-4 mt-5 flex flex-wrap items-center justify-between gap-3 bg-[var(--a-soft)] px-4 py-3 sm:-mx-5 sm:-mb-5 sm:px-5" data-scheduler-footer="">
          <p className="text-[12.5px] text-[var(--color-text-secondary)]" data-last-changed="">{lastChangedLine(card, justSaved)}</p>
          <div className="flex flex-wrap gap-2">
            {dirty && <Button type="button" variant="secondary" className="min-h-11 whitespace-nowrap" onClick={() => { setDraft(draftFrom(card)); setErrors({}); }}>Discard changes</Button>}
            <Button type="button" className="min-h-11 whitespace-nowrap" loading={saving} disabled={!dirty || saving || !online} onClick={onSave} data-scheduler-save="">
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      </SectionCard>

      <Modal open={confirmOff} onClose={() => setConfirmOff(false)} title={`Turn off ${card.name}?`} destructive>
        <ModalBody>
          <p className="text-sm text-[var(--color-text-secondary)]">{path} will show “Let’s find a time by email.” and the after-form scheduler will say Kunle will call. Calls already booked, their reminders and Admin stay as they are. You can turn it back on any time.</p>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" className="min-h-11" autoFocus onClick={() => setConfirmOff(false)}>Cancel</Button>
          <Button type="button" variant="danger" className="min-h-11 whitespace-nowrap" onClick={() => void doSave()}>Save and turn off</Button>
        </ModalFooter>
      </Modal>
      <Modal open={Boolean(removing)} onClose={() => setRemoving(null)} title={removing ? `Remove ${removing.name || removing.teammate_email} from ${card.name}?` : ""} destructive>
        <ModalBody>
          <p className="text-sm text-[var(--color-text-secondary)]">{removing ? `${removing.name || removing.teammate_email} stops being offered new ${card.name} calls. Calls already given to them stay theirs. Nothing changes in Google Calendar.` : ""}</p>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" className="min-h-11" autoFocus onClick={() => setRemoving(null)}>Cancel</Button>
          <Button type="button" variant="danger" className="min-h-11 whitespace-nowrap" onClick={() => void removeTeammate()}>Remove teammate</Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}
