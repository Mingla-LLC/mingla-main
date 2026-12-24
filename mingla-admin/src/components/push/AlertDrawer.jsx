// Issue #4931 — one of Mingla's own alerts: its switch, words, time and sound,
// with the lock screen and the row in the app as someone types. What was typed
// is never lost: not to an error, not to someone else saving first, and Escape
// asks before leaving.
import { useMemo, useState } from "react";
import { Button } from "../ui/Button";
import { Drawer } from "../ui/Drawer";
import { useToast } from "../../context/ToastContext";
import { communicationsErrorMessage } from "../../lib/communicationsErrors";
import { ALERT_BODY_MAX, ALERT_TITLE_MAX, SOUNDS, alertChanges, alertDraft, alertGoesNote, draftProblem, fillSample, hasChanges, opensButton, serverWordsProblem, soundsFor } from "../../lib/pushAlerts";
import { sentWhen } from "../../lib/pushPage";
import { testPushAlert } from "../../services/communicationsService";
import { AskDialog } from "./AskDialog";
import { PushPreview } from "./PushPreview";
import { SavedFirst } from "./SavedFirst";
import { WordsFields } from "./WordsFields";
import { Choice, FIELD, FieldLabel, HINT, LABEL, Switch } from "./parts";
import { fieldEdge } from "./fieldEdge";

const soundWords = (id) => SOUNDS.find((s) => s.id === id)?.label || id;

function theirLines(theirs, variant) {
  const w = theirs.words?.find((x) => x.variant === variant && !x.fixed);
  return [
    ...(w ? [{ label: "Title", text: w.title }, { label: "Message", text: w.body }] : []),
    ...(theirs.time ? [{ label: "When it goes", text: theirs.time.label }] : []),
    { label: "On the phone", text: soundWords(theirs.sound) },
  ];
}

/**
 * `own` is the newest answer to this person's own saves (the switch in the
 * list, an Undo), so the revision follows them; anyone else's save is met by
 * SavedFirst, never silently overwritten.
 */
export function AlertDrawer({ alert, own, asking = false, onClose, onSave, onSwitch, onLatest }) {
  const { addToast } = useToast();
  const [opened, setOpened] = useState(alert);
  const base = own && own.revision > opened.revision ? own : opened;
  const [draft, setDraft] = useState(() => alertDraft(alert));
  const [variant, setVariant] = useState(alert.words?.[0]?.variant ?? null);
  const [problem, setProblem] = useState(null);
  const [clash, setClash] = useState(null);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState("");

  const outcome = base.words?.find((w) => w.variant === variant) || null;
  const editable = outcome && !outcome.fixed ? outcome : null;
  const words = editable ? draft.words[variant] : null;
  const changes = useMemo(() => alertChanges(base, draft), [base, draft]);
  const dirty = hasChanges(changes);
  const canTest = Boolean(editable);

  const say = (error) => addToast({ variant: "error", title: communicationsErrorMessage(error) });
  const set = (patch) => { setDraft((d) => ({ ...d, ...patch })); };
  const setWords = (patch) => { setProblem(null); setDraft((d) => ({ ...d, words: { ...d.words, [variant]: { ...d.words[variant], ...patch } } })); };
  const close = () => {
    if (!dirty) return onClose();
    return setAsk({ title: "Leave without saving?", body: "What you changed here will be lost.", no: "Keep editing", yes: "Leave", run: onClose });
  };

  const refused = (error) => {
    if (error.code === "stale_revision") { setClash({ who: "", theirs: null, loading: false, failed: false }); return; }
    const words2 = serverWordsProblem(error, base);
    if (words2) { setVariant(words2.variant); setProblem(words2); return; }
    say(error);
  };
  const save = async () => {
    const wrong = draftProblem(base, draft);
    if (wrong) { setVariant(wrong.variant); setProblem(wrong); return; }
    setBusy("save");
    try {
      await onSave(base, changes);
      onClose();
    } catch (error) {
      refused(error);
    } finally { setBusy(""); }
  };
  const seeTheirs = async () => {
    setClash((c) => ({ ...c, loading: true, failed: false }));
    try {
      const theirs = await onLatest(base.id);
      setClash({ who: theirs.updated_by_name, latest: theirs, theirs: theirLines(theirs, variant), loading: false, failed: false });
    } catch { setClash((c) => ({ ...c, loading: false, failed: true })); }
  };
  const test = async () => {
    const changed = words.title !== editable.title || words.body !== editable.body;
    setBusy("test");
    try {
      await testPushAlert(base.id, variant, changed ? words : null);
      addToast({ variant: "success", title: "Test sent to your phone only" });
    } catch (error) { refused(error); } finally { setBusy(""); }
  };
  const flip = async (on) => { setBusy("switch"); try { await onSwitch(base, on); } finally { setBusy(""); } };

  const state = !base.released ? ["Not released yet", "It starts when the feature it is about does"]
    : base.always_on ? ["Always on", "It’s about someone’s money or ticket, so it can’t be turned off"]
      : base.on ? ["On", "Going out as normal"] : ["Off", "Nobody gets it, on a phone or in the list"];

  return (
    <>
      <Drawer
        open onClose={close} title={base.name} suspended={Boolean(ask) || asking}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            {editable ? <Button variant="ghost" className="me-auto min-h-11 !px-3" disabled={words.title === editable.original.title && words.body === editable.original.body} onClick={() => setWords({ ...editable.original })}>Original words</Button> : null}
            {canTest ? <Button variant="secondary" className="min-h-11" loading={busy === "test"} onClick={test}>Test to me</Button> : null}
            <Button className="min-h-11" disabled={!dirty || Boolean(clash)} loading={busy === "save"} onClick={save}>Save</Button>
          </div>
        )}
      >
        {clash ? (
          <SavedFirst
            clash={clash} what="alert" onSee={seeTheirs}
            onKeep={() => { setOpened(clash.latest); setClash(null); }}
            onTake={() => { setOpened(clash.latest); setDraft(alertDraft(clash.latest)); setClash(null); }}
          />
        ) : null}
        <div className="grid gap-4">
          <div className="flex items-center justify-between gap-3">
            <p className={HINT}><b className="block text-sm font-semibold text-[var(--a-text)]">{state[0]}</b>{state[1]}</p>
            {base.released ? <Switch label={base.name} checked={base.on} disabled={base.always_on || busy === "switch"} onChange={flip} /> : null}
          </div>
          {base.words?.length > 1 ? (
            <div>
              <FieldLabel htmlFor="alert-outcome">Which words</FieldLabel>
              <select id="alert-outcome" value={variant} onChange={(e) => { setVariant(e.target.value); setProblem(null); }} className={`${FIELD} ${fieldEdge(false)} min-h-11`}>
                {base.words.map((w) => <option key={w.variant} value={w.variant}>{w.label}{draft.words[w.variant] && changes.words?.[w.variant] !== undefined ? " (changed)" : ""}</option>)}
              </select>
            </div>
          ) : null}
          {editable ? (
            <>
              <WordsFields id="alert" title={words.title} body={words.body} titleMax={ALERT_TITLE_MAX} bodyMax={ALERT_BODY_MAX} details={editable.details} problem={problem?.variant === variant ? problem : null} onChange={setWords} />
              {editable.translated?.length ? <p className={`-mt-1.5 ${HINT}`}>This changes the English words. Spanish keeps its own.</p> : null}
              <PushPreview app={base.audience === "Explorers" ? "explorer" : "host"} title={fillSample(words.title, editable.details)} body={fillSample(words.body, editable.details)} button={opensButton(base.opens)} sound={draft.sound} label={base.audience === "Team" ? "What the team sees" : "What they see"} />
            </>
          ) : (
            <div><p className={LABEL}>Words</p><p className={`mt-1 ${HINT}`}>{outcome?.fixed || base.words_fixed}</p></div>
          )}
          <div>
            {base.time ? <FieldLabel htmlFor="alert-time">When it goes</FieldLabel> : <p className={LABEL}>When it goes</p>}
            {base.time ? (
              <select id="alert-time" value={draft.send_time} onChange={(e) => set({ send_time: e.target.value })} className={`${FIELD} ${fieldEdge(false)} min-h-11`}>
                {base.time.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : null}
            <p className={`mt-1.5 ${HINT}`}>{alertGoesNote(base)}</p>
          </div>
          <div>
            <p className={`mb-1.5 ${LABEL}`}>On the phone</p>
            {base.original_sound === "list" ? <p className={HINT}>List only. This one never makes a push.</p> : <Choice label="On the phone" options={soundsFor(base)} value={draft.sound} onChange={(sound) => set({ sound })} />}
          </div>
          <div><p className={LABEL}>Opens</p><p className={HINT}>{base.opens}. Set by the app, so it always works</p></div>
          {base.updated_by_name ? <p className={HINT}>Last changed by {base.updated_by_name}, {sentWhen(base.updated_at)}</p> : null}
        </div>
      </Drawer>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}
