// issue #3281 3e — the guest's "meeting point sent" notification. The host's words
// ride in the email only: never in the push, the in-app row, the text or the push
// provider's data bag.
import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { renderCategoryMessage } from "../notifyTemplates.ts";
import { inboxSafePayload, providerSafePayload } from "../notifyV2.ts";
import { renderTransactionalEmail } from "../email/index.ts";

Deno.env.set("MINGLA_FOOTER_ADDRESS", "Mingla, hello@usemingla.com");

const ORDER_ID = "32813e00-0000-4000-8000-000000000f01";
const EVENT_ID = "32813e00-0000-4000-8000-000000000e01";
const WORDS = "Meet at the blue gate <b>2 Hidden Yard</b>. Call 0801 234 5678.";

function payload(revision: number): Record<string, unknown> {
  return {
    order_id: ORDER_ID,
    event_id: EVENT_ID,
    kind: "experience",
    event_title: "Lagos food walk",
    reserved_for: "2099-12-14T10:00:00.000Z",
    timezone: "Africa/Lagos",
    revision,
    claimed: true,
    meeting_point: WORDS,
    brand_name: "Harmattan Club",
    message_link_display: "usemingla.com/o/AB12",
  };
}

Deno.test("#3281 3e the email carries the meeting point; push and text never do", () => {
  const m = renderCategoryMessage("buyer_meeting_point_sent", payload(1));
  assertEquals(m.push.title, "Meeting point from Harmattan Club");
  assertEquals(m.push.body, "For Lagos food walk on Mon 14 Dec 2099. Tap to see it.");
  assertEquals(m.email.subject, "Your meeting point for Lagos food walk");
  assertStringIncludes(m.email.body, WORDS);
  assertStringIncludes(m.email.body, "Harmattan Club sent the meeting point for Lagos food walk on Mon 14 Dec 2099 at 11:00");
  assertEquals(
    m.sms,
    "Harmattan Club sent the meeting point for Lagos food walk on Mon 14 Dec 2099: usemingla.com/o/AB12",
  );
  for (const surface of [m.push.title, m.push.body, m.sms]) {
    assertFalse(surface.includes("Hidden Yard"), surface);
    assertFalse(surface.includes("0801"), surface);
  }
});

Deno.test("#3281 3e a second revision says the meeting point changed", () => {
  const m = renderCategoryMessage("buyer_meeting_point_sent", payload(2));
  assertEquals(m.push.title, "Meeting point updated by Harmattan Club");
  assertEquals(m.email.subject, "Your meeting point for Lagos food walk has changed");
  assertStringIncludes(m.email.body, "updated the meeting point");
  assertStringIncludes(m.sms, "Harmattan Club updated the meeting point for Lagos food walk");
});

Deno.test("#3281 3e the push provider gets ids only, the inbox row never the words", () => {
  assertEquals(providerSafePayload("buyer_meeting_point_sent", payload(1)), {
    order_id: ORDER_ID,
    event_id: EVENT_ID,
  });
  const inbox = inboxSafePayload("buyer_meeting_point_sent", payload(1));
  assertFalse("meeting_point" in inbox);
  assertEquals(inbox.order_id, ORDER_ID);
  assertEquals(inbox.event_title, "Lagos food walk");
  // Other categories keep their payload as before.
  const other = { order_id: ORDER_ID, meeting_point: "x" };
  assertEquals(inboxSafePayload("buyer_event_reminder", other), other);
});

Deno.test("#3281 3e the host's words are escaped in the email HTML", () => {
  const m = renderCategoryMessage("buyer_meeting_point_sent", payload(1));
  // The same render emailAdapter.send performs for a rendered category message.
  const rendered = renderTransactionalEmail({
    variant: "generic_notification",
    recipient: { name: null, email: "ada@example.test" },
    body: {
      variant: "generic_notification",
      title: m.email.subject,
      paragraphs: m.email.body.split("\n\n"),
      cta: null,
      secondaryCta: null,
    },
  });
  assertFalse(rendered.html.includes("<b>2 Hidden Yard</b>"));
  assert(rendered.html.includes("&lt;b&gt;2 Hidden Yard&lt;/b&gt;"));
});
