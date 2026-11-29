/**
 * Issue #3645 (bundle C) — the cart step's discount field (all three buyer-web
 * funnels mount it) tells the buyer, where the code lives, that the total is
 * under the payment provider's minimum. It shows in the collapsed "Have a
 * code?" state too, because a sale price can take a basket under the floor
 * with no code typed, and it goes when the quote does.
 *
 * FAILS ON REVERT: remove either <TicketProviderMinimumNotice /> from
 * DiscountCodeField.tsx.
 */
import React from "react";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import { ticketProviderMinimumCopy } from "@mingla/offering-rendering/ticketProviderMinimum";
import { DiscountCodeField, type DiscountCodeFieldProps } from "../DiscountCodeField";

interface RenderTree {
  toJSON: () => unknown;
  update: (element: React.ReactElement) => void;
  unmount: () => void;
}
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => RenderTree;
  act: (callback: () => void | Promise<void>) => void;
};
const act = TestRenderer.act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../../analytics/discountAnalytics", () => ({
  captureDiscountEvent: jest.fn(),
}));

const FLOOR = { minCents: 10000, currency: "NGN" };

const quote = (over: Partial<TicketQuote>): TicketQuote => ({
  kind: "quote",
  currency: "NGN",
  lines: [],
  listSubtotalCents: 15000,
  discountCents: 9000,
  netSubtotalCents: 6000,
  dueTodayNetCents: 6000,
  dueTodayListCents: 15000,
  installmentSchedule: null,
  discounts: [],
  codeOutcome: { status: "none", reason: null, required: null, with: null, replaced: [] },
  notices: [],
  quoteDigest: "digest",
  quoteListDigest: "list-digest",
  feesCents: 0,
  taxCents: 0,
  buyerTotalCents: 6000,
  calculationId: null,
  subtotalCents: 6000,
  totalCents: 6000,
  ...over,
});

const codeQuote = quote({
  discounts: [
    { discountId: "d-1", kind: "code", name: "Friends", code: "FRIENDS", amountMinor: 9000, units: 1 },
  ],
  codeOutcome: { status: "applied", reason: null, required: null, with: null, replaced: [] },
  providerMinimum: FLOOR,
});
const saleQuote = quote({
  discounts: [
    { discountId: "d-2", kind: "sale_price", name: "Early bird", code: null, amountMinor: 9000, units: 1 },
  ],
  providerMinimum: FLOOR,
});

/** The notice is a lazy chunk (#3493): let React.lazy resolve and render. */
const flushLazy = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const field = (props: Partial<DiscountCodeFieldProps>): React.ReactElement => (
  <DiscountCodeField
    value={null}
    quote={null}
    quoteStatus="ready"
    onApply={jest.fn()}
    onRemove={jest.fn()}
    {...props}
  />
);

const CODE_COPY = ticketProviderMinimumCopy(FLOOR, { withCode: true });
const SALE_COPY = ticketProviderMinimumCopy(FLOOR, { withCode: false });

describe("#3645 discount field: under the provider's minimum", () => {
  test("an applied code names the floor and says to remove the code", async () => {
    let tree!: RenderTree;
    await act(async () => {
      tree = TestRenderer.create(field({ value: "FRIENDS", quote: codeQuote }));
    });
    await flushLazy();
    expect(JSON.stringify(tree.toJSON())).toContain(CODE_COPY);
    await act(async () => tree.unmount());
  });

  test("collapsed, with a sale price and no code: still says so, without the code", async () => {
    let tree!: RenderTree;
    await act(async () => {
      tree = TestRenderer.create(field({ quote: saleQuote, collapsible: true }));
    });
    await flushLazy();
    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain("Have a code?");
    expect(json).toContain(SALE_COPY);
    expect(json).not.toContain("Remove the code");
    await act(async () => tree.unmount());
  });

  test("the sentence goes when the quote changes or is refreshing", async () => {
    let tree!: RenderTree;
    await act(async () => {
      tree = TestRenderer.create(field({ value: "FRIENDS", quote: codeQuote }));
    });
    await flushLazy();
    expect(JSON.stringify(tree.toJSON())).toContain(CODE_COPY);

    await act(async () => {
      tree.update(field({ value: "FRIENDS", quote: null, quoteStatus: "loading" }));
    });

    await flushLazy();
    expect(JSON.stringify(tree.toJSON())).not.toContain(CODE_COPY);

    await act(async () => {
      tree.update(
        field({ value: null, quote: quote({ buyerTotalCents: 15000 }) }),
      );
    });

    await flushLazy();
    expect(JSON.stringify(tree.toJSON())).not.toContain("smallest amount the payment provider");
    await act(async () => tree.unmount());
  });
});
