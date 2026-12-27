// #4931: what the team chose for an alert is read once, where its bell row is saved, so every
// sender follows it. Runs the real functions; the database's answer is given by the test.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, calls, db, id, oldProvider, post, queued, reset, type Row, rpcs, start, test } from "./issue_4931_inbox_harness.ts";
import { type InboxClient, type InboxRowInput, saveInboxRow } from "../inboxRow.ts";
import { say } from "../words.ts";

await start("notify-dispatch");
const rows = () => db.notifications ?? [];
const sale = say("business.order_paid", "net", { event: "Rooftop Sundown", amount: "₦25,000" });
const send = (extra: Row = {}, status = 200) =>
  post("notify-dispatch", {
    userId: ANNA, type: "business.order_paid", ...sale, data: { event_id: id(41), order_id: id(40) },
    deepLink: `mingla-business://event/${id(41)}/orders/${id(40)}`, idempotencyKey: "sale-1", ...extra,
  }, status);
const rule = (answer: Row | null) => {
  rpcs.push_alert_rule_v1 = () => answer;
};

test("untouched settings change nothing", async () => {
  reset();
  rule({ on: true });
  await send();
  assertEquals([rows().length, queued.length], [1, 1]);
  assertEquals([queued[0].title, queued[0].body, queued[0].silent], [sale.title, sale.body, true]);
  const asked = calls.find((c) => c.fn === "push_alert_rule_v1")!.args;
  assertEquals([asked.p_kind, asked.p_outcome], ["business.order_paid", "net"]);
});

test("off saves no bell row and sends no push, and the sender hears success", async () => {
  reset();
  rule({ on: false });
  const answer = await send();
  assertEquals([rows().length, queued.length, oldProvider.length], [0, 0, 0]);
  assertEquals([answer.success, answer.pushSent, answer.reason], [true, false, "alert_off"]);
});

test("list only keeps the bell row and sends no push", async () => {
  reset();
  rule({ on: true, sound: "list" });
  const answer = await send();
  assertEquals([rows().length, queued.length], [1, 0]);
  assertEquals([answer.success, answer.reason], [true, "list_only"]);
});

test("quiet sends the push without sound, and sound brings it back", async () => {
  for (const [sound, silent] of [["quiet", true], ["sound", false]] as const) {
    reset();
    rule({ on: true, sound });
    await send();
    assertEquals([queued[0].silent, queued[0].urgent], [silent, !silent], sound);
  }
});

test("the team's own words are filled with the same details, on the phone and in the bell", async () => {
  reset();
  rule({ on: true, title: "Cha-ching", body: "{amount} is yours from {event}." });
  await send();
  const want = ["Cha-ching", "₦25,000 is yours from Rooftop Sundown."];
  assertEquals([queued[0].title, queued[0].body], want);
  assertEquals([rows()[0].title, rows()[0].body], want);
});

test("a detail the message does not have stops it, and never reaches a phone", async () => {
  reset();
  rule({ on: true, title: "Cha-ching", body: "{evnt} sold." });
  await send({}, 500);
  assertEquals([rows().length, queued.length], [0, 0]);
});

test("a reworded alert never goes out in its old words because a sender forgot the details", async () => {
  reset();
  rule({ on: true, needs_words: true });
  await send({ words: undefined }, 500);
  assertEquals([rows().length, queued.length], [0, 0]);
});

test("settings that cannot be read stop the message instead of guessing", async () => {
  reset();
  const broken = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
    rpc: () => Promise.resolve({ data: null, error: { message: "down" } }),
  } as unknown as InboxClient;
  const saved = await saveInboxRow(broken, {
    userId: ANNA, kind: "business.order_paid", ...sale, data: {}, key: "k", later: "caller",
  } as unknown as InboxRowInput);
  assert(!saved.ok && saved.reason === "settings");
});

test("someone who reads Spanish keeps the Spanish words when the English ones change", async () => {
  const words = say("friend_request_received", "all", { name: "Ada" });
  for (const [language, title] of [["es", "Ada quiere conectar contigo"], ["en", "Ada says hi"], ["fr", "Ada says hi"]]) {
    reset({ language });
    rule({ on: true, title: "{name} says hi", body: "Tap." });
    await post("notify-dispatch", {
      userId: ANNA, type: "friend_request_received", ...words, data: { name: "Ada", senderName: "Ada", requestId: id(70) }, idempotencyKey: "f1",
    });
    assertEquals(queued[0].title, title, language);
  }
});

test("a queued message tells the settings when it was made", async () => {
  reset();
  rule({ on: true });
  db.notification_categories = [{ key: "business.support_ticket_reply", active: true, default_channels: ["inapp", "push"] }];
  rpcs.issue_3720_claim_notification_channel = () => ({ outcome: "claimed", deliveryId: id(80), status: "queued", providerMessageId: null });
  rpcs.issue_3720_complete_notification_channel = () => true;
  const queuedAt = "2026-12-24T06:00:00.000Z";
  const answer = await post("notify-dispatch", {
    category_key: "business.support_ticket_reply", user_id: ANNA, payload: { ticket_id: id(71), subject: "Payout", push: true },
    idempotency_key: "s1", queued_at: queuedAt, deep_link: `mingla-business://support/${id(71)}`,
  });
  assertEquals(calls.find((c) => c.fn === "push_alert_rule_v1")?.args.p_happened_at, queuedAt);
  assertEquals([rows().length, queued.length], [1, 1], JSON.stringify(answer));
});

test("off on a queued message drops the bell and the push and keeps its email", async () => {
  reset();
  rule({ on: false });
  db.notification_categories = [{ key: "business.support_ticket_reply", active: true, default_channels: ["inapp", "push", "email"] }];
  const answer = await post("notify-dispatch", {
    category_key: "business.support_ticket_reply", user_id: ANNA, payload: { ticket_id: id(71), subject: "Payout", push: true }, contact: "ada@example.test",
    idempotency_key: "s1", deep_link: `mingla-business://support/${id(71)}`,
  });
  assertEquals([rows().length, queued.length], [0, 0]);
  const by = Object.fromEntries(answer.deliveries.map((d: Row) => [d.channel, d.status]));
  assertEquals([by.inapp, by.push], ["suppressed", "suppressed"]);
  assert("email" in by, JSON.stringify(answer));
});
