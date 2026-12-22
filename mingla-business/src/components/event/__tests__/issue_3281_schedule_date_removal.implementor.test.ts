/**
 * issue #3281 (bundle 5) — which dates a live When save removes (as
 * `business_patch_event_when` 20290107003281 removes them), and the words of
 * the schedule-save dialogs.
 *
 *   D1-D14 dateRemovalForSave: rows known, a row is removed when its local
 *          day (in the row's own zone; no zone → the event's stored zone) is
 *          not a day of the new schedule, past the client's 52-date cap too
 *          (D10); a recurring schedule's days are the server's window (dates
 *          already started plus the next 52; rows past it count as removed,
 *          D12); exactly one occurrence before AND after on a single or
 *          recurring event removes nothing (P3), one → several does (D13); a
 *          one-date multi-date event that moves does remove (P3 is
 *          single/recurring only); a time change removes nothing; rows
 *          unknown → the client's dropped days and no day map.
 *   C1-C5  refundAllBlockCopy / keepTicketsSentence / noRefundSaveCopy: the
 *          blocking holders only, card reader door sales named, £0 tickets
 *          read as free tickets, cause + next action, no codes.
 *
 * FAILS-ON-REVERT: the one-occurrence exception → D2/D3; the row-zone day →
 * D5; the multi_date exclusion from P3 → D4; the row count → D9; rows matched
 * against the new days (back to computeDroppedDates) → D10/D5; the stored-zone
 * fallback → D14; the started-today check → D12; the 52-upcoming window →
 * D12; the one-AFTER condition → D13.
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

type Schedule = Pick<LiveEvent, "whenMode" | "date" | "recurrenceRule" | "multiDates" | "timezone"> &
  Partial<Pick<LiveEvent, "doorsOpen">>;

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
    // 16:00Z on the 20th is the 21st in Tokyo: that day has no target, so the row goes
    const late = [{ id: "d_tokyo", start_at: "2099-12-20T16:00:00Z", timezone: "Asia/Tokyo" }];
    expect(sorted(dateRemovalForSave(multi, { multiDates: multi.multiDates!.slice(0, 2) }, late))).toEqual({
      days: ["2099-12-21"],
      dayOfDateId: { d_tokyo: "2099-12-21" },
    });
    // the same instant in London is the 20th, which the new schedule keeps
    const kept = [{ id: "d_ldn", start_at: "2099-12-19T16:00:00Z", timezone: "Europe/London" }];
    expect(dateRemovalForSave(multi, { multiDates: multi.multiDates!.slice(0, 2) }, kept)).toBeNull();
  });

  test("D14 a row read without its zone is in the event's stored zone, where UTC is another day", () => {
    // 03:00Z on the 21st is 19:00 on the 20th in Los Angeles (UTC would say the 21st)
    const la: Schedule = {
      ...multi,
      timezone: "America/Los_Angeles",
      multiDates: [night("k_fri", "2099-12-18"), night("k_sat", "2099-12-19"), night("k_sun", "2099-12-20")],
    };
    const noZone = [{ id: "d_x", start_at: "2099-12-21T03:00:00Z", timezone: null }];
    const dropSunday = { multiDates: la.multiDates!.slice(0, 2) };
    expect(sorted(dateRemovalForSave(la, dropSunday, noZone))).toEqual({
      days: ["2099-12-20"],
      dayOfDateId: { d_x: "2099-12-20" },
    });
    // keeping Sunday keeps the row (UTC's day, the 21st, would read as removed)
    expect(dateRemovalForSave(la, { multiDates: [...la.multiDates!] }, noZone)).toBeNull();
    // the zone this save sets is not the row's: still the stored zone's day
    expect(sorted(dateRemovalForSave(la, { ...dropSunday, timezone: "UTC" }, noZone))).toEqual({
      days: ["2099-12-20"],
      dayOfDateId: { d_x: "2099-12-20" },
    });
  });

  test("D10 a long daily run made weekly: every non-Wednesday row is removed, past the client's 52-date cap too", () => {
    const daily: Schedule = {
      whenMode: "recurring",
      date: "2026-12-02", // a Wednesday
      recurrenceRule: { preset: "daily", termination: { kind: "until", until: "2027-11-30" } },
      multiDates: null,
      timezone: "Europe/London",
    };
    const dayN = (n: number): string => {
      const d = new Date(Date.UTC(2026, 11, 2 + n, 20, 0, 0));
      return d.toISOString();
    };
    const run = Array.from({ length: 82 }, (_, n) => ({ id: `d${n}`, start_at: dayN(n), timezone: "Europe/London" }));
    const now = Date.parse("2026-12-22T12:00:00Z");
    const weekly = { recurrenceRule: { preset: "weekly" as const, byDay: "WE" as const, termination: { kind: "until" as const, until: "2027-11-30" } } };
    const removal = dateRemovalForSave(daily, weekly, run, now);
    expect(removal).not.toBeNull();
    // a Sunday 61 days in: past the 52 dates the client used to expand
    expect(removal!.days.has("2027-01-31")).toBe(true);
    expect(removal!.days.has("2027-02-21")).toBe(true);
    // the 12 Wednesdays stay; the other 70 rows go
    expect(removal!.days.has("2027-01-27")).toBe(false);
    expect(removal!.days.size).toBe(70);
    expect(removal!.dayOfDateId?.get("d60")).toBe("2027-01-31");
  });

  test("D11 a recurring time change keeps every row inside the server's window (started dates plus the next 52)", () => {
    const fridays: Schedule = {
      whenMode: "recurring",
      date: "2099-12-18",
      recurrenceRule: { preset: "weekly", byDay: "FR", termination: { kind: "never" } },
      multiDates: null,
      timezone: "Europe/London",
    };
    const ten = Array.from({ length: 10 }, (_, n) => ({
      id: `f${n}`,
      start_at: new Date(Date.UTC(2099, 11, 18 + 7 * n, 20, 0, 0)).toISOString(),
      timezone: "Europe/London",
    }));
    expect(dateRemovalForSave({ ...fridays, doorsOpen: "20:00" }, { doorsOpen: "21:00" }, ten)).toBeNull();
  });

  test("D12 rows past the server's window count as removed (safe side); a date already started today is not upcoming", () => {
    const daily: Schedule = {
      whenMode: "recurring",
      date: "2026-12-02",
      recurrenceRule: { preset: "daily", termination: { kind: "never" } },
      multiDates: null,
      timezone: "Europe/London",
    };
    const run = Array.from({ length: 82 }, (_, n) => ({
      id: `d${n}`,
      start_at: new Date(Date.UTC(2026, 11, 2 + n, 20, 0, 0)).toISOString(),
      timezone: "Europe/London",
    }));
    const event = { ...daily, doorsOpen: "20:00" };
    // noon on the 22nd: the 22nd's 20:00 is upcoming → 52 upcoming end on 11 Feb
    const noon = dateRemovalForSave(event, { doorsOpen: "19:00" }, run, Date.parse("2026-12-22T12:00:00Z"));
    expect([...noon!.days].sort()).toEqual(
      Array.from({ length: 10 }, (_, n) => `2027-02-${String(12 + n).padStart(2, "0")}`),
    );
    // 21:00 on the 22nd: the 22nd has started (at the new 19:00) → the window ends on 12 Feb
    const evening = dateRemovalForSave(event, { doorsOpen: "19:00" }, run, Date.parse("2026-12-22T21:00:00Z"));
    expect([...evening!.days].sort()).toEqual(
      Array.from({ length: 9 }, (_, n) => `2027-02-${String(13 + n).padStart(2, "0")}`),
    );
  });

  test("D13 one occurrence before but several after is not a move in place: the old day is removed", () => {
    const recurringOnce: Schedule = { ...single, whenMode: "recurring", recurrenceRule: once };
    const threeFrom25th = {
      date: "2099-12-25",
      recurrenceRule: { preset: "weekly" as const, byDay: "FR" as const, termination: { kind: "count" as const, count: 3 } },
    };
    expect(sorted(dateRemovalForSave(recurringOnce, threeFrom25th, [{ id: "d1", start_at: "2099-12-18T20:00:00Z", timezone: "Europe/London" }]))).toEqual({
      days: ["2099-12-18"],
      dayOfDateId: { d1: "2099-12-18" },
    });
    // rows unknown: the client's dropped days
    expect(sorted(dateRemovalForSave(recurringOnce, threeFrom25th, undefined))).toEqual({
      days: ["2099-12-18"],
      dayOfDateId: null,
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
