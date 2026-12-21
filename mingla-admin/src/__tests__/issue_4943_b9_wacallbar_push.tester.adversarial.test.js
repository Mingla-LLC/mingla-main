// Issue #4943 B9 — independent tester proof for the pushed WhatsApp ringing bar.
//
// The fake database below is written from whatsapp_ringing_for_me() in
// 20290311044943_issue_4943_b9_wa_ringing_push.sql (owner first, others at +10 s, declined_by, 90 s
// expiry, answered/ended, calls off) and keeps its OWN clock; the browser clock is skewed from it.
// Only the clock, timers, window/document and the RPC are fakes; lib/waRingingLive, lib/pageReturn
// and lib/pollGate are the real modules.
//
//   T1 a non-owner sees the call at ~10 s server time with the browser clock 1 s / 5 s ahead or 3 s behind
//   T2 a ring missed during a socket rejoin (3 s into the ring) is still seen by a non-owner at ~10 s
//   T3 answered before +10 s: a non-owner never shows it; answered after: the bar clears at once
//   T4 the owner declines: gone for the owner, still reaches a non-owner at +10 s; owner-null rings everyone at once
//   T5 calls switched on while the tab stays focused: ringing within 10 minutes, no focus needed
//   T6 one person, 24 h with the Admin tab focused all day plus a second visible window: reads stay bounded
//
// FAILS-ON-REVERT: drop the next_check_at / server_now scheduling in waRingingLive.apply() and T1/T2 go red;
// make onMessage ignore answered for a call on screen and T3 goes red.
/* global setImmediate */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPageReturn } from "../lib/pageReturn.js";
import { createPollGate } from "../lib/pollGate.js";
import { createRingingLive } from "../lib/waRingingLive.js";

const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const iso = (ms) => new Date(ms).toISOString();

function world() {
  let ts = 1_800_000_000_000; let id = 0; const q = []; const calls = [];
  const db = { live: true };
  const setTimer = (fn, ms) => { const h = { id: ++id, at: ts + ms, fn }; q.push(h); return h; };
  const clearTimer = (h) => { const i = q.indexOf(h); if (i >= 0) q.splice(i, 1); };
  async function advance(ms) {
    const until = ts + ms;
    for (;;) { q.sort((a, b) => a.at - b.at || a.id - b.id); const h = q[0]; if (!h || h.at > until) break; q.shift(); ts = h.at; h.fn(); await flush(); }
    ts = until; await flush();
  }
  // whatsapp_ringing_for_me(), in the database clock.
  function forMe(me, callsOn) {
    if (!db.live || !callsOn()) return { on: false, items: [] };
    const live = calls.filter((c) => !c.ended && !c.answered && !c.declined.includes(me) && c.started > ts - 90_000);
    const pending = live.filter((c) => c.owner !== null && c.owner !== me && c.started > ts - 10_000).map((c) => c.started + 10_000);
    return {
      on: true,
      server_now: iso(ts),
      next_check_at: pending.length ? iso(Math.min(...pending)) : null,
      items: live.filter((c) => c.owner === me || c.owner === null || c.started <= ts - 10_000).map((c) => ({ call_id: c.id, started_at: iso(c.started) })),
    };
  }
  function tab(me, { skewMs = 0, focused = true, visible = true, callsOn = () => true } = {}) {
    const nowC = () => ts + skewMs;
    const win = new EventTarget(); const doc = new EventTarget(); doc.visibilityState = visible ? "visible" : "hidden";
    const pr = createPageReturn({ win, doc, nav: { onLine: true }, now: nowC });
    const seen = []; const reads = []; let ch = null; let focus = focused;
    const live = createRingingLive({
      read: () => { reads.push(ts); return new Promise((res) => setTimer(() => res(forMe(me, callsOn)), 120)); },
      onResult: (r) => seen.push({ at: ts, ids: r.items.map((i) => i.call_id) }),
      openChannel: (onMessage, onStatus) => { ch = { onMessage, onStatus, open: true }; return () => { ch.open = false; }; },
      pageReturn: pr, gate: createPollGate({ now: nowC, random: () => 0.5 }),
      isVisible: () => doc.visibilityState === "visible", hasFocus: () => focus,
      setTimer, clearTimer, now: nowC,
    });
    return {
      live, seen, reads, get ch() { return ch; },
      showing: () => seen.at(-1)?.ids ?? [],
      firstSaw: (cid) => seen.find((s) => s.ids.includes(cid))?.at ?? null,
      push: (c, kind) => { if (ch?.open) ch.onMessage({ event: kind, payload: { call_id: c.id, started_at: iso(c.started), kind } }); },
      setVisible: (v) => { doc.visibilityState = v ? "visible" : "hidden"; doc.dispatchEvent(new Event("visibilitychange")); },
      setFocus: (f) => { focus = f; if (f) win.dispatchEvent(new Event("focus")); },
    };
  }
  const ring = (cid, owner, { agoMs = 2_000 } = {}) => { const c = { id: cid, owner, started: ts - agoMs, declined: [], answered: false, ended: false }; calls.push(c); return c; };
  return { tab, ring, advance, db, get ts() { return ts; } };
}

async function joined(w, me, opts) {
  const t = w.tab(me, opts); t.live.start(); await w.advance(300);
  t.ch.onStatus("SUBSCRIBED"); await w.advance(300);
  return t;
}

describe("#4943 B9 tester: the bar on the database clock", () => {
  for (const skewMs of [1_000, 5_000, -3_000]) {
    it(`T1 non-owner sees the call at ~10 s with the browser clock ${skewMs / 1000} s off`, async () => {
      const w = world(); const t = await joined(w, "tao", { skewMs });
      const c = w.ring("c1", "seth"); t.push(c, "ring");
      await w.advance(85_000);
      const at = t.firstSaw("c1");
      assert.ok(at !== null, "never saw the call during its 90 s ring");
      assert.ok(at - c.started >= 10_000 && at - c.started < 11_500, `seen ${at - c.started} ms after it started`);
      t.live.stop();
    });
  }

  it("T2 a ring missed during a rejoin 3 s in is still seen at ~10 s", async () => {
    const w = world(); const t = w.tab("tao"); t.live.start(); await w.advance(300);
    const c = w.ring("c2", "seth", { agoMs: 3_000 });           // no broadcast reaches this tab
    t.ch.onStatus("SUBSCRIBED"); await w.advance(85_000);
    const at = t.firstSaw("c2");
    assert.ok(at !== null && at - c.started < 11_500, `seen at ${at === null ? "never" : at - c.started}`);
    t.live.stop();
  });

  it("T3 answered before +10 s never shows for a non-owner; answered after clears the bar at once", async () => {
    const w = world(); const tao = await joined(w, "tao"); const seth = await joined(w, "seth");
    const a = w.ring("c3a", "seth"); tao.push(a, "ring"); seth.push(a, "ring");
    await w.advance(4_000); a.answered = true; tao.push(a, "answered"); seth.push(a, "answered");
    await w.advance(20_000);
    assert.equal(tao.firstSaw("c3a"), null, "a non-owner never shows a call answered before +10 s");
    assert.deepEqual(seth.showing(), [], "the owner's bar cleared");

    const b = w.ring("c3b", "seth"); tao.push(b, "ring"); seth.push(b, "ring");
    await w.advance(12_000);
    assert.deepEqual(tao.showing(), ["c3b"], "non-owner shows it after +10 s");
    const t0 = w.ts; b.answered = true; tao.push(b, "answered"); seth.push(b, "answered");
    await w.advance(1_000);
    assert.deepEqual(tao.showing(), [], "the bar clears for the non-owner");
    assert.ok(tao.seen.at(-1).at - t0 < 1_000);
    tao.live.stop(); seth.live.stop();
  });

  it("T4 owner declines: gone for the owner, still reaches others at +10 s; owner-null rings all at once", async () => {
    const w = world(); const tao = await joined(w, "tao"); const seth = await joined(w, "seth");
    const c = w.ring("c4", "seth"); tao.push(c, "ring"); seth.push(c, "ring");
    await w.advance(2_000);
    assert.deepEqual(seth.showing(), ["c4"]);
    c.declined.push("seth"); tao.push(c, "declined"); seth.push(c, "declined");
    await w.advance(1_000);
    assert.deepEqual(seth.showing(), [], "gone for the owner who declined");
    await w.advance(10_000);
    assert.deepEqual(tao.showing(), ["c4"], "still reaches tao at +10 s");

    const n = w.ring("c4n", null); tao.push(n, "ring"); seth.push(n, "ring");
    await w.advance(1_000);
    assert.ok(tao.showing().includes("c4n") && seth.showing().includes("c4n"), "owner-null rings everyone at once");
    tao.live.stop(); seth.live.stop();
  });

  it("T5 calls switched on while the tab stays focused: ringing within 10 minutes", async () => {
    const w = world(); let on = false;
    const t = w.tab("tao", { callsOn: () => on }); t.live.start(); await w.advance(1_000);
    assert.equal(t.ch, null, "no channel while calls are off");
    on = true; await w.advance(10 * 60_000 + 1_000);
    assert.ok(t.ch && t.ch.open, "the channel opened without leaving the tab");
    t.live.stop();
  });

  it("T6 24 h focused + a second visible window + a hidden tab: bounded reads", async () => {
    const w = world();
    const a = await joined(w, "tao"); const b = await joined(w, "tao", { focused: false }); const h = await joined(w, "tao");
    h.setVisible(false);
    for (let i = 0; i < 10; i += 1) {
      const c = w.ring(`d${i}`, i % 2 ? "tao" : "seth");
      for (const t of [a, b, h]) t.push(c, "ring");
      await w.advance(40_000); c.ended = true;
      for (const t of [a, b, h]) t.push(c, "ended");
      await w.advance(2 * 3600_000);
    }
    await w.advance(24 * 3600_000 - 10 * (2 * 3600_000 + 40_000));
    const total = a.reads.length + b.reads.length + h.reads.length;
    assert.equal(h.reads.length, 2, "the hidden tab read only before it was hidden (mount + SUBSCRIBED)");
    assert.ok(total < 450, `${total} reads (focused ${a.reads.length}, unfocused ${b.reads.length})`);
    console.log(`T6 reads in 24 h: focused ${a.reads.length}, visible-unfocused ${b.reads.length}, hidden ${h.reads.length}`);
    [a, b, h].forEach((t) => t.live.stop());
  });
});
