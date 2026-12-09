/**
 * issue #4830 Bug A — the sale-price control shows the writer's real refusal.
 *
 * The REAL ItemDiscountControls, with the discount service mocked at its lazy
 * import boundary. When writeBrandDiscount throws a DiscountWriteError, the
 * line under the switch is the shared host copy for that `detail`
 * (discountWriteRefusalCopy.ts, the same source as DiscountEditSheet and Ari),
 * and never the old fixed "Check the price" sentence. An unknown detail falls
 * back to "Couldn't save this sale. Try again."
 *
 * FAILS-ON-REVERT: put back the fixed
 * "Couldn't save this sale. Check the price and try again." line -> red.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

class MockDiscountWriteError extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "DiscountWriteError";
  }
}

const mockWrite = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../../services/discountService", () => ({
  DiscountWriteError: MockDiscountWriteError,
  fetchBrandPrices: async () => [],
  fetchBrandDiscounts: async () => [],
  setDiscountsAllowed: async () => undefined,
  writeBrandDiscount: (...args: unknown[]) => mockWrite(...args),
}));
jest.mock("../../../analytics/discountAnalytics", () => ({
  captureDiscountEvent: () => undefined,
}));
jest.mock("../../../hooks/useUnsavedChangesGuard", () => ({
  useUnsavedChangesGuard: () => undefined,
}));
jest.mock("../../ui/HostCalendarFields", () => ({
  HostDateTimeField: (): null => null,
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) =>
    React.createElement("MockButton", props),
}));

import { ItemDiscountControls } from "../ItemDiscountControls";

interface TestNode {
  props: Record<string, unknown> & { children?: unknown };
}
interface ReactTestRenderer {
  root: {
    findAll: (predicate: (node: TestNode) => boolean) => TestNode[];
    findByProps: (props: Record<string, unknown>) => TestNode & {
      props: Record<string, (...args: unknown[]) => unknown> & { children?: unknown };
    };
  };
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => ReactTestRenderer;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
const { act, create } = TestRenderer;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

/** Flush until the sale error line renders (the save runs a lazy import). */
const untilError = async (root: ReactTestRenderer): Promise<void> => {
  for (let i = 0; i < 50; i += 1) {
    if (root.root.findAll((n) => n.props.testID === "idc-sale-error").length > 0) return;
    await flush();
  }
};

const textOf = (root: ReactTestRenderer): string =>
  root.root
    .findAll((node) => typeof node.props.children === "string")
    .map((node) => node.props.children as string)
    .join(" | ");

async function saveWithRefusal(detail: string): Promise<ReactTestRenderer> {
  mockWrite.mockRejectedValueOnce(new MockDiscountWriteError(detail));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <QueryClientProvider client={client}>
        <ItemDiscountControls
          brandId="brand-1"
          itemId="ticket-1"
          itemKind="ticket_type"
          listingKind="event"
          itemLabel="Night Pass"
          currency="GBP"
          listUnitCents={1000}
          allowLabel="Discounts allowed"
          saleLabel="Offer a sale price"
          testID="idc"
        />
      </QueryClientProvider>,
    );
  });
  await flush();
  await act(async () => {
    root.root.findByProps({ testID: "idc-sale" }).props.onValueChange(true);
  });
  await act(async () => {
    root.root.findByProps({ testID: "idc-price" }).props.onChangeText("5");
  });
  await act(async () => {
    root.root.findByProps({ testID: "idc-save" }).props.onPress();
  });
  await untilError(root);
  return root;
}

describe("#4830 Bug A — sale-price refusals show their real reason", () => {
  beforeEach(() => {
    mockWrite.mockReset();
  });

  test("set_price_not_lower shows its own copy, never 'Check the price'", async () => {
    const root = await saveWithRefusal("set_price_not_lower");
    expect(mockWrite).toHaveBeenCalledTimes(1);
    const error = root.root.findByProps({ testID: "idc-sale-error" });
    expect(error.props.children).toBe(
      "A sale price must be lower than the list price.",
    );
    expect(textOf(root)).not.toContain("Check the price");
  });

  test("sale_price_overlap shows the overlap copy", async () => {
    const root = await saveWithRefusal("sale_price_overlap");
    expect(root.root.findByProps({ testID: "idc-sale-error" }).props.children).toBe(
      "This item already has a sale in that time window.",
    );
    expect(textOf(root)).not.toContain("Check the price");
  });

  test("an unknown detail falls back to the sale line without blaming the price", async () => {
    const root = await saveWithRefusal("internal");
    expect(root.root.findByProps({ testID: "idc-sale-error" }).props.children).toBe(
      "Couldn't save this sale. Try again.",
    );
    expect(textOf(root)).not.toContain("Check the price");
  });
});
