/**
 * issue #4934 — recovery from a failed price check, end to end at component
 * level: the REAL buyer screen under the REAL quote controller and cart, with
 * only `supabase.functions.invoke` (and the Sentry reporter) replaced. Same
 * harness as the reproduction suite beside it.
 *
 * One block per success criterion of the approved spec (with the conductor's
 * adjustment 1: a 10 s deadline per attempt and ONE quiet retry after 1 s, so
 * the worst case before the message is about 21 s), plus F-5 (the captured tap
 * on the greyed Continue) and adjustment 2 (a code the server called unknown is
 * not re-sent when the buyer commits a new email).
 *
 * INVARIANT issue-4934: a quote in status "error" always renders a retry
 * control; "Updating…" renders only while a request is in flight.
 */
jest.mock("../../../../src/components/checkout/intake/formRenderingPrimitives", () => ({
  CheckoutQuestionsStep: () => null,
  PurchaseFormHandoff: () => null,
}));

import React from "react";
import { Platform, Text } from "react-native";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";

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
// Records each field's props so a test can blur it the way a buyer does.
jest.mock("../../../../src/components/ui/Input", () => {
  const { View } = require("react-native");
  return {
    Input: (props: { accessibilityLabel?: string; onBlur?: () => void }) => (
      <View accessibilityLabel={props.accessibilityLabel} onBlur={props.onBlur} />
    ),
  };
});
const report = jest.fn();
jest.mock("../../../../src/diagnostics/reportNonFatal", () => ({
  reportNonFatal: (...args: unknown[]) => report(...args),
}));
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
  report.mockReset();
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

const paidQuote = (over: Record<string, unknown> = {}) => {
  const { ticketQuoteFromLines } = require("../../../../src/components/checkout/__tests__/ticketQuoteFixture");
  return { ...ticketQuoteFromLines([PAID_LINE]), ...over };
};
const answered = (over: Record<string, unknown> = {}) => ({ data: paidQuote(over), error: null });
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const signalOf = (call: unknown[]): AbortSignal | undefined =>
  (call[1] as { signal?: AbortSignal } | undefined)?.signal;
const bodyOf = (call: unknown[]): Record<string, unknown> =>
  (call[1] as { body: Record<string, unknown> }).body;
const pressRetry = async (screen: Renderer): Promise<void> => {
  const retry = readScreen(screen).retry;
  if (retry === null) throw new Error("no Try again on screen");
  await act(async () => {
    (retry.props.onPress as () => void)();
  });
};
const totalText = (screen: Renderer): string => screenText(screen);

describe("#4934 SC-1 a network failure becomes a message and Try again, fast", () => {
  it("one quiet retry after 1 s, then the message: exactly 2 requests", async () => {
    invoke.mockRejectedValue(new TypeError("Failed to fetch"));
    const screen = await mount();
    await advance(2_000);
    expect(quoteCalls()).toHaveLength(2);
    const seen = readScreen(screen);
    expect(seen.saysPriceCheckFailed).toBe(true);
    expect(seen.hasRetry).toBe(true);
    expect(seen.showsUpdating).toBe(false);
    expect(seen.continueDisabled).toBe(true);
    await advance(30_000);
    expect(quoteCalls()).toHaveLength(2);
  });
});

describe("#4934 SC-2 a quote that never answers stops at 10 s per attempt", () => {
  it("each attempt is aborted at its deadline; the message shows by about 21 s", async () => {
    invoke.mockImplementation(() => new Promise(() => undefined));
    const screen = await mount();
    await advance(10_000);
    expect(quoteCalls()).toHaveLength(1);
    expect(signalOf(quoteCalls()[0])?.aborted).toBe(false);
    await advance(500); // the first attempt started after the 300 ms debounce
    expect(signalOf(quoteCalls()[0])?.aborted).toBe(true);
    await advance(1_500); // 1 s back-off, then the quiet retry
    expect(quoteCalls()).toHaveLength(2);
    await advance(8_000); // ~20 s in: the retry is still inside its 10 s
    expect(readScreen(screen).saysPriceCheckFailed).toBe(false);
    expect(readScreen(screen).showsUpdating).toBe(true);
    await advance(2_000); // ~22 s in
    expect(signalOf(quoteCalls()[1])?.aborted).toBe(true);
    const seen = readScreen(screen);
    expect(seen.saysPriceCheckFailed).toBe(true);
    expect(seen.hasRetry).toBe(true);
    expect(seen.showsUpdating).toBe(false);
    expect(quoteCalls()).toHaveLength(2);
  });
});

describe("#4934 SC-3 too many code tries", () => {
  it("says so, offers Try again, and never retries quietly (1 request)", async () => {
    invoke.mockResolvedValue(httpRefusal(429, { error: "rate_limited", detail: "code_attempts" }));
    const screen = await mount();
    await advance(30_000);
    expect(quoteCalls()).toHaveLength(1);
    expect(screenText(screen)).toContain("Too many code tries. Wait a few minutes.");
    expect(readScreen(screen).hasRetry).toBe(true);
    expect(cartHandle!.quoteFailure).toBe("rate_limited");
  });
});

describe("#4934 SC-4 a refused quote", () => {
  it.each([400, 403, 409])("a %i shows the message and Try again, with no quiet retry", async (status) => {
    invoke.mockResolvedValue(httpRefusal(status, { error: "invalid_request" }));
    const screen = await mount();
    await advance(30_000);
    expect(quoteCalls()).toHaveLength(1);
    const seen = readScreen(screen);
    expect(seen.saysPriceCheckFailed).toBe(true);
    expect(seen.hasRetry).toBe(true);
    expect(seen.showsUpdating).toBe(false);
  });
});

describe("#4934 SC-5 Try again", () => {
  it("a double tap sends exactly one request; success enables Continue", async () => {
    invoke.mockResolvedValue(httpRefusal(400, { error: "invalid_request" }));
    const screen = await mount();
    await advance(2_000);
    expect(quoteCalls()).toHaveLength(1);
    const pending = deferred();
    invoke.mockImplementation(() => pending.promise);
    const retry = readScreen(screen).retry!;
    await act(async () => {
      (retry.props.onPress as () => void)();
      (retry.props.onPress as () => void)();
    });
    await advance(500);
    // A second tap while the retry runs: the button is busy and does nothing.
    const busy = readScreen(screen).retry;
    if (busy !== null) {
      await act(async () => {
        (busy.props.onPress as () => void)();
      });
    }
    await advance(500);
    expect(quoteCalls()).toHaveLength(2);
    await act(async () => {
      pending.resolve(answered());
    });
    await advance(500);
    const seen = readScreen(screen);
    expect(seen.continueDisabled).toBe(false);
    expect(seen.saysPriceCheckFailed).toBe(false);
    expect(quoteCalls()).toHaveLength(2);
  });
});

describe("#4934 SC-6 back online", () => {
  afterEach(() => onlineManager.setOnline(true));
  it("re-checks the price by itself when the connection returns", async () => {
    invoke.mockRejectedValue(new TypeError("Failed to fetch"));
    const screen = await mount();
    await advance(3_000);
    expect(readScreen(screen).saysPriceCheckFailed).toBe(true);
    const before = quoteCalls().length;
    invoke.mockResolvedValue(answered());
    await act(async () => {
      onlineManager.setOnline(false);
    });
    await act(async () => {
      onlineManager.setOnline(true);
    });
    await advance(1_000);
    expect(quoteCalls().length).toBe(before + 1);
    expect(readScreen(screen).continueDisabled).toBe(false);
  });
});

describe("#4934 SC-7 a refresh keeps the last good total", () => {
  it("shows the held amount (never 'Updating…') and keeps Continue off until the new quote", async () => {
    invoke.mockResolvedValue(answered());
    const screen = await mount();
    await advance(1_000);
    expect(readScreen(screen).continueDisabled).toBe(false);
    const goodTotal = totalText(screen).match(/₦[\d,.]+/)?.[0];
    expect(goodTotal).toBeDefined();
    const pending = deferred();
    invoke.mockImplementation(() => pending.promise);
    await act(async () => {
      cartHandle!.setBuyer({ email: "ada.new@example.test" });
      cartHandle!.commitQuoteContact();
    });
    await advance(500);
    expect(cartHandle!.quoteStatus).toBe("loading");
    const seen = readScreen(screen);
    expect(seen.showsUpdating).toBe(false);
    expect(totalText(screen)).toContain(goodTotal!);
    expect(seen.continueDisabled).toBe(true);
    await act(async () => {
      pending.resolve(answered());
    });
    await advance(500);
    expect(readScreen(screen).continueDisabled).toBe(false);
  });
});

describe("#4934 SC-8 typing does not re-check the price; leaving the field does", () => {
  const blur = async (screen: Renderer, label: string): Promise<void> => {
    const field = screen.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onBlur === "function",
    )[0];
    if (field === undefined) throw new Error(`no field ${label}`);
    await act(async () => {
      (field.props.onBlur as () => void)();
    });
  };
  it("0 requests while typing, exactly 1 when the email field blurs with a new valid value", async () => {
    invoke.mockResolvedValue(answered());
    const screen = await mount("", "+2348012345678");
    await advance(1_000);
    const settled = quoteCalls().length;
    for (const partial of ["a", "ad", "ada", "ada@", "ada@ex", "ada@example.test"]) {
      await act(async () => {
        cartHandle!.setBuyer({ email: partial });
      });
      await advance(500);
    }
    expect(quoteCalls().length - settled).toBe(0);
    await blur(screen, "Email address, required");
    await advance(1_000);
    expect(quoteCalls().length - settled).toBe(1);
    expect((bodyOf(quoteCalls()[quoteCalls().length - 1]).buyer as { email: string }).email).toBe(
      "ada@example.test",
    );
    // Blurring again with nothing changed sends nothing.
    await blur(screen, "Email address, required");
    await advance(1_000);
    expect(quoteCalls().length - settled).toBe(1);
  });
});

describe("#4934 SC-9 every failed check is reported once, with no personal data", () => {
  const ALLOWED = ["kind", "status", "code", "surface", "eventId", "attempts", "timedOut"];
  it("one report per failed fetch; extra holds only allowlisted keys", async () => {
    invoke.mockResolvedValue(httpRefusal(429, { error: "rate_limited", detail: "code_attempts" }));
    const screen = await mount("ada@example.test", "+2348012345678");
    await act(async () => cartHandle!.commitQuoteContact());
    await advance(3_000);
    expect(report).toHaveBeenCalledTimes(1);
    await advance(5_000);
    expect(report).toHaveBeenCalledTimes(1);
    await pressRetry(screen);
    await advance(3_000);
    expect(report).toHaveBeenCalledTimes(2);
    for (const [scope, , extra, fingerprint] of report.mock.calls) {
      expect(scope).toBe("checkout_quote");
      expect(ALLOWED).toEqual(expect.arrayContaining(Object.keys(extra as object)));
      const text = JSON.stringify(extra);
      expect(text).not.toContain("@");
      expect(text).not.toContain("+234");
      expect(text).not.toContain("Ada");
      expect(fingerprint).toEqual(["checkout-quote-failure", "rate_limited"]);
    }
    expect(report.mock.calls[0][2]).toMatchObject({ kind: "rate_limited", status: 429, code: "rate_limited" });
  });
});

describe("#4934 SC-10 a refused extra keeps its own copy and link", () => {
  it("shows the #3281 message, not the price-check notice", async () => {
    invoke.mockResolvedValue(
      httpRefusal(409, { error: "checkout_quote_failed", detail: "extras_sold_out" }),
    );
    const screen = await mount();
    await advance(3_000);
    expect(cartHandle!.quoteFailure).toBe("extras");
    expect(screen.root.findAllByProps({ testID: "issue-3281-extras-changed" }).length).toBeGreaterThan(0);
    expect(readScreen(screen).saysPriceCheckFailed).toBe(false);
    expect(quoteCalls()).toHaveLength(1);
  });
});

describe("#4934 F-5 a tap on the greyed Continue is never dead", () => {
  it("with fields valid and terms ticked, a tap after a failure retries the price", async () => {
    invoke.mockResolvedValue(httpRefusal(400, { error: "invalid_request" }));
    const screen = await mount();
    await advance(2_000);
    expect(quoteCalls()).toHaveLength(1);
    const overlay = screen.root.findAll(
      (n) =>
        n.props.accessibilityLabel === "Continue to payment" &&
        typeof n.props.onPress === "function" &&
        n.props.testID === undefined,
    )[0];
    expect(overlay).toBeDefined();
    invoke.mockResolvedValue(answered());
    await act(async () => {
      (overlay!.props.onPress as () => void)();
    });
    await advance(1_000);
    expect(quoteCalls()).toHaveLength(2);
    expect(readScreen(screen).continueDisabled).toBe(false);
  });
});

describe("#4934 adjustment 2: a code the server called unknown is not re-sent", () => {
  it("committing a new email drops the unknown code before the re-check", async () => {
    invoke.mockResolvedValue(
      answered({
        codeOutcome: { status: "rejected", reason: "not_found", required: null, with: null, replaced: [] },
      }),
    );
    await mount("", "+2348012345678");
    await act(async () => cartHandle!.setDiscountCode("WRONG1"));
    await advance(1_500);
    const withCode = quoteCalls().filter((c) => bodyOf(c).discountCode === "WRONG1").length;
    expect(withCode).toBeGreaterThanOrEqual(1);
    invoke.mockResolvedValue(answered());
    for (const email of ["ada@example.test", "ada@example.org", "ada@example.net"]) {
      await act(async () => {
        cartHandle!.setBuyer({ email });
        cartHandle!.commitQuoteContact();
      });
      await advance(1_000);
    }
    expect(quoteCalls().filter((c) => bodyOf(c).discountCode === "WRONG1")).toHaveLength(withCode);
    expect(cartHandle!.discountCode).toBeNull();
  });

  it("a code the server applied is kept when the contact changes", async () => {
    invoke.mockResolvedValue(
      answered({
        codeOutcome: { status: "applied", reason: null, required: null, with: null, replaced: [] },
      }),
    );
    await mount("", "+2348012345678");
    await act(async () => cartHandle!.setDiscountCode("FRIENDS"));
    await advance(1_500);
    await act(async () => {
      cartHandle!.setBuyer({ email: "ada@example.test" });
      cartHandle!.commitQuoteContact();
    });
    await advance(1_000);
    expect(cartHandle!.discountCode).toBe("FRIENDS");
    expect(bodyOf(quoteCalls()[quoteCalls().length - 1]).discountCode).toBe("FRIENDS");
  });
});

describe("#4934 adversarial", () => {
  it("a hang, then the quiet retry answers: no message, Continue on", async () => {
    invoke.mockImplementationOnce(() => new Promise(() => undefined)).mockResolvedValue(answered());
    const screen = await mount();
    await advance(13_000);
    const seen = readScreen(screen);
    expect(seen.saysPriceCheckFailed).toBe(false);
    expect(seen.continueDisabled).toBe(false);
    expect(quoteCalls()).toHaveLength(2);
  });

  it("after a failure, changing the order re-checks with no tap", async () => {
    invoke.mockResolvedValue(httpRefusal(400, { error: "invalid_request" }));
    const screen = await mount();
    await advance(2_000);
    expect(readScreen(screen).saysPriceCheckFailed).toBe(true);
    invoke.mockResolvedValue(answered());
    await act(async () => cartHandle!.setLineQuantity({ ...PAID_LINE, quantity: 2 }));
    await advance(1_000);
    expect(readScreen(screen).saysPriceCheckFailed).toBe(false);
    expect(cartHandle!.quoteStatus).toBe("ready");
  });
});
