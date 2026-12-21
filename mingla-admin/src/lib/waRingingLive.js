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
//     lib/pageReturn, at most once per 20 s per tab);
//   - on a ring broadcast, and on answered / declined / ended for a call this bar shows;
//   - when the channel reports SUBSCRIBED (first join and every rejoin after an error);
//   - when the server says so. Every answer carries server_now and next_check_at (the moment a
//     call I may not see yet, someone else's, becomes visible to me at +10 s). The next read is
//     set for next_check_at - server_now after the answer arrives, and a call on screen gets a
//     read at its expiry (started_at + 90 s - server_now). Delays come only from the database
//     clock, never this browser's, so a skewed clock or a ring missed during a rejoin cannot
//     hide a call from a non-owner;
//   - a safety read every 5 minutes while the tab is visible AND focused; a visible tab without
//     focus reads at most every 15 minutes (push covers it). With calls off, `on` is re-checked
//     every 10 minutes while visible, so switching calls on works without leaving the tab.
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
export const RING_EXPIRY_MS = 90_000;
export const RE_READ_SLACK_MS = 250;
export const MIN_HINT_MS = 500;
export const SAFETY_READ_MS = 300_000;          // visible and focused, calls on
export const UNFOCUSED_READ_MS = 900_000;       // visible without focus, calls on
export const OFF_RECHECK_MS = 600_000;          // visible, calls off
export const HELD_RETRY_MS = 10_000;

const defaultVisible = () => typeof document === "undefined" || document.visibilityState === "visible";
const defaultFocused = () => typeof document === "undefined" || typeof document.hasFocus !== "function" || document.hasFocus();

/**
 * read()            resolves to { on, items, server_now, next_check_at } (crmService.fetchRinging) or throws.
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
  hasFocus = defaultFocused,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h),
  now = () => Date.now(),
}) {
  let live = false;
  let on = false;
  let dirty = false;      // a read fell due while hidden
  let reading = false;
  let again = false;      // a change arrived while a read was in flight
  let lastReadAt = -Infinity;
  let shown = new Set();  // call ids on screen
  let closeChannel = null;
  let tick = null;
  const timers = new Map(); // key -> handle: "hint", "exp:<call_id>", "held"
  let unsubReturn = () => {};
  let unsubVisible = () => {};
  const stats = { reads: 0, channelsOpened: 0 };

  // `catchUp` reads (page return, periodic) are satisfied by a read already in flight; a change
  // (a broadcast, a due re-read) that arrives mid-read needs one more read after it.
  function want({ catchUp = false } = {}) {
    if (!live) return;
    if (!isVisible()) { dirty = true; return; }
    if (reading) { if (!catchUp) again = true; return; }
    void run();
  }

  async function run() {
    reading = true;
    dirty = false;
    lastReadAt = now();
    let result;
    try {
      result = await gatedRun(gate, WA_RINGING_GATE_KEY, () => { stats.reads += 1; return read(); });
    } finally {
      reading = false;
    }
    if (!live) return;
    if (result.skipped) {
      // Held back by the tab's gate (backoff, breaker, budget): try again shortly.
      after("held", HELD_RETRY_MS, { replace: false });
    } else if (result.ok) {
      apply(result.data);
    } else if (gate.isHeld(WA_RINGING_GATE_KEY)) {
      // A server-side failure: keep what is on screen and the channel; retry after the backoff.
      after("held", HELD_RETRY_MS, { replace: false });
    } else {
      // Refused (no Hosts and Creators access, signed out): nothing rings here.
      setOn(false);
      shown = new Set();
      onOff(result.error);
    }
    armTick();
    if (again) { again = false; want(); }
  }

  function apply(data) {
    const items = Array.isArray(data?.items) ? data.items : [];
    setOn(data?.on === true);
    shown = new Set(on ? items.map((i) => i.call_id) : []);
    if (on) {
      // Server-relative delays: "x - server_now" in the database's clock, counted from now.
      const serverNow = Date.parse(data?.server_now);
      const base = Number.isFinite(serverNow) ? serverNow : now();
      const hint = Date.parse(data?.next_check_at);
      if (Number.isFinite(hint)) after("hint", Math.max(MIN_HINT_MS, hint - base + RE_READ_SLACK_MS));
      else cancel("hint");
      for (const key of [...timers.keys()]) if (key.startsWith("exp:") && !shown.has(key.slice(4))) cancel(key);
      for (const item of items) {
        const started = Date.parse(item.started_at);
        if (Number.isFinite(started)) after(`exp:${item.call_id}`, Math.max(MIN_HINT_MS, started + RING_EXPIRY_MS - base + RE_READ_SLACK_MS));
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
    // A ring may be for me (now or at +10 s): read. Any other change matters to a call on screen,
    // and to any call while a read is in flight (that read may be about to show it, from before
    // the change); one I cannot see yet is covered by next_check_at.
    if (kind === "ring" || !payload.call_id || shown.has(payload.call_id) || reading) want();
  }

  function onStatus(status) {
    if (status === "SUBSCRIBED") want();
  }

  function cancel(key) {
    const h = timers.get(key);
    if (h !== undefined) { clearTimer(h); timers.delete(key); }
  }

  function after(key, ms, { replace = true } = {}) {
    if (!live) return;
    if (timers.has(key)) { if (!replace) return; cancel(key); }
    timers.set(key, setTimer(() => { timers.delete(key); want(); }, Math.max(0, ms)));
  }

  function armTick() {
    if (tick !== null) clearTimer(tick);
    tick = null;
    if (!live) return;
    tick = setTimer(function fire() {
      tick = null;
      if (!live) return;
      const due = isVisible() && (!on || hasFocus() || now() - lastReadAt >= UNFOCUSED_READ_MS);
      if (due && !reading) want({ catchUp: true });
      else armTick();
    }, on ? SAFETY_READ_MS : OFF_RECHECK_MS);
  }

  return {
    start() {
      if (live) return;
      live = true;
      unsubReturn = pageReturn.subscribePageReturn(() => want({ catchUp: true }));
      // Visibility only flushes a read that fell due while hidden; the general catch-up is
      // the throttled page-return signal above.
      unsubVisible = pageReturn.subscribeVisibility((visible) => { if (visible && dirty) want(); });
      armTick();
      want();
    },
    stop() {
      live = false;
      unsubReturn(); unsubReturn = () => {};
      unsubVisible(); unsubVisible = () => {};
      if (tick !== null) clearTimer(tick);
      tick = null;
      for (const h of timers.values()) clearTimer(h);
      timers.clear();
      if (closeChannel) { closeChannel(); closeChannel = null; }
      on = false;
    },
    /** Tests and diagnostics. */
    state: () => ({ live, on, dirty, reading, channelOpen: !!closeChannel, timers: [...timers.keys()], tickArmed: tick !== null, ...stats }),
  };
}
