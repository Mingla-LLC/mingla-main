// MINGLA-INVARIANT: I-3281-PAGE-ADD-ON-PICKS-WIRE | issue #3281 | The public page's add-on picks travel to checkout as `ticketId:addOnId:qty` pairs; malformed pairs are dropped, and checkout keeps only add-ons it offers on that ticket, each within the line's cap.
/**
 * issue #3281 — the pure half of add-ons picked on the public page
 * (publicAddOnPicks.ts / publicAddOnPicksWire.ts).
 *
 * FAILS-ON-REVERT: let decodeAddOnPicks keep a malformed or duplicate pair,
 * let seedLineAddOns keep an add-on checkout does not offer or a count above
 * maxPerTicket × tickets, or let the page offer an add-on the host hides from
 * the page -> red.
 */

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { seedLineAddOns } from "../publicAddOnPicks.ts";
import { decodeAddOnPicks, encodeAddOnPicks } from "../publicAddOnPicksWire.ts";
import { publicPickableExtras, withTicketPicks } from "../publicAddOnPicking.ts";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const A2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const extra = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: "Dinner",
  priceCents: 300000,
  priceAllInCents: 300000,
  maxPerTicket: 1,
  isUnlimited: true,
  validOccurrenceIds: null,
  remaining: null,
  showOnPublicPage: true,
  ...over,
});

Deno.test("#3281 picks round-trip through the `addOns` param", () => {
  const picks = {
    [T2]: [{ addOnId: A1, quantity: 1 }],
    [T1]: [{ addOnId: A2, quantity: 3 }, { addOnId: A1, quantity: 2 }],
  };
  const wire = encodeAddOnPicks(picks);
  assertEquals(wire, `${T1}:${A2}:3,${T1}:${A1}:2,${T2}:${A1}:1`);
  assertEquals(decodeAddOnPicks(wire), {
    [T1]: [{ addOnId: A1, quantity: 2 }, { addOnId: A2, quantity: 3 }],
    [T2]: [{ addOnId: A1, quantity: 1 }],
  });
  assertEquals(encodeAddOnPicks({}), "");
  assertEquals(encodeAddOnPicks(null), "");
});

Deno.test("#3281 malformed and duplicate pairs are dropped", () => {
  assertEquals(
    decodeAddOnPicks(
      `${T1}:${A1}:2,${T1}:${A1}:9,${T1}:${A2}:0,${T1}:${A2}:-1,${T1}:x y:1,bad,${T2}:${A1},${T2}:${A2}:abc`,
    ),
    { [T1]: [{ addOnId: A1, quantity: 2 }] },
  );
  assertEquals(decodeAddOnPicks(""), {});
  assertEquals(decodeAddOnPicks(undefined), {});
});

Deno.test("#3281 checkout seeds only what its line can carry", () => {
  const offered = [extra(A1, { maxPerTicket: 2 })];
  assertEquals(
    seedLineAddOns([{ addOnId: A1, quantity: 9 }, { addOnId: A2, quantity: 1 }], offered, 2, []),
    [{ addOnId: A1, quantity: 4 }],
  );
  assertEquals(seedLineAddOns([{ addOnId: A2, quantity: 1 }], offered, 2, []), undefined);
  assertEquals(
    seedLineAddOns([{ addOnId: A1, quantity: 1 }], [extra(A1, { isUnlimited: false, remaining: 0 })], 2, []),
    undefined,
  );
  // A date-limited add-on not on the line's dates is not seeded.
  assertEquals(
    seedLineAddOns([{ addOnId: A1, quantity: 1 }], [extra(A1, { validOccurrenceIds: ["d2"] })], 1, ["d1"]),
    undefined,
  );
});

Deno.test("#3281 the page offers only add-ons the host shows on the page", () => {
  const ids = publicPickableExtras([extra(A1), extra(A2, { showOnPublicPage: false })]).map((e) => e.id);
  assertEquals(ids, [A1]);
});

Deno.test("#3281 one ticket's picks replace only that ticket's", () => {
  const start = { [T1]: [{ addOnId: A1, quantity: 1 }], [T2]: [{ addOnId: A2, quantity: 1 }] };
  assertEquals(withTicketPicks(start, T1, undefined), { [T2]: [{ addOnId: A2, quantity: 1 }] });
  assertEquals(withTicketPicks(start, T1, [{ addOnId: A1, quantity: 2 }])[T1], [{ addOnId: A1, quantity: 2 }]);
});
