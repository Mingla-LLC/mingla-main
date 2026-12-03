// MINGLA-INVARIANT: I-3281-EXPERIENCE-OPTIONS-ANY-ORDER | issue #3281 | A paid one-price experience's options are valid in any order (any option may be free, paid amounts need a minor unit, some option is priced), and its whole price is never 0 while an option is priced.
/**
 * issue #3281 — the experience Pricing rules as pure functions.
 *
 * FAILS-ON-REVERT: check the first option's amount again (the old
 * paidPriceHasMinorUnits(resolvedTotalMajor)) -> "Kids 0, Adult 5,000" is
 * invalid; take the whole price from the first option alone -> it saves 0;
 * drop the id adoption -> the draft's starting row is deleted and a new one
 * made on the first save (links lost); drop the placeholder adoption -> a
 * reopened draft keeps a stray "Standard" beside the host's prices.
 */
import { describe, expect, test } from "@jest/globals";

import { emptyPriceOption } from "../experienceWizardTypes";
import { adoptDraftPlaceholderOption } from "../experienceDraftPlaceholder";
import {
  adoptSavedTicketIds,
  wholePriceOptionsValid,
  wholePriceTotalMajor,
} from "../experienceWholePrice";

const opt = (name: string, priceMajor: string, over: Record<string, unknown> = {}) =>
  emptyPriceOption({ name, priceMajor, ...over });

describe("#3281 Fix 1 — whole-price options in any order", () => {
  test("a free first option beside a paid one is valid, in either order", () => {
    expect(wholePriceOptionsValid([opt("Kids", "0"), opt("Adult", "5000")])).toBe(true);
    expect(wholePriceOptionsValid([opt("Adult", "5000"), opt("Kids", "0")])).toBe(true);
    expect(wholePriceOptionsValid([opt("Kids", ""), opt("Adult", "5000")])).toBe(true);
  });

  test("all options free is not a paid price (the free switch makes it free)", () => {
    expect(wholePriceOptionsValid([opt("Kids", "0"), opt("Adult", "")])).toBe(false);
  });

  test("a paid amount below one minor unit is no price, wherever it sits", () => {
    expect(wholePriceOptionsValid([opt("Adult", "5000"), opt("Tiny", "0.004")])).toBe(false);
    expect(wholePriceOptionsValid([opt("Tiny", "0.004"), opt("Adult", "5000")])).toBe(false);
  });

  test("no options is not valid", () => {
    expect(wholePriceOptionsValid([])).toBe(false);
  });

  test("the whole price is the first option's when it is paid (unchanged)", () => {
    expect(wholePriceTotalMajor([opt("Adult", "5000"), opt("Kids", "0")], "5000")).toBe(5000);
    expect(wholePriceTotalMajor([opt("Adult", "25.50")], "25.50")).toBe(25.5);
  });

  test("a free first option never makes the whole price 0", () => {
    // leadSync has copied the first option's 0 into the whole price field.
    expect(wholePriceTotalMajor([opt("Kids", "0"), opt("Adult", "5000")], "0")).toBe(5000);
    expect(
      wholePriceTotalMajor([opt("Kids", "0"), opt("Adult", "5000"), opt("Student", "3000")], "0"),
    ).toBe(3000);
  });

  test("a reopened Kids-first experience keeps its saved whole price while an option costs it", () => {
    expect(
      wholePriceTotalMajor([opt("Kids", "0"), opt("Adult", "5000"), opt("Student", "3000")], "5000"),
    ).toBe(5000);
  });

  test("hidden options count only when nothing on screen is priced; none priced is 0", () => {
    expect(
      wholePriceTotalMajor([opt("Kids", "0"), opt("Old", "100", { isHidden: true }), opt("Adult", "200")], "0"),
    ).toBe(200);
    expect(wholePriceTotalMajor([opt("Kids", "0"), opt("Old", "100", { isHidden: true })], "0")).toBe(100);
    expect(wholePriceTotalMajor([opt("Kids", "0")], "0")).toBe(0);
  });
});

describe("#3281 Fix 2 — the draft's starting option is the host's first option", () => {
  test("the up-front draft's one row id goes to the first option", () => {
    const options = [opt("", ""), opt("", "")];
    const next = adoptSavedTicketIds(options, [{ id: "tt-start", name: "Standard" }]);
    expect(next.map((o) => o.ticketTypeId)).toEqual(["tt-start", null]);
  });

  test("a save's rows go to the options in order; ids already held stay", () => {
    const options = [opt("Kids", "0", { ticketTypeId: "tt-kids" }), opt("Adult", "5000")];
    const next = adoptSavedTicketIds(options, [{ id: "tt-kids" }, { id: "tt-adult" }]);
    expect(next.map((o) => o.ticketTypeId)).toEqual(["tt-kids", "tt-adult"]);
  });

  test("more rows than options, or no rows, changes nothing", () => {
    const options = [opt("Adult", "5000")];
    expect(adoptSavedTicketIds(options, [{ id: "a" }, { id: "b" }])[0].ticketTypeId).toBeNull();
    expect(adoptSavedTicketIds(options, undefined)[0].ticketTypeId).toBeNull();
  });

  test("a reopened draft holding only the placeholder shows it unnamed (renamed in place)", () => {
    const placeholder = opt("Standard", "0.00", { ticketTypeId: "tt-start" });
    const [only] = adoptDraftPlaceholderOption([placeholder], true);
    expect(only).toMatchObject({ name: "", ticketTypeId: "tt-start" });
  });

  test("a live experience, a priced or sold row, or several rows are left alone", () => {
    const placeholder = opt("Standard", "0.00", { ticketTypeId: "tt-start" });
    expect(adoptDraftPlaceholderOption([placeholder], false)[0].name).toBe("Standard");
    expect(
      adoptDraftPlaceholderOption([opt("Standard", "10", { ticketTypeId: "t" })], true)[0].name,
    ).toBe("Standard");
    expect(
      adoptDraftPlaceholderOption([opt("Standard", "0", { ticketTypeId: "t", soldCount: 1 })], true)[0].name,
    ).toBe("Standard");
    expect(
      adoptDraftPlaceholderOption([placeholder, opt("VIP", "50", { ticketTypeId: "v" })], true)[0].name,
    ).toBe("Standard");
  });
});
