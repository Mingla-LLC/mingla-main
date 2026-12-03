// MINGLA-INVARIANT: I-3281-EXPERIENCE-PICK-SEEDS-CHECKOUT | issue #3281 | A confirmed experience pick always hands checkout its quantity (the chosen option at its party size), a chosen free option prices as Free (never the page's paid fallback), and an experience's bar price is its lowest paid option, never "From Free" beside paid options.
/**
 * issue #3281 — live-proven experience reserve bugs (Explorer + web /exp).
 *
 * FAILS-ON-REVERT:
 *   - drop the always-on `quantity` in experienceSelectionRouteParams (or put
 *     back the `quantity > 1 || addOns` gate in goToCart) → H-1 / H-3;
 *   - drop the free-option 0 in experienceActiveUnitCents or the "Free" total
 *     → F-1 / F-2;
 *   - drop `paidFloor` in resolveOfferingCta or on the Explorer screen → C-1 / C-3;
 *   - drop `bookedStartIso` in the subline or the checkout → B-1 / B-2.
 */
import { readFileSync } from "fs";
import { join } from "path";

import {
  experienceActiveUnitCents,
  experienceReserveTotal,
  experienceSelectionRouteParams,
} from "../../../../../packages/offering-rendering/experienceReserveModel";
import { resolveOfferingCta } from "../../../../../packages/offering-rendering/offeringCta";
import type { PublicTicketProps } from "../../../../../packages/offering-rendering/types";
import type { ExperienceOfferingTicket } from "../../../../../packages/offering-rendering/experienceOfferingTypes";
import { formatExperienceDateSubline } from "../../../utils/experienceDateSubline";

const repo = join(__dirname, "../../../../..");
const read = (rel: string): string => readFileSync(join(repo, rel), "utf8");

const option = (over: Partial<ExperienceOfferingTicket>): ExperienceOfferingTicket => ({
  ticketTypeId: "adult",
  name: "Adult",
  priceCents: 500000,
  priceAllInCents: 500000,
  currency: "NGN",
  isFree: false,
  isUnlimited: true,
  ticketsRemaining: null,
  quantityTotal: null,
  ...over,
});
const kids = option({
  ticketTypeId: "kids",
  name: "Kids",
  priceCents: 0,
  priceAllInCents: null,
  isFree: true,
});

const tier = (over: Partial<PublicTicketProps>): PublicTicketProps => ({
  id: "adult",
  name: "Adult",
  description: null,
  priceGbp: 5000,
  priceAllInGbp: 5000,
  currency: "NGN",
  isFree: false,
  isUnlimited: true,
  capacity: null,
  visibility: "visible",
  passwordProtected: false,
  password: null,
  saleStartAt: null,
  saleEndAt: null,
  approvalRequired: false,
  waitlistEnabled: false,
  availableAt: "online",
  displayOrder: 0,
  ...over,
});

describe("#3281 a confirmed pick seeds checkout", () => {
  test("H-1 a one-person pick with no add-ons still sends its quantity", () => {
    const params = experienceSelectionRouteParams({
      eventDateId: "d1",
      quantity: 1,
      startAt: "2026-12-10T18:00:00.000Z",
      partySize: 1,
      ticketTypeId: "kids",
    });
    expect(params).toEqual({
      eventDateId: "d1",
      quantity: "1",
      bookedStartAt: "2026-12-10T18:00:00.000Z",
      ticketTypeId: "kids",
      partySize: "1",
    });
  });
  test("H-2 a party of two sends quantity 2; a slot pick sends 1", () => {
    expect(
      experienceSelectionRouteParams({ eventDateId: "d1", quantity: 2, partySize: 2 }).quantity,
    ).toBe("2");
    expect(experienceSelectionRouteParams({ eventDateId: "d2", quantity: 1 })).toEqual({
      eventDateId: "d2",
      quantity: "1",
    });
  });
  test("H-3 the web page hands off through the helper, with no quantity gate", () => {
    const page = read("mingla-business/app/exp/[brandSlug]/[experienceSlug].tsx");
    expect(page).toContain("experienceSelectionRouteParams(selection)");
    expect(page).not.toContain("selection.quantity > 1 || picked.length > 0");
  });
});

describe("#3281 a chosen free option prices as Free", () => {
  test("F-1 Kids beside a paid fallback is 0, not the fallback", () => {
    expect(experienceActiveUnitCents(kids, 500000)).toBe(0);
    expect(experienceActiveUnitCents(option({}), null)).toBe(500000);
    expect(experienceActiveUnitCents(null, 500000)).toBe(500000);
  });
  test("F-2 the total of a free pick is Free at any party size", () => {
    for (const party of [1, 2, 6]) {
      expect(
        experienceReserveTotal({
          unitCents: experienceActiveUnitCents(kids, 500000),
          currency: "NGN",
          isBlock: false,
          isGroup: false,
          blocks: null,
          party,
        }),
      ).toBe("Free");
    }
    const paid = experienceReserveTotal({
      unitCents: experienceActiveUnitCents(option({}), null),
      currency: "NGN",
      isBlock: false,
      isGroup: false,
      blocks: null,
      party: 2,
    });
    expect(paid).toContain("10,000");
  });
  test("F-3 Explorer's picker uses the shared rule", () => {
    const picker = read("app-mobile/src/components/expandedCard/ExperienceReservePicker.tsx");
    expect(picker).toContain("experienceActiveUnitCents(selectedOption, unitAllInCents)");
    expect(picker).toContain('"Reserve · Free"');
  });
});

describe("#3281 an experience's bar price is its lowest paid option", () => {
  const tiers = [
    tier({ id: "kids", name: "Kids", priceGbp: 0, priceAllInGbp: 0, isFree: true }),
    tier({}),
  ];
  test("C-1 Kids free beside Adult reads From ₦5,000, not From Free", () => {
    const cta = resolveOfferingCta({
      variant: "published",
      bookable: true,
      tickets: tiers,
      currency: "NGN",
      buyVerb: "Reserve",
      freeVerb: "Reserve",
      paidFloor: true,
    });
    expect(cta.kind).toBe("buy");
    if (cta.kind === "buy") {
      expect(cta.price).not.toContain("Free");
      expect(cta.price).toMatch(/^From .*5,000/);
    }
  });
  test("C-2 events keep From Free (#4420)", () => {
    const cta = resolveOfferingCta({
      variant: "published",
      bookable: true,
      tickets: tiers,
      currency: "NGN",
    });
    if (cta.kind === "buy") expect(cta.price).toBe("From Free");
    expect(cta.kind).toBe("buy");
  });
  test("C-3 one paid option alone shows its bare price; Explorer opts in", () => {
    const cta = resolveOfferingCta({
      variant: "published",
      bookable: true,
      tickets: [tier({})],
      currency: "NGN",
      paidFloor: true,
    });
    if (cta.kind === "buy") expect(cta.price).not.toMatch(/^From/);
    const screen = read("app-mobile/src/screens/Experience/ConsumerExperienceDetailScreen.tsx");
    expect(screen).toContain("paidFloor: true");
  });
});

describe("#3281 checkout names the booked start", () => {
  test("B-1 a booked start replaces the schedule line", () => {
    const line = formatExperienceDateSubline(
      {
        venueText: "Lagos, Nigeria",
        dateStartIsos: ["2030-12-12T08:00:00.000Z"],
        whenMode: "recurring",
        recurrenceRule: null,
        timeZone: "Africa/Lagos",
        bookedStartIso: "2030-12-12T17:30:00.000Z",
      },
      Date.parse("2030-12-01T00:00:00.000Z"),
    );
    expect(line).not.toContain("Next:");
    expect(line).toContain("Thu 12 Dec");
    expect(line).toMatch(/6:30/);
  });
  test("B-2 checkout passes the booked start", () => {
    const checkout = read("mingla-business/app/checkout-experience/[experienceEventId]/index.tsx");
    expect(checkout).toContain("bookedStartIso: seedBookedStartAt");
  });
});
