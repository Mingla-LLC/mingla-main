import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type AdConversionRetryRow,
  conversionRetryInput,
  failedStatusesToPending,
  RETRY_EVENT_TYPES,
  retryGraceCutoff,
  retryWindowCutoff,
} from "../adConversionRetry.ts";

const baseRow = (): AdConversionRetryRow => ({
  event_id: "reservation-1",
  order_id: null,
  stay_group_id: null,
  event_type: "reservation",
  surface: "web",
  lane: "consumer",
  updated_at: "2026-10-22T10:00:00.000Z",
  meta_capi_status: "sent",
  tiktok_events_status: "failed",
  snap_capi_status: "pending",
  reddit_capi_status: "skipped",
  google_ads_status: "sent",
});

Deno.test("#3697 retry resets only failed provider lanes", () => {
  assertEquals(failedStatusesToPending(baseRow()), {
    tiktok_events_status: "pending",
  });
});

Deno.test("#3697 retry preserves conversion identity and source kind", () => {
  assertEquals(conversionRetryInput(baseRow()), {
    reservationId: "reservation-1",
    eventType: "reservation",
    surface: "web",
    lane: "consumer",
  });
  assertEquals(
    conversionRetryInput({
      ...baseRow(),
      order_id: "order-1",
    }).orderId,
    "order-1",
  );
  assertEquals(
    conversionRetryInput({
      ...baseRow(),
      stay_group_id: "stay-1",
    }).stayGroupId,
    "stay-1",
  );
});

Deno.test("#4640 retry includes booked-call funnel events", () => {
  const eventId = "host_call:a8d6db93-2cd8-42cb-b3de-5d94d12c90f0";
  assertEquals(RETRY_EVENT_TYPES.includes("call_booked"), true);
  assertEquals(
    conversionRetryInput({
      ...baseRow(),
      event_id: eventId,
      event_type: "call_booked",
    }),
    {
      hostEvent: {
        kind: "host_call_booked",
        subjectType: "lead",
        subjectId: "a8d6db93-2cd8-42cb-b3de-5d94d12c90f0",
        eventId,
      },
      eventType: "call_booked",
      surface: "web",
      lane: "consumer",
    },
  );
});

Deno.test("#3697 retry window is bounded to 24 hours with a five-minute grace", () => {
  const now = Date.parse("2026-10-22T12:00:00.000Z");
  assertEquals(retryWindowCutoff(now), "2026-10-21T12:00:00.000Z");
  assertEquals(retryGraceCutoff(now), "2026-10-22T11:55:00.000Z");
});

Deno.test("#3697 retry edge re-evaluates consent through the shared fire helpers", async () => {
  const source = await Deno.readTextFile(
    new URL("../../ad-conversion-retry/index.ts", import.meta.url),
  );
  const fireSource = await Deno.readTextFile(
    new URL("../adConversionFire.ts", import.meta.url),
  );
  // #4238 W4-1: the retry now also injects the AppsFlyer poster (third arg)
  // for native purchases; the shared fire helper still owns the consent read.
  assertEquals(
    source.includes("fireAdConversion(db, conversionRetryInput(row), {"),
    true,
  );
  assertEquals(source.includes("fireAdCheckoutStart(db, id)"), true);
  assertEquals(source.includes('.gte("created_at", windowStart)'), true);
  assertEquals(source.includes('.lte("updated_at", graceCutoff)'), true);
  assertEquals(source.includes("SUPABASE_SERVICE_ROLE_KEY"), true);
  // #4238 W1-3: the claim is cleared while any channel is still open (the
  // per-channel merge replaced the any-failure flag); behaviour pinned in
  // issue_4238_checkout_start_per_channel.test.ts.
  assertEquals(
    /ad_checkout_start_sent_at:\s*stillOpen\s*\?\s*null\s*:\s*attemptedAt/
      .test(
        fireSource,
      ),
    true,
  );
});
