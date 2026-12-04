/**
 * issue #3281 — Explorer's experience page showed NO add-ons: the screen
 * rebuilt the fresh by-slug options field by field and dropped `buyerExtras`,
 * so the shared body handed `undefined` to the add-ons slot.
 * FAILS-ON-REVERT: drop the `buyerExtras` copy in toExperienceOfferingTicket
 * (A-1) or the one-ticket merge in applyFreshExperienceOptions (A-2), or put
 * the inline mapper back in the screen (A-3).
 */
import { readFileSync } from "fs";
import { join } from "path";

import {
  applyFreshExperienceOptions,
  cartTicketsWithPageAddOns,
  toExperienceOfferingTicket,
} from "../freshExperienceOptions";
import {
  fitExtrasToLine,
  parsePublicTicketExtras,
} from "@mingla/offering-rendering/ticketExtrasCart";
import type { ConsumerExperienceTicket } from "../../../hooks/useConsumerExperienceDetail";
import type { ExperienceOfferingData } from "@mingla/offering-rendering/experienceOfferingTypes";

const extras = [{ id: "x1", name: "Cake", priceCents: 200000 }];
const fresh = (over: Partial<ConsumerExperienceTicket>): ConsumerExperienceTicket => ({
  ticketTypeId: "adult",
  name: "Adult",
  priceCents: 500000,
  priceAllInCents: 500000,
  currency: "NGN",
  quantityTotal: null,
  isUnlimited: true,
  isFree: false,
  ticketsRemaining: null,
  ...over,
});
const seedData = (): ExperienceOfferingData =>
  ({
    ticket: {
      ticketTypeId: "adult",
      name: "Adult",
      priceCents: 500000,
      currency: "NGN",
      isFree: false,
      isUnlimited: true,
      ticketsRemaining: null,
      quantityTotal: null,
    },
  }) as unknown as ExperienceOfferingData;

describe("#3281 Explorer experience options keep their add-ons", () => {
  test("A-1 every fresh option and the headline ticket carry buyerExtras", () => {
    const data = seedData();
    applyFreshExperienceOptions(data, {
      options: [
        fresh({ ticketTypeId: "kids", name: "Kids", priceCents: 0, isFree: true }),
        fresh({ buyerExtras: extras, priceBasis: "group", groupMax: 6 }),
      ],
      ticket: fresh({ buyerExtras: extras }),
    });
    expect(data.options?.map((o) => o.ticketTypeId)).toEqual(["kids", "adult"]);
    expect(data.options?.[1].buyerExtras).toBe(extras);
    expect(data.options?.[1].priceBasis).toBe("group");
    expect(data.options?.[1].groupMax).toBe(6);
    expect(data.ticket?.buyerExtras).toBe(extras);
    expect(toExperienceOfferingTicket(fresh({})).buyerExtras).toBeUndefined();
  });
  test("A-2 no options list: the seed's same ticket takes the fresh add-ons", () => {
    const data = seedData();
    applyFreshExperienceOptions(data, { options: undefined, ticket: fresh({ buyerExtras: extras }) });
    expect(data.ticket?.buyerExtras).toBe(extras);
    const other = seedData();
    applyFreshExperienceOptions(other, {
      options: [],
      ticket: fresh({ ticketTypeId: "someone-else", buyerExtras: extras }),
    });
    expect(other.ticket?.buyerExtras).toBeUndefined();
    const untouched = seedData();
    applyFreshExperienceOptions(untouched, null);
    expect(untouched).toEqual(seedData());
  });
  test("A-4 a detail or seed with no ticket at all (undefined) leaves the page as it was", () => {
    const noSeedTicket = { ticket: undefined } as unknown as ExperienceOfferingData;
    expect(() =>
      applyFreshExperienceOptions(noSeedTicket, { options: undefined, ticket: fresh({ buyerExtras: extras }) }),
    ).not.toThrow();
    expect(noSeedTicket.ticket).toBeUndefined();
    const noFreshTicket = seedData();
    applyFreshExperienceOptions(noFreshTicket, {
      options: undefined,
      ticket: undefined,
    } as unknown as Parameters<typeof applyFreshExperienceOptions>[1]);
    expect(noFreshTicket).toEqual(seedData());
  });
  test("A-3 the screen uses the one mapper", () => {
    const screen = readFileSync(
      join(__dirname, "../ConsumerExperienceDetailScreen.tsx"),
      "utf8",
    );
    expect(screen).toContain("applyFreshExperienceOptions(offeringData, freshDetail)");
    expect(screen).not.toContain("freshDetail.options.map(");
  });
});

// issue #3281 — an add-on picked on the experience page was dropped at
// checkout: the cart sheet's own ticket read carries no add-ons, so
// fitExtrasToLine found nothing to match and capped the pick to 0.
// FAILS-ON-REVERT: drop cartTicketsWithPageAddOns (B-1 keeps nothing) or stop
// passing its result to the sheet (B-3).
describe("#3281 Explorer experience: page add-on picks reach the cart", () => {
  const dinner = [
    { id: "dinner", name: "Dinner", priceCents: 300000, maxPerTicket: 1, isUnlimited: true },
  ];
  const pageData = (): Pick<ExperienceOfferingData, "options" | "ticket"> => {
    const data = seedData();
    applyFreshExperienceOptions(data, {
      options: [
        fresh({ buyerExtras: dinner }),
        fresh({ ticketTypeId: "kids", name: "Kids", priceCents: 0, isFree: true, buyerExtras: dinner }),
      ],
      ticket: fresh({ buyerExtras: dinner }),
    });
    return data;
  };
  // What the sheet's own read returns: ticket rows with no add-ons.
  const sheetTickets = [{ id: "adult", name: "Adult" }, { id: "kids", name: "Kids" }];
  const pick = [{ addOnId: "dinner", quantity: 1 }];

  test("B-1 the sheet's quote keeps a Dinner picked on the page", () => {
    const withExtras = cartTicketsWithPageAddOns(sheetTickets, pageData());
    const adult = withExtras?.find((t) => t.id === "adult");
    const extras = parsePublicTicketExtras(adult?.buyerExtras);
    expect(fitExtrasToLine(pick, extras, 1, [])).toEqual(pick);
    // The old path: the sheet's read alone has no add-ons, so the pick is dropped.
    expect(fitExtrasToLine(pick, parsePublicTicketExtras(undefined), 1, [])).toBeUndefined();
  });
  test("B-2 no page add-ons, no sheet tickets, or a ticket that already has its own: left alone", () => {
    const bare = seedData();
    expect(cartTicketsWithPageAddOns(sheetTickets, bare)).toBeUndefined();
    expect(cartTicketsWithPageAddOns(undefined, pageData())).toBeUndefined();
    expect(cartTicketsWithPageAddOns([], pageData())).toBeUndefined();
    const own = [{ id: "adult", buyerExtras: ["own"] }];
    expect(cartTicketsWithPageAddOns(own, pageData())?.[0].buyerExtras).toEqual(["own"]);
    const other = cartTicketsWithPageAddOns([{ id: "someone-else" }], pageData());
    expect(other?.[0].buyerExtras).toBeUndefined();
  });
  test("B-3 the experience screen hands the sheet those tickets", () => {
    const src = readFileSync(join(__dirname, "../ConsumerExperienceDetailScreen.tsx"), "utf8");
    expect(src).toMatch(/cartTicketsWithPageAddOns\(ticketsQuery\.data, offeringData\)/);
    expect(src).toMatch(/extrasTickets=\{cartExtrasTickets\}/);
  });
});
