/**
 * #4928 S3 — Orders: "After reminder" on orders paid after a reminder (SC-E4), rendering the real
 * Orders route with its data hooks mocked and the recovered ids read through the real hook and
 * service from a mocked RPC.
 *
 *   O1  a recovered order carries "After reminder"; the others do not
 *   O2  a scanner never asks for the ids, and no order is labelled
 *   O3  a failed read labels nothing and the list still renders
 *
 * FAILS-ON-REVERT: drop the `recoveredIds.has(order.id)` label in orders/index.tsx and O1 goes red;
 * drop the rank gate on useRecoveredOrderIds and O2 sees an RPC call.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { props: Record<string, unknown>; children: Array<Node | string>; type: unknown };
type Renderer = { root: { findAllByProps: (p: Record<string, unknown>) => Node[] }; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const ROUTE_ID = "49280000-0000-4000-8000-0000000004e1";
const SERVER_ID = "49280000-0000-4000-8000-0000000004e2";
const O_BACK = "49280000-0000-4000-8000-00000000b001";
const O_PLAIN = "49280000-0000-4000-8000-00000000b002";

const rpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
// ORCH-1004: the #4928 reads wait for the restored session (isAuthReady); the session is ready here.
jest.mock("../../../../../src/context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../../../src/services/supabase", () => ({
  supabase: { rpc: (name: string, args: Record<string, unknown>) => rpc(name, args) },
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "49280000-0000-4000-8000-0000000004e1" }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../../../src/hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    event: {
      id: "49280000-0000-4000-8000-0000000004e1",
      serverEventId: "49280000-0000-4000-8000-0000000004e2",
      brandId: "49280000-0000-4000-8000-0000000004b1",
      event_type: "event",
      brandSlug: "lantern-room",
      eventSlug: "rooftop-supper",
    },
    brand: null,
    isLoading: false,
    replacementEventId: null,
    isServerBacked: true,
  }),
}));
const makeOrder = (id: string, name: string) => ({
  id,
  status: "paid",
  paidAt: new Date().toISOString(),
  buyer: { name, email: "", phone: "" },
  lines: [],
});
jest.mock("../../../../../src/hooks/useEventOrders", () => ({
  useEventOrders: () => ({
    status: "ready",
    data: [makeOrder("49280000-0000-4000-8000-00000000b001", "Sam Placeholder"), makeOrder("49280000-0000-4000-8000-00000000b002", "Ada Other")],
    refetch: jest.fn(),
  }),
}));
jest.mock("../../../../../src/utils/compOrders", () => ({ withoutCompOrders: (o: unknown[]) => o }));
jest.mock("../../../../../src/hooks/useMeetingPointStops", () => ({
  useHostSendsStops: () => ({ data: [], isError: false, refetch: jest.fn() }),
  orderTakesMeetingPoint: () => false,
  orderNeedsMeetingPoint: () => false,
}));
let rank = 60;
jest.mock("../../../../../src/hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => ({ isLoading: false, isError: false, role: rank === 10 ? "scanner" : "brand_owner", rank }),
}));
jest.mock("../../../../../src/components/orders/OrderListCard", () => {
  const { Text } = require("react-native");
  return {
    OrderListCard: (props: { order: { id: string; buyer: { name: string } } }) => (
      <Text testID={`card-${props.order.id}`}>{props.order.buyer.name}</Text>
    ),
  };
});
jest.mock("../../../../../src/components/ui/IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../../../../../src/components/ui/Input", () => ({ Input: () => null }));
jest.mock("../../../../../src/components/ui/EmptyState", () => ({ EmptyState: () => null }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import OrdersRoute from "../index";

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
let tree: Renderer | null = null;
const mount = async (): Promise<Renderer> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <OrdersRoute />
      </QueryClientProvider>,
    );
  });
  await settle();
  return tree as Renderer;
};

beforeEach(() => {
  rpc.mockReset();
  rank = 60;
});
afterEach(async () => {
  if (tree !== null) {
    const t = tree;
    await act(async () => t.unmount());
    tree = null;
  }
});

describe("#4928 S3 — After reminder in Orders", () => {
  test("O1 the recovered order is labelled; the other is not", async () => {
    rpc.mockResolvedValue({ data: [O_BACK], error: null });
    const t = await mount();
    expect(rpc).toHaveBeenCalledWith("biz_event_recovered_order_ids", { p_event_id: SERVER_ID });
    const label = t.root.findAllByProps({ testID: `order-${O_BACK}-after-reminder` });
    expect(label.length).toBeGreaterThan(0);
    expect(textOf(label[0])).toBe("After reminder");
    expect(t.root.findAllByProps({ testID: `order-${O_PLAIN}-after-reminder` })).toHaveLength(0);
    expect(t.root.findAllByProps({ testID: `card-${O_PLAIN}` }).length).toBeGreaterThan(0);
  });

  test("O2 a scanner never asks, and nothing is labelled", async () => {
    rank = 10;
    rpc.mockResolvedValue({ data: [O_BACK], error: null });
    const t = await mount();
    // #5022: the list also asks for its orders' money lines, in one call.
    expect(rpc.mock.calls.map((call) => call[0])).not.toContain("biz_event_recovered_order_ids");
    expect(t.root.findAllByProps({ testID: `order-${O_BACK}-after-reminder` })).toHaveLength(0);
  });

  test("O3 a failed read labels nothing; the orders still show", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const t = await mount();
    expect(t.root.findAllByProps({ testID: `order-${O_BACK}-after-reminder` })).toHaveLength(0);
    expect(t.root.findAllByProps({ testID: `card-${O_BACK}` }).length).toBeGreaterThan(0);
    expect(ROUTE_ID).not.toBe(SERVER_ID);
  });
});
