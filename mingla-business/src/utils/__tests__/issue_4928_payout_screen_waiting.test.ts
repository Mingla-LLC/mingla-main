/**
 * #4928 — the payout screen parser reads waiting sales and the money map
 * tolerantly, and Home's status line names the expected payout.
 *
 * FAILS ON REVERT: without parseWaitingSales / parseMoneyMap the DTO has no
 * waitingSales or moneyMap, and without waitingPayoutStatus Home's status line
 * is blank while sales wait.
 */
import { describe, expect, test } from "@jest/globals";

import {
  parseBrandPayoutScreen,
  parseMoneyMap,
  parseWaitingSales,
  waitingPayoutStatus,
} from "../payoutScreen";

const base = {
  currency: "ngn",
  payouts_paused: false,
  lifetime_sales_cents: { NGN: 34_000_000 },
  sales_this_week_cents: 0,
  coming_to_you_cents: 26_740_000,
  paid_this_month_cents: 5_720_000,
  releases: [],
};

const row = {
  event_id: "e-1", surface: "order", offering_name: "Rooftop Sessions", currency: "ngn",
  sales_count: 3, gross_cents: 28_000_000, refunded_cents: 0, disputed_cents: 0,
  mingla_fee_cents: 1_260_000, net_cents: 26_740_000,
  first_sold_at: "2026-12-17T10:00:00Z", last_sold_at: "2026-12-18T09:00:00Z",
  expected_at: "2026-12-19T09:00:00Z", late: false, fee_known: true,
};

describe("#4928 payout screen parser", () => {
  test("reads waiting_sales, waiting_cents and money_map", () => {
    const parsed = parseBrandPayoutScreen({
      ...base,
      waiting_sales: [row],
      waiting_cents: 26_740_000,
      money_map: { currency: "ngn", paid_to_bank_cents: 5_720_000, waiting_cents: 26_740_000,
        mingla_fee_cents: 1_530_000, bank_costs_cents: 10_000, lifetime_cents: 34_000_000, other_cents: 0 },
    });
    expect(parsed?.comingToYouCents).toBe(26_740_000);
    expect(parsed?.waitingCents).toBe(26_740_000);
    expect(parsed?.waitingSales).toEqual([expect.objectContaining({
      offeringName: "Rooftop Sessions", salesCount: 3, netCents: 26_740_000, late: false, feeKnown: true,
    })]);
    expect(parsed?.moneyMap).toEqual(expect.objectContaining({
      paidToBankCents: 5_720_000, waitingCents: 26_740_000, onItsWayCents: 0, lifetimeCents: 34_000_000,
    }));
  });

  test("an older server leaves them empty", () => {
    const parsed = parseBrandPayoutScreen(base);
    expect(parsed?.waitingSales).toEqual([]);
    expect(parsed?.waitingCents).toBe(0);
    expect(parsed?.moneyMap).toBeNull();
  });

  test("bad rows are dropped and missing fields default", () => {
    expect(parseWaitingSales([null, "x", { ...row, currency: null }, { ...row, expected_at: "not a date" },
      { currency: "ngn", first_sold_at: row.first_sold_at, last_sold_at: row.last_sold_at, expected_at: row.expected_at }]))
      .toEqual([expect.objectContaining({ offeringName: "Ticket sales", surface: "order", salesCount: 0,
        netCents: 0, late: false, feeKnown: true, eventId: null })]);
    expect(parseWaitingSales({})).toEqual([]);
    expect(parseMoneyMap([])).toBeNull();
    expect(parseMoneyMap({ paid_to_bank_cents: 1 })).toBeNull();
    expect(parseMoneyMap({ currency: "ngn", paid_to_bank_cents: -5, waiting_cents: "x" }))
      .toEqual(expect.objectContaining({ paidToBankCents: 0, waitingCents: 0 }));
  });
});

describe("#4928 Home status line for waiting sales", () => {
  const now = new Date("2026-12-18T12:00:00");
  test("today, a later date, late, none", () => {
    expect(waitingPayoutStatus([{ expectedAt: new Date("2026-12-18T18:00:00").toISOString(), late: false }], now))
      .toBe("Next payout expected today");
    expect(waitingPayoutStatus([{ expectedAt: new Date("2026-12-18T08:00:00").toISOString(), late: false }], now))
      .toBe("Next payout expected today");
    expect(waitingPayoutStatus([{ expectedAt: new Date("2026-12-19T13:00:00").toISOString(), late: false }], now))
      .toBe("Next payout expected Sat 19 Dec");
    expect(waitingPayoutStatus([{ expectedAt: new Date("2026-12-16T13:00:00").toISOString(), late: true }], now))
      .toBe("Late, on us");
    expect(waitingPayoutStatus([], now)).toBeNull();
  });
});
