/** #4931 — every kind in the bell has its own icon, not the money bell. */
import { describe, expect, test } from "@jest/globals";

import { resolveNotificationVisual } from "../businessNotificationTemplates";

const KINDS = [
  "business.brand_guest_message", "business.brand_group_message", "business.brand_enquiry_new",
  "business.team_message", "business.team_mention", "business.venue_order_placed",
  "business.venue_order_ready", "business.stay_request_received", "business.rsvp_new",
  "business.free_ticket_claimed", "business.brand_invite_pending", "business.gig.interest",
  "business.local.review_posted", "business.referral.sale", "business.partner_transfer_completed",
  "business.community_announcement", "business.mingla_update", "business.support_ticket_reply",
];

describe("notification list icons", () => {
  test.each(KINDS)("%s is not the fallback", (type) => {
    expect(resolveNotificationVisual(type).icon).not.toBe("bell");
  });

  test("the kinds do not share icons", () => {
    const icons = KINDS.map((type) => resolveNotificationVisual(type).icon);
    expect(new Set(icons).size).toBe(icons.length);
  });

  test("an unknown kind still has an icon", () => {
    expect(resolveNotificationVisual("business.something_new").icon).toBe("bell");
  });
});
