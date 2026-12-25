// Issue #4931 — Communications › Push: everything Mingla sends, by hand or by
// itself. Schedule is the next seven days, Automatic is every alert with its
// words, time, sound and switch, and Sent is what went out, past announcements
// included. Full admins only (lib/access.js); the server checks every call.
//
// The tab, the day and who it is for live in the address, so a reload or a
// pasted link shows the same thing.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { Modal, ModalBody } from "../../components/ui/Modal";
import { PageHeader } from "../../components/ui/PageHeader";
import { SearchInput } from "../../components/ui/SearchInput";
import { Tabs } from "../../components/ui/Tabs";
import { AlertBuilder } from "../../components/push/AlertBuilder";
import { AlertDrawer } from "../../components/push/AlertDrawer";
import { usePushMessages } from "../../components/push/usePushMessages";
import { AskDialog } from "../../components/push/AskDialog";
import { AutomaticTab } from "../../components/push/AutomaticTab";
import { PushDrawer } from "../../components/push/PushDrawer";
import { PushStrip } from "../../components/push/PushStrip";
import { ScheduleTab } from "../../components/push/ScheduleTab";
import { SentTab } from "../../components/push/SentTab";
import { useToast } from "../../context/ToastContext";
import { useHashQuery } from "../../hooks/useHashQuery";
import { useSentPushes } from "../../hooks/useSentPushes";
import { useServerRead } from "../../hooks/useServerRead";
import { communicationsErrorMessage } from "../../lib/communicationsErrors";
import { reachesTooMany, ruleOf } from "../../lib/customAlerts";
import { subscribePageReturn } from "../../lib/pageReturn";
import { turnOffAsk } from "../../lib/pushAlerts";
import { PUSH_TABS, attentionItems, blankPush, count, dayKey, formFromPush, plural, pushAgain, pushPayload, readPushQuery, withLater, writePushQuery } from "../../lib/pushPage";
import {
  cancelPush, deletePushDraft, getPushAlerts, getPushAudienceCounts, getPushHome, getPushSchedule, getSentPushes, listPushes, pushExtrasReady, retryPushDelivery, savePush, savePushAlert, sendPushNow, skipPushAlert, stopPush,
} from "../../services/communicationsService";
import { countCustomAlert, customAlertsReady, customAlertsStopped, deleteCustomAlert, saveCustomAlert } from "../../services/customAlertsService";

const SENDING_REFRESH_MS = 15_000;

/** The seven days, every push after them, and how far one that is going out has got. */
async function loadSchedule() {
  const [schedule, pushes] = await Promise.all([getPushSchedule(), listPushes()]);
  const all = withLater(schedule, pushes);
  // Once the server counts who is waiting in the schedule itself, Sent isn't read for it.
  if (pushExtrasReady(schedule) || !all.pushes.some((p) => p.status === "sending")) return all;
  const { items } = await getSentPushes();
  const waiting = new Map(items.map((r) => [r.id, r.waiting]));
  return { ...all, pushes: all.pushes.map((p) => (p.status === "sending" ? { ...p, waiting: waiting.get(p.id) ?? null } : p)) };
}
const nothing = async () => null;

/** The list from the server, with this person's own newer saves on top. */
const newest = (list, own) => list.map((a) => (own[a.id]?.revision > a.revision ? own[a.id] : a));

export function PushPage() {
  const { addToast } = useToast();
  const messages = usePushMessages();
  const [address, setAddress] = useHashQuery("push");
  const { tab, who, day } = useMemo(() => readPushQuery(address), [address]);
  const go = useCallback((next, replace = false) => setAddress(writePushQuery({ tab, who, day, ...next }), { replace }), [setAddress, tab, who, day]);
  const [search, setSearch] = useState("");
  useEffect(() => messages.clear, [messages, tab]); // an error from one tab is not left on the next
  const panel = useRef(null);

  // The list of alerts is long, so it is read when someone first needs it.
  const [needAlerts, setNeedAlerts] = useState(tab === "automatic");
  if (tab === "automatic" && !needAlerts) setNeedAlerts(true);
  const home = useServerRead(getPushHome);
  const schedule = useServerRead(loadSchedule);
  const alerts = useServerRead(needAlerts ? getPushAlerts : nothing);
  const sent = useSentPushes({ who, search, enabled: tab === "sent" });

  const [own, setOwn] = useState({}); // this person's own saves of alerts, by id
  const [ownCustom, setOwnCustom] = useState({}); // null = deleted
  const [open, setOpen] = useState(null); // { push } | { alert } | { custom }
  const [counts, setCounts] = useState(null);
  const [ask, setAsk] = useState(null);
  const [asking, setAsking] = useState(false);
  const [listing, setListing] = useState(false);
  const [busy, setBusy] = useState("");

  const builtIn = useMemo(() => (alerts.data ? { ...alerts.data, alerts: newest(alerts.data.alerts, own) } : null), [alerts.data, own]);
  const custom = useMemo(() => {
    const known = alerts.data?.custom || [];
    const fresh = Object.values(ownCustom).filter((c) => c && !known.some((k) => k.id === c.id));
    return [...fresh, ...newest(known, ownCustom).filter((c) => ownCustom[c.id] !== null)];
  }, [alerts.data, ownCustom]);
  const canBuild = customAlertsReady(alerts.data);
  const stopped = customAlertsStopped(alerts.data);
  const items = useMemo(() => attentionItems(home.data, schedule.data), [home.data, schedule.data]);
  const now = schedule.data?.now || new Date().toISOString();

  const { retry: readHome } = home;
  const { retry: readSchedule } = schedule;
  const { retry: readAlerts } = alerts;
  const { retry: readSent } = sent;
  const refresh = useCallback(() => { readHome(); readSchedule(); readSent(); }, [readHome, readSchedule, readSent]);
  useEffect(() => subscribePageReturn(refresh), [refresh]);
  const sending = schedule.data?.pushes.some((p) => p.status === "sending") || sent.items?.some((r) => r.status === "sending");
  const waiting = items.some((i) => i.note); // read again too, so it goes when they have gone out
  useEffect(() => {
    if (!sending && !waiting) return undefined;
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, SENDING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [sending, waiting, refresh]);

  const failed = (error) => messages.fail(communicationsErrorMessage(error));
  const say = (title, undo, duration) => messages.say({ title, duration, action: undo ? { label: "Undo", onClick: undo } : undefined });
  /** Runs one change; a refusal says why and the page shows what is really there. */
  const run = async (key, work) => { messages.clear(); setBusy(key); try { return await work(); } catch (error) { failed(error); refresh(); return null; } finally { setBusy(""); } };
  const confirm = (question) => setAsk({ ...question, run: async () => { setAsking(true); try { await question.run(); } finally { setAsking(false); setAsk(null); } } });

  // ── Pushes ───────────────────────────────────────────────────────────────
  const openPush = (form, status = null) => {
    setOpen({ push: { form, status } });
    // Without the counts the drawer still works; it just doesn't say how many.
    getPushAudienceCounts().then(setCounts, () => setCounts(null));
  };
  const cancel = (push) => run(push.id, async () => {
    await cancelPush(push.id);
    refresh();
    say("Cancelled. It will not go out.", () => run(push.id, async () => { await savePush(null, null, pushAgain(push)); refresh(); say("Scheduled again"); }));
  });
  const deleteDraft = (push) => run(push.id, async () => {
    await deletePushDraft(push.id);
    panel.current?.focus({ preventScroll: true }); // its row, and the button pressed, are about to go
    refresh();
    say("Draft deleted", () => run(push.id, async () => { await deletePushDraft(push.id, false); refresh(); say("Draft put back"); }), 10_000);
  });
  const stop = (push) => confirm({
    title: `Stop “${push.title}”?`,
    body: "Everyone it hasn’t reached is left out. It can’t take back what already arrived.",
    no: "Keep sending", yes: "Stop", danger: true,
    run: () => run(push.id, async () => { const done = await stopPush(push.id); refresh(); say(`Stopped. ${plural(done.left_out, "person", "people")} won’t get it.`); }),
  });
  const retryMissed = (push) => run(push.id, async () => { const n = await retryPushDelivery(push.campaign_id); refresh(); say(`Trying again for ${plural(n, "person", "people")}`); });
  const latestPush = async (id) => {
    const found = (await listPushes()).find((p) => p.id === id);
    if (!found) throw new Error("not_found");
    return found;
  };

  // ── Mingla's own alerts ──────────────────────────────────────────────────
  const openAlert = (id) => { setNeedAlerts(true); setOpen({ alert: id }); };
  const saveAlert = async (alert, changes) => {
    const next = await savePushAlert(alert.id, alert.revision, changes);
    setOwn((o) => ({ ...o, [next.id]: next }));
    readSchedule();
    return next;
  };
  const flip = (alert, on) => run(alert.id, async () => {
    const next = await saveAlert(alert, { on });
    say(`${alert.name} is ${on ? "on" : "off"}`, () => run(alert.id, async () => { await saveAlert(next, { on: !on }); say(`${alert.name} is ${on ? "off" : "on"}`); }));
  });
  const switchAlert = async (alert, on) => {
    const people = on ? null : turnOffAsk(alert, schedule.data);
    if (people) return confirm({ title: `Turn off “${alert.name}”?`, body: people, no: "Keep it on", yes: "Turn off", run: () => flip(alert, on) });
    const done = await flip(alert, on);
    if (done === null) readAlerts();
    return done;
  };
  const latestAlert = async (id) => {
    const found = (await getPushAlerts()).alerts.find((a) => a.id === id);
    if (!found) throw new Error("alert_not_found");
    return found;
  };
  const skip = (alert, event) => run(`${alert.alert_id}:${event.event_date_id}`, async () => { await skipPushAlert(alert.alert_id, event.event_date_id, !event.skipped); readSchedule(); });

  // ── Alerts the team builds ───────────────────────────────────────────────
  const keepCustom = (alert) => { setOwnCustom((o) => ({ ...o, [alert.id]: alert })); readAlerts(); return alert; };
  const setCustom = (alert, state) => run(alert.id, async () => {
    const next = keepCustom(await saveCustomAlert(alert.id, alert.revision, { state }));
    say(`${alert.name} is ${state !== "on" ? "off" : stopped ? "on, but all of these are stopped" : "on"}`, next.dropped > 0 ? undefined : () => setCustom(next, state === "on" ? "paused" : "on"));
  });
  const switchCustom = async (id, on) => {
    const alert = custom.find((c) => c.id === id);
    if (!on && alert.waiting > 0) {
      return confirm({ title: `${plural(alert.waiting, "person", "people")} ${alert.waiting === 1 ? "is" : "are"} in the wait`, body: "Pausing drops them. Turning it back on starts fresh.", no: "Keep it on", yes: "Pause", run: () => setCustom(alert, "paused") });
    }
    if (on) {
      // A count that can't be made never stops someone turning it on.
      const counted = await countCustomAlert(ruleOf(alert)).catch(() => null);
      if (reachesTooMany(counted)) {
        return confirm({ title: `This would go to about ${count(counted.people_per_day)} people a day`, body: "Add a condition, or turn it on anyway.", no: "Add a condition", onNo: () => setOpen({ custom: id }), yes: "Turn on", run: () => setCustom(alert, "on") });
      }
    }
    return setCustom(alert, on ? "on" : "paused");
  };
  const latestCustom = async (id) => {
    const found = (await getPushAlerts()).custom.find((a) => a.id === id);
    if (!found) throw new Error("alert_not_found");
    return found;
  };

  // ── Needs attention ──────────────────────────────────────────────────────
  const look = (item) => {
    setListing(false);
    if (item.kind === "custom_alert") { setNeedAlerts(true); go({ tab: "automatic", who: "everyone" }); setOpen({ custom: item.id }); return; }
    if (item.problem === "push_failed") { go({ tab: "sent", who: "everyone" }); addToast({ variant: "info", title: item.words }); return; }
    if (item.problem === "failed") {
      // One that failed can't be sent again as it is, so its words open as a new push.
      const push = schedule.data?.failed.find((p) => p.id === item.id);
      go({ tab: "schedule", who: "everyone" });
      if (push) openPush({ ...formFromPush({ ...push, scheduled_for: null }), id: null, revision: null });
      addToast({ variant: "info", title: item.words, description: push ? "Its words are here to send again." : undefined });
      return;
    }
    const today = dayKey(now, schedule.data?.zone);
    const at = dayKey(item.at, schedule.data?.zone);
    go({ tab: "schedule", who: "everyone", day: at > today ? at : "" });
    addToast({ variant: "info", title: item.words });
  };

  const changeTab = (next) => { setSearch(""); go({ tab: next, who: "everyone" }); };
  const newButton = tab === "automatic" && canBuild
    ? <Button className="min-h-11" icon={Plus} onClick={() => setOpen({ custom: null })}>New alert</Button>
    : <Button className="min-h-11" icon={Plus} onClick={() => openPush(blankPush())}>New push</Button>;
  const read = { schedule, automatic: alerts, sent }[tab];
  const stale = read.status === "error" && Boolean(tab === "sent" ? sent.items : read.data);
  const alertOpen = open?.alert ? builtIn?.alerts.find((a) => a.id === open.alert) : null;
  const customOpen = open && "custom" in open ? custom.find((c) => c.id === open.custom) || null : null;

  return (
    <div className="flex min-w-0 flex-col gap-3 pb-40">{/* room to scroll the last row clear of two messages */}
      <PageHeader title="Push" actions={newButton} />
      <PushStrip home={home} now={now} items={items} checked={schedule.data ? "ready" : schedule.status} onAttention={() => (items.length === 1 && !items[0].note ? look(items[0]) : setListing(true))} />
      <div className="relative flex flex-wrap items-end justify-between gap-x-3">
        <Tabs tabs={[...PUSH_TABS]} activeTab={tab} onChange={changeTab} className="flex-1 basis-60" />
        {tab === "schedule" ? null : (
          <div className="w-full pt-2.5 min-[700px]:absolute min-[700px]:end-0 min-[700px]:top-full min-[700px]:w-[240px]">{/* beside the audience pills */}
            <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} onClear={() => setSearch("")} inputClassName="!h-11 placeholder:text-[var(--a-muted)]" className="[&_button]:right-0 [&_button]:grid [&_button]:h-11 [&_button]:w-11 [&_button]:place-items-center" placeholder={tab === "automatic" ? "Search alerts" : "Search sent"} aria-label={tab === "automatic" ? "Search alerts" : "Search sent"} />
          </div>
        )}
      </div>
      <div ref={panel} tabIndex={-1} role="tabpanel" id={`tabpanel-${tab}`} aria-labelledby={`tab-${tab}`} className="-mt-3 min-w-0 outline-none">
        {stale ? (
          <div role="alert" className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--color-error-50)] ${tab === "schedule" ? "" : "min-[700px]:me-[252px]"} px-3.5 py-1.5 text-[13.5px] text-[var(--color-error-700)]`}>
            <span>This didn’t refresh, so it may be out of date.</span>
            <Button variant="secondary" size="sm" className="min-h-11" onClick={read.retry}>Try again</Button>
          </div>
        ) : null}
        {tab === "schedule" ? (
          <ScheduleTab
            read={schedule} day={day} who={who} busy={busy}
            onDay={(next) => go({ day: next }, true)} onWho={(next) => go({ who: next }, true)} onNew={() => openPush(blankPush())}
            onEdit={(push) => openPush(formFromPush(push), push.status)} onCancel={cancel} onStop={stop} onEditAlert={openAlert} onSkip={skip}
            onDelete={pushExtrasReady(schedule.data) ? deleteDraft : null}
          />
        ) : null}
        {tab === "automatic" ? (
          <AutomaticTab
            read={{ ...alerts, data: builtIn }} custom={custom} stopped={stopped} who={who} search={search} onWho={(next) => go({ who: next }, true)}
            onOpen={openAlert} onSwitch={switchAlert} onOpenCustom={(id) => setOpen({ custom: id })} onSwitchCustom={switchCustom}
            onClear={() => { setSearch(""); go({ who: "everyone" }, true); }}
          />
        ) : null}
        {tab === "sent" ? (
          <SentTab sent={sent} who={who} search={search} now={now} busy={busy} onWho={(next) => go({ who: next }, true)} onRetry={retryMissed} onStop={stop} onClear={() => { setSearch(""); go({ who: "everyone" }, true); }} />
        ) : null}
      </div>

      {open?.push ? (
        <PushDrawer
          messages={messages}
          start={open.push.form} status={open.push.status} counts={counts} pace={schedule.data?.pace_per_minute ?? null} canTestWords={!schedule.data || pushExtrasReady(schedule.data)} onClose={() => { setOpen(null); refresh(); }}
          onSave={(form, at) => savePush(form.id, form.revision, pushPayload(form, at))}
          onSend={(push) => sendPushNow(push.id, push.revision)}
          onDone={(words, push) => {
            setOpen(null);
            refresh();
            say(words);
            // Show the day it landed on, when it is one of these seven.
            if (push?.scheduled_for) go({ tab: "schedule", who: "everyone", day: dayKey(push.scheduled_for, schedule.data?.zone) });
          }}
          onLatest={latestPush}
        />
      ) : null}
      {alertOpen ? (
        <AlertDrawer messages={messages}
          key={alertOpen.id} alert={alertOpen} own={own[alertOpen.id]} asking={Boolean(ask)} onClose={() => setOpen(null)} onSwitch={switchAlert} onLatest={latestAlert}
          onSave={async (alert, changes) => { await saveAlert(alert, changes); say("Saved. The next one uses these words."); }}
        />
      ) : null}
      {open && "custom" in open && canBuild ? (
        <AlertBuilder messages={messages}
          key={open.custom || "new"} alert={customOpen} names={(id) => builtIn?.alerts.find((a) => a.id === id)?.name || "it"} onClose={() => setOpen(null)}
          stopped={stopped} onSaved={keepCustom} onSee={openAlert} onLatest={latestCustom}
          onDeleted={(alert) => {
            setOwnCustom((o) => ({ ...o, [alert.id]: null }));
            say(`${alert.name} deleted`, () => run(alert.id, async () => { keepCustom(await deleteCustomAlert(alert.id, false)); }), 10_000);
          }}
        />
      ) : null}
      <AskDialog ask={ask} busy={asking} onClose={() => setAsk(null)} />
      <Modal open={listing && items.length > 0} onClose={() => setListing(false)} title="Needs attention" size="sm">
        <ModalBody>
          <ul className="-mt-1">
            {items.map((item) => (
              <li key={item.key} className="flex items-center justify-between gap-3 border-t border-[var(--a-line)] py-2 first:border-t-0">
                <div className="min-w-0 text-sm text-[var(--a-text)]">
                  <p className="text-balance break-words">{item.words}</p>
                  {item.note ? <p className="mt-1 text-pretty text-[13px] leading-[18px] text-[var(--a-muted)]">{item.note}</p> : null}
                </div>
                {item.note ? null : <Button variant="secondary" size="sm" className="min-h-11 shrink-0" aria-label={`Look at ${item.words}`} onClick={() => look(item)}>Look</Button>}
              </li>
            ))}
          </ul>
        </ModalBody>
      </Modal>
    </div>
  );
}
