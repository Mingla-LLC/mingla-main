// Issue #4931 — New push, and changing one that hasn't gone. The lock screen
// and the row in the app follow the typing. Sending now asks first, with who
// gets it. An error keeps the drawer open with everything typed.
import { useMemo, useState } from "react";
import { CalendarInput } from "@mingla/calendar-web";
import { Button } from "../ui/Button";
import { Drawer } from "../ui/Drawer";
import { TimeZoneCombobox } from "../ui/TimeZoneCombobox";
import { communicationsErrorMessage } from "../../lib/communicationsErrors";
import { EXPLORER_DESTINATIONS, HOST_DESTINATIONS, PUSH_BODY_MAX, PUSH_BUTTON_MAX, PUSH_TITLE_MAX, PUSH_TODO_MAX, opensLabel, sendsToExplorers, sendsToHosts } from "../../lib/pushDestinations";
import { LAGOS, LOCK_SCREEN_MAX, audienceWords, count, creatorsHint, formFromPush, previewApps, pushProblem, pushTestPayload, pushTime, reachWords, sameForm, sentWhen, speedWords } from "../../lib/pushPage";
import { sendPushTestToMe, testPushWords } from "../../services/communicationsService";
import { AskDialog } from "./AskDialog";
import { PushPreview } from "./PushPreview";
import { SavedFirst } from "./SavedFirst";
import { Choice, Dropdown, FIELD, FieldLabel, FOCUS, HINT, LABEL, Switch } from "./parts";
import { useClearOnClose } from "./usePushMessages";
import { fieldEdge } from "./fieldEdge";

const WHO = [{ id: "hosts", label: "Hosts" }, { id: "explorers", label: "Explorers" }, { id: "both", label: "Both" }, { id: "creators", label: "Creators and Locals" }];
const IMPORTANCE = [{ id: "news", label: "News" }, { id: "important", label: "Important" }];
const WHEN = [{ id: "now", label: "Now" }, { id: "schedule", label: "Schedule" }];

function Opens({ id, label, value, rows, onChange }) {
  return (
    <div className="min-w-0 flex-1 basis-40">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Dropdown id={id} value={value} onChange={(e) => onChange(e.target.value)} className={fieldEdge(false)}>
        {rows.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
      </Dropdown>
    </div>
  );
}

const zoneName = (zone) => (zone === LAGOS ? "Lagos time" : `${zone.split("/").pop().replaceAll("_", " ")} time`);

/**
 * `start` is a form (lib/pushPage.js blankPush or formFromPush); `status` is
 * the saved push's, or null. onSave(form, at) answers the push as saved;
 * onSend(push) starts it. `canTestWords`: the server can
 * test words that aren't saved; without it, only a saved push can be tested.
 */
export function PushDrawer({ start, messages, status = null, counts, pace, canTestWords, onClose, onSave, onSend, onDone, onLatest }) {
  useClearOnClose(messages);
  const [saved, setSaved] = useState(start);
  const [form, setForm] = useState(start);
  const [bad, setBad] = useState(null);
  const [zoneOpen, setZoneOpen] = useState(start.later.zone !== LAGOS);
  const [clash, setClash] = useState(null);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState("");
  const scheduled = status === "scheduled";
  const dirty = !sameForm(form, saved);
  const set = (patch) => { setBad(null); messages.clear(); setForm((f) => ({ ...f, ...patch })); };
  const speed = speedWords(form.audience, counts, pace);
  const hint = creatorsHint(form);
  const later = form.later.date && form.later.time ? `${form.later.date}T${form.later.time}` : "";
  const apps = useMemo(() => previewApps(form.audience), [form.audience]);

  const stop = (title) => { messages.fail(title); return null; };
  const refused = (error) => {
    if (error.code === "stale_revision") { messages.clear(); setClash({ who: "", theirs: null, loading: false, failed: false }); return; }
    if (error.code === "scheduled_time_past") setBad(communicationsErrorMessage(error));
    messages.fail(communicationsErrorMessage(error));
  };
  /** Saves what is typed and keeps the push it became. */
  const keep = async (at) => {
    const push = await onSave(form, at);
    const next = { ...form, id: push.id, revision: push.revision };
    setSaved(next);
    setForm(next);
    return push;
  };
  const run = async (name, work) => { setBusy(name); try { await work(); } catch (error) { setAsk(null); refused(error); } finally { setBusy(""); } };

  const close = () => {
    if (!dirty) return onClose();
    return setAsk({ title: "Leave without saving?", body: "What you typed here will be lost.", no: "Keep editing", yes: "Leave", run: onClose });
  };
  const saveDraft = () => {
    const wrong = pushProblem(form);
    if (wrong) return stop(wrong);
    return run("draft", async () => { await keep(null); onDone("Draft saved"); });
  };
  const schedule = () => {
    const wrong = pushProblem(form);
    if (wrong) return stop(wrong);
    if (!later) { setBad("Pick a date and time"); return stop("Pick a date and time"); }
    const time = pushTime(form);
    if (time.problem) { setBad(time.problem); return stop(time.problem); }
    return run("save", async () => { const push = await keep(time.at); onDone(scheduled ? "Saved" : "Scheduled", push); });
  };
  const review = () => {
    const wrong = pushProblem(form);
    if (wrong) return stop(wrong);
    return setAsk({
      title: "Send this now?",
      body: (
        <>
          <p>{reachWords(form.audience, counts)}. {speed}</p>
          <p className="mt-2">It opens {opensLabel({ audience: form.audience, explorer_target: form.explorerTarget, host_target: form.hostTarget })}.{form.alsoEmail && sendsToHosts(form.audience) ? " Hosts get it by email too." : ""}</p>
        </>
      ),
      no: "Go back",
      yes: "Send now",
      // A scheduled one keeps its time until it goes, so a refusal never unschedules it.
      run: () => run("send", async () => { const push = await keep(scheduled ? pushTime(saved).at ?? null : null); await onSend(push); onDone("Sending now"); }),
    });
  };
  const test = () => {
    const wrong = pushProblem(form);
    if (wrong) return stop(wrong);
    const unsaved = !form.id || dirty;
    // A test never saves anything: it would leave a draft nobody asked for.
    if (unsaved && !canTestWords) return stop(scheduled ? "Save your changes first, then test" : "Save it as a draft first, then test");
    return run("test", async () => {
      await (unsaved ? testPushWords(pushTestPayload(form)) : sendPushTestToMe(form.id));
      messages.say({ title: "Test sent to your phone only" });
    });
  };
  const seeTheirs = async () => {
    setClash((c) => ({ ...c, loading: true, failed: false }));
    try {
      const theirs = await onLatest(form.id);
      setClash({
        who: theirs.created_by_name, latest: theirs, loading: false, failed: false,
        theirs: [{ label: "Title", text: theirs.title }, { label: "Message", text: theirs.body }, { label: "Goes to", text: audienceWords(theirs.audience) }, { label: "When", text: theirs.scheduled_for ? sentWhen(theirs.scheduled_for, theirs.timezone) : "No time yet" }],
      });
    } catch { setClash((c) => ({ ...c, loading: false, failed: true })); }
  };

  return (
    <>
      <Drawer
        open onClose={close} title={scheduled ? "Edit push" : status === "draft" ? "Edit draft" : "New push"} suspended={Boolean(ask)}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" className="me-auto min-h-11 !px-3" loading={busy === "test"} onClick={test}>Test to me</Button>
            {scheduled ? null : <Button variant="secondary" className="min-h-11" loading={busy === "draft"} disabled={Boolean(clash)} onClick={saveDraft}>Save draft</Button>}
            {form.when === "now"
              ? <Button className="min-h-11" disabled={Boolean(clash)} onClick={review}>Review and send</Button>
              : <Button className="min-h-11" loading={busy === "save"} disabled={Boolean(clash)} onClick={schedule}>{scheduled ? "Save changes" : "Schedule"}</Button>}
          </div>
        )}
      >
        {clash ? (
          <SavedFirst
            clash={clash} what="push" onSee={seeTheirs}
            onKeep={() => { setForm((f) => ({ ...f, revision: clash.latest.revision })); setClash(null); }}
            onTake={() => { const next = formFromPush(clash.latest); setSaved(next); setForm(next); setClash(null); }}
          />
        ) : null}
        <div className="grid gap-4">
          <div>
            <p className={`mb-1.5 ${LABEL}`}>Who gets it</p>
            <Choice label="Who gets it" options={WHO} flow value={form.audience} onChange={(audience) => set({ audience })} />
            <p className={`mt-1.5 ${HINT}`}>{reachWords(form.audience, counts)}</p>
            <div role="status">{hint ? <p className={`mt-1 ${HINT}`}>{hint}</p> : null}</div>
          </div>
          <div>
            <p className={`mb-1.5 ${LABEL}`}>How it shows</p>
            <Choice label="How it shows" options={IMPORTANCE} value={form.importance} onChange={(importance) => set({ importance })} />
            <p className={`mt-1.5 ${HINT}`}>{form.importance === "news" ? "Stacks in “From Mingla”. Stays out of the red number." : "Gets its own row and counts in the red number."}</p>
          </div>
          <div>
            <FieldLabel htmlFor="push-title" side={`${form.title.length}/${PUSH_TITLE_MAX}`}>Title</FieldLabel>
            <input id="push-title" type="text" maxLength={PUSH_TITLE_MAX} value={form.title} onChange={(e) => set({ title: e.target.value })} className={`${FIELD} ${fieldEdge(false)}`} />
          </div>
          <div>
            <FieldLabel htmlFor="push-body" side={`${count(form.body.length)}/${count(PUSH_BODY_MAX)}`}>Message</FieldLabel>
            <textarea id="push-body" rows={4} maxLength={PUSH_BODY_MAX} value={form.body} onChange={(e) => set({ body: e.target.value })} aria-describedby="push-body-note" className={`${FIELD} ${fieldEdge(false)}`} />
            <p id="push-body-note" className={`mt-1.5 ${HINT}`}>The lock screen shows about the first {LOCK_SCREEN_MAX} characters. The whole message opens in the app.</p>
          </div>
          <div>
            <FieldLabel htmlFor="push-todo" side={form.todo.length > PUSH_TODO_MAX - 100 ? `${form.todo.length}/${PUSH_TODO_MAX}` : "Optional"}>What they need to do</FieldLabel>
            <textarea id="push-todo" rows={1} maxLength={PUSH_TODO_MAX} value={form.todo} onChange={(e) => set({ todo: e.target.value })} className={`${FIELD} ${fieldEdge(false)} [field-sizing:content]`} />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 basis-40">
              <FieldLabel htmlFor="push-button" side="Optional">Button</FieldLabel>
              <input id="push-button" type="text" maxLength={PUSH_BUTTON_MAX} value={form.button} onChange={(e) => set({ button: e.target.value })} className={`${FIELD} ${fieldEdge(false)}`} />
            </div>
            {sendsToHosts(form.audience) ? <Opens id="push-host-opens" label={form.audience === "both" ? "Opens for hosts" : "Opens"} value={form.hostTarget} rows={HOST_DESTINATIONS} onChange={(hostTarget) => set({ hostTarget })} /> : null}
            {sendsToExplorers(form.audience) ? <Opens id="push-explorer-opens" label={form.audience === "both" ? "Opens for explorers" : "Opens"} value={form.explorerTarget} rows={EXPLORER_DESTINATIONS} onChange={(explorerTarget) => set({ explorerTarget })} /> : null}
          </div>
          {apps.map((app) => <PushPreview key={app} app={app} icon="news" title={form.title} body={form.body} todo={form.todo} button={form.button} />)}
          <div>
            <p className={`mb-1.5 ${LABEL}`}>When</p>
            <Choice label="When" options={WHEN} value={form.when} onChange={(when) => set({ when })} />
            {form.when === "schedule" ? (
              <div className="push-when mt-2 [&_.mc-input]:w-full">
                <CalendarInput mode="datetime" timeZone={form.later.zone} aria-label="Date and time" aria-invalid={bad ? true : undefined} aria-describedby="push-when-note" className={`!min-h-11 !rounded-md !px-[11px] !text-[15px] ${bad ? "!border-[var(--color-error-500)]" : "!border-[var(--a-line)]"}`} value={later} onChange={(e) => { const [date = "", time = ""] = e.target.value.split("T"); set({ later: { ...form.later, date, time: time.slice(0, 5) } }); }} />
                {bad ? <p role="alert" className="mt-1.5 text-[13.5px] text-[var(--color-error-700)]">{bad}</p> : null}
                <p id="push-when-note" className={`mt-1.5 ${HINT}`}>{zoneName(form.later.zone)}. {speed}</p>
                {zoneOpen ? (
                  <div className="mt-1.5"><span id="push-zone-label" className={`mb-[5px] block ${LABEL}`}>Time zone</span><TimeZoneCombobox id="push-zone" labelId="push-zone-label" value={form.later.zone} onChange={(zone) => set({ later: { ...form.later, zone } })} /></div>
                ) : <button type="button" onClick={() => setZoneOpen(true)} className={`min-h-11 cursor-pointer text-[13.5px] font-semibold text-[var(--a-text)] underline ${FOCUS}`}>Use another time zone</button>}
              </div>
            ) : speed ? <p className={`mt-1.5 ${HINT}`}>{speed}</p> : null}
          </div>
          {sendsToHosts(form.audience) ? (
            <div className="flex items-center justify-between gap-3">
              <p id="push-email-note" className={HINT}><b className="block text-sm font-semibold text-[var(--a-text)]">Also email hosts</b>Reaches hosts with no phone signed in</p>
              <Switch label="Also email hosts" describedBy="push-email-note" checked={form.alsoEmail} onChange={(alsoEmail) => set({ alsoEmail })} />
            </div>
          ) : null}
        </div>
      </Drawer>
      <AskDialog ask={ask} busy={busy === "send"} onClose={() => setAsk(null)} />
    </>
  );
}
