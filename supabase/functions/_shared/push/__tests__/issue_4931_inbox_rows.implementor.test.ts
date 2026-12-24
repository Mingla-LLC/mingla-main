// MINGLA-INVARIANT: I-4931-PUSH-HAS-ITS-ROW | issue #4931 | Every push has a saved notification that opens the same place; only the two payment kinds differ, because their link is private.
//
// Runs the real functions against a small in-memory database.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, db, id, post, queued, reset, type Row, rpcs, SENDER, start, test } from "./issue_4931_inbox_harness.ts";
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
