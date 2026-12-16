/**
 * issue #4934 — buyers stuck on "Updating…" with Continue greyed out.
 *
 * FAILING REPRODUCTION (component level). Written before the fix, kept for the
 * fix to turn green. It renders the REAL buyer screen ("Your details") under the
 * REAL quote controller (`TicketQuoteController` -> `useTicketQuote` ->
 * `quoteTicketCheckout` -> `invokeTicketCheckoutRequest`), with only the
 * network (`supabase.functions.invoke`) replaced. Name, email and phone are
 * filled and terms are ticked, as in the buyer's screenshot.
 *
 * What it proves on main (d095fbaf57):
 *  (a) a quote that REJECTS (network failure) leaves the bottom total on
 *      "Updating…", Continue disabled, no message and no retry;
 *  (b) a quote that HANGS has no client deadline: 30 s later the screen still
 *      says "Updating…" and nothing can recover it;
 *  (c) a 429 (too many discount-code tries) lands in the same dead end;
 *  (d) typing an email that is not yet valid re-runs the quote on every pause,
 *      although the request sends the same placeholder contact every time.
 *
 * Confidence: proven at component level; the real-browser click-through is
 * pending (the tester runs it after the fix), so the UI level is "suspected".
 */
jest.mock("../../../../src/components/checkout/intake/formRenderingPrimitives", () => ({
  CheckoutQuestionsStep: () => null,
  PurchaseFormHandoff: () => null,
}));

import React from "react";
import { Platform, Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

type Node = {
  props: Record<string, unknown>;
  type: unknown;
  children: Array<Node | string>;
};
type Renderer = {
  root: {
    findAllByProps: (props: Record<string, unknown>) => Node[];
    findAllByType: (type: unknown) => Node[];
    findAll: (predicate: (node: Node) => boolean) => Node[];
  };
  unmount: () => void;
};
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "49340000-0000-4000-8000-000000000001";
const TICKET_TYPE_ID = "49340000-0000-4000-8000-000000000002";

const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
const invoke = jest.fn();

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: { EXPO_PUBLIC_MINGLA_BUSINESS_WEB_URL: "https://host.usemingla.com" },
    },
  },
}));
jest.mock(
  "react-native-svg",
  () => ({ __esModule: true, default: () => null, Path: () => null, Circle: () => null }),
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
        name: "Harmattan Club Test Night",
        brandSlug: "harmattan-club",
        eventSlug: "test-night",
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
jest.mock("../../../../src/services/consentService", () => ({
  recordConsent: jest.fn(async () => ({ ok: true })),
}));
jest.mock("../../../../src/analytics/webAnalytics", () => ({
  captureWeb: jest.fn(),
  fireAdInitiateCheckout: jest.fn(),
  gaEvent: jest.fn(),
  getStoredAdMatchData: () => ({ fbp: null, fbc: null, scid: null, clientUserAgent: null }),
  getStoredClickAttribution: () => ({ clickId: null }),
  getStoredSiteAttribution: () => null,
}));
jest.mock("@mingla/phone-input", () => ({
  PhoneInput: () => null,
  COUNTRIES: [{ code: "NG", dialCode: "+234" }],
  getCountryByCode: () => ({ dialCode: "+234" }),
}));
jest.mock("../../../../src/wrappers/SmartScrollView", () => {
  const { View } = require("react-native");
  return { ScrollView: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});
jest.mock("../../../../src/wrappers/useKeyboardIsVisible", () => ({
  useKeyboardIsVisible: () => false,
}));
jest.mock("../../../../src/components/ui/Button", () => {
  const { Pressable } = require("react-native");
  return {
    Button: (props: { label: string; onPress: () => void; disabled?: boolean }) => (
      <Pressable
        testID={`btn-${props.label}`}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        accessibilityState={{ disabled: props.disabled === true }}
        onPress={props.disabled === true ? undefined : props.onPress}
      />
    ),
  };
});
jest.mock("../../../../src/components/ui/GlassCard", () => {
  const { View } = require("react-native");
  return { GlassCard: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});
jest.mock("../../../../src/components/ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../../../src/components/ui/Input", () => ({ Input: () => null }));
jest.mock("../../../../src/components/checkout/CheckoutHeader", () => ({
  CheckoutHeader: () => null,
}));
jest.mock("../../../../src/components/checkout/ConsentTermsSheet", () => ({
  ConsentTermsSheet: () => null,
}));

import {
  CartProvider,
  useCart,
} from "../../../../src/components/checkout/CartContext";
import { TicketQuoteController } from "../../../../src/components/checkout/TicketQuoteController";
import BuyerScreen from "../buyer";

const PAID_LINE = {
  ticketTypeId: TICKET_TYPE_ID,
  ticketName: "General admission",
  unitPrice: 5000,
  unitPriceAllIn: 5000,
  currency: "NGN",
  isFree: false,
  quantity: 1,
};

type CartHandle = ReturnType<typeof useCart>;
let cartHandle: CartHandle | null = null;

/** Seeds the cart as the funnel does: one paid line, details filled, terms ticked. */
const SeedCart: React.FC<{ email: string; phone: string }> = ({ email, phone }) => {
  const cart = useCart();
  cartHandle = cart;
  React.useEffect(() => {
    cart.setLineQuantity(PAID_LINE);
    cart.setBuyer({
      name: "Ada Guest",
      email,
      phone,
      termsAccepted: true,
      marketingOptIn: false,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
};

const quoteCalls = (): unknown[][] =>
  invoke.mock.calls.filter(
    (c) =>
      c[0] === "ticket-checkout-create" &&
      (c[1] as { body?: { mode?: unknown } } | undefined)?.body?.mode === "quote",
  );

/** A supabase-js FunctionsHttpError-shaped refusal with a JSON body. */
const httpRefusal = (status: number, body: Record<string, unknown>) => ({
  data: null,
  error: {
    name: "FunctionsHttpError",
    message: "Edge Function returned a non-2xx status code",
    context: { status, json: async () => body },
  },
});

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const screenText = (tree: Renderer): string =>
  tree.root.findAllByType(Text).map(textOf).join(" | ");

/** What the guest can see and do at the bottom of "Your details". */
const readScreen = (tree: Renderer) => {
  const text = screenText(tree);
  const continueButton = tree.root
    .findAll(
      (n) =>
        typeof n.props.testID === "string" &&
        (n.props.testID as string).startsWith("btn-") &&
        /continue|pay/i.test(n.props.testID as string),
    )
    .find((n) => n.props.accessibilityState !== undefined);
  const retry = tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === "button" &&
      typeof n.props.onPress === "function" &&
      /try again/i.test(
        String(n.props.accessibilityLabel ?? "") + " " + textOf(n),
      ),
  );
  return {
    showsUpdating: text.includes("Updating…"),
    continueDisabled:
      (continueButton?.props.accessibilityState as { disabled?: boolean } | undefined)
        ?.disabled ?? null,
    saysPriceCheckFailed: /couldn.t check the price/i.test(text),
    hasRetry: retry.length > 0,
    retry: retry[0] ?? null,
  };
};

let tree: Renderer | null = null;
let queryClient: QueryClient;

const mount = async (email = "ada@example.test", phone = "+2348012345678") => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: false } },
  });
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={queryClient}>
        <CartProvider>
          <TicketQuoteController eventId={EVENT_ID} />
          <SeedCart email={email} phone={phone} />
          <BuyerScreen />
        </CartProvider>
      </QueryClientProvider>,
    );
  });
  return tree as unknown as Renderer;
};

const advance = async (ms: number): Promise<void> => {
  // Step in small slices so debounce, retry back-off and promise chains all run.
  const step = 250;
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    await act(async () => {
      jest.advanceTimersByTime(Math.min(step, ms - elapsed));
    });
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  invoke.mockReset();
  router.replace.mockClear();
  router.push.mockClear();
  cartHandle = null;
  jest.replaceProperty(Platform, "OS", "web");
});

afterEach(async () => {
  if (tree !== null) {
    const mounted = tree;
    tree = null;
    await act(async () => mounted.unmount());
  }
  queryClient?.clear();
  jest.useRealTimers();
});

/** The contract the fix must meet, read off the live screen. */
const RECOVERABLE_ERROR = {
  showsUpdating: false,
  continueDisabled: true,
  saysPriceCheckFailed: true,
  hasRetry: true,
};

describe("#4934 harness control (passes on main)", () => {
  it("a quote that answers clears 'Updating…' and enables Continue", async () => {
    const { ticketQuoteFromLines } = require("../../../../src/components/checkout/__tests__/ticketQuoteFixture");
    invoke.mockResolvedValue({ data: ticketQuoteFromLines([PAID_LINE]), error: null });
    const screen = await mount();
    await advance(2_000);
    expect(quoteCalls().length).toBeGreaterThanOrEqual(1);
    expect(cartHandle!.quoteStatus).toBe("ready");
    const seen = readScreen(screen);
    expect(seen.showsUpdating).toBe(false);
    expect(seen.continueDisabled).toBe(false);
  });
});

describe("#4934 a failed price check must not be a dead end", () => {
  it("(a) a network failure shows what happened and a retry, not 'Updating…'", async () => {
    invoke.mockRejectedValue(new TypeError("Failed to fetch"));
    const screen = await mount();
    // Debounce 300 ms + first try + React Query's own retry + any quiet
    // back-off the fix adds: 30 s is far beyond all of it.
    await advance(30_000);

    // The price check ran and FAILED: the cart holds status "error", yet the
    // screen below still reads "Updating…".
    expect(quoteCalls().length).toBeGreaterThanOrEqual(2);
    expect(cartHandle!.quoteStatus).toBe("error");
    const seen = readScreen(screen);
    expect({
      showsUpdating: seen.showsUpdating,
      continueDisabled: seen.continueDisabled,
      saysPriceCheckFailed: seen.saysPriceCheckFailed,
      hasRetry: seen.hasRetry,
    }).toEqual(RECOVERABLE_ERROR);
  });

  it("(a2) tapping retry after the network returns prices the order and enables Continue", async () => {
    invoke.mockRejectedValue(new TypeError("Failed to fetch"));
    const screen = await mount();
    await advance(30_000);
    const before = readScreen(screen);
    expect(before.hasRetry).toBe(true);

    const { ticketQuoteFromLines } = require("../../../../src/components/checkout/__tests__/ticketQuoteFixture");
    invoke.mockResolvedValue({ data: ticketQuoteFromLines([PAID_LINE]), error: null });
    await act(async () => {
      (before.retry!.props.onPress as () => void)();
    });
    await advance(2_000);

    const after = readScreen(screen);
    expect(after.showsUpdating).toBe(false);
    expect(after.continueDisabled).toBe(false);
  });

  it("(b) a quote that never answers turns into the same error within the client deadline", async () => {
    invoke.mockImplementation(() => new Promise(() => undefined));
    const screen = await mount();
    // Spec: client deadline 15 s per attempt; 30 s covers deadline + retry window.
    await advance(45_000);

    const seen = readScreen(screen);
    expect({
      showsUpdating: seen.showsUpdating,
      continueDisabled: seen.continueDisabled,
      saysPriceCheckFailed: seen.saysPriceCheckFailed,
      hasRetry: seen.hasRetry,
    }).toEqual(RECOVERABLE_ERROR);
  });

  it("(c) a 429 (too many code tries) is not shown as 'Updating…'", async () => {
    invoke.mockResolvedValue(
      httpRefusal(429, { error: "rate_limited", detail: "code_attempts" }),
    );
    const screen = await mount();
    await advance(30_000);

    expect(cartHandle!.quoteStatus).toBe("error");
    expect(cartHandle!.quoteErrorCode).toBe("rate_limited");
    const seen = readScreen(screen);
    expect(seen.showsUpdating).toBe(false);
    expect(seen.continueDisabled).toBe(true);
    // The guest is told something actionable, and can retry later.
    expect(seen.hasRetry).toBe(true);
  });

  it("(d) typing an email that is not yet valid does not re-run the price check", async () => {
    const { ticketQuoteFromLines } = require("../../../../src/components/checkout/__tests__/ticketQuoteFixture");
    invoke.mockResolvedValue({ data: ticketQuoteFromLines([PAID_LINE]), error: null });
    await mount("", "+2348012345678");
    await advance(2_000);
    const settled = quoteCalls().length;
    expect(settled).toBeGreaterThanOrEqual(1);

    // A guest typing with short pauses (each over the 300 ms debounce).
    for (const partial of ["a", "ad", "ada", "ada@", "ada@e", "ada@ex"]) {
      await act(async () => {
        cartHandle!.setBuyer({ email: partial });
      });
      await advance(500);
    }

    // Every one of these sends the same placeholder contact to the server, so
    // none of them can change the price.
    expect(quoteCalls().length - settled).toBe(0);
  });
});
