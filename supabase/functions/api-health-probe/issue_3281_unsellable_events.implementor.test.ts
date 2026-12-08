// Issue #3281 (one-day-left events) — the hourly "Events buyers can't buy"
// tile and its ops email.
//
//   * no listed event -> healthy row, "All clear";
//   * an event with no live date -> down row naming the event, so the existing
//     state machine alerts after two ticks; the headline is "1 event can't be
//     bought" and the words are true for the reason (rework P2-1);
//   * a saved mode that disagrees, alone, does not claim buyers are blocked;
//   * two reasons for one event are one event, not two;
//   * a failed read is unknown, never healthy.
//   * the alert state machine (decideAvailabilityTransitions) alerts on the
//     second down tick, not the first.
//
// FAILS-ON-REVERT: make a failed read return "healthy" and the unknown test
// fails; drop groupUnsellable and the count test fails.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  groupUnsellable,
  UNSELLABLE_EVENTS_SERVICE_KEY,
  unsellableEventsAlertCopy,
  unsellableEventsCheck,
  type UnsellableEventRow,
} from "./unsellableEvents.ts";
import { computeEffectiveStatus, decideAvailabilityTransitions } from "./logic.ts";

const LAGOS: UnsellableEventRow = {
  event_id: "e-lagos",
  title: "Festival of African Cuisine: Lagos Edition",
  brand_id: "b-1",
  reason: "no_live_dates",
  live_dates: 0,
  date_rows: 1,
};

Deno.test("#3281 no listed event is All clear", () => {
  const check = unsellableEventsCheck([], null);
  assertEquals(check.status, "healthy");
  assertEquals(check.detail.count, 0);
  assertEquals(check.detail.summary, "All clear");
});

Deno.test("#3281 an event with no live date is down and named truthfully", () => {
  const check = unsellableEventsCheck([LAGOS], null);
  assertEquals(check.status, "down");
  assertEquals(check.detail.count, 1);
  assertEquals(check.detail.summary, "1 event");
  const copy = unsellableEventsAlertCopy(check.detail);
  assertEquals(copy.subject, "1 event can't be bought");
  assertEquals(
    copy.paragraphs[0],
    "Festival of African Cuisine: Lagos Edition is on sale, but it has no live dates. Buyers can't get tickets.",
  );
});

Deno.test("#3281 two reasons for one event count once; two events say events", () => {
  const rows: UnsellableEventRow[] = [
    LAGOS,
    { ...LAGOS, reason: "copy_mode_differs" },
    { event_id: "e-2", title: "Rooftop", brand_id: "b-2", reason: "single_date_several_dates", live_dates: 3, date_rows: 3 },
  ];
  assertEquals(groupUnsellable(rows).length, 2);
  const check = unsellableEventsCheck(rows, null);
  assertEquals(check.detail.summary, "2 events");
  assertEquals(unsellableEventsAlertCopy(check.detail).subject, "2 events can't be bought");
});

Deno.test("#3281 a saved mode that disagrees, alone, says buyers can still buy", () => {
  const check = unsellableEventsCheck([
    { event_id: "e-3", title: "Lantern Room Live", brand_id: "b-3", reason: "copy_mode_differs", live_dates: 1, date_rows: 1 },
  ], null);
  const copy = unsellableEventsAlertCopy(check.detail);
  assertEquals(copy.subject, "1 event has dates out of step");
  assertEquals(
    copy.paragraphs[0],
    "Lantern Room Live is on sale, but its saved dates disagree with its type. Buyers can still buy; the next date edit in Host may go wrong.",
  );
});

Deno.test("#3281 several live dates on a one-day event blocks buyers", () => {
  const check = unsellableEventsCheck([
    { event_id: "e-4", title: "Harmattan Club", brand_id: "b-4", reason: "single_date_several_dates", live_dates: 2, date_rows: 2 },
  ], null);
  const copy = unsellableEventsAlertCopy(check.detail);
  assertEquals(copy.subject, "1 event can't be bought");
  assertEquals(
    copy.paragraphs[0],
    "Harmattan Club is on sale, but it's marked as one day but several dates are live. Buyers can't get tickets.",
  );
});

Deno.test("#3281 a failed read is unknown, never healthy", () => {
  assertEquals(unsellableEventsCheck(null, "permission denied").status, "unknown");
  assertEquals(unsellableEventsCheck(undefined, null).status, "unknown");
});

Deno.test("#3281 the state machine alerts on the second down tick", () => {
  const row = {
    service_key: UNSELLABLE_EVENTS_SERVICE_KEY,
    layer: "passive" as const,
    ...unsellableEventsCheck([LAGOS], null),
    latency_ms: 3,
    mode: null,
    http_status: null,
  };
  const eff = computeEffectiveStatus([row]);
  assertEquals(eff.failedTick, true);
  const first = decideAvailabilityTransitions({
    currentState: "ok", consecutiveFailures: 0, lastAlertAt: null,
    failedTick: eff.failedTick, nowMs: 0, cooldownMs: 6 * 3600 * 1000,
  });
  assertEquals(first.sendDownAlert, false);
  const second = decideAvailabilityTransitions({
    currentState: "ok", consecutiveFailures: first.nextConsecutiveFailures, lastAlertAt: null,
    failedTick: eff.failedTick, nowMs: 3600 * 1000, cooldownMs: 6 * 3600 * 1000,
  });
  assertEquals(second.sendDownAlert, true);
});
