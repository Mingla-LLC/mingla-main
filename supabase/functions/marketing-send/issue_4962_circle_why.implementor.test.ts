// #4962 — every message sent to someone in a brand's wider circle says why it
// came and how to stop it.
//
// W-1 each server link reads as a true, plain reason (and the general line is
//     true for every kind of link).
// W-2 a campaign push carries the specific reason from the worklist.
// W-3 a Blast email to a wider-circle person has the why + stop lines above
//     the one-click Unsubscribe (HTML escaped, and in the text part); other
//     emails are unchanged.
// W-4 a Blast text to a wider-circle person is quoted with the same why line
//     the send appends, so quote = send (segments are measured with it).
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  BRAND_CAMPAIGN_PUSH_CATEGORY,
  circleEmailReason,
  circleReasonLine,
  circleSmsWhyLine,
  isCircleReceiveReason,
  renderBrandReachMessage,
} from "../_shared/brandReachMessages.ts";
import { renderMarketingEmail } from "../_shared/marketingEmailRender.ts";
import {
  buildMarketingBookQuote,
  marketingBookSmsWireBody,
} from "../_shared/marketingBookQuote.ts";
import { composeSmsBody, computeSegments } from "../_shared/adapters/smsAdapter.ts";
import { smsRatesFromRows } from "../_shared/smsPriceTable.ts";
import { campaignPushPayload } from "./pushCampaign.ts";

const BRAND = "Harmattan Club";

Deno.test("W-1 every link reads as a true, plain reason", () => {
  assertEquals(
    circleReasonLine("attended_brand_event", BRAND, "Rooftop Night"),
    "You went to Rooftop Night by Harmattan Club.",
  );
  assertEquals(
    circleReasonLine("attended_brand_event", BRAND, null),
    "You went to an event by Harmattan Club.",
  );
  assertEquals(circleReasonLine("friend_follows", BRAND), "A friend of yours follows Harmattan Club.");
  assertEquals(
    circleReasonLine("friend_of_friend_follows", BRAND),
    "A friend of a friend follows Harmattan Club.",
  );
  assertEquals(
    circleReasonLine("went_with_follower", BRAND),
    "You went to an event with someone who follows Harmattan Club.",
  );
  assertEquals(
    circleReasonLine("something_new", BRAND),
    "A friend, or an event you went to, connects you to Harmattan Club.",
  );
  assert(isCircleReceiveReason("friend_of_follower"));
  assert(!isCircleReceiveReason("follows"));
  assert(!isCircleReceiveReason("bought"));
});

Deno.test("W-2 a campaign push names the specific reason", () => {
  const list = { brandName: BRAND, brandSlug: "harmattanclub", eventSlug: null, title: null };
  const attended = renderBrandReachMessage(
    BRAND_CAMPAIGN_PUSH_CATEGORY,
    campaignPushPayload(list, "Doors at 9.", "extended", "c1", {
      reason: "attended_brand_event",
      eventTitle: "Rooftop Night",
    }),
  );
  assertEquals(attended.push.body, "Doors at 9. You went to Rooftop Night by Harmattan Club.");
  const general = renderBrandReachMessage(
    BRAND_CAMPAIGN_PUSH_CATEGORY,
    campaignPushPayload(list, "Doors at 9.", "extended", "c1"),
  );
  assertEquals(
    general.push.body,
    "Doors at 9. A friend, or an event you went to, connects you to Harmattan Club.",
  );
  // A follower's push never carries a circle reason, even if one is passed.
  const follower = campaignPushPayload(list, "Doors at 9.", "follower", "c1", {
    reason: "friend_follows",
  });
  assertEquals("circle_reason" in follower, false);
});

Deno.test("W-3 a wider-circle Blast email says why and how to stop", () => {
  const base = {
    body_html: "See you Friday.",
    variables: {} as never,
    embedded_events: [],
    unsubscribe_url: "https://usemingla.com/unsubscribe/tok.sig",
    subject: "Friday",
    brand_name: BRAND,
  };
  const reason = circleEmailReason("Harmattan & Co", "attended_brand_event", "Rooftop \"Roof\"");
  const withWhy = renderMarketingEmail({ ...base, reach_reason: reason });
  assertStringIncludes(
    withWhy.html,
    "Why you got this: You went to Rooftop &quot;Roof&quot; by Harmattan &amp; Co.",
  );
  assertStringIncludes(withWhy.html, "Brands can reach you through people you know");
  assert(
    withWhy.html.indexOf("Why you got this") < withWhy.html.indexOf(">Unsubscribe<"),
    "the why line sits above the one-click unsubscribe",
  );
  assertStringIncludes(withWhy.text, 'Why you got this: You went to Rooftop "Roof" by Harmattan & Co.');
  assert(withWhy.text.indexOf("Why you got this") < withWhy.text.indexOf("Unsubscribe: "));
  const plain = renderMarketingEmail(base);
  assert(!plain.html.includes("Why you got this"));
  assert(!plain.text.includes("Why you got this"));
});

Deno.test("W-4 a wider-circle text is quoted with the same why line it is sent with", async () => {
  const US = "+12025550123";
  const body = "Doors at 9. ".repeat(10).trim();
  const origin = "https://usemingla.com/m";
  const why = circleSmsWhyLine(BRAND);
  assertEquals(why, "\nWhy: a friend or an event you went to connects you to Harmattan Club.");
  const plainSegments = computeSegments(marketingBookSmsWireBody(body, origin));
  const circleSegments = computeSegments(marketingBookSmsWireBody(body, origin, false, why));
  assert(circleSegments > plainSegments, "fixture must cross a segment boundary");
  // The send measures composeSmsBody(body + why) exactly like this.
  assertEquals(
    computeSegments(composeSmsBody(body + why, true)),
    circleSegments,
  );
  const quote = await buildMarketingBookQuote({
    brandId: "brand",
    channel: "sms",
    selectedCount: 2,
    content: { kind: "sms", body },
    candidates: [
      {
        brandPersonId: "f", recipientUserId: "u-f", ring: "follower", contactMethodId: null,
        normalizedContact: US, allowed: true, safeReasonCode: "allowed",
      },
      {
        brandPersonId: "e", recipientUserId: "u-e", ring: "extended", contactMethodId: null,
        normalizedContact: "+12025550124", allowed: true, safeReasonCode: "allowed",
      },
    ],
  }, new Date("2026-12-18T12:00:00.000Z"), {
    smsRates: smsRatesFromRows([{
      country: "US", provider: "twilio", currency: "USD", minor_numerator: 83,
      minor_denominator: 100, source: "twilio_pricing_api", source_reference: "US-test",
      fetched_at: "2026-12-18T06:00:00.000Z",
    }]),
    smsCountryLive: () => true,
    trackingOrigin: origin,
    circleWhyBrand: BRAND,
  });
  const byRing = new Map(
    (quote as unknown as { candidates: Array<{ ring?: string; segments: number }> })
      .candidates.map((c) => [c.ring, c.segments]),
  );
  assertEquals(byRing.get("follower"), plainSegments);
  assertEquals(byRing.get("extended"), circleSegments);
});
