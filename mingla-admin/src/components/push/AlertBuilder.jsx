// Issue #4931 — build an alert: who it's for, what starts it, how long to
// wait, who to leave out and what it says. Fixed lists only; nobody types a
// query. The right side counts who it would have reached and shows both looks.
// It fills the screen, and Escape asks before losing what was typed.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { communicationsErrorMessage } from "../../lib/communicationsErrors";
import { ALERT_TITLE_MAX, SOUNDS, fillSample } from "../../lib/pushAlerts";
import { count, plural } from "../../lib/pushPage";
import {
  APPS, BUTTON_MAX, CUSTOM_BODY_MAX, HOW_OFTEN, IDEAS, NAME_MAX, STARTS, alertPayload, blankAlert, builderProblem, copyOf, dropsTheWait, estimateView, formFromAlert, fromIdea, opensFor,
  overlapOf, pausedWords, reachesTooMany, ruleOf, savedEventsOnly, sayAlert, startOf, waitsFor, withStart,
} from "../../lib/customAlerts";
import { countCustomAlert, deleteCustomAlert, saveCustomAlert, testCustomAlert } from "../../services/customAlertsService";
import { AskDialog } from "./AskDialog";
import { PushPreview } from "./PushPreview";
import { SavedFirst } from "./SavedFirst";
import { WordsFields } from "./WordsFields";
import { Choice, FIELD, FOCUS, FieldLabel, HINT, Tag } from "./parts";
import { fieldEdge } from "./fieldEdge";

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled])';
const WARN = "rounded-md bg-[var(--a-chip)] px-3.5 py-2.5 text-[13.5px] leading-[19px] text-[var(--a-chip-ink)]";

function Step({ title, first = false, children }) {
  return (
    <>
      {first ? null : <div aria-hidden="true" className="mx-auto h-4 w-0.5 bg-[var(--a-muted)] opacity-50" />}
      <section className="mx-auto max-w-[560px] rounded-[14px] border border-[var(--a-line)] bg-[var(--a-panel)] px-3.5 py-[13px]">
        <h3 className="mb-2 text-sm font-semibold text-[var(--a-text)]">{title}</h3>
        {children}
      </section>
    </>
  );
}

function Pick({ label, value, rows, onChange, id, taken = [] }) {
  return (
    <select id={id} aria-label={id ? undefined : label} value={value} onChange={(e) => onChange(e.target.value)} className={`${FIELD} ${fieldEdge(false)} min-h-11`}>
      {/* What was picked is gone: say so, never show the first choice as if it were the one saved. */}
      {rows.some((r) => r.id === value) ? null : <option value={value} disabled>Pick again</option>}
      {rows.map((r) => <option key={r.id} value={r.id} disabled={r.id !== value && taken.includes(r.id)}>{r.label}</option>)}
    </select>
  );
}

/** The last 30 days for a rule. One read per rule, after the choosing settles. */
function useCounted(rule) {
  const key = rule ? JSON.stringify(rule) : "";
  const [state, setState] = useState({ key: "", data: null });
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    const wait = setTimeout(() => {
      countCustomAlert(JSON.parse(key)).then((data) => { if (live) setState({ key, data }); }, () => { if (live) setState({ key, data: null }); });
    }, 300);
    return () => { live = false; clearTimeout(wait); };
  }, [key]);
  return { ready: Boolean(key) && state.key === key, data: state.key === key ? state.data : null };
}

function Idea({ idea, onPick }) {
  const form = fromIdea(idea);
  const counted = useCounted(ruleOf(form));
  const [one, many] = startOf(form).unit;
  const reach = counted.data?.fits;
  return (
    <button type="button" onClick={() => onPick(form)} className={`flex cursor-pointer flex-col rounded-[14px] border border-[var(--a-line)] bg-[var(--a-panel)] px-3.5 py-[13px] text-start transition-colors duration-150 hover:border-[var(--a-text)] ${FOCUS}`}>
      <span><Tag tone={idea.app === "host" ? "warn" : "plain"}>{idea.app === "host" ? "Hosts" : "Explorers"}</Tag></span>
      <span className="mb-0.5 mt-1.5 block text-[14.5px] font-semibold text-[var(--a-text)]">{idea.name}</span>
      <span className={`block ${HINT}`}>{sayAlert(form)}.{typeof reach === "number" ? ` Would have reached ${plural(reach, one, many)} in 30 days.` : ""}</span>
    </button>
  );
}

function Pane({ label, children, suspended, onClose }) {
  const panel = useRef(null);
  const leave = useRef(onClose);
  useEffect(() => { leave.current = onClose; }, [onClose]);
  // Focus comes in on opening and goes back to what opened it on closing.
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    return () => { before?.focus?.(); };
  }, []);
  useEffect(() => {
    if (suspended) return undefined;
    const onKey = (e) => {
      const box = panel.current;
      if (!box) return;
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        const active = document.activeElement;
        if (box.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) { active.blur(); box.focus(); return; }
        leave.current();
        return;
      }
      if (e.key !== "Tab") return;
      const all = [...box.querySelectorAll(FOCUSABLE), ...(document.querySelector("[data-toast-region]")?.querySelectorAll(FOCUSABLE) || [])];
      const first = all[0];
      const last = all[all.length - 1];
      const at = document.activeElement;
      if (e.shiftKey ? at === first || at === box : at === last) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [suspended]);
  return (
    <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} style={{ zIndex: "var(--z-modal)" }} className="fixed inset-0 flex flex-col bg-[var(--a-panel)] outline-none motion-safe:animate-[fade-in_200ms_ease-out]">
      {children}
    </div>
  );
}

/** The buttons along the bottom. Messages rise above them, so "Test sent" never covers Turn on. */
function Foot({ children }) {
  const bar = useRef(null);
  useEffect(() => {
    const root = document.documentElement;
    const lift = () => root.style.setProperty("--toast-lift", `${bar.current ? bar.current.offsetHeight : 0}px`);
    lift();
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(lift) : null;
    if (watch && bar.current) watch.observe(bar.current);
    return () => { watch?.disconnect(); root.style.removeProperty("--toast-lift"); };
  }, []);
  return <div ref={bar} className="flex flex-wrap justify-end gap-2 border-t border-[var(--a-line)] px-[18px] py-[11px]">{children}</div>;
}

const Close = ({ onClick }) => (
  <button type="button" aria-label="Close" onClick={onClick} className={`grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-md text-[var(--a-text)] hover:bg-[var(--a-soft)] ${FOCUS}`}><X aria-hidden="true" className="h-[18px] w-[18px]" /></button>
);
const HEAD = "flex items-center gap-2 border-b border-[var(--a-line)] py-2 pe-2.5 ps-[18px]";

/**
 * `alert` is a saved one, or null for a new one (which starts from an idea).
 * `stopped`: every alert the team built is stopped, so turning one on sends nothing yet.
 * `onSaved(alert)` and `onDeleted(alert)` change the list; `onSee(id)` opens
 * the built-in alert an overlap warning names.
 */
export function AlertBuilder({ alert, stopped, names, onClose, onSaved, onDeleted, onSee, onLatest }) {
  const { addToast } = useToast();
  const id = useId();
  const [saved, setSaved] = useState(alert);
  const [start, setStart] = useState(() => (alert ? formFromAlert(alert) : null));
  const [form, setForm] = useState(start);
  const [problem, setProblem] = useState(null);
  const [clash, setClash] = useState(null);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState("");
  const nameBox = useRef(null);
  const addCondition = useRef(null);

  const on = saved?.state === "on";
  const dirty = Boolean(form) && JSON.stringify(form) !== JSON.stringify(start);
  const counted = useCounted(form ? ruleOf(form) : null);

  const set = useCallback((patch) => { setProblem(null); setForm((f) => ({ ...f, ...patch })); }, []);
  const begin = (next) => { setStart(next); setForm(next); setProblem(null); };
  const close = () => {
    if (!dirty) return onClose();
    return setAsk({ title: "Leave without saving?", body: "What you changed here will be lost.", no: "Keep editing", yes: "Leave", run: onClose });
  };

  if (!form) {
    return (
      <Pane label="New alert" onClose={onClose}>
        <div className={HEAD}><h2 className="flex-1 text-base font-semibold text-[var(--a-text)]">New alert</h2><Close onClick={onClose} /></div>
        <div className="flex-1 overflow-y-auto bg-[var(--a-soft)] px-[18px] py-4">
          <div className="mx-auto mb-3 flex max-w-[700px] flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-[var(--a-text)]">Start from an idea</h3>
            <Button variant="secondary" className="min-h-11" onClick={() => begin(blankAlert())}>Start blank</Button>
          </div>
          <div className="mx-auto grid max-w-[700px] gap-2.5 min-[560px]:grid-cols-2">{IDEAS.map((idea) => <Idea key={idea.name} idea={idea} onPick={(f) => { setStart(blankAlert()); setForm(f); }} />)}</div>
        </div>
      </Pane>
    );
  }

  const rule = startOf(form);
  const left = rule.conditions.filter((c) => !form.conditions.includes(c.id));
  const overlap = overlapOf(form);
  const estimate = estimateView(form, counted.data);
  const sample = (text) => fillSample(text, rule.details);

  const refused = (error) => {
    if (error.code === "stale_revision") { setClash({ who: "", theirs: null, loading: false, failed: false }); return; }
    addToast({ variant: "error", title: communicationsErrorMessage(error) });
  };
  const wrong = () => {
    const found = builderProblem(form);
    if (!found) return false;
    setProblem(found);
    addToast({ variant: "error", title: !form.name.trim() || !form.title.trim() || !form.body.trim() ? "Add a name, a title and a message first" : found.message });
    if (found.field === "name") nameBox.current?.focus();
    return true;
  };
  const save = async (state) => {
    setBusy(state);
    try {
      const next = await saveCustomAlert(form.id, form.revision, { ...alertPayload(form), state });
      onSaved(next);
      const said = state === "on" ? (stopped ? "Saved as on, but all of these are stopped" : on ? "Saved. The next one uses these words." : "On. It starts with whoever fits from now.") : "Saved, and not sending";
      addToast({ variant: "success", title: said, description: next.dropped > 0 ? `${plural(next.dropped, "person", "people")} in the wait ${next.dropped === 1 ? "was" : "were"} dropped.` : undefined });
      onClose();
    } catch (error) { setAsk(null); refused(error); } finally { setBusy(""); }
  };
  const turnOn = () => {
    if (wrong()) return;
    const dropped = dropsTheWait(saved, form);
    if (dropped) {
      setAsk({ title: `${plural(dropped, "person", "people")} ${dropped === 1 ? "is" : "are"} in the wait`, body: "This change drops them. It then starts fresh with whoever fits from now.", no: "Keep editing", yes: "Save changes", run: () => save("on") });
      return;
    }
    if (!on && reachesTooMany(counted.data)) {
      setAsk({ title: `This would go to about ${count(counted.data.people_per_day)} people a day`, body: "Add a condition, or turn it on anyway.", no: "Add a condition", onNo: () => requestAnimationFrame(() => addCondition.current?.focus()), yes: "Turn on", run: () => save("on") });
      return;
    }
    save("on");
  };
  const pause = () => {
    if (wrong()) return;
    if (on && saved.waiting > 0) {
      setAsk({ title: `${plural(saved.waiting, "person", "people")} ${saved.waiting === 1 ? "is" : "are"} in the wait`, body: "Pausing drops them. Turning it back on starts fresh.", no: "Keep it on", yes: "Pause", run: () => save("paused") });
      return;
    }
    save(on ? "paused" : saved && saved.state !== "draft" ? "paused" : "draft");
  };
  const remove = async () => {
    setBusy("delete");
    try { await deleteCustomAlert(saved.id, true); onDeleted(saved); onClose(); } catch (error) { setAsk(null); refused(error); } finally { setBusy(""); }
  };
  const askDelete = () => {
    if (!(saved.waiting > 0)) return remove();
    return setAsk({ title: `Delete “${saved.name}”?`, body: `${plural(saved.waiting, "person", "people")} in the wait won’t get it.`, no: "Keep it", yes: "Delete", danger: true, run: remove });
  };
  const test = async () => {
    if (wrong()) return;
    setBusy("test");
    try { await testCustomAlert(alertPayload(form)); addToast({ variant: "success", title: "Test sent to your phone only" }); } catch (error) { refused(error); } finally { setBusy(""); }
  };
  const seeTheirs = async () => {
    setClash((c) => ({ ...c, loading: true, failed: false }));
    try {
      const theirs = await onLatest(saved.id);
      setClash({ who: theirs.updated_by_name, latest: theirs, loading: false, failed: false, theirs: [{ label: "Name", text: theirs.name }, { label: "Rule", text: sayAlert(theirs) }, { label: "Title", text: theirs.title }, { label: "Message", text: theirs.body }] });
    } catch { setClash((c) => ({ ...c, loading: false, failed: true })); }
  };

  return (
    <>
      <Pane label={saved ? `Alert ${saved.name}` : "New alert"} onClose={close} suspended={Boolean(ask)}>
        <div className={HEAD}>
          <input ref={nameBox} type="text" aria-label="Alert name" aria-invalid={problem?.field === "name" || undefined} placeholder="Name this alert" maxLength={NAME_MAX} value={form.name} onChange={(e) => set({ name: e.target.value })} className={`${FIELD} ${fieldEdge(problem?.field === "name")} min-w-0 flex-1 font-semibold`} />
          <Close onClick={close} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto min-[760px]:grid min-[760px]:grid-cols-[minmax(0,1fr)_340px] min-[760px]:overflow-hidden">
          <div className="bg-[var(--a-soft)] px-[18px] pb-7 pt-4 min-[760px]:overflow-y-auto">
            {clash ? (
              <div className="mx-auto max-w-[560px]">
                <SavedFirst
                  clash={clash} what="alert" onSee={seeTheirs}
                  onKeep={() => { setSaved(clash.latest); setForm((f) => ({ ...f, revision: clash.latest.revision })); setClash(null); }}
                  onTake={() => { setSaved(clash.latest); begin(formFromAlert(clash.latest)); setClash(null); }}
                />
              </div>
            ) : null}
            {saved?.state === "needs_fixing" ? <p role="status" className="text-pretty mx-auto mb-4 max-w-[560px] rounded-md bg-[var(--color-error-50)] px-3.5 py-2.5 text-[13.5px] leading-[19px] text-[var(--color-error-700)]">{pausedWords(saved)}. Pick again below, then turn it on.</p> : null}
            <Step first title="Who gets it"><Choice label="Who gets it" options={APPS} value={form.app} onChange={(app) => set(withStart(form, app))} /></Step>
            <Step title="Starts when"><Pick label="Starts when" rows={STARTS[form.app]} value={form.starts} onChange={(starts) => set(withStart(form, form.app, starts))} /></Step>
            <Step title="Goes out"><Pick label="Goes out" rows={waitsFor(form)} value={form.wait} onChange={(wait) => set({ wait })} /></Step>
            <Step title="Only if, when it’s time to send">
              {form.conditions.map((c, i) => (
                <div key={c} className="mb-2 flex items-center gap-1">
                  <Pick label={`Condition ${i + 1}`} rows={rule.conditions} value={c} taken={form.conditions} onChange={(next) => set({ conditions: form.conditions.map((x) => (x === c ? next : x)) })} />
                  <button type="button" aria-label={`Remove condition ${i + 1}`} onClick={() => { set({ conditions: form.conditions.filter((x) => x !== c) }); requestAnimationFrame(() => addCondition.current?.focus()); }} className={`grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-[var(--a-soft)] ${FOCUS}`}><X aria-hidden="true" className="h-[18px] w-[18px]" /></button>
                </div>
              ))}
              {left.length ? <Button ref={addCondition} variant="secondary" icon={Plus} className="min-h-11" onClick={() => set({ conditions: [...form.conditions, left[0].id] })}>Add a condition</Button> : null}
              {savedEventsOnly(form) ? <p className={`mt-2 ${HINT}`}>This now goes out for saved events only. Saved places and ideas are left out.</p> : null}
            </Step>
            <Step title="Send this">
              <WordsFields id={`${id}-words`} title={form.title} body={form.body} titleMax={ALERT_TITLE_MAX} bodyMax={CUSTOM_BODY_MAX} details={rule.details} problem={problem?.field === "name" ? null : problem} onChange={set} />
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1 basis-40">
                  <FieldLabel htmlFor={`${id}-button`} side="Optional">Button</FieldLabel>
                  <input id={`${id}-button`} type="text" maxLength={BUTTON_MAX} value={form.button} onChange={(e) => set({ button: e.target.value })} className={`${FIELD} ${fieldEdge(false)}`} />
                </div>
                <div className="min-w-0 flex-1 basis-40"><FieldLabel htmlFor={`${id}-opens`}>Opens</FieldLabel><Pick id={`${id}-opens`} rows={opensFor(form)} value={form.opens} onChange={(opens) => set({ opens })} /></div>
              </div>
            </Step>
            <Step title="How often">
              <Pick label="How often" rows={HOW_OFTEN} value={form.how_often} onChange={(how_often) => set({ how_often })} />
              <div className="mt-2"><Choice label="On the phone" options={SOUNDS} value={form.sound} onChange={(sound) => set({ sound })} /></div>
            </Step>
          </div>
          <div className="grid content-start gap-3.5 border-[var(--a-line)] px-[18px] py-4 max-[759.98px]:border-t min-[760px]:overflow-y-auto min-[760px]:border-s">
            <div className="rounded-[14px] border border-[var(--a-line)] px-3.5 py-[13px]" aria-live="polite">
              {counted.ready ? (
                <>
                  <p className={HINT}>{estimate.lead}</p>
                  <p className="text-balance text-[26px] font-semibold leading-8 tracking-[-0.02em] tabular-nums text-[var(--a-text)]">{estimate.number}</p>
                  <p className={`mt-0.5 ${HINT}`}>{saved?.state === "needs_fixing" && !counted.data ? "Pick again first." : estimate.note}</p>
                </>
              ) : <div role="status" aria-label="Counting the last 30 days"><Skeleton height={13} width="80%" /><Skeleton height={26} width="60%" className="my-2" /><Skeleton height={13} width="50%" /></div>}
            </div>
            {overlap ? <p className={WARN}>{overlap.words} <button type="button" aria-label={`See ${names(overlap.alert)}`} onClick={() => { const see = () => { onClose(); onSee(overlap.alert); }; if (dirty) setAsk({ title: "Leave without saving?", body: "What you changed here will be lost.", no: "Keep editing", yes: "Leave", run: see }); else see(); }} className={`min-h-11 cursor-pointer px-1 font-bold underline ${FOCUS}`}>See it</button></p> : null}
            <PushPreview app={form.app} icon="custom" title={sample(form.title)} body={sample(form.body)} button={sample(form.button)} sound={form.sound} />
          </div>
        </div>
        <Foot>
          <Button variant="ghost" className="me-auto min-h-11 !px-3" loading={busy === "test"} onClick={test}>Test to me</Button>
          {saved ? (
            <>
              <Button variant="ghost" className="min-h-11 !px-3" loading={busy === "delete"} onClick={askDelete}>Delete</Button>
              <Button variant="ghost" className="min-h-11 !px-3" onClick={() => { setSaved(null); setStart(blankAlert()); setForm(copyOf(form)); nameBox.current?.focus(); }}>Make a copy</Button>
            </>
          ) : null}
          <Button variant="secondary" className="min-h-11" disabled={Boolean(clash)} loading={busy === "paused" || busy === "draft"} onClick={pause}>{on ? "Pause" : saved && saved.state !== "draft" ? "Save" : "Save as draft"}</Button>
          <Button className="min-h-11" disabled={Boolean(clash)} loading={busy === "on"} onClick={turnOn}>{on ? "Save changes" : "Turn on"}</Button>
        </Foot>
      </Pane>
      <AskDialog ask={ask} busy={Boolean(busy)} onClose={() => setAsk(null)} />
    </>
  );
}
