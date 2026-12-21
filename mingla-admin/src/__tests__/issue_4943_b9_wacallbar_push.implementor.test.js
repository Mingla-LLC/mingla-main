// Issue #4943 step B, slice B9 — the WhatsApp ringing bar is pushed, not polled, and the Ad engine's
// pending-uploads refresh stops in hidden tabs.
//
// Built from the REAL modules (lib/waRingingLive, lib/pageReturn, lib/pollGate). Only the clock,
// the timers, the window/document (Node EventTarget), the channel and the RPC are fakes.
//
//   B9-1  a hidden tab makes no ringing read: not on mount, not on a broadcast, not on a due
//         re-read, not on the safety timer; one read when it is visible again
//   B9-2  a broadcast makes one read; reads never overlap
//   B9-3  a ring schedules re-reads at started_at + 10 s (non-owners) and + 90 s (expiry)
//   B9-4  focus catches up (through the shared page-return signal)
//   B9-5  calls off: no channel and no timers; `on` is re-checked only on focus / visibility
//   B9-6  SUBSCRIBED (first join and rejoin after an error) catches up
//   B9-7  the 5-minute safety read, only while visible and on
//   B9-8  a refused read (no access) closes the channel; a 5xx keeps it and retries
//   B9-9  a modelled day stays under 300 whatsapp_ringing_for_me reads
//   B9-10 WaCallBar is wired to the push module, joins the private topic, and polls no more
//   B9-11 the Ad engine pending-uploads refresh makes no load while hidden and catches up on return
//
// FAILS-ON-REVERT: put the 3 s / 60 s setTimeout poll back in WaCallBar.jsx and B9-10 goes red;
// make waRingingLive read while hidden (drop the isVisible check in want()) and B9-1 goes red;
// put setInterval(load, 10000) back in AdEnginePage.jsx and B9-11 goes red.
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
  createRingingLive, NON_OWNER_DELAY_MS, RE_READ_SLACK_MS, RING_EXPIRY_MS, SAFETY_READ_MS, WA_RINGING_TOPIC,
} from "../lib/waRingingLive.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const RPC_MS = 150;

function makeTab({ visible = true, on = true, items = [], fail = null } = {}) {
  let t = 1_000_000;
  let id = 0;
  const q = [];
  const now = () => t;
  const setTimer = (fn, ms) => { const h = { id: ++id, at: t + ms, fn }; q.push(h); return h; };
  const clearTimer = (h) => { const i = q.indexOf(h); if (i >= 0) q.splice(i, 1); };
  async function advance(ms) {
    const until = t + ms;
    for (;;) {
      q.sort((a, b) => a.at - b.at || a.id - b.id);
      const h = q[0];
      if (!h || h.at > until) break;
      q.shift();
      t = h.at;
      h.fn();
      await flush();
    }
    t = until;
    await flush();
  }

  const win = new EventTarget();
  const doc = new EventTarget();
  doc.visibilityState = visible ? "visible" : "hidden";
  const nav = { onLine: true };
  const pageReturn = createPageReturn({ win, doc, nav, now });
  const gate = createPollGate({ now, random: () => 0.5 });
  const server = { on, items, fail };
  const reads = [];          // times of whatsapp_ringing_for_me
  let inFlight = 0;
  let maxInFlight = 0;
  const channels = [];       // { onMessage, onStatus, closed }
  const results = [];
  let offs = 0;

  const live = createRingingLive({
    read: () => new Promise((resolve, reject) => {
      reads.push(t);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      setTimer(() => {
        inFlight -= 1;
        if (server.fail) reject(server.fail);
        else resolve({ on: server.on, items: server.items });
      }, RPC_MS);
    }),
    onResult: (r) => results.push(r),
    onOff: () => { offs += 1; },
    openChannel: (onMessage, onStatus) => {
      const ch = { onMessage, onStatus, closed: false };
      channels.push(ch);
      return () => { ch.closed = true; };
    },
    pageReturn,
    gate,
    isVisible: () => doc.visibilityState === "visible",
    setTimer,
    clearTimer,
    now,
  });

  const setVisible = (v) => { doc.visibilityState = v ? "visible" : "hidden"; doc.dispatchEvent(new Event("visibilitychange")); };
  return {
    live, server, reads, channels, results, now, advance, setVisible,
    get offs() { return offs; },
    get maxInFlight() { return maxInFlight; },
    focus: () => win.dispatchEvent(new Event("focus")),
    channel: () => channels.at(-1),
    ring: (callId, startedAt = t, kind = "ring") => channels.at(-1).onMessage({ type: "broadcast", event: kind, payload: { call_id: callId, started_at: new Date(startedAt).toISOString(), kind } }),
    timers: () => q.map((h) => h.at - t),
  };
}

describe("#4943 B9 WhatsApp ringing bar: push, not poll", () => {
  it("B9-1 a hidden tab makes no read at all; one read when visible again", async () => {
    const tab = makeTab({ visible: false });
    tab.live.start();
    await tab.advance(60_000);
    assert.equal(tab.reads.length, 0, "no read on a hidden mount");
    tab.setVisible(true);
    await tab.advance(1_000);
    assert.equal(tab.reads.length, 1, "one catch-up read when visible");
    tab.channel().onStatus("SUBSCRIBED");
    await tab.advance(1_000);
    const before = tab.reads.length;

    tab.setVisible(false);
    tab.ring("c-hidden");                      // a broadcast while hidden
    await tab.advance(SAFETY_READ_MS * 3);     // +10 s, +90 s and safety all fall due while hidden
    assert.equal(tab.reads.length, before, "zero reads while hidden");
    tab.setVisible(true);
    await tab.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "exactly one read on return");
    tab.live.stop();
  });

  it("B9-2 a broadcast makes one read; reads never overlap", async () => {
    const tab = makeTab();
    tab.live.start();
    await tab.advance(1_000);
    tab.channel().onStatus("SUBSCRIBED");
    await tab.advance(1_000);
    const before = tab.reads.length;
    tab.ring("c-1");
    await tab.advance(10);
    assert.equal(tab.reads.length, before + 1, "the broadcast read went out at once");
    // A burst while that read is in flight coalesces into one follow-up read.
    tab.channel().onMessage({ event: "answered", payload: { call_id: "c-1", kind: "answered" } });
    tab.channel().onMessage({ event: "ended", payload: { call_id: "c-1", kind: "ended" } });
    await tab.advance(1_000);
    assert.equal(tab.reads.length, before + 2);
    assert.equal(tab.maxInFlight, 1);
    tab.live.stop();
  });

  it("B9-3 a ring schedules re-reads at started_at + 10 s and + 90 s", async () => {
    const tab = makeTab();
    tab.live.start();
    await tab.advance(1_000);
    tab.channel().onStatus("SUBSCRIBED");
    await tab.advance(1_000);
    const started = tab.now() - 2_000;          // Meta's ring started 2 s ago
    tab.ring("c-2", started);
    await tab.advance(10);
    const before = tab.reads.length;
    const ownAt = started + NON_OWNER_DELAY_MS + RE_READ_SLACK_MS;
    await tab.advance(ownAt - tab.now() - 1);
    assert.equal(tab.reads.length, before, "nothing before +10 s");
    await tab.advance(2);
    assert.equal(tab.reads.length, before + 1, "the +10 s re-read (non-owners see the call now)");
    assert.equal(tab.reads.at(-1), ownAt);
    const expAt = started + RING_EXPIRY_MS + RE_READ_SLACK_MS;
    await tab.advance(expAt - tab.now() + 1);
    assert.equal(tab.reads.length, before + 2, "the +90 s re-read (the call expired)");
    assert.equal(tab.reads.at(-1), expAt);
    tab.live.stop();
  });

  it("B9-3b a call already on screen gets its expiry re-read too", async () => {
    const tab = makeTab({ items: [] });
    tab.server.items = [{ call_id: "c-3", started_at: new Date(1_000_000 - 30_000).toISOString() }];
    tab.live.start();
    await tab.advance(1_000);
    const before = tab.reads.length;
    await tab.advance(1_000_000 - 30_000 + RING_EXPIRY_MS + RE_READ_SLACK_MS - tab.now() + 1);
    assert.equal(tab.reads.length, before + 1);
    tab.live.stop();
  });

  it("B9-4 focus catches up through the shared page-return signal", async () => {
    const tab = makeTab();
    tab.live.start();
    await tab.advance(30_000);
    const before = tab.reads.length;
    tab.focus();
    await tab.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "focus read");
    tab.focus(); tab.focus();
    await tab.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "throttled: no second read inside 20 s");
    tab.live.stop();
  });

  it("B9-5 calls off: no channel, no timers; on is re-checked only on focus / visibility", async () => {
    const tab = makeTab({ on: false });
    tab.live.start();
    await tab.advance(1_000);
    assert.equal(tab.reads.length, 1);
    assert.equal(tab.channels.length, 0, "no subscription when on is false");
    await tab.advance(24 * 3_600_000);
    assert.equal(tab.reads.length, 1, "no reads at all while off and nobody comes back to the tab");
    assert.deepEqual(tab.timers(), []);
    tab.server.on = true;                        // the person switches calls on elsewhere
    tab.focus();
    await tab.advance(1_000);
    assert.equal(tab.reads.length, 2);
    assert.equal(tab.channels.length, 1, "focus found on = true and joined the channel");
    tab.server.on = false;
    await tab.advance(20_000);                   // past the page-return gap
    tab.setVisible(false); tab.setVisible(true);
    await tab.advance(1_000);
    assert.equal(tab.reads.length, 3);
    assert.equal(tab.channel().closed, true, "calls turned off: the channel is closed");
    tab.live.stop();
  });

  it("B9-6 SUBSCRIBED (first join and every rejoin) catches up", async () => {
    const tab = makeTab();
    tab.live.start();
    await tab.advance(1_000);
    const before = tab.reads.length;
    tab.channel().onStatus("SUBSCRIBED");
    await tab.advance(1_000);
    assert.equal(tab.reads.length, before + 1);
    tab.channel().onStatus("CHANNEL_ERROR");
    await tab.advance(1_000);
    assert.equal(tab.reads.length, before + 1, "an error alone reads nothing");
    tab.channel().onStatus("SUBSCRIBED");
    await tab.advance(1_000);
    assert.equal(tab.reads.length, before + 2, "the rejoin catches up");
    tab.live.stop();
  });

  it("B9-7 the safety read: every 5 minutes while visible and on, none while hidden", async () => {
    const tab = makeTab();
    tab.live.start();
    await tab.advance(1_000);
    const before = tab.reads.length;
    await tab.advance(SAFETY_READ_MS * 3);
    assert.equal(tab.reads.length, before + 3);
    tab.setVisible(false);
    await tab.advance(SAFETY_READ_MS * 3);
    assert.equal(tab.reads.length, before + 3);
    tab.live.stop();
  });

  it("B9-8 a refused read closes the channel; a 5xx keeps it and retries after the backoff", async () => {
    const tab = makeTab();
    tab.live.start();
    await tab.advance(1_000);
    assert.equal(tab.channels.length, 1);
    tab.server.fail = Object.assign(new Error("Service Unavailable"), { status: 503 });
    tab.ring("c-4");
    await tab.advance(1_000);
    assert.equal(tab.channel().closed, false, "a server failure keeps the channel");
    tab.server.fail = null;
    await tab.advance(60_000);
    assert.equal(tab.results.length >= 2, true, "it read again after the backoff");
    tab.server.fail = Object.assign(new Error("forbidden"), { status: 403, code: "42501" });
    tab.focus();
    await tab.advance(1_000);
    assert.equal(tab.channel().closed, true, "no access: no channel");
    assert.equal(tab.offs, 1);
    tab.live.stop();
  });

  it("B9-9 a modelled day stays under 300 reads (was ~2,265 a day)", async () => {
    // One person, calls on: tab visible 10 h, hidden 14 h; 20 calls; 40 focus returns.
    const tab = makeTab();
    tab.live.start();
    await tab.advance(1_000);
    tab.channel().onStatus("SUBSCRIBED");
    for (let hour = 0; hour < 24; hour += 1) {
      tab.setVisible(hour >= 8 && hour < 18);
      for (let slot = 0; slot < 4; slot += 1) {
        if (hour >= 8 && hour < 18) tab.focus();
        if ((hour * 4 + slot) % 5 === 0 && hour >= 6 && hour < 21) {
          tab.ring(`day-${hour}-${slot}`);
          await tab.advance(30_000);
          tab.channel().onMessage({ event: "ended", payload: { call_id: `day-${hour}-${slot}`, kind: "ended" } });
        }
        await tab.advance(15 * 60_000 - (tab.now() % (15 * 60_000)));
      }
    }
    assert.ok(tab.reads.length < 300, `${tab.reads.length} reads in a day`);
    tab.live.stop();
  });
});

describe("#4943 B9 wiring", () => {
  it("B9-10 WaCallBar uses the push module and the private wa-ringing channel, and polls no more", () => {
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
    // The 1 s display tick stays (it makes no request).
    assert.match(bar, /setInterval\(\(\) => tick\(\(n\) => n \+ 1\), 1000\)/);
    assert.match(read("lib/waRingingLive.js"), /if \(!isVisible\(\)\) \{ dirty = true; return; \}/);
  });

  it("B9-11 Ad engine: the pending-uploads refresh is the shared poller, no load while hidden", async () => {
    const page = strip(read("pages/AdEnginePage.jsx"));
    assert.doesNotMatch(page, /setInterval\(/, "no raw interval left on the page");
    assert.match(page, /createPoller\(\{\s*refresh: async \(\) => \{ await load\(\); return \{ skipped: false \}; \},\s*intervalMs: PENDING_UPLOADS_POLL_MS,\s*pageReturn,\s*initial: false,/);
    assert.match(page, /const PENDING_UPLOADS_POLL_MS = 10_000;/);

    // The same poller, driven: hidden -> zero loads; visible again -> a catch-up, then every 10 s.
    let t = 0; let id = 0; const q = [];
    const setTimer = (fn, ms) => { const h = { id: ++id, at: t + ms, fn }; q.push(h); return h; };
    const clearTimer = (h) => { const i = q.indexOf(h); if (i >= 0) q.splice(i, 1); };
    const advance = async (ms) => {
      const until = t + ms;
      for (;;) { q.sort((a, b) => a.at - b.at || a.id - b.id); const h = q[0]; if (!h || h.at > until) break; q.shift(); t = h.at; h.fn(); await flush(); }
      t = until; await flush();
    };
    const win = new EventTarget(); const doc = new EventTarget(); doc.visibilityState = "visible";
    const pageReturn = createPageReturn({ win, doc, nav: { onLine: true }, now: () => t });
    const loads = [];
    const poller = createPoller({
      refresh: async () => { loads.push(t); return { skipped: false }; },
      intervalMs: 10_000, pageReturn, initial: false,
      isVisible: () => doc.visibilityState === "visible", setTimer, clearTimer,
    });
    poller.start();
    await advance(30_000);
    assert.equal(loads.length, 3, "every 10 s while visible");
    doc.visibilityState = "hidden"; doc.dispatchEvent(new Event("visibilitychange"));
    await advance(120_000);
    assert.equal(loads.length, 3, "no load while hidden");
    doc.visibilityState = "visible"; doc.dispatchEvent(new Event("visibilitychange"));
    await advance(100);
    assert.equal(loads.length, 4, "one catch-up load on return");
    poller.stop();
  });
});
