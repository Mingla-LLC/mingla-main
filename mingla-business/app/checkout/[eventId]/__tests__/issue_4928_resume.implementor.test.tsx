/**
 * #4928 S2 — Finish booking (SC-D1, SC-D2, SC-D3), mounting the REAL cart step and Your details.
 *
 *   D1  a valid link restores the cart (priced from today's event, never the token), the date, the
 *       details and the host's code; it leaves the address bar clean, opens Your details with the
 *       welcome-back banner, and one Continue tap reaches payment.
 *   D2  sold out: the existing waitlist sheet opens with name and email carried over.
 *   D3  an expired, paid or tampered token opens the normal checkout: no banner, no details.
 *   X   a link for event A opened on event B's address never fills B with A's details.
 *   S3  (carried from the S2 retest) fewer seats left than the cart: only what can be bought is
 *       restored and the banner says so; on arrival the token leaves through the router alone, so
 *       the address does not flip back and forth.
 *
 * FAILS-ON-REVERT: drop the `planResumeRestore` call's restore branch in index.tsx (or the
 * `rememberResumeWelcome` line) and D1 goes red; drop `initialName`/`initialEmail` from
 * JoinWaitlistSheet and D2 goes red; trust `answer.eventId` without comparing it to the route and X
 * goes red.
 */
jest.mock("../../../../src/components/checkout/intake/formRenderingPrimitives", () => ({
  CheckoutQuestionsStep: () => null,
  PurchaseFormHandoff: () => null,
}));

import React from "react";
import { Platform } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { props: Record<string, unknown>; children: Array<Node | string> };
const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
type Renderer = {
  root: { findAllByProps: (p: Record<string, unknown>) => Node[] };
  unmount: () => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "49280000-0000-4000-8000-000000000001";
const OTHER_EVENT_ID = "49280000-0000-4000-8000-0000000000ff";
const TICKET_ID = "49280000-0000-4000-8000-000000000002";
// A fake resume token: it only has to match RESUME_TOKEN_RE (32 to 200 of [A-Za-z0-9_-]).
const TOKEN = "test-resume-token-aaaaaaaaaaaaaaaaaaaaaaaa";

const PAID_TIER = {
  id: TICKET_ID,
  name: "General",
  priceGbp: 25000,
  priceAllInGbp: 26375,
  currency: "NGN",
  capacity: 40,
  isFree: false,
  isUnlimited: false,
  visibility: "public",
  displayOrder: 0,
  availableAt: "online",
  saleStartAt: null,
  saleEndAt: null,
  waitlistEnabled: true,
  maxPurchaseQty: 6,
};

const EVENT = {
  id: EVENT_ID,
  name: "Harmattan Club Rooftop Supper",
  brandSlug: "harmattan-club",
  eventSlug: "rooftop-supper",
  currency: "NGN",
  themeOverrides: null,
  tickets: [PAID_TIER],
  coverHue: 24,
  coverMediaUrl: null,
  coverMediaType: null,
  status: "scheduled",
  endedAt: null,
  cancelledAt: null,
  whenMode: "single",
  date: "2099-09-12",
  doorsOpen: "19:00",
  endsAt: "23:00",
  masterStartAtUtc: "2099-09-12T18:00:00+00:00",
  masterEndAtUtc: "2099-09-12T22:00:00+00:00",
  timezone: "Africa/Lagos",
  recurrenceRule: null,
  multiDates: null,
};
const TERMINAL_SOURCE = {
  kind: "occurrences" as const,
  value: [
    {
      id: "occ-4928",
      startAt: "2099-09-12T18:00:00+00:00",
      endAt: "2099-09-12T22:00:00+00:00",
      timezone: "Africa/Lagos",
      isMaster: true,
    },
  ],
};

const VALID_ANSWER = {
  expired: false,
  eventId: EVENT_ID,
  eventDateId: null,
  // The server's cart carries ids and quantities only; a price here must be ignored.
  cart: { lines: [{ ticket_type_id: TICKET_ID, qty: 2, unit_price: 1 }], event_date_ids: [] },
  name: "Tolu Adeyemi",
  email: "tolu@example.test",
  phone: "+2348031234567",
  phoneCountry: "NG",
  discountCode: "SUPPER10",
};

let routeParams: Record<string, string> = { eventId: EVENT_ID };
let tickets: unknown[] = [PAID_TIER];
// The router keeps its own copy of the params (expo-router writes it back to the URL), so a token
// is gone only when the router's params lose it: setParams with undefined drops a key.
const router = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => false),
  setParams: jest.fn((next: Record<string, string | undefined>) => {
    const merged: Record<string, string> = { ...routeParams };
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) delete merged[key];
      else merged[key] = value;
    }
    routeParams = merged;
  }),
};
const invoke = jest.fn();
let waitlistProps: Record<string, unknown> | null = null;

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    expoConfig: { extra: { EXPO_PUBLIC_MINGLA_BUSINESS_WEB_URL: "https://host.usemingla.com" } },
  },
}));
jest.mock("expo-router", () => ({
  useRouter: () => router,
  useLocalSearchParams: () => routeParams,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock(
  "react-native-svg",
  () => ({ __esModule: true, default: () => null, Path: () => null, Circle: () => null }),
  { virtual: true },
);
jest.mock("../../../../src/services/supabase", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => invoke(...args) },
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  },
}));
jest.mock("../../../../src/hooks/usePublicEvents", () => ({
  usePublicEventById: () => ({
    data: {
      event: { ...EVENT, tickets },
      brand: { displayName: "Harmattan Club", theme: null },
      occurrences: [],
      multiDatePricingMode: "per_day",
      terminalSource: TERMINAL_SOURCE,
    },
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));
jest.mock("../../../../src/services/consentService", () => ({
  recordConsent: jest.fn(() => Promise.resolve({ ok: true })),
}));
jest.mock("../../../../src/analytics/webAnalytics", () => ({
  captureWeb: jest.fn(),
  fireAdInitiateCheckout: jest.fn(),
  gaEvent: jest.fn(),
  getStoredAdMatchData: () => ({ fbp: null, fbc: null, scid: null, clientUserAgent: null }),
  getStoredClickAttribution: () => ({ clickId: null }),
  getStoredSiteAttribution: () => null,
}));
jest.mock("@mingla/offering-rendering", () => ({
  ...jest.requireActual("../../../../__manual_mocks__/offering-rendering.js"),
  ...jest.requireActual("../../../../../packages/offering-rendering/eventAcquisitionLifecycle"),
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
jest.mock("../../../../src/components/buyer/BuyerConnectionNotice", () => ({
  BuyerConnectionNotice: () => null,
  preloadBuyerConnectionNotice: () => undefined,
}));
jest.mock("../../../../src/components/ui/EventCoverMedia", () => ({ EventCoverMedia: () => null }));
jest.mock("../../../../src/components/ui/EmptyState", () => ({ EmptyState: () => null }));
jest.mock("../../../../src/components/ui/Button", () => {
  const { Pressable } = require("react-native");
  return {
    Button: (props: { label: string; onPress?: () => void; disabled?: boolean }) => (
      <Pressable
        testID={`btn-${props.label}`}
        accessibilityLabel={props.label}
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
jest.mock("../../../../src/components/checkout/CheckoutHeader", () => ({ CheckoutHeader: () => null }));
jest.mock("../../../../src/components/checkout/ConsentTermsSheet", () => ({ ConsentTermsSheet: () => null }));
jest.mock("../../../../src/components/checkout/QuantityRow", () => ({ QuantityRow: () => null }));
jest.mock("../../../../src/components/waitlist/JoinWaitlistSheet", () => ({
  JoinWaitlistSheet: (props: Record<string, unknown>) => {
    waitlistProps = props;
    return null;
  },
}));

import {
  CartProvider,
  useCart,
  type CartState,
} from "../../../../src/components/checkout/CartContext";
import { ticketQuoteFromLines } from "../../../../src/components/checkout/__tests__/ticketQuoteFixture";
import {
  forgetResumeWelcome,
  readResumeWelcome,
} from "../../../../src/services/unfinishedCheckoutService";
import {
  parseResumeAnswer,
  planResumeRestore,
  rememberResumeWelcome,
} from "../../../../src/services/unfinishedResumeService";
import CartScreen from "../index";
import BuyerScreen from "../buyer";

let cartSnapshot: CartState | null = null;
const CartProbe: React.FC = () => {
  cartSnapshot = useCart();
  return null;
};

const resumeCalls = (): unknown[] =>
  invoke.mock.calls.filter(
    (c) => c[0] === "unfinished-checkout" && (c[1] as { body: { action: string } }).body.action === "resume",
  );

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const mountCart = async (): Promise<Renderer> => {
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(
      <CartProvider>
        <CartScreen />
        <CartProbe />
      </CartProvider>,
    );
  });
  await flush();
  return tree;
};

const replaceState = jest.fn();

beforeEach(() => {
  invoke.mockReset();
  router.replace.mockClear();
  router.push.mockClear();
  router.setParams.mockClear();
  replaceState.mockClear();
  waitlistProps = null;
  cartSnapshot = null;
  tickets = [PAID_TIER];
  forgetResumeWelcome(EVENT_ID);
  routeParams = { eventId: EVENT_ID, resume: TOKEN, code: "IGNOREDCODE" };
  jest.replaceProperty(Platform, "OS", "web");
  (globalThis as { window?: unknown }).window = {
    history: { state: { k: 1 }, replaceState },
    location: { pathname: `/checkout/${EVENT_ID}` },
  };
});

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe("#4928 S2 — Finish booking on the cart step", () => {
  test("D1 a valid link restores cart, date, details and code; strips the token; opens Your details", async () => {
    invoke.mockResolvedValue({ data: VALID_ANSWER, error: null });
    const tree = await mountCart();

    expect(resumeCalls()).toHaveLength(1);
    expect((resumeCalls()[0] as unknown[])[1]).toEqual({ body: { action: "resume", token: TOKEN } });
    // The token leaves the address bar.
    expect(replaceState).toHaveBeenCalledWith({ k: 1 }, "", `/checkout/${EVENT_ID}`);

    const cart = cartSnapshot as CartState;
    expect(cart.lines).toHaveLength(1);
    // Priced from today's public ticket, never from the token's cart.
    expect(cart.lines[0]).toEqual(
      expect.objectContaining({ ticketTypeId: TICKET_ID, quantity: 2, unitPrice: 25000, unitPriceAllIn: 26375 }),
    );
    expect(cart.buyer).toEqual(
      expect.objectContaining({ name: "Tolu Adeyemi", email: "tolu@example.test", phone: "+2348031234567" }),
    );
    // The host's code from the reminder wins over a typed ?code=.
    expect(cart.discountCode).toBe("SUPPER10");
    expect(router.replace).toHaveBeenCalledWith(`/checkout/${EVENT_ID}/buyer`);
    expect(readResumeWelcome(EVENT_ID)).toEqual({ firstName: "Tolu" });
    await act(async () => tree.unmount());
  });

  test("D1 ?code= applies when the reminder carried no code", async () => {
    invoke.mockResolvedValue({ data: { ...VALID_ANSWER, discountCode: null }, error: null });
    routeParams = { eventId: EVENT_ID, resume: TOKEN, code: "SUPPER10" };
    const tree = await mountCart();
    expect((cartSnapshot as CartState).discountCode).toBe("SUPPER10");
    await act(async () => tree.unmount());
  });

  test("D3 a tampered or expired token opens the normal checkout with no banner and no details", async () => {
    invoke.mockResolvedValue({ data: { expired: true, eventId: null }, error: null });
    const tree = await mountCart();
    const cart = cartSnapshot as CartState;
    expect(cart.lines).toHaveLength(0);
    expect(cart.buyer.name).toBe("");
    expect(cart.buyer.email).toBe("");
    expect(cart.discountCode).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    expect(readResumeWelcome(EVENT_ID)).toBeNull();
    expect(tree.root.findAllByProps({ testID: "issue-4928-resume-sold-out" })).toHaveLength(0);
    // The token leaves the router's params too, not only the browser history.
    expect(routeParams.resume).toBeUndefined();
    expect(routeParams.code).toBeUndefined();
    // The normal cart is on screen.
    expect(tree.root.findAllByProps({ testID: "issue-2338-cart-date-line" }).length).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  test("D3 a malformed token never reaches the server", async () => {
    routeParams = { eventId: EVENT_ID, resume: "short<script>" };
    const tree = await mountCart();
    expect(resumeCalls()).toHaveLength(0);
    expect((cartSnapshot as CartState).buyer.email).toBe("");
    await act(async () => tree.unmount());
  });

  test("D3 a failed lookup opens the normal checkout too", async () => {
    invoke.mockResolvedValue({ data: null, error: new Error("network") });
    const tree = await mountCart();
    expect((cartSnapshot as CartState).lines).toHaveLength(0);
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test("X a link for another event never fills this event with its details", async () => {
    invoke.mockResolvedValue({ data: { ...VALID_ANSWER, eventId: OTHER_EVENT_ID }, error: null });
    const tree = await mountCart();
    expect((cartSnapshot as CartState).buyer.email).toBe("");
    expect((cartSnapshot as CartState).lines).toHaveLength(0);
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test("D2 sold out: the waitlist step opens with name and email carried over", async () => {
    tickets = [{ ...PAID_TIER, capacity: 0 }];
    invoke.mockResolvedValue({ data: VALID_ANSWER, error: null });
    const tree = await mountCart();

    expect((cartSnapshot as CartState).lines).toHaveLength(0);
    expect(router.replace).not.toHaveBeenCalled();
    const notice = tree.root.findAllByProps({ testID: "issue-4928-resume-sold-out" });
    expect(notice.length).toBeGreaterThan(0);
    expect(textOf(notice[0])).toContain(
      "Harmattan Club Rooftop Supper is sold out. Join the waitlist and we'll tell you if seats open up.",
    );
    const join = tree.root.findAllByProps({ testID: "btn-Join the waitlist" })[0];
    await act(async () => {
      (join.props.onPress as () => void)();
    });
    await flush();
    expect(waitlistProps).toEqual(
      expect.objectContaining({
        visible: true,
        initialName: "Tolu Adeyemi",
        initialEmail: "tolu@example.test",
      }),
    );
    expect((waitlistProps as { ticket: { id: string } }).ticket.id).toBe(TICKET_ID);
    await act(async () => tree.unmount());
  });

  // #4928 S2 rework (tester verdict 7788562772, P2-1): on the sold-out -> waitlist path the router
  // put `?resume=<working token>` back after history.replaceState removed it.
  // FAILS-ON-REVERT: drop the router.setParams strip in index.tsx and `resume` stays in the
  // router's params (the address bar) on this path.
  test("D2 sold out: the working token is gone from the router's params after the outcome", async () => {
    tickets = [{ ...PAID_TIER, capacity: 0 }];
    invoke.mockResolvedValue({ data: VALID_ANSWER, error: null });
    const tree = await mountCart();
    expect(tree.root.findAllByProps({ testID: "issue-4928-resume-sold-out" }).length).toBeGreaterThan(0);
    expect(routeParams).toEqual({ eventId: EVENT_ID });
    expect(router.setParams).toHaveBeenLastCalledWith({ resume: undefined, code: undefined });
    // Opening the waitlist sheet (a re-render) does not bring it back.
    const join = tree.root.findAllByProps({ testID: "btn-Join the waitlist" })[0];
    await act(async () => {
      (join.props.onPress as () => void)();
    });
    await flush();
    expect(routeParams.resume).toBeUndefined();
    // The server was still asked with the token read on arrival.
    expect((resumeCalls()[0] as unknown[])[1]).toEqual({ body: { action: "resume", token: TOKEN } });
    await act(async () => tree.unmount());
  });
});

describe("#4928 S2 — Your details after a Finish booking link", () => {
  const SeedResumedCart: React.FC = () => {
    const { setLineQuantity, setBuyer, setQuoteState } = useCart();
    React.useEffect(() => {
      const line = {
        ticketTypeId: TICKET_ID,
        ticketName: "General",
        unitPrice: 25000,
        unitPriceAllIn: 26375,
        currency: "NGN",
        isFree: false,
        quantity: 2,
      };
      setLineQuantity(line);
      setQuoteState(ticketQuoteFromLines([line]), "ready");
      // Restored details. Terms are the buyer's own act on this page (#3859), never restored.
      setBuyer({ name: "Tolu Adeyemi", email: "tolu@example.test", phone: "+2348031234567", termsAccepted: true });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
  };

  const mountBuyer = async (): Promise<Renderer> => {
    let tree!: Renderer;
    await act(async () => {
      tree = TestRenderer.create(
        <CartProvider>
          <SeedResumedCart />
          <BuyerScreen />
        </CartProvider>,
      );
    });
    await flush();
    return tree;
  };

  beforeEach(() => {
    routeParams = { eventId: EVENT_ID };
    invoke.mockResolvedValue({ data: { enabled: false }, error: null });
  });

  test("D1 the welcome-back banner shows, and one Continue tap reaches payment", async () => {
    rememberResumeWelcome(EVENT_ID, "Tolu");
    const tree = await mountBuyer();
    const banner = tree.root.findAllByProps({ testID: "issue-4928-resume-welcome" });
    expect(banner.length).toBeGreaterThan(0);
    expect(textOf(banner[0])).toContain(
      "Welcome back, Tolu. We kept your details. Prices and seats are checked again before you pay.",
    );
    const cont = tree.root.findAllByProps({ testID: "btn-Continue to payment" })[0];
    await act(async () => {
      (cont.props.onPress as () => void)();
    });
    await flush();
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(`/checkout/${EVENT_ID}/payment`);
    await act(async () => tree.unmount());
  });

  // #4928 S3 (carried P3). FAILS-ON-REVERT: drop `resumeWelcome.trimmed` from buyer.tsx's banner.
  test("S3 fewer seats left: the banner says only what can still be bought was kept", async () => {
    rememberResumeWelcome(EVENT_ID, "Tolu", true);
    const tree = await mountBuyer();
    const banner = tree.root.findAllByProps({ testID: "issue-4928-resume-welcome" });
    expect(textOf(banner[0])).toContain(
      "Welcome back, Tolu. Fewer seats are left now, so we kept only what you can still buy.",
    );
    await act(async () => tree.unmount());
  });

  test("D3 no Finish booking link: no banner", async () => {
    const tree = await mountBuyer();
    expect(tree.root.findAllByProps({ testID: "issue-4928-resume-welcome" })).toHaveLength(0);
    await act(async () => tree.unmount());
  });
});

describe("#4928 S2 — the restore plan (pure)", () => {
  const base = {
    routeEventId: EVENT_ID,
    tickets: [PAID_TIER],
    occurrenceIds: [] as string[],
    salesOpen: true,
    codeParam: null,
    nowMs: Date.parse("2099-01-01T00:00:00Z"),
  };

  test("tampered shapes read as expired", () => {
    expect(parseResumeAnswer(null)).toEqual({ kind: "expired" });
    expect(parseResumeAnswer({ expired: true, eventId: EVENT_ID })).toEqual({ kind: "expired" });
    expect(parseResumeAnswer({ ...VALID_ANSWER, cart: { lines: [{ ticket_type_id: TICKET_ID, qty: -3 }] } })).toEqual({
      kind: "expired",
    });
  });

  test("sales closed opens the normal checkout", () => {
    const plan = planResumeRestore({ ...base, answer: parseResumeAnswer(VALID_ANSWER), salesOpen: false });
    expect(plan).toEqual({ kind: "none" });
  });

  test("sold out without a waitlist opens the normal checkout", () => {
    const plan = planResumeRestore({
      ...base,
      tickets: [{ ...PAID_TIER, capacity: 0, waitlistEnabled: false }],
      answer: parseResumeAnswer(VALID_ANSWER),
    });
    expect(plan).toEqual({ kind: "none" });
  });

  test("a quantity above today's per-order limit is lowered to it; no first name says Welcome back.", () => {
    const plan = planResumeRestore({
      ...base,
      tickets: [{ ...PAID_TIER, maxPurchaseQty: 1 }],
      answer: parseResumeAnswer({ ...VALID_ANSWER, name: "" }),
    });
    expect(plan.kind).toBe("restore");
    if (plan.kind !== "restore") return;
    expect(plan.lines).toEqual([{ ticketTypeId: TICKET_ID, quantity: 1 }]);
    expect(plan.firstName).toBeNull();
  });
});

// #4928 S3 — items carried from the S2 retest (comment 7789778804).
describe("#4928 S3 — Finish booking with fewer seats, and a steady address", () => {
  // FAILS-ON-REVERT: drop the remaining-seat clamp in planResumeRestore and the cart keeps 2.
  test("P3 one seat left, two in the saved cart: one is restored and the banner is told", async () => {
    tickets = [{ ...PAID_TIER, capacity: 1 }];
    invoke.mockResolvedValue({ data: VALID_ANSWER, error: null });
    const tree = await mountCart();
    const cart = cartSnapshot as CartState;
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]).toEqual(expect.objectContaining({ ticketTypeId: TICKET_ID, quantity: 1 }));
    expect(router.replace).toHaveBeenCalledWith(`/checkout/${EVENT_ID}/buyer`);
    expect(readResumeWelcome(EVENT_ID)).toEqual({ firstName: "Tolu", trimmed: true });
    await act(async () => tree.unmount());
  });

  test("P3 the plan: trimmed only when fewer are left than asked; unlimited tickets are never trimmed", () => {
    const base = {
      routeEventId: EVENT_ID,
      occurrenceIds: [] as string[],
      salesOpen: true,
      codeParam: null,
      nowMs: Date.parse("2099-01-01T00:00:00Z"),
      answer: parseResumeAnswer(VALID_ANSWER),
    };
    const one = planResumeRestore({ ...base, tickets: [{ ...PAID_TIER, capacity: 1 }] });
    expect(one.kind === "restore" && one.lines).toEqual([{ ticketTypeId: TICKET_ID, quantity: 1 }]);
    expect(one.kind === "restore" && one.trimmed).toBe(true);
    const plenty = planResumeRestore({ ...base, tickets: [{ ...PAID_TIER, capacity: 5 }] });
    expect(plenty.kind === "restore" && plenty.trimmed).toBe(false);
    expect(plenty.kind === "restore" && plenty.lines[0]?.quantity).toBe(2);
    const unlimited = planResumeRestore({
      ...base,
      tickets: [{ ...PAID_TIER, isUnlimited: true, capacity: null as unknown as number }],
    });
    expect(unlimited.kind === "restore" && unlimited.trimmed).toBe(false);
  });

  // #4928 S3 (carried P4): on arrival the address flipped token -> clean -> token -> clean,
  // because history.replaceState ran before the router's own update wrote the old params back.
  // FAILS-ON-REVERT: strip with history.replaceState on arrival again and replaceState is called
  // while the answer is still pending.
  test("P4 on arrival the token leaves through the router only (no replaceState until the outcome)", async () => {
    invoke.mockImplementation(() => new Promise(() => undefined));
    const tree = await mountCart();
    expect(router.setParams).toHaveBeenCalledWith({ resume: undefined, code: undefined });
    expect(routeParams.resume).toBeUndefined();
    expect(replaceState).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });
});
