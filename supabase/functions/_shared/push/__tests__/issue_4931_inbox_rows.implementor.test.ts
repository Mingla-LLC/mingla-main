// MINGLA-INVARIANT: I-4931-NO-PRIVATE-LINK-SAVED | issue #4931 | No saved notification holds a payment, receipt or sign-in link: whoever reads the row must not be able to pay, claim or sign in with it.
// MINGLA-INVARIANT: I-4931-FLOOD-SAVED-NOT-PUSHED | issue #4931 | Past 10 of one kind in 5 minutes a notification is still saved but not pushed; past 60 neither happens.
// MINGLA-INVARIANT: I-4931-NO-PUSH-FOR-AN-ANSWERED-ASK | issue #4931 | An RSVP alert whose guests were all answered while it was queued arrives read (rsvp_asks_arrive_v1), and nothing is pushed for it.
// I-4931-PUSH-HAS-ITS-ROW (#4931): Every push has a saved notification that opens the same place; only the two payment kinds differ, because their link is private.
//
// Runs the real functions against a small in-memory database.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, BEN, db, id, post, queued, reset, rewritten, type Row, rpcs, SENDER, start, test } from "./issue_4931_inbox_harness.ts";
import { type InboxClient, type InboxRowInput, saveInboxRow } from "../inboxRow.ts";
import { handleAdminReviewVenueClaim } from "../../../admin-review-venue-claim/index.ts";

await start("notify-dispatch", "rsvp-notify");
const [ORDER, EVENT, RSVP, VENUE, BRAND] = [40, 41, 42, 43, 44].map(id);
const rows = () => db.notifications ?? [];
const link = (r: Row) => r.data?.deepLink;

/** The one push and its one row, which must open the same place. */
function samePlace(): { push: Row; row: Row } {
  assertEquals([queued.length, rows().length], [1, 1], "one push, one row");
  const [push, row] = [queued[0], rows()[0]];
  assertEquals(push.data.notificationId, row.id, "the push names its row");
  assertEquals([row.type, link(row)], [push.kind, link(push)], "the row and the push open the same place");
  return { push, row };
}

const PAY = `https://host.usemingla.com/pay/${"a".repeat(43)}`;
test("a payment link push has a row, and the row never holds the private link", async () => {
  reset();
  await post("notify-dispatch", {
    transientPayLinkPush: true, userId: ANNA, type: "installment_pay_link", title: "Your payment is ready",
    body: "Your next payment for Friday dinner is due. Tap to pay securely.", deepLink: PAY,
    data: { url: PAY, order_id: ORDER }, oneSignalIdempotencyKey: id(60),
  });
  assertEquals(queued.length, 1);
  assertEquals(queued[0].url, PAY, "the push still opens the private page");
  assertEquals(rows().length, 1, "the push has a row");
  assertEquals(rows()[0].body, "Your next payment for Friday dinner is due. We sent you a link to pay.");
  assert(!JSON.stringify(rows()[0]).includes("/pay/"), "the private link was saved");
  assertEquals(link(rows()[0]), `com.mingla.app.v2://purchases/order/${ORDER}`);
  assertEquals(queued[0].data.notificationId, rows()[0].id);
});

const claimReview = (body: Row) =>
  handleAdminReviewVenueClaim(new Request("https://x.test", {
    method: "POST", headers: { authorization: "Bearer staff" }, body: JSON.stringify(body),
  }));

test("a venue review note has a row, once per round", async () => {
  reset();
  rpcs.admin_add_venue_claim_feedback = () => ({ round: 2, item_count: 1 });
  db.venue_listings = [{ id: VENUE, name: "Joe's", brand_id: BRAND }];
  db.brands = [{ id: BRAND, name: "Joe's", account_id: ANNA }];
  for (let i = 0; i < 2; i++) {
    const res = await claimReview({
      action: "add_feedback", venue_id: VENUE, overall_message: "Add more photos", items: [{ category: "photos", note: "Add more photos" }],
    });
    assertEquals(res.status, 200, await res.clone().text());
    assertEquals((await res.json()).ok, true);
  }
  const { push, row } = samePlace();
  assertEquals([push.kind, push.app, row.user_id, row.brand_id], ["business.venue_claim_feedback", "business", ANNA, BRAND]);
  assert(link(row).includes(VENUE), link(row));
});

function rsvpClaim(channel: string, template: string): Row {
  return {
    notification_id: id(70), delivery_id: id(71), lease_id: id(72), channel, template_key: template,
    idempotency_key: "rsvp:one", attempt_count: 1,
    payload: { matchedUserId: ANNA, rsvpId: RSVP, eventId: EVENT, eventName: "Friday dinner", brandName: "Joe's" },
  };
}
const CATEGORY = { active: true, is_transactional: true, urgency: "normal", default_channels: ["inapp", "push", "email", "sms"] };

test("an RSVP change is saved as what it is, and its push and row are one", async () => {
  for (const template of ["rsvp_event_updated", "rsvp_denied", "rsvp_removed", "rsvp_approved", "rsvp_waitlist_promoted", "rsvp_acknowledgement", "rsvp_pass"]) {
    for (const order of [["in_app", "push"], ["push", "in_app"]]) {
      reset();
      db.notification_categories = ["rsvp_acknowledgement", "rsvp_pass"].map((key) => ({ key, ...CATEGORY }));
      rpcs.rsvp_notification_pass_eligible = () => true;
      db.event_rsvps = [{ id: RSVP, event_id: EVENT, rsvp_status: "going", approval_status: "approved", user_id: ANNA }];
      db.events = [{ id: EVENT, status: "live", visibility: "public", deleted_at: null, event_type: "rsvp", brands: { deleted_at: null, contact_email: null } }];
      for (const channel of order) {
        rpcs.claim_rsvp_notification_deliveries = () => [rsvpClaim(channel, template)];
        await post("rsvp-notify", { notificationId: id(70) });
      }
      assertEquals(rows().map((r) => r.type), [template], "saved as what it is");
      samePlace();
    }
  }
});

test("a ticket's row and push open the same place", async () => {
  reset();
  await post("notify-dispatch", {
    userId: ANNA, type: "buyer_purchase_confirmation", title: "You're in", body: "Your ticket for Friday dinner is ready.",
    data: { orderId: ORDER, eventId: EVENT }, deepLink: `https://usemingla.com/o/${ORDER}`, idempotencyKey: "ticket:1", actorId: SENDER,
  });
  samePlace();
});

test("a venue decision sends one push", async () => {
  for (const [action, title] of [["reject", "Claim update"], ["need_more_info", "More info needed"], ["mark_called", null]] as const) {
    reset();
    rpcs.biz_review_venue_claim = () => ({ ok: true });
    db.venue_listings = [{ id: VENUE, name: "Joe's", brand_id: BRAND, claim_decision_emailed_at: "2028-01-01", rejection_reason: "Photos", updated_at: "2028-12-24T10:00:00Z" }];
    db.brands = [{ id: BRAND, name: "Joe's", slug: "joes", account_id: ANNA }];
    const decide = async () => {
      const res = await claimReview({ venue_id: VENUE, action, rejection_reason: "Photos" });
      assertEquals(res.status, 200, await res.clone().text());
      await res.body?.cancel();
    };
    await decide();
    if (title === null) {
      assertEquals([queued.length, rows().length], [0, 0], "noting a call is not a decision");
      continue;
    }
    const { push } = samePlace();
    assertEquals([push.kind, push.title], ["business.claim_decision", title]);
    // The host fixed it and sent it in again: a second decision is news.
    db.venue_listings[0].updated_at = "2028-12-26T10:00:00Z";
    await decide();
    assertEquals(queued.length, 2, action);
  }
});

const friend = (extra: Row = {}) => ({
  userId: ANNA, type: "friend_request_received", title: "Ben wants to connect", body: "Tap to answer.",
  data: { name: "Ben", requestId: id(45) }, actorId: BEN, idempotencyKey: "friend:1", ...extra,
});

test("the same notification sent twice is one row and one push", async () => {
  reset();
  for (let i = 0; i < 2; i++) await post("notify-dispatch", friend());
  samePlace();
  // Answered since, so the row has its settled kind: still the same request.
  Object.assign(rows()[0], { type: "friend_request_settled", title: "You and Ben are connected" });
  const again = await post("notify-dispatch", friend());
  assertEquals([again.reason, again.notificationId], ["duplicate", rows()[0].id]);
  assertEquals([queued.length, rows().length, rows()[0].title], [1, 1, "You and Ben are connected"]);
});

test("past 10 of a kind in 5 minutes it is saved but not pushed; past 60 neither", async () => {
  reset();
  const send = (n: number) => post("notify-dispatch", friend({ idempotencyKey: `friend:${n}` }));
  for (let n = 1; n <= 10; n++) await send(n);
  assertEquals([rows().length, queued.length], [10, 10]);
  assertEquals([(await send(11)).reason, rows().length, queued.length], ["rate_limited", 11, 10]);
  for (let n = 12; n <= 60; n++) await send(n);
  assertEquals([(await send(61)).reason, rows().length, queued.length], ["rate_limited", 60, 10]);
});

test("a push that waited in the queue finds its row and arrives once", async () => {
  reset();
  await post("notify-dispatch", friend({ skipPush: true }));
  assertEquals([rows().length, queued.length], [1, 0]);
  for (let i = 0; i < 2; i++) await post("notify-dispatch", friend({ quietHoursRetry: true }));
  samePlace();
});

test("a busy chat keeps one row: the newest message, unread again", async () => {
  reset();
  const say = (n: number) => post("notify-dispatch", {
    userId: ANNA, type: "board_message_received", title: "Lagos trip", body: `Ben: message ${n}`, actorId: BEN,
    data: { sessionId: id(46), messageId: id(50 + n) }, idempotencyKey: "chat:46:1",
  });
  await say(1);
  Object.assign(rows()[0], { is_read: true, read_at: "2028-12-24T10:00:00Z", deleted_at: "2028-12-24T10:00:00Z" });
  await say(2);
  const [row] = rows();
  assertEquals([rows().length, row.body, row.is_read, row.read_at, row.deleted_at], [1, "Ben: message 2", false, null, null]);
  assertEquals([row.data.messageId, queued.length], [id(52), 2]);
  // The same message again, or an older one arriving late, changes nothing.
  Object.assign(row, { is_read: true });
  for (const n of [1, 2]) await say(n);
  assertEquals([row.body, row.is_read, queued.length], ["Ben: message 2", true, 2]);
});

test("the row is in the person's language, with a short line and a picture; a missing picture loses nothing", async () => {
  reset({ language: "es" });
  rpcs.push_picture_v1 = () => "https://db.example.test/ben.jpg";
  await post("notify-dispatch", friend());
  assertEquals([rows()[0].title, queued[0].title, rows()[0].picture_url], ["Ben quiere conectar contigo", "Ben quiere conectar contigo", "https://db.example.test/ben.jpg"]);
  reset();
  rpcs.push_picture_v1 = () => { throw new Error("down"); };
  await post("notify-dispatch", friend());
  assertEquals([rows()[0].picture_url, rows()[0].short_line, queued.length], [null, "Wants to be friends", 1]);
});

test("a refund's push and bell are one row, without the private address", async () => {
  const PRIVATE = "https://host.usemingla.com/refund/x/attention#attentionToken=secret";
  for (const order of [["inapp", "push"], ["push", "inapp"]]) {
    reset();
    db.notification_categories = [{ key: "source_refund_buyer_state", ...CATEGORY }];
    for (const channel of order) {
      await post("notify-dispatch", {
        contract_version: 9, category_key: "source_refund_buyer_state", user_id: ANNA, requested_channel: channel, delivery_id: id(80),
        delivery_claim_id: id(81), attention_url: PRIVATE, idempotency_key: `refund:1:buyer:${channel}:${ANNA}`,
        payload: { order_id: ORDER, state: "needs_attention", brand_name: "Joe's", event_title: "Friday dinner" },
      });
    }
    const { push } = samePlace();
    assert(push.body.includes(PRIVATE), "the push still carries it");
    assert(!JSON.stringify(rows()).includes("attentionToken"), "the private address was saved");
  }
});

test("news and team alerts are marked for their one row", async () => {
  reset();
  db.notification_categories = ["mingla_updates", "business.team_due"].map((key) => ({ key, ...CATEGORY }));
  const send = (category_key: string, payload: Row, deep_link: string) =>
    post("notify-dispatch", { category_key, user_id: ANNA, idempotency_key: category_key, payload, deep_link });
  await send("mingla_updates", { campaign_id: id(82), push_id: id(83), title: "New in Mingla", body: "Look", destination: "home" }, "mingla://home");
  assertEquals([rows()[0].stack, rows()[0].in_app_suppressed_at], ["mingla_news", undefined]);
  await send("business.team_due", { inapp: false, thread_id: id(84), message_id: id(85), title: "Due today", body: "One card" }, `mingla-business://team/${id(84)}`);
  assertEquals(rows()[1].stack, "mingla_team");
  assert(rows()[1].in_app_suppressed_at, "older Host versions keep it out of their list");
});

// ── The save step itself ────────────────────────────────────────────────────────────────
const saved: Row[] = [];
const client: InboxClient = {
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    insert: (row) => {
      saved.push(row);
      return { select: () => ({ single: () => Promise.resolve({ data: { id: id(99) }, error: null }) }) };
    },
  }),
  rpc: () => Promise.resolve({ data: null, error: null }),
};
const save = (data: Row, extra: Partial<InboxRowInput> = {}) =>
  saveInboxRow(client, { userId: ANNA, kind: "buyer_purchase_confirmation", title: "You're in", body: "See you", data, key: "k", later: "caller", ...extra });

test("no private payment, receipt or sign-in link is ever saved", async () => {
  const secret = "https://host.usemingla.com/visit/plan/1#t=secret";
  for (const data of [
    ...["email_cta", "till_receipt_url", "venue_sms_pay_url", "attention_url", "pay_url", "reservation_manage_url"].map((name) => ({ [name]: "x" })),
    { url: PAY }, { deepLink: PAY }, { nested: [{ any: secret }] },
    { any: "https://db.example.test/auth/v1/verify?token=secret&type=magiclink" }, { any: "https://x.test/stay/pay/abc" },
  ]) {
    assertEquals(await save(data), { ok: false, reason: "private_link" }, JSON.stringify(data));
    assertEquals(await save({}, { keep: data }), "deepLink" in data ? { ok: true, id: id(99), created: true, title: "You're in", body: "See you", push: true } : { ok: false, reason: "private_link" });
  }
  assert(!JSON.stringify(saved).includes("/pay/"), "a kept link is dropped, the kind's own is used");
  // Words a person typed are kept; the link in them is not.
  await save({}, { body: `Pay here: ${PAY} thanks`, title: "Ben" });
  assertEquals(saved.at(-1)!.body, "Pay here: … thanks");
});

test("what the sender handed in is never changed", async () => {
  const data = Object.freeze({ event_id: EVENT, category_key: "offering_invitation" });
  await save(data, { kind: "offering_invitation" });
  assertEquals(data, { event_id: EVENT, category_key: "offering_invitation" });
});

test("an RSVP alert whose guests were answered while it was queued is saved and not pushed, however often it is tried", async () => {
  const send = () =>
    post("notify-dispatch", {
      category_key: "business.rsvp_approval_requested", user_id: ANNA, brand_id: BRAND, idempotency_key: "ask:1",
      deep_link: `mingla-business://rsvp/${EVENT}/guests`,
      payload: { event_id: EVENT, rsvp_id: RSVP, event_title: "Supper", event_kind: "rsvp", names: ["Ada"], count: 1 },
    });
  for (const answered of [false, true]) {
    reset();
    db.notification_categories = [{ key: "business.rsvp_approval_requested", ...CATEGORY, default_channels: ["inapp", "push"] }];
    // As rsvp_asks_arrive_v1 does.
    if (answered) rewritten.notifications = (row) => Object.assign(row, { read_at: "2028-12-28T10:00:00Z", is_read: true, short_line: null });
    for (let i = 0; i < 2; i++) assertEquals((await send()).success, true);
    assertEquals([rows().length, queued.length], [1, answered ? 0 : 1]);
  }
});
