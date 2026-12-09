/**
 * Issue #4830 pass 3: the Explorer purchases receipt shows an offer's free
 * tickets on their own line, from the server's line rows.
 *   P1 a free line reads "Free × 1" with "Standard, with your 2 paid" (the
 *      paid line's own quantity, never a sum); a paid line is not a free line.
 *   P2 the purchases read selects free_with_line_item_id and carries it.
 * FAILS-ON-REVERT: drop purchaseFreeLineText's free check -> P1; drop the
 * column from the select -> P2.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

jest.mock("../supabase", () => ({ supabase: {} }));
jest.mock("../calendarService", () => ({ CalendarService: {} }));
jest.mock("../calendarOrderDays", () => ({}));
jest.mock("../../components/purchases/venuePurchaseModel", () => ({}));
jest.mock("@mingla/offering-rendering/experienceBookedStops", () => ({}));

// eslint-disable-next-line import/first
import { purchaseFreeLineText, type PurchaseLineItem } from "../purchasesService";

const paid: PurchaseLineItem = {
  id: "paid-1",
  quantity: 2,
  unitPriceCents: 500,
  listUnitPriceCents: 1000,
  discountCents: 1000,
  totalCents: 1000,
  ticketTypeName: "Standard",
  freeWithLineItemId: null,
};
const free: PurchaseLineItem = {
  id: "free-1",
  quantity: 1,
  unitPriceCents: 0,
  listUnitPriceCents: 1000,
  discountCents: 0,
  totalCents: 0,
  ticketTypeName: "Standard",
  freeWithLineItemId: "paid-1",
};

describe("#4830 purchases free line", () => {
  test("P1 the free line names its paid tickets", () => {
    expect(purchaseFreeLineText(free, [paid, free])).toEqual({
      label: "Free × 1",
      subline: "Standard, with your 2 paid",
    });
    expect(purchaseFreeLineText(paid, [paid, free])).toBeNull();
    expect(purchaseFreeLineText(free, [free])).toEqual({ label: "Free × 1", subline: null });
  });

  test("P2 the purchases read carries free_with_line_item_id", () => {
    const source = readFileSync(resolve(__dirname, "../purchasesService.ts"), "utf8");
    expect(source).toMatch(/discount_cents, total_cents, free_with_line_item_id,/);
    expect(source).toMatch(/freeWithLineItemId: line\.free_with_line_item_id \?\? null/);
  });
});
