// MINGLA-INVARIANT: I-4677-LIVE-SUPPORT-SUBSCRIPTIONS | issue #4677 | the Support panel's request list follows support_tickets changes and an open request's thread follows its conversation (messages, attachments, presence) by realtime, the poll stays the fallback, and every channel is removed when its panel closes (L-1, L-2 here).
// MINGLA-INVARIANT: I-4677-NO-SILENT-TAKEOVER | issue #4677 | Admin never takes a request someone else has without asking "{name} has this. Take over?"; Take it only on an unclaimed request (L-5, L-6 here; server refusal in the #4677 SQL suite T-CLAIM).
//
// Issue #4677, Seth's walkthrough additions 1-6 (live support), Admin side:
//   L-1  the request list subscribes to support_tickets changes, a burst is
//        one refetch, cleanup removes the channel and drops a pending call
//   L-2  an open thread subscribes to its conversation (messages INSERT,
//        attachments, presence keyed by the viewer), tracks the viewer once
//        subscribed, reports the other viewers, cleans up (untrack, remove)
//   L-3  "Ray is viewing" words
//   L-4  the send warning: a newer reply from another staff member since the
//        thread was loaded ("Kunle replied 1 min ago. Send anyway?"); notes,
//        system lines, the host and my own replies never warn
//   L-5  Take it / Take over / who has it / Unclaimed count words
//   L-6  wiring: the panel, the Work page, the composer and the service use
//        them (Take over asks first; realtime cleans up on close)
//
// Run: node --test src/__tests__/issue4677_live_support.implementor.test.js (from mingla-admin).
import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  REQUEST_LIST_CHANNEL,
  agoWords,
  assigneeWords,
  claimAction,
  claimedWords,
  conversationChannelName,
  latestMessageAt,
  newerReplyWords,
  newerStaffReply,
  subscribeConversation,
  subscribeRequestList,
  takeOverWords,
  unclaimedCount,
  viewersFromPresence,
  viewingWords,
} from "../lib/supportLive.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, "..", rel), "utf8");

/** A fake Supabase client that records channels, handlers and removals. */
function fakeClient() {
  const channels = [];
  const removed = [];
  return {
    channels,
    removed,
    channel(name, opts) {
      const ch = {
        name, opts, handlers: [], tracked: [], untracked: 0, subscribeCb: null, presence: {},
        on(type, filter, cb) { this.handlers.push({ type, filter, cb }); return this; },
        subscribe(cb) { this.subscribeCb = cb || null; return this; },
        presenceState() { return this.presence; },
        track(meta) { this.tracked.push(meta); return Promise.resolve("ok"); },
        untrack() { this.untracked += 1; return Promise.resolve("ok"); },
      };
      channels.push(ch);
      return ch;
    },
    removeChannel(ch) { removed.push(ch); return Promise.resolve("ok"); },
  };
}

describe("#4677 live support L-1: the request list follows realtime", () => {
  it("subscribes to every support_tickets change and every app error report on the old desk's queue channel", () => {
    const client = fakeClient();
    const stop = subscribeRequestList(client, () => {});
    assert.equal(client.channels.length, 1);
    const ch = client.channels[0];
    assert.equal(ch.name, REQUEST_LIST_CHANNEL);
    // [TEST-MOD #4677 app error requests] the same channel also follows ops_app_error_signals.
    assert.deepEqual(ch.handlers.map((h) => [h.type, h.filter]), [
      ["postgres_changes", { event: "*", schema: "public", table: "support_tickets" }],
      ["postgres_changes", { event: "*", schema: "public", table: "ops_app_error_signals" }],
    ]);
    stop();
    assert.deepEqual(client.removed, [ch]);
  });
  it("a burst of changes is one refetch; cleanup drops a pending one", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const client = fakeClient();
      let calls = 0;
      const stop = subscribeRequestList(client, () => { calls += 1; }, { waitMs: 500 });
      const fire = client.channels[0].handlers[0].cb;
      fire(); fire(); fire();
      mock.timers.tick(499);
      assert.equal(calls, 0);
      mock.timers.tick(1);
      assert.equal(calls, 1);
      fire();
      stop();
      mock.timers.tick(1000);
      assert.equal(calls, 1, "a change after close never refetches");
    } finally {
      mock.timers.reset();
    }
  });
  it("no client, no channel (and the cleanup is safe)", () => {
    const stop = subscribeRequestList(null, () => {});
    assert.doesNotThrow(() => stop());
  });
});

describe("#4677 live support L-2: an open thread follows its conversation, with presence", () => {
  it("messages INSERT and attachments for this conversation, presence keyed by me", () => {
    const client = fakeClient();
    let changes = 0;
    let viewers = null;
    const stop = subscribeConversation(client, { conversationId: "c-1", ticketId: "t-1", me: "u-ray", name: "Ray Okafor", onChange: () => { changes += 1; }, onViewers: (v) => { viewers = v; } });
    const ch = client.channels[0];
    assert.equal(ch.name, conversationChannelName("c-1"));
    assert.equal(ch.name, "support-room:c-1");
    assert.deepEqual(ch.opts, { config: { private: true, presence: { key: "u-ray" } } });
    const pg = ch.handlers.filter((h) => h.type === "postgres_changes").map((h) => h.filter);
    assert.deepEqual(pg, [
      { event: "INSERT", schema: "public", table: "messages", filter: "conversation_id=eq.c-1" },
      { event: "*", schema: "public", table: "support_attachments", filter: "ticket_id=eq.t-1" },
    ]);
    ch.handlers[0].cb();
    assert.equal(changes, 1);
    // Tracks only once subscribed, with a first name (never an email).
    assert.equal(ch.tracked.length, 0);
    ch.subscribeCb("SUBSCRIBED");
    assert.equal(ch.tracked.length, 1);
    assert.equal(ch.tracked[0].user_id, "u-ray");
    assert.equal(ch.tracked[0].name, "Ray");
    // Presence sync reports the others, not me.
    ch.presence = { "u-ray": [{ name: "Ray" }], "u-kun": [{ name: "Kunle" }, { name: "Kunle" }] };
    ch.handlers.find((h) => h.type === "presence").cb();
    assert.deepEqual(viewers, ["Kunle"]);
    stop();
    assert.equal(ch.untracked, 1);
    assert.deepEqual(client.removed, [ch]);
    ch.handlers[0].cb();
    assert.equal(changes, 1, "no reload after close");
  });
  it("no conversation, no channel", () => {
    const client = fakeClient();
    subscribeConversation(client, { conversationId: null, me: "u" })();
    assert.equal(client.channels.length, 0);
  });
});

describe("#4677 live support L-3: who is viewing", () => {
  it("names the others in plain words", () => {
    assert.equal(viewingWords([]), "");
    assert.equal(viewingWords(["Ray"]), "Ray is viewing");
    assert.equal(viewingWords(["Ray", "Kunle"]), "Ray and Kunle are viewing");
    assert.equal(viewingWords(["Ray", "Kunle", "Seth", "Tao"]), "Ray, Kunle and 2 more are viewing");
    assert.deepEqual(viewersFromPresence({ me: [{ name: "Me" }], x: [{}] }, "me"), ["A teammate"]);
  });
});

describe("#4677 live support L-4: warn before sending over a newer staff reply", () => {
  const base = "2026-12-01T10:00:00.000Z";
  const msgs = [
    { id: "1", sender_id: "host", created_at: "2026-12-01T09:59:00Z", sender_role_snapshot: null },
    { id: "2", sender_id: "u-kun", created_at: "2026-12-01T10:01:00Z", sender_role_snapshot: "Mingla Support", sender_display_name_snapshot: "Kunle Adeyemi" },
    { id: "3", sender_id: "u-kun", created_at: "2026-12-01T10:02:00Z", is_internal: true, sender_role_snapshot: "Mingla Support" },
    { id: "4", sender_id: null, created_at: "2026-12-01T10:03:00Z", message_type: "system", content: "Kunle from Mingla joined" },
    { id: "5", sender_id: "u-ray", created_at: "2026-12-01T10:04:00Z", sender_role_snapshot: "Mingla Support" },
    { id: "6", sender_id: "host", created_at: "2026-12-01T10:05:00Z", sender_role_snapshot: null },
  ];
  it("finds the other staff member's reply after the baseline, nothing else", () => {
    assert.equal(newerStaffReply(msgs, { since: base, myUserId: "u-ray" })?.id, "2");
    assert.equal(newerStaffReply(msgs, { since: "2026-12-01T10:01:00Z", myUserId: "u-ray" }), null, "a reply at or before the baseline was already loaded");
    assert.equal(newerStaffReply(msgs, { since: base, myUserId: "u-kun" })?.id, "5");
    assert.equal(latestMessageAt(msgs), "2026-12-01T10:05:00.000Z");
  });
  it("says who and when", () => {
    const now = Date.parse("2026-12-01T10:02:10Z");
    assert.equal(newerReplyWords(msgs[1], now), "Kunle replied 1 min ago. Send anyway?");
    assert.equal(agoWords("2026-12-01T10:02:00Z", now), "just now");
    assert.equal(newerReplyWords({ created_at: "2026-12-01T08:00:00Z" }, now), "A teammate replied 2 h ago. Send anyway?");
  });
});

describe("#4677 live support L-5: Take it, Take over, who has it", () => {
  const open = { status: "todo", claimable: true, support_ticket_id: "st-1" };
  it("Take it on an unclaimed request, Take over on someone else's, nothing on mine or a closed one", () => {
    assert.equal(claimAction({ ...open, unclaimed: true }), "take");
    assert.equal(claimAction({ ...open, assignee: { name: "Kunle A", me: false } }), "take_over");
    assert.equal(claimAction({ ...open, assignee: { name: "Ray", me: true } }), null);
    assert.equal(claimAction({ ...open, status: "done" }), null);
    assert.equal(claimAction({ ...open, claimable: false }), null);
    assert.equal(claimAction({ ...open, support_ticket_id: null }), null);
  });
  it("the words", () => {
    assert.equal(takeOverWords("Kunle Adeyemi"), "Kunle has this. Take over?");
    assert.equal(takeOverWords(""), "Someone else has this. Take over?");
    assert.equal(assigneeWords({ ...open, unclaimed: true }), "Unclaimed");
    assert.equal(assigneeWords({ ...open, assignee: { name: "Kunle A", me: false } }), "Kunle has this");
    assert.equal(assigneeWords({ ...open, assignee: { name: "Ray", me: true } }), "You have this");
    assert.equal(assigneeWords({ ...open, status: "done", assignee: { name: "Ray" } }), "");
    assert.equal(unclaimedCount({ counts: { unclaimed: 3 } }), 3);
    assert.equal(unclaimedCount({ counts: { unclaimed: "x" } }), 0);
    assert.equal(claimedWords({ status: "took_over", took_over_from_name: "Kunle A" }), "You took this over from Kunle");
    assert.equal(claimedWords({ status: "claimed" }, "Bisi"), "You have this. Bisi sees you joined.");
  });
});

describe("#4677 live support L-6: wiring", () => {
  const panel = read("components/ops/SupportPanel.jsx");
  const page = read("pages/WorkBoardPage.jsx");
  const composer = read("components/support/SupportComposer.jsx");
  const service = read("services/supportDeskService.js");
  it("the list subscribes while it is on screen and cleans up", () => {
    // [TEST-MOD #4677 round 2] the board follows the same channel (supportLive = list on screen or board on screen).
    assert.match(page, /const supportLive = requestsLive \|\| onBoard;/);
    assert.match(page, /if \(!supportLive\) return undefined;\s*return subscribeRequestList\(supabase, /);
    assert.match(page, /if \(requestsLiveRef\.current\) refetchRequestsRef\.current\?\.\(\{ quiet: true \}\)/);
  });
  it("round 2: a host reply (or any support change) reads the board again at once, so the card's column follows its status", () => {
    assert.match(page, /refetchBoardRef\.current = onBoard \? list\.refetch : null;/);
    assert.match(page, /refetchBoardRef\.current\?\.\(\{ quiet: true \}\);/);
  });
  it("the thread subscribes to its conversation, shows viewers and cleans up", () => {
    assert.match(panel, /const stop = subscribeConversation\(supabase, \{/);
    assert.match(panel, /return \(\) => \{ stop\(\); setViewers\(\[\]\); \};/);
    assert.match(panel, /data-request-viewers=""/);
  });
  it("Send asks first when a newer staff reply arrived; notes never ask", () => {
    assert.match(composer, /if \(beforeSend && !\(await beforeSend\(\{ mode, waiting: Boolean\(waiting\) \}\)\)\) \{\s*setSending\(false\);\s*return;/);
    assert.match(panel, /if \(mode === "note" \|\| !ticket\) return true;/);
    assert.match(panel, /newerStaffReply\(fresh, \{ since: baselineRef\.current, myUserId \}\)/);
    assert.match(panel, /Send anyway<\/Button>/);
  });
  it("Take over asks first; Take it only claims; a lost race asks with the holder's name", () => {
    const control = panel.slice(panel.indexOf("function ClaimControl"), panel.indexOf("const CLOSE_BUTTON"));
    assert.match(control, /action === "take" \? \(\s*<Button[^>]*onClick=\{\(\) => void claim\(false\)\}>Take it<\/Button>/);
    assert.match(control, /onClick=\{\(\) => setAsking\(row\.assignee\?\.name \|\| ""\)\}>Take over<\/Button>/);
    assert.match(control, /\{takeOverWords\(asked\)\}/);
    assert.match(control, /if \(res\.held\) \{ setAsking\(/);
    assert.match(service, /const body = takeOver \? \{ ticketId, takeOver: true \} : \{ ticketId \};/);
    assert.match(service, /if \(status === 409\) \{/);
  });
  it("unclaimed requests are counted in the panel header", () => {
    assert.match(panel, /data-unclaimed-count=""/);
  });
});

// #4677 retest (comment 7302330670): P2-2, P3-1, P4 on the Admin side.
describe("#4677 retest: Admin Support panel fixes", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = (rel) => fs.readFileSync(path.join(here, "..", rel), "utf8");
  const panel = src("components/ops/SupportPanel.jsx");
  it("P2-2: the newer-reply check asks inside the panel, never in a Modal", () => {
    assert.doesNotMatch(panel, /from "\.\.\/ui\/Modal"/);
    assert.match(panel, /role="alertdialog"[^>]*data-newer-reply-confirm=""/);
    assert.match(panel, /onClick=\{\(\) => answerWarning\(false\)\}>Read it first<\/Button>/);
    assert.match(panel, /onClick=\{\(\) => answerWarning\(true\)\}>Send anyway<\/Button>/);
  });
  it("P3-1: an open request reads its card again when its live list row's status, column or revision moves", () => {
    assert.match(panel, /const liveKey = `\$\{assigneeId \|\| ""\}\|\$\{listRow\?\.status \|\| ""\}\|\$\{listRow\?\.column \|\| ""\}\|\$\{listRow\?\.revision \?\? ""\}/);
    assert.match(panel, /if \(seenLive\.current === liveKey\) return;\s*seenLive\.current = liveKey;\s*void loadCard\(\);/);
  });
  it("P4: one full stop between a row's title and its last line", async () => {
    const { titleLead } = await import("../lib/supportRequests.js");
    assert.equal(titleLead("My guest list export for Harmattan Club is empty."), "My guest list export for Harmattan Club is empty. ");
    assert.equal(titleLead("Refund is late"), "Refund is late. ");
    assert.equal(titleLead("Is the event live?"), "Is the event live? ");
    assert.equal(titleLead(""), "");
    assert.doesNotMatch(panel, /\{r\.title\}\. <\/b>/);
    assert.equal((panel.match(/\{titleLead\(r\.title\)\}<\/b>/g) || []).length, 2);
  });
  it("round 2: the list's last line is a person's words (the server never sends a system line; the panel prints what it gets)", async () => {
    const { lastLine } = await import("../lib/supportRequests.js");
    assert.equal(lastLine({ last_message: { kind: "host", text: "GTBank, thanks." } }), "GTBank, thanks.");
    assert.equal(lastLine({ last_message: { kind: "note", text: "Checked Stripe" } }), "Note: Checked Stripe");
    assert.equal(lastLine({ last_message: { kind: "system", text: "Reopened automatically" } }), "");
  });
});
