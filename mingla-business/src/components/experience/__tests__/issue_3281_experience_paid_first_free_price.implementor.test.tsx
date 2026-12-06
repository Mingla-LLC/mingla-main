// MINGLA-INVARIANT: I-3281-EXPERIENCE-PRICE-NEVER-FREE-WHEN-PAID | issue #3281 | The buyer headline price of an experience with any paid option is its lowest paid option's price, never "Free", whatever its first option costs.
/**
 * issue #3281 — packages/offering-rendering experiencePriceLabel, the headline
 * price on buyer web (/e and the Host preview) and Explorer (same package).
 * FAILS-ON-REVERT: read only data.ticket again -> "Kids free + Adult" shows "Free".
 */
import { describe, expect, jest, test } from "@jest/globals";

jest.mock(
  "react-native-svg",
  () => ({ __esModule: true, default: () => null, Circle: () => null, Path: () => null, Line: () => null }),
  { virtual: true },
);
// The experience body's cover video is irrelevant to its price label.
jest.mock("../../../../../packages/offering-rendering/EventCoverMedia", () => ({
  EventCoverMedia: (): null => null,
}));

import { experiencePriceLabel } from "../../../../../packages/offering-rendering/ExperienceOfferingBody";
import type {
  ExperienceOfferingData,
  ExperienceOfferingTicket,
} from "../../../../../packages/offering-rendering/experienceOfferingTypes";

const option = (
  name: string,
  priceCents: number,
  over: Partial<ExperienceOfferingTicket> = {},
): ExperienceOfferingTicket => ({
  ticketTypeId: `tt-${name}`,
  name,
  priceCents,
  priceAllInCents: null,
  currency: "NGN",
  isFree: priceCents === 0,
  isUnlimited: true,
  ticketsRemaining: null,
  quantityTotal: null,
  priceBasis: "person",
  ...over,
});

const data = (
  ticket: ExperienceOfferingTicket | null,
  options?: ExperienceOfferingTicket[],
): ExperienceOfferingData =>
  ({ ticket, ...(options !== undefined ? { options } : {}) }) as unknown as ExperienceOfferingData;

describe("#3281 a paid experience whose first option is free", () => {
  test("Kids free + Adult ₦5,000 shows the Adult price, not Free", () => {
    const kids = option("Kids", 0);
    const adult = option("Adult", 500000);
    expect(experiencePriceLabel(data(kids, [kids, adult]))).toEqual({
      label: "₦5,000 per person",
      isFree: false,
    });
  });

  test("the lowest paid option wins when paid options differ", () => {
    const kids = option("Kids", 0);
    const adult = option("Adult", 500000);
    const student = option("Student", 300000);
    expect(experiencePriceLabel(data(kids, [kids, adult, student])).label).toBe("₦3,000 per person");
  });

  test("the price shown is the all-in (or sale all-in) price, as for one option", () => {
    const kids = option("Kids", 0);
    const adult = option("Adult", 500000, { priceAllInCents: 530000 });
    expect(experiencePriceLabel(data(kids, [kids, adult])).label).toBe("₦5,300 per person");
  });

  test("a legacy single paid option reads as before", () => {
    expect(experiencePriceLabel(data(option("Standard", 250000)))).toEqual({
      label: "₦2,500 per person",
      isFree: false,
    });
  });

  test("a free experience is still Free, and no ticket is still Pricing TBD", () => {
    const kids = option("Kids", 0);
    expect(experiencePriceLabel(data(kids, [kids, option("Seniors", 0)]))).toEqual({
      label: "Free",
      isFree: true,
    });
    expect(experiencePriceLabel(data(null))).toEqual({ label: "Pricing TBD", isFree: false });
  });
});
