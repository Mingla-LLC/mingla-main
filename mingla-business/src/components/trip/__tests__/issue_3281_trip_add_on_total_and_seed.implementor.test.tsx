/**
 * issue #3281 — trip add-ons picked on the public page.
 *
 * Live check (4 Dec, Lantern Room test trip, free "Standard" + $5 "Beach
 * transfer"): with the transfer picked, the page's Total read "Free"; and from
 * the page's Reserve, checkout showed the transfer at 0 ("Reserve free spot").
 * Checkout seeded the cart as soon as the add-ons (cached from the page) were
 * read, while the add-on switches were still loading and read as all off, so a
 * free package's add-on was fitted away and never re-seeded.
 *
 * FAILS-ON-REVERT: T-1/T-2 (the switches read all off while loading, or the
 * server-takes map is built before they land); T-3/T-4 (the page Total ignores
 * picks); T-5 (a picker wiring is dropped from either trip page).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import React from "react";
import { describe, expect, test } from "@jest/globals";

import { tripPageAddOnsCentsByTier } from "../../../../../packages/offering-rendering/tripPageAddOnsTotal";
import type {
  TripOfferingData,
  TripOfferingTier,
} from "../../../../../packages/offering-rendering/tripOfferingTypes";
import {
  useTripOfferingState,
  type TripOfferingState,
} from "../../../../../packages/offering-rendering/useTripOfferingState";
import {
  ADD_ON_ROLLOUT_OFF,
  addOnsTheServerTakes,
} from "../../../hooks/useTripCheckoutAddOns";

interface Tree {
  unmount: () => void;
}
// The repo intentionally carries no react-test-renderer declarations.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Tree;
  act: (fn: () => void | Promise<void>) => Promise<void>;
};

const ROOT = join(__dirname, "../../../../..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const transfer = {
  id: "transfer",
  name: "Beach transfer (test)",
  priceCents: 500,
  priceAllInCents: 500,
  maxPerTicket: 1,
  isUnlimited: true,
};

const tier = (overrides: Partial<TripOfferingTier> = {}): TripOfferingTier =>
  ({
    id: "tier-standard",
    ticketTypeId: "standard",
    tierName: "Standard",
    priceCents: 0,
    priceAllInCents: 0,
    currency: "USD",
    isFree: true,
    isUnlimited: false,
    ticketsRemaining: 10,
    installmentSchedule: null,
    buyerExtras: [transfer],
    ...overrides,
  }) as TripOfferingTier;

const tripData = (tiers: TripOfferingTier[]): TripOfferingData =>
  ({ tiers, currency: "USD", bookable: true, bookingsClosed: false }) as unknown as TripOfferingData;

const stateFor = async (
  data: TripOfferingData,
  quantities: Record<string, number>,
  addOnPicks?: Record<string, { addOnId: string; quantity: number }[]>,
): Promise<TripOfferingState> => {
  let captured: TripOfferingState | undefined;
  const Probe = (): null => {
    captured = useTripOfferingState({
      data,
      paymentPlanChoice: "full",
      quantities,
      onReserve: () => undefined,
      addOnPicks,
      now: new Date("2026-12-04T12:00:00Z"),
    });
    return null;
  };
  let tree!: Tree;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(<Probe />);
  });
  await TestRenderer.act(() => tree.unmount());
  if (captured === undefined) throw new Error("hook did not run");
  return captured;
};

describe("#3281 trip add-ons picked on the page", () => {
  test("T-1 the server-takes map is unknown until the add-on switches have been read", () => {
    const addOns = { standard: [transfer] };
    const packages = [{ ticketTypeId: "standard", hasPlan: false, isFree: true }];
    expect(addOnsTheServerTakes(addOns, packages, undefined)).toBeUndefined();
    // Once read: the free package keeps its add-on only with the switch on.
    expect(addOnsTheServerTakes(addOns, packages, ADD_ON_ROLLOUT_OFF)).toEqual({});
    expect(
      addOnsTheServerTakes(addOns, packages, { ...ADD_ON_ROLLOUT_OFF, freeParentEnabled: true }),
    ).toEqual(addOns);
  });

  test("T-2 the switches read as unknown while loading, off only when disabled or failed", () => {
    const src = read("mingla-business/src/hooks/useTripCheckoutAddOns.ts");
    expect(src).toMatch(/\): AddOnRollout \| undefined => \{/);
    expect(src).toMatch(/if \(!enabled \|\| query\.isError\) return ADD_ON_ROLLOUT_OFF;\s*return query\.data;/);
    expect(src).not.toMatch(/return query\.data \?\? ADD_ON_ROLLOUT_OFF;/);
    // The checkout's seed still waits while the map is unknown.
    const checkout = read("mingla-business/app/checkout-trip/[tripEventId]/index.tsx");
    expect(checkout).toMatch(/tripAddOns === undefined &&\s*seededLinesParam\.some/);
  });

  test("T-3 a picked add-on counts only on a selected package, at its all-in price", () => {
    const tiers = [tier()];
    const picks = { standard: [{ addOnId: "transfer", quantity: 1 }] };
    expect(tripPageAddOnsCentsByTier(tiers, { standard: 1 }, picks)).toEqual({ standard: 500 });
    expect(tripPageAddOnsCentsByTier(tiers, { standard: 0 }, picks)).toEqual({});
    expect(tripPageAddOnsCentsByTier(tiers, { standard: 1 }, undefined)).toEqual({});
    expect(
      tripPageAddOnsCentsByTier(tiers, { standard: 1 }, { standard: [{ addOnId: "gone", quantity: 1 }] }),
    ).toEqual({});
  });

  test("T-4 the page Total reads $5 (not Free) for a free package plus a $5 add-on", async () => {
    const data = tripData([tier()]);
    const without = await stateFor(data, { standard: 1 });
    expect(without.summedAllInLabel).toBe("Free");
    const withPick = await stateFor(data, { standard: 1 }, {
      standard: [{ addOnId: "transfer", quantity: 1 }],
    });
    expect(withPick.summedAllInLabel).toBe("$5");
    expect(withPick.summedDueTodayLabel).toBe("$5");
  });

  test("T-5 both trip pages hand their picks to the Total", () => {
    const web = read("mingla-business/app/t/[brandSlug]/[tripSlug].tsx");
    expect(web).toMatch(/onReserve: handleTripReserve,[\s\S]{0,120}addOnPicks,\s*\}\);/);
    const explorer = read("app-mobile/src/screens/Trip/ConsumerTripDetailScreen.tsx");
    expect(explorer).toMatch(/onReserve: onReserveFromBody,[\s\S]{0,120}addOnPicks,\s*\}\);/);
  });
});
