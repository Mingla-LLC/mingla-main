/**
 * issue #4830 — the Host "Buy X, get Y free" box and the buyer summary's free
 * row, rendered for real.
 *
 * 1. Flag off: TicketOfferSection renders nothing (SC-2.11).
 * 2. Flag on: the box opens at the defaults (Buy 2, Get 1, example sentence,
 *    "Combine with: Sale price", "Capacity: Uses capacity") and saves a
 *    buy_x_get_y draft with one ticket_type target, no listingKind, and the
 *    default settings.
 * 3. A writer refusal shows the shared host copy (offer_overlap).
 * 4. Validation: the end before the start holds Save with its message.
 * 5. Turning the switch off on a live offer asks once; End offer ends it.
 * 6. TicketQuoteSummary renders "3 tickets: 2 paid + 1 free", a Free × 1 row
 *    at zero in the quote currency, and the blocked notice from the server.
 *
 * FAILS-ON-REVERT: drop the flag gate in TicketOfferSection -> test 1 red;
 * send listingKind on the target or drop a default -> test 2 red; render
 * the fixed fallback instead of discountWriteHostCopy -> test 3 red; drop the
 * quoteFreeLines row from TicketQuoteSummary -> test 6 red.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockDiscountWriteError extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "DiscountWriteError";
  }
}

let mockFlag = false;
let mockLive: unknown[] = [];
const mockWrite = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../../services/discountService", () => ({
  DiscountWriteError: MockDiscountWriteError,
  fetchBrandDiscounts: async (_brand: string, state: string) =>
    state === "live" ? mockLive : [],
  writeBrandDiscount: (...args: unknown[]) => mockWrite(...args),
}));
jest.mock("../../../services/featureFlagService", () => ({
  getFeatureFlag: async () => mockFlag,
}));
jest.mock("../../../hooks/useFeatureFlag", () => ({
  featureFlagKeys: { detail: (key: string) => ["feature-flags", key] },
}));
jest.mock("../../ui/HostCalendarFields", () => ({
  HostDateTimeField: (props: Record<string, unknown>) =>
    React.createElement("MockDateField", props),
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) => React.createElement("MockButton", props),
}));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));

import { TicketOfferSection } from "../TicketOfferControls";
import { TicketQuoteSummary } from "../../checkout/TicketQuoteSummary";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";

interface TestNode {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
}
interface Renderer {
  root: { findAll: (predicate: (node: TestNode) => boolean) => TestNode[] };
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
const { act, create } = TestRenderer;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
const text = (r: Renderer): string =>
  r.root
    .findAll((n) => typeof n.props.children === "string" || typeof n.props.children === "number")
    .map((n) => String(n.props.children))
    .join(" | ");
const byId = (r: Renderer, id: string): TestNode | undefined =>
  r.root.findAll((n) => n.props.testID === id)[0];
const press = async (r: Renderer, id: string): Promise<void> => {
  const node = byId(r, id);
  if (node === undefined) throw new Error(`no ${id}`);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
  await flush();
};
const toggle = async (r: Renderer, id: string, value: boolean): Promise<void> => {
  const node = byId(r, id);
  if (node === undefined) throw new Error(`no ${id}`);
  await act(async () => {
    (node.props.onValueChange as (v: boolean) => void)(value);
  });
  await flush();
};

const mount = async (): Promise<Renderer> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let r: Renderer | null = null;
  await act(async () => {
    r = create(
      <QueryClientProvider client={client}>
        <TicketOfferSection brandId="b1" ticketTypeId="tt-1" ticketName="Standard" currency="GBP" />
      </QueryClientProvider>,
    );
  });
  await flush();
  return r as unknown as Renderer;
};

beforeEach(() => {
  mockFlag = false;
  mockLive = [];
  mockWrite.mockReset();
});

describe("#4830 TicketOfferSection", () => {
  test("flag off: nothing is drawn (SC-2.11)", async () => {
    const r = await mount();
    expect(byId(r, "ticket-offer-controls")).toBeUndefined();
    expect(text(r)).not.toContain("Buy X, get Y free");
  });

  test("flag on: defaults, then Save writes the offer with a bare ticket target", async () => {
    mockFlag = true;
    mockWrite.mockResolvedValue({});
    const r = await mount();
    expect(text(r)).toContain("Buy X, get Y free");
    await toggle(r, "ticket-offer-controls-switch", true);
    const shown = text(r);
    expect(shown).toContain("Buy 2, get 1 free. Buy 4, get 2 free.");
    expect(shown).toContain("Sale price");
    expect(shown).toContain("Uses capacity");
    await press(r, "ticket-offer-controls-save");
    expect(mockWrite).toHaveBeenCalledTimes(1);
    const [action, draft] = mockWrite.mock.calls[0] as [string, Record<string, unknown>];
    expect(action).toBe("create");
    expect(draft).toMatchObject({
      kind: "buy_x_get_y",
      valueType: "free_units",
      scopeKind: "items",
      buyQty: 2,
      getQty: 1,
      maxFreePerBuyer: null,
      combineWithSalePrice: true,
      combineWithCodes: false,
      combineWithAutomatic: false,
      freeCountsTowardCapacity: true,
      freeTotalCap: null,
      nearFullBehaviour: "allow_paid",
      targets: [{ targetKind: "ticket_type", targetId: "tt-1" }],
    });
    // Bug A shape: a ticket target carries no listingKind at all.
    expect(draft.targets).toEqual([{ targetKind: "ticket_type", targetId: "tt-1" }]);
    expect(text(r)).toContain("Offer saved.");
  });

  test("a writer refusal shows its real reason", async () => {
    mockFlag = true;
    mockWrite.mockRejectedValue(new MockDiscountWriteError("offer_overlap"));
    const r = await mount();
    await toggle(r, "ticket-offer-controls-switch", true);
    await press(r, "ticket-offer-controls-save");
    expect(text(r)).toContain("This ticket already has an offer in that time window.");
  });

  test("an end before the start holds Save", async () => {
    mockFlag = true;
    const r = await mount();
    await toggle(r, "ticket-offer-controls-switch", true);
    const starts = byId(r, "ticket-offer-controls-starts");
    const ends = byId(r, "ticket-offer-controls-ends");
    await act(async () => {
      (starts?.props.onChangeValue as (v: { date: string; time: string }) => void)({
        date: "2026-12-12",
        time: "10:00",
      });
      (ends?.props.onChangeValue as (v: { date: string; time: string }) => void)({
        date: "2026-12-11",
        time: "10:00",
      });
    });
    await flush();
    expect(text(r)).toContain("The end must be after the start.");
    expect(byId(r, "ticket-offer-controls-save")?.props.disabled).toBe(true);
  });

  test("switching off a live offer asks once, then ends it", async () => {
    mockFlag = true;
    mockLive = [
      {
        id: "d1",
        brandId: "b1",
        kind: "buy_x_get_y",
        name: "Buy 2, get 1 free",
        startsAt: "2026-12-01T10:00:00Z",
        endsAt: null,
        version: 3,
        targets: [{ targetKind: "ticket_type", targetId: "tt-1" }],
        offer: {
          buyQty: 2,
          getQty: 1,
          maxFreePerBuyer: null,
          combineWithSalePrice: true,
          combineWithCodes: false,
          combineWithAutomatic: false,
          freeCountsTowardCapacity: true,
          freeTotalCap: null,
          nearFullBehaviour: "allow_paid",
        },
      },
    ];
    mockWrite.mockResolvedValue({});
    const r = await mount();
    await toggle(r, "ticket-offer-controls-switch", false);
    expect(text(r)).toContain("End this offer now?");
    expect(mockWrite).not.toHaveBeenCalled();
    await press(r, "ticket-offer-controls-end");
    expect(mockWrite).toHaveBeenCalledWith("end", { id: "d1", brandId: "b1", version: 3 });
  });
});

const quote = (free: Record<string, unknown> | undefined): TicketQuote =>
  ({
    currency: "NGN",
    lines: [
      {
        ticketTypeId: "tt-1",
        ticketName: "Standard",
        quantity: 2,
        listUnitCents: 1000000,
        netUnitCents: 500000,
        lineListCents: 2000000,
        lineNetCents: 1000000,
        discountCents: 1000000,
        discounts: [],
        ...(free === undefined ? {} : { free }),
      },
    ],
    discounts: [],
    extras: [],
    listSubtotalCents: 2000000,
    netSubtotalCents: 1000000,
    discountCents: 1000000,
    dueTodayNetCents: 1000000,
    buyerTotalCents: 1046000,
    buyerFeesCents: 46000,
    taxCents: 0,
    notices: [],
  }) as unknown as TicketQuote;

const free = {
  quantity: 1,
  earnedQty: 1,
  offerName: "Buy 2, get 1 free",
  buy: 2,
  get: 1,
  addForNext: 2,
  nextFreeQty: 1,
  blocked: false,
  reason: "none",
  outsideCapacity: false,
};

describe("#4830 TicketQuoteSummary free row", () => {
  test("renders the server's free tickets at zero in the quote currency", async () => {
    let r: Renderer | null = null;
    await act(async () => {
      r = create(<TicketQuoteSummary quote={quote(free)} />);
    });
    const shown = text(r as unknown as Renderer);
    expect(shown).toContain("3 tickets: 2 paid + 1 free");
    expect(byId(r as unknown as Renderer, "issue-4830-free-row")).toBeDefined();
    expect(shown).toMatch(/Free × 1/);
    expect(shown).toMatch(/₦\s?0(\.00)?/);
  });

  test("no offer: no free row and no head (unchanged)", async () => {
    let r: Renderer | null = null;
    await act(async () => {
      r = create(<TicketQuoteSummary quote={quote(undefined)} />);
    });
    expect(byId(r as unknown as Renderer, "issue-4830-free-row")).toBeUndefined();
    expect(text(r as unknown as Renderer)).not.toContain("paid +");
  });

  test("blocked: the server's reason sits above Pay", async () => {
    let r: Renderer | null = null;
    await act(async () => {
      r = create(
        <TicketQuoteSummary
          quote={quote({ ...free, quantity: 0, blocked: true, reason: "capacity" })}
        />,
      );
    });
    expect(text(r as unknown as Renderer)).toContain(
      "Not enough room for the free tickets. Change the number of tickets.",
    );
  });
});
