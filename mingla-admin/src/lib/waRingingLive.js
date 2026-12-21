// Issue #4943 step B, slice B9: the WhatsApp ringing bar is pushed, not polled.
//
// Before: WaCallBar read whatsapp_ringing_for_me every 3 s (calls on) or 60 s (calls off), in
// hidden tabs too, about 2,265 reads a day. Now the database sends a private Realtime broadcast
// on the 'wa-ringing' topic when a call rings, is answered, declined or ends (migration
// 20290311044943). The payload is only {call_id, started_at, kind}; the bar re-reads through
// whatsapp_ringing_for_me, which stays the only authority on who sees which call.
//
// When this reads (and nothing else makes it read):
//   - on start (mount), and on the shared page-return signal (focus, visible again, back online;
//     lib/pageReturn, at most once per 20 s per tab) — this is also the only time `on` is
//     re-checked while calls are off;
//   - on any broadcast, and when the channel reports SUBSCRIBED (first join and every rejoin
//     after an error), so nothing that rang while the socket was away is missed;
//   - at started_at + 10 s (everyone who is not the owner sees the call then) and started_at +
//     90 s (the call expires) for every ring heard and every call on screen;
//   - a safety read at most every 5 minutes while visible and on, so a dropped socket cannot
//     hide a call forever.
// While the tab is hidden it never reads: a read that falls due is remembered and made once
// when the tab is visible again. With calls off (or no Hosts and Creators access) there is no
// channel at all.
//
// Reads go through the tab's poll gate (lib/pollGate: backoff, breaker, 60-a-minute budget) and
// never overlap: a read asked for while one is in flight runs once right after it.
//
// Pure (no React, no Supabase). Every collaborator is injected so tests can drive it.
import { gatedRun } from "./pollGate.js";

export const WA_RINGING_TOPIC = "wa-ringing";
export const WA_RINGING_GATE_KEY = "wa-ringing";
export const NON_OWNER_DELAY_MS = 10_000;
export const RING_EXPIRY_MS = 90_000;
export const RE_READ_SLACK_MS = 500;
export const SAFETY_READ_MS = 300_000;
export const HELD_RETRY_MS = 10_000;
export const SKEW_RETRY_MS = 5_000;

const defaultVisible = () => typeof document === "undefined" || document.visibilityState === "visible";

/**
 * read()            resolves to { on, items } (crmService.fetchRinging) or throws.
 * onResult(r)       gets { on, items } after every successful read.
 * onOff(error)      the read was refused (no access): show nothing, no channel.
 * openChannel(onMessage, onStatus) opens the private channel and returns its close function.
 * pageReturn        { subscribePageReturn, subscribeVisibility } (lib/pageReturn).
 * gate              a poll gate (lib/pollGate createPollGate / tabPollGate).
 */
export function createRingingLive({
  read,
  onResult = () => {},
  onOff = () => {},
  openChannel,
  pageReturn,
  gate,
  isVisible = defaultVisible,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h),
  now = () => Date.now(),
}) {
  let live = false;
  let on = false;
  let dirty = false;      // a read fell due while hidden
  let reading = false;
  let again = false;      // a read was asked for while one was in flight
  let closeChannel = null;
  let safety = null;
  const timers = new Map(); // key -> handle (re-reads at +10 s / +90 s, held retry)
  let unsubReturn = () => {};
  let unsubVisible = () => {};
  const stats = { reads: 0, channelsOpened: 0 };

  // `catchUp` reads (page return) are satisfied by a read already in flight; a change (a
  // broadcast, a due re-read) that arrives mid-read needs one more read after it.
  function want({ catchUp = false } = {}) {
    if (!live) return;
    if (!isVisible()) { dirty = true; return; }
    if (reading) { if (!catchUp) again = true; return; }
    void run();
  }

  async function run() {
    reading = true;
    dirty = false;
    let result;
    try {
      result = await gatedRun(gate, WA_RINGING_GATE_KEY, () => { stats.reads += 1; return read(); });
    } finally {
      reading = false;
    }
    if (!live) return;
    if (result.skipped) {
      // Held back by the tab's gate (backoff, breaker, budget): try again shortly.
      schedule("held", HELD_RETRY_MS);
    } else if (result.ok) {
      apply(result.data);
    } else if (gate.isHeld(WA_RINGING_GATE_KEY)) {
      // A server-side failure: keep what is on screen and the channel; retry after the backoff.
      schedule("held", HELD_RETRY_MS);
    } else {
      // Refused (no Hosts and Creators access, signed out): nothing rings here.
      setOn(false);
      onOff(result.error);
    }
    armSafety();
    if (again) { again = false; want(); }
  }

  function apply(data) {
    const items = Array.isArray(data?.items) ? data.items : [];
    setOn(data?.on === true);
    if (on) {
      for (const item of items) {
        const at = Date.parse(item.started_at) + RING_EXPIRY_MS + RE_READ_SLACK_MS;
        if (!Number.isFinite(at)) continue;
        // Still listed although past expiry by this clock: the server's clock is behind ours.
        // Look again in a few seconds instead of leaving a dead call on screen.
        if (at - now() <= 0) schedule(`exp:${item.call_id}`, SKEW_RETRY_MS);
        else scheduleAt(`exp:${item.call_id}`, at);
      }
    }
    onResult({ on, items });
  }

  function setOn(next) {
    on = next;
    if (on && !closeChannel) {
      stats.channelsOpened += 1;
      closeChannel = openChannel(onMessage, onStatus) || (() => {});
    } else if (!on) {
      if (closeChannel) { closeChannel(); closeChannel = null; }
      for (const h of timers.values()) clearTimer(h);
      timers.clear();
    }
  }

  function onMessage(message) {
    if (!live || !on) return;
    const payload = message?.payload && typeof message.payload === "object" ? message.payload : {};
    const kind = payload.kind || message?.event;
    const started = Date.parse(payload.started_at);
    if (kind === "ring" && payload.call_id && Number.isFinite(started)) {
      scheduleAt(`own:${payload.call_id}`, started + NON_OWNER_DELAY_MS + RE_READ_SLACK_MS);
      scheduleAt(`exp:${payload.call_id}`, started + RING_EXPIRY_MS + RE_READ_SLACK_MS);
    }
    want();
  }

  function onStatus(status) {
    if (status === "SUBSCRIBED") want();
  }

  function schedule(key, ms) {
    if (!live || timers.has(key)) return;
    timers.set(key, setTimer(() => { timers.delete(key); want(); }, Math.max(0, ms)));
  }

  function scheduleAt(key, atMs) {
    if (!Number.isFinite(atMs)) return;
    const ms = atMs - now();
    // Already past (or a clock far off): the read that is happening now covers it.
    if (ms <= 0 || ms > RING_EXPIRY_MS + 60_000) return;
    schedule(key, ms);
  }

  function armSafety() {
    if (safety !== null) clearTimer(safety);
    safety = null;
    if (!live || !on) return;
    safety = setTimer(function tick() {
      safety = null;
      if (!live || !on) return;
      if (isVisible()) want();
      else safety = setTimer(tick, SAFETY_READ_MS);
    }, SAFETY_READ_MS);
  }

  return {
    start() {
      if (live) return;
      live = true;
      unsubReturn = pageReturn.subscribePageReturn(() => want({ catchUp: true }));
      // Visibility only flushes a read that fell due while hidden; the general catch-up is
      // the throttled page-return signal above.
      unsubVisible = pageReturn.subscribeVisibility((visible) => { if (visible && dirty) want(); });
      want();
    },
    stop() {
      live = false;
      unsubReturn(); unsubReturn = () => {};
      unsubVisible(); unsubVisible = () => {};
      if (safety !== null) clearTimer(safety);
      safety = null;
      for (const h of timers.values()) clearTimer(h);
      timers.clear();
      if (closeChannel) { closeChannel(); closeChannel = null; }
      on = false;
    },
    /** Tests and diagnostics. */
    state: () => ({ live, on, dirty, reading, channelOpen: !!closeChannel, timers: [...timers.keys()], safetyArmed: safety !== null, ...stats }),
  };
}
