// MINGLA-INVARIANT: I-3281-PAGE-ADD-ONS-RIDE-THE-CART-RAIL | issue #3281 | Add-ons picked on a public page reach checkout on the rail that already carries the ticket choice (event `seed` link, trip `lines` JSON, experience route params), and checkout fits each pick to what its own line can carry before the first quote.
/**
 * issue #3281 — buyers pick add-ons on the public page and checkout opens with
 * the same cart; plus the experience checkout fixes (every option listed, free
 * ones included; times in the experience's zone, named).
 *
 * FAILS-ON-REVERT:
 *  - drop the `addOns=` param from checkoutPublicPathWithSeed -> red;
 *  - drop `addOns` from parseSeededTripLines / withPackageAddOns -> red;
 *  - list only `experience.ticket` at the experience checkout again -> red
 *    (Kids ₦0 beside Adult ₦5,000 shows Adult only);
 *  - format the experience subline in the device zone again -> red
 *    (a Lagos 6:00 PM start reads 12:00 PM for a New York buyer).
 */

import { describe, expect, jest, test } from "@jest/globals";

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: {
        EXPO_PUBLIC_MINGLA_BUSINESS_WEB_URL: "https://host.usemingla.com",
      },
    },
  },
}));

import {
  checkoutPublicPathWithSeed,
  decodeCartSeed,
} from "../../../constants/publicUrls";
import { decodeAddOnPicks } from "@mingla/offering-rendering/publicAddOnPicksWire";
import { seedLineAddOns } from "@mingla/offering-rendering/publicAddOnPicks";
import { parseSeededTripLines } from "../../trip/tripCartPlanChoice";
import { withPackageAddOns } from "../../trip/tripPackageAddOns";
import {
  experienceCheckoutOptions,
  experienceSeedLines,
} from "../../experience/experienceCheckoutOptions";
import { withZoneName } from "../../../utils/offeringZoneClock";
import { formatExperienceDateSubline } from "../../../utils/experienceDateSubline";
import type { PublicExperienceTicket } from "../../../services/publicExperienceService";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const A2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const extra = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Add-on ${id.slice(0, 4)}`,
  description: null,
  priceCents: 300000,
  priceAllInCents: 300000,
  maxPerTicket: 1,
  isUnlimited: true,
  validOccurrenceIds: null,
  remaining: null,
  showOnPublicPage: true,
  ...over,
});

describe("#3281 event: the checkout link carries the page's add-ons", () => {
  test("nothing picked -> the byte-identical link", () => {
    expect(checkoutPublicPathWithSeed("e1", { [T1]: 2 })).toBe(`/checkout/e1?seed=${encodeURIComponent(`${T1}:2`)}`);
    expect(checkoutPublicPathWithSeed("e1", { [T1]: 2 }, null, {})).toBe(
      checkoutPublicPathWithSeed("e1", { [T1]: 2 }),
    );
    expect(checkoutPublicPathWithSeed("e1", {}, null, null)).toBe("/checkout/e1");
  });

  test("picks ride an `addOns` param beside the seed and decode back", () => {
    const path = checkoutPublicPathWithSeed("e1", { [T1]: 2 }, null, {
      [T1]: [{ addOnId: A1, quantity: 2 }],
    });
    const query = new URLSearchParams(path.split("?")[1]);
    expect(decodeCartSeed(query.get("seed"))).toEqual({ [T1]: 2 });
    expect(decodeAddOnPicks(query.get("addOns"))).toEqual({
      [T1]: [{ addOnId: A1, quantity: 2 }],
    });
  });

  test("checkout fits a pick to its own line: unknown add-ons dropped, counts capped", () => {
    const extras = [extra(A1, { maxPerTicket: 1 })];
    // 3 asked, 2 tickets × max 1 -> 2; A2 is not offered on this ticket here.
    expect(
      seedLineAddOns(
        [
          { addOnId: A1, quantity: 3 },
          { addOnId: A2, quantity: 1 },
        ],
        extras,
        2,
        [],
      ),
    ).toEqual([{ addOnId: A1, quantity: 2 }]);
    expect(seedLineAddOns(undefined, extras, 2, [])).toBeUndefined();
    expect(seedLineAddOns([{ addOnId: A1, quantity: 1 }], extras, 0, [])).toBeUndefined();
    expect(seedLineAddOns([{ addOnId: A1, quantity: 1 }], [extra(A1, { isUnlimited: false, remaining: 0 })], 2, [])).toBeUndefined();
  });
});

describe("#3281 trip: the `lines` hand-off carries each package's add-ons", () => {
  test("withPackageAddOns attaches picks; a package with none keeps its line", () => {
    const lines = [
      { ticketTypeId: T1, quantity: 2, paymentPlanChoice: "full" as const },
      { ticketTypeId: T2, quantity: 1 },
    ];
    const out = withPackageAddOns(lines, { [T1]: [{ addOnId: A1, quantity: 1 }] });
    expect(out[0]).toEqual({ ...lines[0], addOns: [{ addOnId: A1, quantity: 1 }] });
    expect(out[1]).toBe(lines[1]);
    expect(JSON.stringify(withPackageAddOns(lines, {}))).toBe(JSON.stringify(lines));
  });

  test("parseSeededTripLines reads the add-ons back; malformed entries dropped", () => {
    const raw = JSON.stringify([
      {
        ticketTypeId: T1,
        quantity: 2,
        addOns: [
          { addOnId: A1, quantity: 1 },
          { addOnId: A1, quantity: 5 },
          { addOnId: "", quantity: 1 },
          { addOnId: A2, quantity: 0 },
          "junk",
        ],
      },
      { ticketTypeId: T2, quantity: 1, addOns: "nope" },
    ]);
    expect(parseSeededTripLines(raw)).toEqual([
      { ticketTypeId: T1, quantity: 2, addOns: [{ addOnId: A1, quantity: 1 }] },
      { ticketTypeId: T2, quantity: 1 },
    ]);
  });
});

const option = (name: string, priceCents: number): PublicExperienceTicket =>
  ({
    ticketTypeId: `tt-${name}`,
    name,
    priceCents,
    currency: "NGN",
    quantityTotal: null,
    isUnlimited: true,
    isFree: priceCents === 0,
    ticketsRemaining: null,
  }) as PublicExperienceTicket;

describe("#3281 Fix 3: the experience checkout lists every option, free ones too", () => {
  test("Adult ₦5,000 (the default ticket) and Kids ₦0 are both listed", () => {
    const adult = option("Adult", 500000);
    const kids = option("Kids", 0);
    expect(
      experienceCheckoutOptions({ ticket: adult, options: [adult, kids] }).map((o) => o.name),
    ).toEqual(["Adult", "Kids"]);
  });

  test("no options -> the single ticket; nothing -> nothing", () => {
    const adult = option("Adult", 500000);
    expect(experienceCheckoutOptions({ ticket: adult })).toEqual([adult]);
    expect(experienceCheckoutOptions({ ticket: null, options: [] })).toEqual([]);
  });
});

describe("#3281 Fix 5: experience checkout times read in the experience's zone, named", () => {
  test("a Lagos 6:00 PM start reads 6:00 PM Lagos time whatever the viewer's zone", () => {
    const line = formatExperienceDateSubline(
      {
        venueText: null,
        dateStartIsos: ["2099-01-10T17:00:00.000Z"],
        whenMode: "single",
        recurrenceRule: null,
        timeZone: "Africa/Lagos",
      },
      Date.parse("2098-12-01T00:00:00Z"),
    );
    expect(line).toBe("Sat 10 Jan · 6:00 PM Lagos time");
  });

  test("the day follows the experience's zone too", () => {
    // 23:30 UTC on Fri 9 Jan is 00:30 Sat 10 Jan in Lagos.
    const line = formatExperienceDateSubline(
      {
        venueText: null,
        dateStartIsos: ["2099-01-09T23:30:00.000Z"],
        whenMode: "single",
        recurrenceRule: null,
        timeZone: "Africa/Lagos",
      },
      Date.parse("2098-12-01T00:00:00Z"),
    );
    expect(line).toBe("Sat 10 Jan · 12:30 AM Lagos time");
  });
});

describe("#3281 gap 1: an experience with no time picker hands every option's count and add-ons", () => {
  test("the page's `seed` + `addOns` become one checkout line per chosen option", () => {
    const adult = { ...option("Adult", 500000), buyerExtras: [extra(A1, { maxPerTicket: 1 })] };
    const kids = option("Kids", 0);
    const path = checkoutPublicPathWithSeed("x", { [adult.ticketTypeId]: 2, [kids.ticketTypeId]: 1 }, null, {
      [adult.ticketTypeId]: [{ addOnId: A1, quantity: 5 }],
    });
    const q = new URLSearchParams(path.split("?")[1]);
    const lines = experienceSeedLines(
      [adult, kids],
      decodeCartSeed(q.get("seed")),
      decodeAddOnPicks(q.get("addOns")),
      [],
    );
    expect(lines.map((l) => [l.ticketTypeId, l.quantity, l.isFree, l.addOns])).toEqual([
      [adult.ticketTypeId, 2, false, [{ addOnId: A1, quantity: 2 }]],
      [kids.ticketTypeId, 1, true, undefined],
    ]);
  });

  test("counts are capped at places left; unknown or sold-out options are dropped", () => {
    const few = { ...option("Few", 1000), isUnlimited: false, ticketsRemaining: 1, quantityTotal: 5 } as PublicExperienceTicket;
    const gone = { ...option("Gone", 1000), isUnlimited: false, ticketsRemaining: 0, quantityTotal: 5 } as PublicExperienceTicket;
    const lines = experienceSeedLines([few, gone], { [few.ticketTypeId]: 3, [gone.ticketTypeId]: 2, nope: 1 }, {}, []);
    expect(lines.map((l) => [l.ticketTypeId, l.quantity])).toEqual([[few.ticketTypeId, 1]]);
  });
});

describe("#3281 gap 3: the event checkout day line names the event's zone", () => {
  test("a line with a time ends with the shared zone name", () => {
    expect(withZoneName("Sat 10 Jan · 6:00 PM – 11:00 PM", "Africa/Lagos")).toBe(
      "Sat 10 Jan · 6:00 PM – 11:00 PM Lagos time",
    );
    expect(withZoneName("Sat 10 Jan · 6 PM", "America/New_York")).toBe("Sat 10 Jan · 6 PM New York time");
  });
  test("no time, no zone, or already named -> unchanged", () => {
    expect(withZoneName("Date TBD", "Africa/Lagos")).toBe("Date TBD");
    expect(withZoneName("3 days · Sat 22 Aug – Mon 24 Aug", "Africa/Lagos")).toBe("3 days · Sat 22 Aug – Mon 24 Aug");
    expect(withZoneName("Sat 10 Jan · 6:00 PM", null)).toBe("Sat 10 Jan · 6:00 PM");
    expect(withZoneName("Sat 10 Jan · 6:00 PM Lagos time", "Africa/Lagos")).toBe("Sat 10 Jan · 6:00 PM Lagos time");
  });
});
