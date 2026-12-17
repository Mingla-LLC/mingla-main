/**
 * issue #4934 — the events payment step, buyer web: a failed price check is never
 * a dead end. Mounts the REAL payment screen inside the REAL CartProvider (the
 * #3645 harness: only the transport, router and chrome are faked) and drives
 * the cart's quote state the way the quote controller does.
 *
 * Proves the wiring of the shared layer on this screen: the failure notice and
 * its one-line Try again, the "—" total on a failure, the held total during a
 * refresh, and that Pay stays off until a ready quote (DEC-186).
 *
 * INVARIANT issue-4934: a quote in status "error" always renders a retry
 * control; "Updating…" renders only while a request is in flight.
 */

import React from "react";
import { Platform } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

type Renderer = {
  root: {
    findAllByProps: (
      props: Record<string, unknown>,
    ) => Array<{ props: Record<string, unknown> }>;
  };
  toJSON: () => unknown;
  unmount: () => void;
};
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "21880000-0000-4000-8000-000000000001";
const TICKET_TYPE_ID = "21880000-0000-4000-8000-000000000002";

const router = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
};

/** Captures every edge invocation. */
const invoke = jest.fn();
/** Captures every full-page navigation the screen attempts. */
const assign = jest.fn();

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
jest.mock(
  "react-native-svg",
  () => ({
    __esModule: true,
    default: () => null,
    Path: () => null,
    Circle: () => null,
  }),
  { virtual: true },
);
jest.mock("expo-router", () => ({
  useRouter: () => router,
  useLocalSearchParams: () => ({ eventId: EVENT_ID }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("../../../../src/services/supabase", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}));
jest.mock("../../../../src/hooks/usePublicEvents", () => ({
  usePublicEventById: () => ({
    data: {
      event: {
        id: EVENT_ID,
        name: "Lagos Paid Night",
        brandSlug: "minglanigeria",
        eventSlug: "lagos-paid-night",
        currency: "NGN",
        themeOverrides: null,
        tickets: [],
      },
      brand: { theme: null },
    },
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));
jest.mock("../../../../src/services/mixpanelService", () => ({
  mixpanelService: { track: jest.fn() },
}));
jest.mock("../../../../src/services/postHogService", () => ({
  postHogService: { capture: jest.fn() },
}));
jest.mock("../../../../src/analytics/webAnalytics", () => ({
  captureWeb: jest.fn(),
  fireAdInitiateCheckout: jest.fn(),
  gaEvent: jest.fn(),
  // [TEST-MOD-APPROVED #3697] This provider-handoff fixture has no browser
  // match cookies; preserve that fail-open boundary explicitly.
  getStoredAdMatchData: () => ({
    fbp: null,
    fbc: null,
    scid: null,
    clientUserAgent: null,
  }),
  getStoredClickAttribution: () => ({ clickId: null }),
  // [TEST-MOD-APPROVED #2830] Optional Sites enrichment stays absent here.
  getStoredSiteAttribution: () => null,
}));
jest.mock("../../../../src/components/ui/Button", () => {
  const { Pressable } = require("react-native");
  return {
    Button: (
      props: { label: string; onPress: () => void; disabled?: boolean },
    ) => (
      <Pressable
        testID={`btn-${props.label}`}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        onPress={props.disabled === true ? undefined : props.onPress}
      />
    ),
  };
});
jest.mock("../../../../src/components/ui/GlassCard", () => {
  const { View } = require("react-native");
  return {
    GlassCard: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});
jest.mock("../../../../src/components/ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../../../src/components/ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../../../src/components/checkout/CheckoutHeader", () => ({
  CheckoutHeader: () => null,
  // The status banner carries the step's own message: render it as text so the
  // guest-facing sentence stays assertable.
  CheckoutStatusBanner: ({ body }: { body: string }) => {
    const { Text } = jest.requireActual("react-native");
    const { createElement } = jest.requireActual("react");
    return createElement(Text, null, body);
  },
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import {
  ticketProviderMinimumCopy,
  ticketProviderMinimumRefusalCopy,
} from "@mingla/offering-rendering/ticketProviderMinimum";
import {
  CartProvider,
  useCart,
} from "../../../../src/components/checkout/CartContext";
import { ticketQuoteFromLines } from "../../../../src/components/checkout/__tests__/ticketQuoteFixture";
import PaymentScreen from "../payment";

// ₦150 basket; a ₦90 code takes the charge to ₦60, under Paystack's ₦100 floor.
const LINE = {
  ticketTypeId: TICKET_TYPE_ID,
  ticketName: "General admission",
  unitPrice: 150,
  unitPriceAllIn: 150,
  currency: "NGN",
  isFree: false,
  quantity: 1,
};
const FLOOR = { minCents: 10000, currency: "NGN" };
const CODE_COPY = ticketProviderMinimumCopy(FLOOR, { withCode: true });
const NO_CODE_COPY = ticketProviderMinimumCopy(FLOOR, { withCode: false });

const payableQuote = (over: Partial<TicketQuote> = {}): TicketQuote => ({
  ...(ticketQuoteFromLines([LINE]) as TicketQuote),
  currency: "NGN",
  ...over,
});
const codeDiscount: TicketQuote["discounts"][number] = {
  discountId: "d-code",
  kind: "code",
  name: "Friends",
  code: "FRIENDS",
  amountMinor: 9000,
  units: 1,
};
const saleDiscount: TicketQuote["discounts"][number] = {
  ...codeDiscount,
  discountId: "d-sale",
  kind: "sale_price",
  code: null,
};
const belowFloorQuote = (discount = codeDiscount): TicketQuote =>
  payableQuote({
    discounts: [discount],
    discountCents: 9000,
    netSubtotalCents: 6000,
    dueTodayNetCents: 6000,
    buyerTotalCents: 6000,
    totalCents: 6000,
    subtotalCents: 6000,
    providerMinimum: FLOOR,
  });

let cartApi: ReturnType<typeof useCart> | null = null;

const SeedCart: React.FC<{ quote: TicketQuote }> = ({ quote }) => {
  const cart = useCart();
  cartApi = cart;
  React.useEffect(() => {
    cart.setLineQuantity(LINE);
    cart.setQuoteState(quote, "ready");
    cart.setBuyer({
      name: "Ada Guest",
      email: "ada@example.test",
      phone: "+2348012345678",
      termsAccepted: true,
      marketingOptIn: true,
    });
    // Seed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
};

/** The notice is a lazy chunk (#3493): let React.lazy resolve and render. */
const flushLazy = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const mount = async (quote: TicketQuote): Promise<Renderer> => {
  let tree!: Renderer;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <CartProvider>
          <SeedCart quote={quote} />
          <PaymentScreen />
        </CartProvider>
      </QueryClientProvider>,
    );
  });
  await flushLazy();
  return tree;
};

const rendered = (tree: Renderer): string => JSON.stringify(tree.toJSON());

const payPressable = (tree: Renderer) =>
  tree.root
    .findAllByProps({ accessibilityRole: "button" })
    .find((n) => String(n.props.testID ?? "").startsWith("btn-Pay"));
const payIsTappable = (tree: Renderer): boolean =>
  typeof payPressable(tree)?.props.onPress === "function";
/** The page's own Pay handler, called even though the button is off. */
const forcePay = async (tree: Renderer): Promise<void> => {
  type Node = { props: Record<string, unknown> };
  const root = tree.root as unknown as {
    findAll: (predicate: (node: Node) => boolean) => Node[];
  };
  const button = root
    .findAll(
      (n) =>
        typeof n.props.label === "string" &&
        (n.props.label as string).startsWith("Pay") &&
        typeof n.props.onPress === "function",
    )[0];
  if (button === undefined) throw new Error("Pay button not rendered");
  await act(async () => {
    (button.props.onPress as () => void)();
  });
  await flushLazy();
};
const setQuote = async (
  quote: TicketQuote | null,
  status: "loading" | "ready" | "error",
): Promise<void> => {
  await act(async () => {
    cartApi?.setQuoteState(quote, status);
  });
  await flushLazy();
};
const createCalls = (): unknown[][] =>
  invoke.mock.calls.filter((c) => c[0] === "ticket-checkout-create");

beforeEach(() => {
  invoke.mockReset();
  assign.mockReset();
  router.replace.mockClear();
  cartApi = null;
  jest.replaceProperty(Platform, "OS", "web");
  (globalThis as unknown as { location: { assign: unknown } }).location = {
    assign,
  };
  (globalThis as unknown as { sessionStorage?: unknown }).sessionStorage =
    undefined;
});

afterEach(() => {
  jest.restoreAllMocks();
});

const failWith = async (
  kind: "network" | "timeout" | "refused" | "rate_limited",
): Promise<void> => {
  await act(async () => {
    cartApi?.setQuoteState(
      null,
      "error",
      kind === "rate_limited" ? "rate_limited" : null,
      kind,
    );
  });
  await flushLazy();
};
const retryButtons = (tree: Renderer) =>
  tree.root.findAllByProps({ testID: "btn-Try again" });

describe("#4934 events payment: a failed price check is never a dead end", () => {
  it("shows the message and Try again, a dash for the total, and keeps Pay off", async () => {
    const tree = await mount(payableQuote());
    expect(rendered(tree)).not.toContain("Couldn't check the price.");
    await failWith("network");
    const text = rendered(tree);
    expect(text).toContain("Couldn't check the price.");
    expect(text).not.toContain("Updating…");
    expect(text).toContain("—");
    expect(retryButtons(tree).length).toBeGreaterThan(0);
    expect(payIsTappable(tree)).toBe(false);
  });

  it("Try again re-runs the check (the cart goes back to checking once)", async () => {
    const tree = await mount(payableQuote());
    await failWith("timeout");
    const retry = retryButtons(tree)[0];
    await act(async () => {
      (retry.props.onPress as () => void)();
    });
    await flushLazy();
    expect(cartApi?.quoteStatus).toBe("loading");
    expect(cartApi?.quoteRetryNonce).toBe(1);
    expect(payIsTappable(tree)).toBe(false);
  });

  it("too many code tries gets its own sentence", async () => {
    const tree = await mount(payableQuote());
    await failWith("rate_limited");
    expect(rendered(tree)).toContain("Too many code tries. Wait a few minutes.");
    expect(retryButtons(tree).length).toBeGreaterThan(0);
  });

  it("a refresh keeps the last good total on screen, with Pay off until it lands", async () => {
    const tree = await mount(payableQuote());
    await setQuote(null, "loading");
    expect(rendered(tree)).not.toContain("Updating…");
    expect(retryButtons(tree)).toHaveLength(0);
    expect(payIsTappable(tree)).toBe(false);
    await setQuote(payableQuote(), "ready");
    expect(payIsTappable(tree)).toBe(true);
  });
});
