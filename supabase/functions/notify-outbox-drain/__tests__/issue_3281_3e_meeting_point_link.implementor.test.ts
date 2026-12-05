// issue #3281 3e — a "meeting point sent" message links to the guest's booking: the
// governed order link in the email and text, and the purchase screen in the push.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { genericBuyerLinkRequest, purchaseReminderDeepLink } from "../index.ts";

const ORDER_ID = "32813e00-0000-4000-8000-000000000f01";

Deno.test("#3281 3e the meeting point push opens the booking (not door mode)", () => {
  assertEquals(
    purchaseReminderDeepLink({
      category_key: "buyer_meeting_point_sent",
      payload: { order_id: ORDER_ID, meeting_point: "Blue gate" },
    }),
    `com.mingla.app.v2://purchases/order/${ORDER_ID}`,
  );
  assertEquals(
    purchaseReminderDeepLink({
      category_key: "buyer_meeting_point_sent",
      payload: { order_id: "not-a-uuid" },
    }),
    null,
  );
});

Deno.test("#3281 3e the email and text link is the order's governed buyer link", () => {
  assertEquals(
    genericBuyerLinkRequest({
      category_key: "buyer_meeting_point_sent",
      payload: { order_id: ORDER_ID, timezone: "Africa/Lagos" },
    }),
    { kind: "order", sourceId: ORDER_ID },
  );
  assertEquals(
    genericBuyerLinkRequest({
      category_key: "buyer_meeting_point_sent",
      payload: { order_id: ORDER_ID },
    }),
    null,
  );
});
