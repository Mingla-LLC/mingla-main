// Issue #4943 step B, slice B9 — the WhatsApp ringing bar is pushed, not polled, and the Ad engine's
// pending-uploads refresh stops in hidden tabs without muting anyone else's page-return catch-up.
//
// Built from the REAL modules (lib/waRingingLive, lib/pageReturn, lib/pollGate). Only the clocks,
// the timers, the window/document (Node EventTarget), the channel and the database are fakes. The
// fake database applies whatsapp_ringing_for_me's rules on ITS clock (owner first, others after
// 10 s, 90 s expiry) and returns server_now and next_check_at like the migration; the browser's
// clock may be skewed against it.
//
//   B9-1  a hidden tab makes no ringing read; one read when it is visible again
//   B9-2  a ring broadcast makes one read; a change arriving mid-read is followed by one more read (the
//         answered call does not linger); a change to a call not on screen, with no read in flight, reads nothing
//   B9-3  the owner sees a ring at once; the bar clears at expiry (server time)
//   B9-4  focus catches up (through the shared page-return signal)
//   B9-5  calls off: no channel; re-checked every 10 min while visible, never while hidden
//   B9-6  SUBSCRIBED (first join and rejoin after an error) catches up
//   B9-7  safety read: 5 min when visible and focused, 15 min when visible without focus, none hidden
//   B9-8  a refused read (no access) closes the channel; a 5xx keeps it and retries
//   B9-9  clock skew: a non-owner sees the call at ~10 s server time with the browser 1 s ahead or 3 s behind
//   B9-10 a ring missed during a socket rejoin (1-9 s in) is still seen by a non-owner at ~10 s
//   B9-11 a modelled day for one person with 3 tabs stays under 300 reads
//   B9-12 WaCallBar is wired to the push module, joins the private topic, and polls no more
//   B9-13 Ad engine: no load while hidden, and its 10 s ticks do not mute the call bar's focus catch-up
//
// FAILS-ON-REVERT: drop the next_check_at handling in waRingingLive.apply() and B9-9/B9-10 go red;
// drop the isVisible check in want() and B9-1 goes red; put the 3 s / 60 s poll back in
// WaCallBar.jsx and B9-12 goes red; pass the shared pageReturn (with its markRefreshed) to the
// Ad engine poller, or put setInterval(load, 10000) back, and B9-13 goes red.
//
// Run: node --test src/__tests__/issue_4943_b9_wacallbar_push.implementor.test.js (from mingla-admin).
/* global setImmediate */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPageReturn } from "../lib/pageReturn.js";
import { createPollGate, createPoller } from "../lib/pollGate.js";
import {
  createRingingLive, OFF_RECHECK_MS, RING_EXPIRY_MS, SAFETY_READ_MS, UNFOCUSED_READ_MS, WA_RINGING_TOPIC,
} from "../lib/waRingingLive.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const RPC_MS = 150;
const HOUR = 3_600_000;

/** One shared fake world: a server clock, timers, a database. Tabs live in it. */
function makeWorld() {
  let ts = 1_700_000_000_000;   // the database's clock
  let id = 0;
  const q = [];
  const setTimer = (fn, ms) => { const h = { id: ++id, at: ts + ms, fn }; q.push(h); return h; };
  const clearTimer = (h) => { const i = q.indexOf(h); if (i >= 0) q.splice(i, 1); };
  async function advance(ms) {
    const until = ts + ms;
    for (;;) {
      q.sort((a, b) => a.at - b.at || a.id - b.id);
      const h = q[0];
      if (!h || h.at > until) break;
      q.shift();
      ts = h.at;
      h.fn();
      await flush();
    }
    ts = until;
    await flush();
  }
  const db = { on: true, fail: null, calls: [] };   // calls: { id, owner, started, ended, declined: [] }
  // whatsapp_ringing_for_me for "me", on the database clock (the migration's rules).
  function forMe() {
    if (!db.on) return { on: false, items: [] };
    const live = db.calls.filter((c) => !c.ended && !c.answered && !c.declined.includes("me") && c.started > ts - RING_EXPIRY_MS);
    const items = live.filter((c) => c.owner === "me" || c.owner === null || c.started <= ts - 10_000)
      .map((c) => ({ call_id: c.id, started_at: new Date(c.started).toISOString(), mine: c.owner === "me" }));
    const pending = live.filter((c) => c.owner !== null && c.owner !== "me" && c.started > ts - 10_000).map((c) => c.started + 10_000);
    return { on: true, server_now: new Date(ts).toISOString(), next_check_at: pending.length ? new Date(Math.min(...pending)).toISOString() : null, items };
  }
  const world = { db, setTimer, clearTimer, advance, get ts() { return ts; } };
  world.ring = (callId, owner, startedAgoMs = 0) => {
    const c = { id: callId, owner, started: ts - startedAgoMs, ended: false, answered: false, declined: [] };
    db.calls.push(c);
    return c;
  };
  world.makeTab = ({ visible = true, focused = true, skewMs = 0, pageReturn: shared = null } = {}) => {
    const now = () => ts + skewMs;    // this browser's clock
    const win = new EventTarget();
    const doc = new EventTarget();
    doc.visibilityState = visible ? "visible" : "hidden";
    const tab = { focused, reads: [], results: [], channels: [], offs: 0, inFlight: 0, maxInFlight: 0 };
    const pageReturn = shared || createPageReturn({ win, doc, nav: { onLine: true }, now });
    const gate = createPollGate({ now, random: () => 0.5 });
    tab.live = createRingingLive({
      read: () => new Promise((resolve, reject) => {
        tab.reads.push(ts);
        const answer = db.fail ? null : forMe();   // the database answers as of the moment it ran
        tab.inFlight += 1;
        tab.maxInFlight = Math.max(tab.maxInFlight, tab.inFlight);
        setTimer(() => {
          tab.inFlight -= 1;
          if (db.fail) reject(db.fail); else resolve(answer ?? forMe());
        }, RPC_MS);
      }),
      onResult: (r) => tab.results.push({ at: ts, ids: r.items.map((i) => i.call_id), on: r.on }),
      onOff: () => { tab.offs += 1; },
      openChannel: (onMessage, onStatus) => {
        const ch = { onMessage, onStatus, closed: false };
        tab.channels.push(ch);
        return () => { ch.closed = true; };
      },
      pageReturn,
      gate,
      isVisible: () => doc.visibilityState === "visible",
      hasFocus: () => tab.focused,
      setTimer,
      clearTimer,
      now,
    });
    tab.win = win;
    tab.doc = doc;
    tab.pageReturn = pageReturn;
    tab.channel = () => tab.channels.at(-1);
    tab.focus = () => win.dispatchEvent(new Event("focus"));
    tab.setVisible = (v) => { doc.visibilityState = v ? "visible" : "hidden"; doc.dispatchEvent(new Event("visibilitychange")); };
    tab.showing = () => tab.results.at(-1)?.ids || [];
    tab.firstSeen = (callId) => tab.results.find((r) => r.ids.includes(callId))?.at ?? null;
    // The database's trigger, delivered to this tab's channel (Realtime adds an id).
    tab.push = (c, kind) => tab.channel()?.closed === false && tab.channel().onMessage({
      type: "broadcast", event: kind, payload: { call_id: c.id, started_at: new Date(c.started).toISOString(), kind, id: "m" },
    });
    return tab;
  };
  return world;
}

async function joinedTab(world, opts) {
  const tab = world.makeTab(opts);
  tab.live.start();
  await world.advance(500);
  tab.channel()?.onStatus("SUBSCRIBED");
  await world.advance(500);
  return tab;
}

describe("#4943 B9 WhatsApp ringing bar: push, not poll", () => {
  it("B9-1 a hidden tab makes no read at all; one read when visible again", async () => {
    const w = makeWorld();
    const tab = w.makeTab({ visible: false });
    tab.live.start();
    await w.advance(60_000);
    assert.equal(tab.reads.length, 0, "no read on a hidden mount");
    tab.setVisible(true);
    await w.advance(1_000);
    assert.equal(tab.reads.length, 1, "one catch-up read when visible");
    tab.channel().onStatus("SUBSCRIBED");
    await w.advance(1_000);
    const before = tab.reads.length;

    tab.setVisible(false);
    tab.push(w.ring("c-hidden", "someone"), "ring");   // a broadcast while hidden
    await w.advance(SAFETY_READ_MS * 4);               // hints, expiry and safety all fall due while hidden
    assert.equal(tab.reads.length, before, "zero reads while hidden");
    tab.setVisible(true);
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "exactly one read on return");
    tab.live.stop();
  });

  it("B9-2 a ring makes one read; a mid-read answer re-reads once and clears; an idle change to an unseen call reads nothing", async () => {
    const w = makeWorld();
    const tab = await joinedTab(w);
    const before = tab.reads.length;
    const c = w.ring("c-1", "me");
    tab.push(c, "ring");
    await w.advance(10);
    assert.equal(tab.reads.length, before + 1, "the broadcast read went out at once");
    c.answered = true;
    tab.push(c, "answered"); tab.push(c, "ended");     // mid-read burst, before the read has shown it
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 2, "a change during a read is followed by exactly one more read");
    assert.deepEqual(tab.showing(), [], "the answered call does not stay on the bar");
    assert.equal(tab.maxInFlight, 1);
    const other = w.ring("c-other", "someone", 30_000);
    other.ended = true;
    tab.push(other, "ended");
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 2, "an end for a call I never saw, with no read in flight, reads nothing");
    tab.live.stop();
  });

  it("B9-3 the owner sees the ring at once, and the bar clears at expiry (server time)", async () => {
    const w = makeWorld();
    const tab = await joinedTab(w, { skewMs: 4_000 });
    const c = w.ring("c-own", "me", 2_000);
    tab.push(c, "ring");
    await w.advance(1_000);
    assert.deepEqual(tab.showing(), ["c-own"]);
    await w.advance(c.started + RING_EXPIRY_MS + 1_000 - w.ts);
    assert.deepEqual(tab.showing(), [], "the expiry read cleared it");
    assert.ok(tab.results.at(-1).at - c.started <= RING_EXPIRY_MS + 1_000);
    tab.live.stop();
  });

  it("B9-4 focus catches up through the shared page-return signal", async () => {
    const w = makeWorld();
    const tab = await joinedTab(w);
    await w.advance(30_000);
    const before = tab.reads.length;
    tab.focus();
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "focus read");
    tab.focus(); tab.focus();
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "throttled: no second read inside 20 s");
    tab.live.stop();
  });

  it("B9-5 calls off: no channel; on is re-checked every 10 min while visible, never while hidden", async () => {
    const w = makeWorld();
    w.db.on = false;
    const tab = w.makeTab();
    tab.live.start();
    await w.advance(1_000);
    assert.equal(tab.reads.length, 1);
    assert.equal(tab.channels.length, 0, "no subscription when on is false");
    await w.advance(OFF_RECHECK_MS * 3);
    assert.equal(tab.reads.length, 4, "a re-check every 10 minutes while visible");
    tab.setVisible(false);
    await w.advance(24 * HOUR);
    assert.equal(tab.reads.length, 4, "none while hidden");
    tab.setVisible(true);
    await w.advance(1_000);
    const back = tab.reads.length;
    w.db.on = true;                              // the person switches calls on elsewhere
    await w.advance(OFF_RECHECK_MS);
    assert.equal(tab.reads.length, back + 1);
    assert.equal(tab.channels.length, 1, "the 10-minute re-check found on = true and joined the channel");
    w.db.on = false;
    tab.focus();
    await w.advance(1_000);
    assert.equal(tab.channel().closed, true, "calls turned off: the channel is closed");
    tab.live.stop();
  });

  it("B9-6 SUBSCRIBED (first join and every rejoin) catches up", async () => {
    const w = makeWorld();
    const tab = w.makeTab();
    tab.live.start();
    await w.advance(1_000);
    const before = tab.reads.length;
    tab.channel().onStatus("SUBSCRIBED");
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 1);
    tab.channel().onStatus("CHANNEL_ERROR");
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "an error alone reads nothing");
    tab.channel().onStatus("SUBSCRIBED");
    await w.advance(1_000);
    assert.equal(tab.reads.length, before + 2, "the rejoin catches up");
    tab.live.stop();
  });

  it("B9-7 safety read: 5 min visible and focused, 15 min visible without focus, none hidden", async () => {
    const w = makeWorld();
    const tab = await joinedTab(w);
    let before = tab.reads.length;
    await w.advance(SAFETY_READ_MS * 3);
    assert.equal(tab.reads.length, before + 3, "focused: every 5 minutes");
    tab.focused = false;
    before = tab.reads.length;
    await w.advance(UNFOCUSED_READ_MS * 2 + 5_000);
    assert.equal(tab.reads.length, before + 2, "visible without focus: every 15 minutes");
    tab.setVisible(false);
    before = tab.reads.length;
    await w.advance(UNFOCUSED_READ_MS * 3);
    assert.equal(tab.reads.length, before, "hidden: none");
    tab.live.stop();
  });

  it("B9-8 a refused read closes the channel; a 5xx keeps it and retries after the backoff", async () => {
    const w = makeWorld();
    const tab = await joinedTab(w);
    assert.equal(tab.channels.length, 1);
    w.db.fail = Object.assign(new Error("Service Unavailable"), { status: 503 });
    tab.push(w.ring("c-4", "me"), "ring");
    await w.advance(1_000);
    assert.equal(tab.channel().closed, false, "a server failure keeps the channel");
    const ok = tab.results.length;
    w.db.fail = null;
    await w.advance(60_000);
    assert.ok(tab.results.length > ok, "it read again after the backoff");
    w.db.fail = Object.assign(new Error("forbidden"), { status: 403, code: "42501" });
    tab.focus();
    await w.advance(1_000);
    assert.equal(tab.channel().closed, true, "no access: no channel");
    assert.equal(tab.offs, 1);
    tab.live.stop();
  });

  for (const skewMs of [0, 1_000, -3_000]) {
    it(`B9-9 a non-owner sees the call at ~10 s server time (browser clock ${skewMs >= 0 ? "+" : ""}${skewMs / 1000} s)`, async () => {
      const w = makeWorld();
      const tab = await joinedTab(w, { skewMs });
      const c = w.ring("c-skew", "someone", 2_000);   // Meta's time is ~2 s before the insert
      tab.push(c, "ring");
      await w.advance(85_000);
      const seen = tab.firstSeen("c-skew");
      assert.ok(seen !== null, "seen during the ring");
      assert.ok(seen - c.started >= 10_000 && seen - c.started <= 11_000, `seen ${seen - c.started} ms after the ring started`);
      tab.live.stop();
    });
  }

  for (const joinAtMs of [1_000, 5_000, 9_000]) {
    it(`B9-10 a ring missed during a socket rejoin ${joinAtMs / 1000} s in is still seen at ~10 s`, async () => {
      const w = makeWorld();
      const tab = w.makeTab({ skewMs: 1_000 });
      tab.live.start();
      await w.advance(500);                           // joined, then the socket drops before the ring
      const c = w.ring("c-missed", "someone");        // the ring broadcast never arrives
      await w.advance(joinAtMs);
      tab.channel().onStatus("SUBSCRIBED");           // rejoin: the catch-up read finds nothing yet, but the hint
      await w.advance(85_000);
      const seen = tab.firstSeen("c-missed");
      assert.ok(seen !== null && seen - c.started >= 10_000 && seen - c.started <= 11_000, `seen at ${seen === null ? "never" : seen - c.started} ms`);
      tab.live.stop();
    });
  }

  it("B9-11 one person, 3 tabs, a working day: under 300 reads in total (was ~2,265)", async () => {
    // 3 tabs open all day; visible 09:00-18:00 (one focused, two visible without focus), hidden
    // otherwise; 10 calls in the day, half owned by me; a page return on the focused tab every half hour.
    const w = makeWorld();
    const tabs = [await joinedTab(w), await joinedTab(w, { focused: false }), await joinedTab(w, { focused: false })];
    let n = 0;
    for (let hour = 0; hour < 24; hour += 1) {
      const visible = hour >= 9 && hour < 18;
      for (const t of tabs) if ((t.doc.visibilityState === "visible") !== visible) t.setVisible(visible);
      for (let half = 0; half < 2; half += 1) {
        if (visible) tabs[0].focus();
        if (visible && half === 0 && n < 10) {
          const c = w.ring(`day-${n}`, n % 2 ? "me" : "someone");
          for (const t of tabs) t.push(c, "ring");
          await w.advance(40_000);
          c.ended = true;
          for (const t of tabs) t.push(c, "ended");
          n += 1;
        }
        await w.advance(HOUR / 2 - (w.ts % (HOUR / 2)));
      }
    }
    const total = tabs.reduce((sum, t) => sum + t.reads.length, 0);
    assert.ok(total < 300, `${total} reads in a day across 3 tabs`);
    tabs.forEach((t) => t.live.stop());
  });
});

describe("#4943 B9 wiring", () => {
  it("B9-12 WaCallBar uses the push module and the private wa-ringing channel, and polls no more", () => {
    const bar = strip(read("components/messages/WaCallBar.jsx"));
    assert.match(bar, /createRingingLive\(\{/);
    assert.match(bar, /read: \(\) => crm\.fetchRinging\(\)/);
    assert.match(bar, /pageReturn,/);
    assert.match(bar, /gate: tabPollGate/);
    assert.match(bar, /\.channel\(WA_RINGING_TOPIC, \{ config: \{ private: true \} \}\)/);
    assert.match(bar, /\.on\("broadcast", \{ event: "\*" \}/);
    assert.match(bar, /supabase\.realtime\.setAuth\(\)/);
    assert.match(bar, /removeChannel\(channel\)/);
    assert.equal(WA_RINGING_TOPIC, "wa-ringing");
    assert.doesNotMatch(bar, /setTimeout\(poll|3_000 : 60_000/, "the 3 s / 60 s poll is gone");
    assert.equal((bar.match(/crm\.fetchRinging\(/g) || []).length, 1, "one read path");
    assert.match(bar, /setInterval\(\(\) => tick\(\(n\) => n \+ 1\), 1000\)/, "the 1 s display tick stays");
    const lib = read("lib/waRingingLive.js");
    assert.match(lib, /if \(!isVisible\(\)\) \{ dirty = true; return; \}/);
    assert.match(lib, /data\?\.next_check_at/);
  });

  it("B9-13 Ad engine: no load while hidden, and its 10 s ticks do not mute the call bar's focus catch-up", async () => {
    const page = strip(read("pages/AdEnginePage.jsx"));
    assert.doesNotMatch(page, /setInterval\(/, "no raw interval left on the page");
    assert.match(page, /const PENDING_UPLOADS_PAGE_RETURN = \{ subscribePageReturn: pageReturn\.subscribePageReturn, markRefreshed: \(\) => \{\} \};/);
    assert.match(page, /createPoller\(\{\s*refresh: async \(\) => \{ await load\(\); return \{ skipped: false \}; \},\s*intervalMs: PENDING_UPLOADS_POLL_MS,\s*pageReturn: PENDING_UPLOADS_PAGE_RETURN,\s*initial: false,/);
    assert.match(page, /const PENDING_UPLOADS_POLL_MS = 10_000;/);

    // One tab, one shared page-return signal: the call bar plus the Ad engine poller built the
    // same way as the page builds it.
    async function scenario(adPageReturn) {
      const w = makeWorld();
      const win = new EventTarget(); const doc = new EventTarget(); doc.visibilityState = "visible";
      const shared = createPageReturn({ win, doc, nav: { onLine: true }, now: () => w.ts });
      const bar = w.makeTab({ pageReturn: shared });
      bar.live.start();
      await w.advance(1_000);
      const loads = [];
      const poller = createPoller({
        refresh: async () => { loads.push(w.ts); return { skipped: false }; },
        intervalMs: 10_000, pageReturn: adPageReturn(shared), initial: false,
        isVisible: () => doc.visibilityState === "visible", setTimer: w.setTimer, clearTimer: w.clearTimer,
      });
      poller.start();
      await w.advance(60_000);
      const before = bar.reads.length;
      win.dispatchEvent(new Event("focus"));
      await w.advance(1_000);
      const focusRead = bar.reads.length - before;
      doc.visibilityState = "hidden"; doc.dispatchEvent(new Event("visibilitychange"));
      const hiddenFrom = loads.length;
      await w.advance(120_000);
      const hiddenLoads = loads.length - hiddenFrom;
      poller.stop(); bar.live.stop();
      return { focusRead, hiddenLoads, visibleLoads: hiddenFrom };
    }
    const fixed = await scenario((shared) => ({ subscribePageReturn: shared.subscribePageReturn, markRefreshed: () => {} }));
    assert.equal(fixed.focusRead, 1, "the call bar's focus catch-up fires while uploads are pending");
    assert.equal(fixed.hiddenLoads, 0, "no Ad engine load while hidden");
    assert.ok(fixed.visibleLoads >= 6, "every 10 s while visible");
    const old = await scenario((shared) => shared);
    assert.equal(old.focusRead, 0, "control: passing the shared signal itself mutes the call bar (the bug)");
  });
});
