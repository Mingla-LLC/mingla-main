/**
 * Issue #4830 pass 3 (rendered): the refund sheets read the server.
 *   F1 a partial refund shows each free line's outcome from the server's D-2
 *      preview: "Cancelled" with "Cancelled with the paid tickets, not
 *      refundable."
 *   F2 a scanned free ticket reads "Kept" with "Already scanned, so it’s kept."
 *   F3 the door refund shows and sends the server's quote amount, never the
 *      unit price times the count (unit 10.00 x 1 here; the server says 7.77).
 * FAILS-ON-REVERT: RefundSheet's old static free-line copy -> F1/F2; the door
 * sheet's device sum -> F3.
 */
import React from "react";

interface ReactTestInstance {
  type: unknown;
  props: Record<string, any>;
  children: (ReactTestInstance | string)[];
  findAll: (predicate: (node: ReactTestInstance) => boolean) => ReactTestInstance[];
}
interface ReactTestRenderer {
  root: ReactTestInstance;
  unmount: () => void;
}
const renderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => ReactTestRenderer;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};
const { act } = renderer;

const mountedTrees: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (let tree = mountedTrees.pop(); tree; tree = mountedTrees.pop()) tree.unmount();
  });
});

const mockRefundOrder = jest.fn();
const mockRefundDoorSale = jest.fn();

jest.mock("../../money/LazyOrderMoney", () => ({
  // #5022: the server's money lines have their own tests; here the earlier display shows.
  LazyHostOrderMoney: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ children, visible }: { children: React.ReactNode; visible: boolean }) =>
    visible ? children : null,
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../../ui/Button", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    Button: ({
      label,
      onPress,
      disabled,
      accessibilityLabel,
    }: {
      label: string;
      onPress: () => void;
      disabled?: boolean;
      accessibilityLabel?: string;
    }) => (
      <Text
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: disabled === true }}
        onPress={disabled === true ? undefined : onPress}
      >
        {label}
      </Text>
    ),
  };
});
jest.mock("../../../wrappers/SmartScrollView", () => {
  const { View } = jest.requireActual("react-native");
  return { ScrollView: View };
});
jest.mock("../../../services/supabase", () => ({
  supabase: { from: jest.fn(), rpc: jest.fn(), functions: { invoke: jest.fn() } },
}));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => ({ rank: 100 }),
}));
jest.mock("../../../hooks/useEventOrders", () => ({
  useRefundOrder: () => ({ mutateAsync: mockRefundOrder, isPending: false }),
}));
jest.mock("../../../hooks/useRefundPreview", () => ({
  useRefundPreview: () => ({
    data: {
      amountCents: 2000,
      remainingCents: 2000,
      withinRemaining: true,
      lines: [{ orderLineItemId: "line-1", quantity: 2, amountCents: 2000 }],
    },
    isPending: false,
    isFetching: false,
    isDebouncing: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));
const mockDoorQuoteArgs: unknown[][] = [];
jest.mock("../../../hooks/useEventDoorSales", () => ({
  useRefundDoorSale: () => ({ mutateAsync: mockRefundDoorSale }),
  useDoorRefundQuote: (...args: unknown[]) => {
    mockDoorQuoteArgs.push(args);
    const lines = args[1] as unknown[];
    return lines.length === 0
      ? { data: undefined, isPending: true, isFetching: false, isError: false }
      : {
          data: { currency: "GBP", amountCents: 777, remainingCents: 2000, withinRemaining: true },
          isPending: false,
          isFetching: false,
          isError: false,
        };
  },
}));
// #4830: the refund sheet reads the server's free-ticket outcomes (none here).
let mockFreeOutcomes: unknown[] = [];
jest.mock("../../../hooks/useRefundFreePreview", () => ({
  useRefundFreePreview: () => ({
    data: mockFreeOutcomes,
    isPending: false,
    isFetching: false,
    isDebouncing: false,
    isError: false,
  }),
}));

// eslint-disable-next-line import/first
import { RefundSheet } from "../RefundSheet";
// eslint-disable-next-line import/first
import { DoorRefundSheet } from "../../door/DoorRefundSheet";

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const mount = (element: React.ReactElement): ReactTestRenderer => {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(element);
  });
  mountedTrees.push(tree as ReactTestRenderer);
  return tree as ReactTestRenderer;
};

const texts = (tree: ReactTestRenderer): string[] =>
  tree.root
    .findAll((node) => typeof node.type === "string" && node.type === "Text")
    .map(textOf);

const reasonBox = (tree: ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (node) =>
      typeof node.props.accessibilityLabel === "string" &&
      node.props.accessibilityLabel.startsWith("Refund reason") &&
      typeof node.props.onChangeText === "function",
  )[0];

const sendButton = (tree: ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (node) => node.props.accessibilityLabel === "Send refund" && node.props.accessibilityState !== undefined,
  )[0];


const order = {
  id: "order-1",
  eventId: "event-1",
  brandId: "brand-1",
  currency: "GBP",
  totalCents: 1000,
  totalGbpAtPurchase: 10,
  refundedAmountGbp: 0,
  refundedAmountCents: 0,
  lines: [
    {
      orderLineItemId: "paid-1",
      ticketTypeId: "tier-1",
      ticketNameAtPurchase: "Standard",
      unitPriceGbpAtPurchase: 5,
      quantity: 2,
      refundedQuantity: 0,
    },
    {
      orderLineItemId: "free-1",
      freeWithOrderLineItemId: "paid-1",
      ticketTypeId: "tier-1",
      ticketNameAtPurchase: "Standard",
      unitPriceGbpAtPurchase: 0,
      quantity: 1,
      refundedQuantity: 0,
    },
  ],
} as unknown as React.ComponentProps<typeof RefundSheet>["order"];

const sale = {
  id: "sale-1",
  eventId: "event-1",
  brandId: "brand-1",
  currency: "GBP",
  totalAtSale: 20,
  totalGbpAtSale: 20,
  refundedAmount: 0,
  refundedAmountGbp: 0,
  refunds: [],
  lines: [
    {
      orderLineItemId: "door-paid-1",
      ticketTypeId: "tier-1",
      ticketNameAtSale: "General",
      unitPriceGbpAtSale: 10,
      isFreeAtSale: false,
      quantity: 2,
      refundedQuantity: 0,
    },
    {
      orderLineItemId: "door-free-1",
      ticketTypeId: "tier-1",
      ticketNameAtSale: "General",
      unitPriceGbpAtSale: 0,
      isFreeAtSale: true,
      quantity: 1,
      refundedQuantity: 0,
    },
  ],
} as unknown as React.ComponentProps<typeof DoorRefundSheet>["sale"];

describe("#4830 refund sheets read the server", () => {
  beforeEach(() => {
    mockRefundDoorSale.mockReset().mockResolvedValue({
      orderId: "sale-1",
      amountCents: 777,
      refundedAmountCents: 777,
      refundId: "refund-1",
      status: "partial_refund",
    });
    mockDoorQuoteArgs.length = 0;
  });

  test("F1 a partial refund shows the free line as Cancelled, from the server", () => {
    mockFreeOutcomes = [
      { orderLineItemId: "free-1", quantity: 1, kept: 0, cancelled: 1, scannedKept: 0 },
    ];
    const tree = mount(
      <RefundSheet visible mode="partial" order={order} onClose={jest.fn()} onSuccess={jest.fn()} />,
    );
    const all = texts(tree);
    expect(all).toContain("Free × 1");
    expect(all).toContain("Cancelled");
    expect(all).toContain("Cancelled with the paid tickets, not refundable.");
    expect(all).not.toContain("Kept");
  });

  test("F2 a scanned free ticket is Kept, and the full refund says so too", () => {
    mockFreeOutcomes = [
      { orderLineItemId: "free-1", quantity: 1, kept: 1, cancelled: 0, scannedKept: 1 },
    ];
    const tree = mount(
      <RefundSheet visible mode="full" order={order} onClose={jest.fn()} onSuccess={jest.fn()} />,
    );
    const all = texts(tree);
    expect(all).toContain("Kept");
    expect(all).toContain("Already scanned, so it’s kept.");
    expect(all).not.toContain("Cancelled");
  });

  test("F3 the door refund shows and sends the server's amount", async () => {
    const tree = mount(
      <DoorRefundSheet visible sale={sale} onClose={jest.fn()} onSuccess={jest.fn()} />,
    );
    const more = tree.root.findAll(
      (node) => node.props.accessibilityLabel === "Refund one more General" && typeof node.props.onPress === "function",
    );
    // The free line is never offered for refund.
    expect(more).toHaveLength(1);
    act(() => {
      more[0].props.onPress();
    });
    const last = mockDoorQuoteArgs[mockDoorQuoteArgs.length - 1];
    expect(last).toEqual(["sale-1", [{ orderLineItemId: "door-paid-1", quantity: 1 }]]);
    expect(texts(tree)).toContain("Refund £7.77");
    // The total and the button are the server's, never 1 × £10.00.
    expect(texts(tree)).toContain("£7.77");
    expect(texts(tree)).not.toContain("£10.00");
    expect(texts(tree)).not.toContain("Refund £10.00");
    act(() => {
      reasonBox(tree).props.onChangeText("Guest could not attend");
    });
    await act(async () => {
      await sendButton(tree).props.onPress();
    });
    expect(mockRefundDoorSale).toHaveBeenCalledTimes(1);
    expect(mockRefundDoorSale.mock.calls[0][0].amountCents).toBe(777);
  });
});
