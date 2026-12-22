/**
 * issue #3281 (bundle 5) — which dates a live When save removes (as
 * `business_patch_event_when` 20290107003281 removes them), and the words of
 * the schedule-save dialogs.
 *
 *   D1-D8  dateRemovalForSave: a dropped day and each row's local day (in the
 *          row's own zone); a one-occurrence single or recurring event that
 *          moves removes nothing (P3 retimes the same row); a one-date
 *          multi-date event that moves does remove (P3 is single/recurring
 *          only); a time change removes nothing; rows unknown → no day map.
 *   C1-C5  refundAllBlockCopy / keepTicketsSentence / noRefundSaveCopy: the
 *          blocking holders only, card reader door sales named, £0 tickets
 *          read as free tickets, cause + next action, no codes.
 *
 * FAILS-ON-REVERT: the one-occurrence exception → D2/D3; the row-zone day →
 * D5; the multi_date exclusion from P3 → D4; the row count → D9.
 */
import { describe, expect, test } from "@jest/globals";

import type { LiveEvent } from "../../../store/liveEventStore";
import type { MultiDateEntry, RecurrenceRule } from "../../../store/draftEventStore";
import type { OrderLineRecord, OrderRecord } from "../../../store/orderStore";
import { planRefundAll, scheduleSaveVerdict, type DateRemoval } from "../../../services/refundAllPlan";
import { dateRemovalForSave } from "../scheduleDateRemoval";
import {
  keepTicketsSentence,
  noRefundSaveCopy,
  refundAllBlockCopy,
} from "../refundAllBlockCopy";

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const night = (id: string, date: string): MultiDateEntry => ({
  id,
  date,
  startTime: "20:00",
  endTime: "23:30",
  overrides: blank,
});

type Schedule = Pick<LiveEvent, "whenMode" | "date" | "recurrenceRule" | "multiDates" | "timezone">;

const multi: Schedule = {
  whenMode: "multi_date",
  date: "2099-12-18",
  recurrenceRule: null,
  multiDates: [night("k_fri", "2099-12-18"), night("k_sat", "2099-12-19"), night("k_sun", "2099-12-20")],
  timezone: "Europe/London",
};
const rows = [
  { id: "d_fri", start_at: "2099-12-18T20:00:00Z", timezone: "Europe/London" },
  { id: "d_sat", start_at: "2099-12-19T20:00:00Z", timezone: "Europe/London" },
  { id: "d_sun", start_at: "2099-12-20T20:00:00Z", timezone: "Europe/London" },
];
const single: Schedule = {
  whenMode: "single",
  date: "2099-12-18",
  recurrenceRule: null,
  multiDates: null,
  timezone: "Europe/London",
};
const once: RecurrenceRule = { preset: "weekly", byDay: "FR", termination: { kind: "count", count: 1 } };
const fourFridays: RecurrenceRule = { preset: "weekly", byDay: "FR", termination: { kind: "count", count: 4 } };

const sorted = (removal: DateRemoval | null): unknown =>
  removal === null
    ? null
    : {
        days: [...removal.days].sort(),
        dayOfDateId: removal.dayOfDateId === null ? null : Object.fromEntries(removal.dayOfDateId),
      };

describe("#3281 dateRemovalForSave", () => {
  test("D1 a multi-date event dropping Sunday removes that day; each row maps to its local day", () => {
    expect(sorted(dateRemovalForSave(multi, { multiDates: multi.multiDates!.slice(0, 2) }, rows))).toEqual({
      days: ["2099-12-20"],
      dayOfDateId: { d_fri: "2099-12-18", d_sat: "2099-12-19", d_sun: "2099-12-20" },
    });
  });

  test("D2 a single-date event moving to another day removes nothing (the row is retimed in place)", () => {
    expect(dateRemovalForSave(single, { date: "2099-12-25" }, [rows[0]])).toBeNull();
    // rows unknown: the one active date before stands for the one row
    expect(dateRemovalForSave(single, { date: "2099-12-25" }, undefined)).toBeNull();
  });

  test("D3 a one-occurrence recurring event that moves removes nothing; a longer run that drops nights does", () => {
    const recurringOnce: Schedule = { ...single, whenMode: "recurring", recurrenceRule: once };
    expect(dateRemovalForSave(recurringOnce, { date: "2099-12-25" }, [rows[0]])).toBeNull();
    const run: Schedule = { ...single, whenMode: "recurring", recurrenceRule: fourFridays };
    const shorter = dateRemovalForSave(run, { recurrenceRule: { ...fourFridays, termination: { kind: "count", count: 2 } } }, undefined);
    expect(sorted(shorter)).toEqual({ days: ["2100-01-01", "2100-01-08"], dayOfDateId: null });
  });

  test("D4 a one-date multi-date event that moves day DOES remove it (P3 is single/recurring only)", () => {
    const oneNight: Schedule = { ...multi, multiDates: [night("k_fri", "2099-12-18")] };
    expect(sorted(dateRemovalForSave(oneNight, { multiDates: [night("k_fri", "2099-12-19")] }, [rows[0]]))).toEqual({
      days: ["2099-12-18"],
      dayOfDateId: { d_fri: "2099-12-18" },
    });
    // single → multi that leaves the old day also removes it
    expect(sorted(dateRemovalForSave(single, { whenMode: "multi_date", multiDates: [night("n1", "2099-12-19"), night("n2", "2099-12-20")] }, [rows[0]]))).toEqual({
      days: ["2099-12-18"],
      dayOfDateId: { d_fri: "2099-12-18" },
    });
  });

  test("D5 a row's day is read in the row's own zone, as the server reads it", () => {
    const late = [{ id: "d_tokyo", start_at: "2099-12-20T16:00:00Z", timezone: "Asia/Tokyo" }];
    expect(sorted(dateRemovalForSave(multi, { multiDates: multi.multiDates!.slice(0, 2) }, late))).toEqual({
      days: ["2099-12-20"],
      dayOfDateId: { d_tokyo: "2099-12-21" },
    });
    // no zone on the row → the event's zone
    const noZone = [{ id: "d_x", start_at: "2099-12-20T23:30:00Z", timezone: null }];
    expect(sorted(dateRemovalForSave(multi, { multiDates: multi.multiDates!.slice(0, 2) }, noZone))).toEqual({
      days: ["2099-12-20"],
      dayOfDateId: { d_x: "2099-12-20" },
    });
  });

  test("D6 a time change or an added date removes nothing", () => {
    expect(dateRemovalForSave(multi, { multiDates: multi.multiDates!.map((n) => ({ ...n, startTime: "21:00" })) }, rows)).toBeNull();
    expect(dateRemovalForSave(multi, { multiDates: [...multi.multiDates!, night("k_mon", "2099-12-21")] }, rows)).toBeNull();
    expect(dateRemovalForSave(single, { doorsOpen: "21:00" } as never, [rows[0]])).toBeNull();
  });

  test("D7 rows unknown, or a row without its start → no day map (every holder reads as on a removed day)", () => {
    expect(dateRemovalForSave(multi, { multiDates: multi.multiDates!.slice(0, 2) }, undefined)?.dayOfDateId).toBeNull();
    expect(
      dateRemovalForSave(multi, { multiDates: multi.multiDates!.slice(0, 2) }, [{ id: "d_fri", start_at: undefined, timezone: null }])
        ?.dayOfDateId,
    ).toBeNull();
  });

  test("D9 a single-date event with two rows moving day: the rows count, not the one date", () => {
    expect(sorted(dateRemovalForSave(single, { date: "2099-12-25" }, [rows[0], { ...rows[0], id: "d_fri_2" }]))).toEqual({
      days: ["2099-12-18"],
      dayOfDateId: { d_fri: "2099-12-18", d_fri_2: "2099-12-18" },
    });
  });

  test("D8 two rows before a single-date save: the exception does not apply", () => {
    const twoRows = [rows[0], rows[1]];
    expect(sorted(dateRemovalForSave({ ...multi, multiDates: multi.multiDates!.slice(0, 2) }, { whenMode: "single", date: "2099-12-18" }, twoRows))).toEqual({
      days: ["2099-12-19"],
      dayOfDateId: { d_fri: "2099-12-18", d_sat: "2099-12-19" },
    });
  });
});

// ---------------------------------------------------------------------------
// the dialogs' words
// ---------------------------------------------------------------------------

const line = (id: string, unit: number, quantity = 1): OrderLineRecord => ({
  orderLineItemId: id,
  ticketTypeId: `tt-${id}`,
  ticketNameAtPurchase: "Ticket",
  unitPriceGbpAtPurchase: unit,
  isFreeAtPurchase: unit === 0,
  quantity,
  refundedQuantity: 0,
  refundedAmountGbp: 0,
});
const order = (id: string, extra: Partial<OrderRecord> = {}): OrderRecord =>
  ({
    id,
    eventId: "e",
    brandId: "b",
    buyer: { name: id, email: `${id}@example.com`, phone: "", marketingOptIn: false },
    lines: [line(`${id}-l`, 20)],
    totalGbpAtPurchase: 20,
    currency: "GBP",
    paymentMethod: "card",
    paidAt: "2026-12-01T10:00:00.000Z",
    status: "paid",
    refundedAmountGbp: 0,
    refunds: [],
    cancelledAt: null,
    source: "online_checkout",
    ...extra,
  }) as OrderRecord;
const paid = order("paid");
const comp = order("comp", { source: "comp", paymentMethod: "free", lines: [line("c", 0)] });
const reader = order("reader", { source: "door_sale", paymentMethod: "card_reader" });
const cash = order("cash", { source: "door_sale", paymentMethod: "cash" });
const free = order("free", { paymentMethod: "free", lines: [line("f", 0)] });
const mixed = order("mixed", { lines: [line("mp", 25), line("mz", 0, 2)] });
const everyDay: DateRemoval = { days: new Set(["2099-12-20"]), dayOfDateId: null };

const blocked = (orders: OrderRecord[]) => {
  const verdict = scheduleSaveVerdict(orders, everyDay);
  if (verdict.kind !== "blocked") throw new Error(`expected blocked, got ${verdict.kind}`);
  return verdict;
};

describe("#3281 schedule-save dialog words", () => {
  test("C1 the guest list blocks: Guests, the other blockers named, then the refund, no money moved", () => {
    expect(refundAllBlockCopy(blocked([paid, comp, reader]))).toEqual({
      title: "Cancel the guest list first",
      body: "1 guest-list booking is issued for a date this change removes. This change can only be saved after it's cancelled in Guests. 1 door sale taken in cash, by card reader or marked as paid also needs refunding or cancelling in Orders. Then saving asks you to refund the buyer in full. No money has moved.",
      primaryLabel: "Open Guests",
    });
  });

  test("C2 door sales (card reader too), free bookings and £0 tickets block with Orders", () => {
    const copy = refundAllBlockCopy(blocked([paid, reader, cash, free, mixed]));
    expect(copy.title).toBe("Refund or cancel these first");
    expect(copy.primaryLabel).toBe("Open Orders");
    expect(copy.body).toBe(
      "1 free booking, 2 free tickets on paid orders and 2 door sales taken in cash, by card reader or marked as paid hold tickets for a date this change removes and can't be refunded from here. Refund or cancel them in Orders first. Then saving asks you to refund all 2 buyers in full. No money has moved.",
    );
    expect(copy.body).not.toMatch(/[a-z]+_[a-z]+/); // no codes
  });

  test("C3 one blocker reads singular", () => {
    expect(refundAllBlockCopy(blocked([reader])).body).toBe(
      "1 door sale taken in cash, by card reader or marked as paid holds tickets for a date this change removes and can't be refunded from here. Refund or cancel it in Orders first. No money has moved.",
    );
  });

  test("C4 who keeps their tickets, and where", () => {
    const residual = planRefundAll([comp, comp, cash]).residual;
    expect(keepTicketsSentence(residual, "time")).toBe(
      " 2 guest-list bookings and 1 door sale taken in cash, by card reader or marked as paid keep their tickets at the new time.",
    );
    expect(keepTicketsSentence(planRefundAll([comp]).residual, "kept")).toBe(
      " 1 guest-list booking keeps its ticket on the dates you keep.",
    );
    expect(keepTicketsSentence(planRefundAll([mixed]).residual, "moved")).toBe(
      " 2 free tickets on paid orders stay valid on the new date.",
    );
    expect(keepTicketsSentence([], "time")).toBe("");
  });

  test("C5 the no-money confirm says nobody needs a refund and who keeps their tickets", () => {
    expect(noRefundSaveCopy(planRefundAll([comp, comp]).residual, "time")).toEqual({
      title: "Save the change?",
      body: "Nobody needs a refund. 2 guest-list bookings keep their tickets at the new time. No money moves.",
      primaryLabel: "Save change",
    });
  });
});
