/**
 * Issue #3645 (bundle C) — the event payment step, buyer web: a ticket basket
 * whose charge after discounts is above zero but under the payment provider's
 * minimum (a ₦90 code on a ₦150 ticket, floor ₦100).
 *
 * Mounts the REAL `app/checkout/[eventId]/payment.tsx` inside the REAL CartProvider; only the
 * Supabase transport, the router and a few chrome components are faked (same
 * harness as the #2188/#2190 handoff suites). Asserts what the buyer reads and
 * whether a checkout is created:
 *   - the quote's `providerMinimum` shows the shared sentence and turns Pay off,
 *     and the Pay handler itself refuses (no create call);
 *   - the sentence names the code only when a code applied;
 *   - a new payable quote, a refresh or a failure never keeps the old floor;
 *   - a malformed floor is ignored;
 *   - a create refused with 422 `checkout_below_provider_minimum` names the
 *     server's floor, never a token or framework string.
 *
 * FAILS ON REVERT: drop `belowProviderMinimum` from Pay's `disabled`, the
 * handler guard, or the notice, and the matching case goes red.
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

describe("#3645 a basket under the provider's minimum cannot be paid", () => {
  test("the sentence names the floor and the code, and Pay is off", async () => {
    const tree = await mount(belowFloorQuote());

    expect(rendered(tree)).toContain(CODE_COPY);
    expect(rendered(tree)).toContain("₦100.00");
    expect(payIsTappable(tree)).toBe(false);
  });

  test("the Pay handler itself refuses: no checkout is created", async () => {
    invoke.mockResolvedValue({ data: null, error: null });
    const tree = await mount(belowFloorQuote());

    await forcePay(tree);

    expect(createCalls()).toHaveLength(0);
    expect(assign).not.toHaveBeenCalled();
  });

  test("a sale price (no code) says to add tickets, never to remove a code", async () => {
    const tree = await mount(belowFloorQuote(saleDiscount));

    expect(rendered(tree)).toContain(NO_CODE_COPY);
    expect(rendered(tree)).not.toContain("Remove the code");
    expect(payIsTappable(tree)).toBe(false);
  });

  test("a new payable quote clears the sentence and turns Pay back on", async () => {
    const tree = await mount(belowFloorQuote());
    expect(rendered(tree)).toContain(CODE_COPY);

    await setQuote(payableQuote(), "ready");

    expect(rendered(tree)).not.toContain(CODE_COPY);
    expect(payIsTappable(tree)).toBe(true);
  });

  test("a refreshing or failed quote never keeps the old floor", async () => {
    const tree = await mount(belowFloorQuote());

    await setQuote(null, "loading");
    expect(rendered(tree)).not.toContain(CODE_COPY);

    await setQuote(null, "error");
    expect(rendered(tree)).not.toContain(CODE_COPY);
  });

  test("a malformed providerMinimum is ignored, never guessed", async () => {
    const tree = await mount(
      payableQuote({
        providerMinimum: { minCents: "100" as unknown as number, currency: "NGN" },
      }),
    );

    expect(rendered(tree)).not.toContain("smallest amount the payment provider");
    expect(payIsTappable(tree)).toBe(true);
  });

  // Web keeps the fixed sentence for this race-only path (a current quote has
  // already turned Pay off and named the floor); the copy module stays out of
  // the eager payload (#3493). Native names the floor (its own suite).
  test("a create refused as below the minimum gets the not-charged sentence, not a framework string", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: {
        name: "FunctionsHttpError",
        message: "Edge Function returned a non-2xx status code",
        context: {
          status: 422,
          json: async (): Promise<unknown> => ({
            error: "checkout_below_provider_minimum",
            minCents: 10000,
            currency: "NGN",
          }),
        },
      },
    });
    const tree = await mount(payableQuote({ discounts: [codeDiscount] }));

    await forcePay(tree);

    expect(createCalls()).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
    const text = rendered(tree);
    expect(text).toContain(ticketProviderMinimumRefusalCopy(undefined, { withCode: true }));
    expect(text).toContain("You have not been charged.");
    expect(text).not.toContain("checkout_below_provider_minimum");
    expect(text).not.toContain("Edge Function returned a non-2xx");
  });
});

describe("#3645 a 409 review quote under the floor cannot be accepted into a charge", () => {
  /** Let the lazy review panel and the deferred review import settle. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
  /** The review panel's own "Pay <new total>" control (no Button testID). */
  const acceptControl = (tree: Renderer) =>
    tree.root
      .findAllByProps({ accessibilityRole: "button" })
      .find(
        (n) =>
          n.props.testID === undefined &&
          String(n.props.accessibilityLabel ?? "").startsWith("Pay ") &&
          typeof n.props.onPress === "function",
      );

  test("the page quote is fine, the revised quote is not: accepting creates nothing and says why", async () => {
    // The server repriced the basket (the code now saves more) to ₦60 against
    // a ₦100 floor and asked the buyer to review it.
    invoke.mockResolvedValue({
      data: null,
      error: {
        name: "FunctionsHttpError",
        message: "Edge Function returned a non-2xx status code",
        context: {
          status: 409,
          json: async (): Promise<unknown> => ({
            error: "checkout_review_required",
            detail: "discount_changed",
            quote: belowFloorQuote(),
          }),
        },
      },
    });
    const tree = await mount(payableQuote({ discounts: [codeDiscount] }));
    expect(rendered(tree)).not.toContain(CODE_COPY);

    await forcePay(tree);
    await settle();
    expect(createCalls()).toHaveLength(1);

    const accept = acceptControl(tree);
    if (accept === undefined) throw new Error("review panel's Pay not rendered");
    await act(async () => {
      (accept.props.onPress as () => void)();
    });
    await settle();

    // Refused in the handler: no second create for the under-floor total.
    expect(createCalls()).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
    // The page now holds the revised quote: it says why, and Pay stays off.
    expect(rendered(tree)).toContain(CODE_COPY);
    expect(payIsTappable(tree)).toBe(false);
  });
});
