/**
 * Issue #5022: a card refund that didn't go through, on the real Till.
 *
 * The real TillScreen, its hooks, its service and its sheets run against a small
 * fake of the venue-till edge function (the brief's contract), so what is
 * checked is what is sent and what is on screen, not a stub's word for it.
 *
 * FAILS ON REVERT: each test names the rule it holds.
 */
// MINGLA-INVARIANT: I-5022-REFUND-STATUS-IS-THE-SERVERS | issue #5022 | The Till never works out a refund's state itself, offers Give it back another way and Try the card again only when the server says this person may (refundCanSort) and, for the card, that it can work (refundCanRetry), and shows no new words to an older server

import React from "react";
import { Dimensions, Modal, Platform, StyleSheet, Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

interface RenderTreeNode {
  type: unknown;
  props: Record<string, unknown>;
  parent: RenderTreeNode | null;
  findAll: (predicate: (node: RenderTreeNode) => boolean) => RenderTreeNode[];
}
interface RenderTree {
  root: RenderTreeNode;
  unmount: () => void;
}
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => RenderTree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};

// ---- Boundary stubs (native-only deps with no jest side). ------------------
jest.mock("react-native-reanimated", () => {
  const RN = jest.requireActual("react-native");
  const ReactLocal = jest.requireActual("react");
  const passthrough =
    (Component: unknown) =>
    (props: Record<string, unknown>): unknown =>
      ReactLocal.createElement(Component, props);
  return {
    __esModule: true,
    default: {
      View: passthrough(RN.View),
      Text: passthrough(RN.Text),
      ScrollView: passthrough(RN.ScrollView),
      createAnimatedComponent: (Component: unknown) => Component,
    },
    Easing: {
      bezier: () => () => 0,
      linear: () => 0,
      out: (fn: unknown) => fn,
      inOut: (fn: unknown) => fn,
      ease: () => 0,
      in: (fn: unknown) => fn,
      cubic: () => 0,
    },
    cancelAnimation: () => undefined,
    runOnJS: (fn: unknown) => fn,
    useAnimatedStyle: (fn: () => unknown) => {
      try {
        return typeof fn === "function" ? fn() : {};
      } catch {
        return {};
      }
    },
    useReducedMotion: () => false,
    useSharedValue: (initial: unknown) => ({ value: initial }),
    withTiming: (value: unknown) => value,
    withSpring: (value: unknown) => value,
    withSequence: (...values: unknown[]) => values[values.length - 1],
    withRepeat: (value: unknown) => value,
    withDelay: (_d: unknown, value: unknown) => value,
  };
});
jest.mock("../../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native");
  return { __esModule: true, ScrollView: RN.ScrollView, default: RN.ScrollView };
});
jest.mock("expo-linear-gradient", () => {
  const RN = jest.requireActual("react-native");
  return { LinearGradient: RN.View };
});
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));
type Json = Record<string, unknown>;
const mockServer: {
  handle: (body: Json) => Promise<Json>;
  sent: Json[];
  live: Array<{ table: string; handler: (payload: unknown) => void }>;
} = { handle: async () => ({}), sent: [], live: [] };
jest.mock("../../../../services/supabase", () => {
  const channel = {
    on: (_event: string, filter: { table: string }, handler: (payload: unknown) => void) => {
      mockServer.live.push({ table: filter.table, handler });
      return channel;
    },
    subscribe: () => channel,
  };
  return {
    supabase: {
      channel: () => channel,
      removeChannel: () => undefined,
      functions: {
        invoke: async (_fn: string, { body }: { body: Json }) => {
          mockServer.sent.push(body);
          try {
            return { data: { kind: "success", data: await mockServer.handle(body) }, error: null };
          } catch (refusal) {
            const code = (refusal as Error).message;
            if (code === "lost") return { data: null, error: { message: "Failed to send a request to the Edge Function" } };
            return { data: null, error: { message: "non-2xx", context: { json: async () => ({ code }) } } };
          }
        },
      },
    },
  };
});
jest.mock("../../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../../services/venueStationService", () => ({
  runStationAction: jest.fn(),
  StationError: class StationError extends Error {},
}));
jest.mock("../../../../hooks/useVenueOffers", () => ({ useVenueOffers: () => ({ data: { offers: [] } }) }));
jest.mock("../../../../hooks/useStationsEntry", () => ({ useStationsEntry: () => false }));
jest.mock("../../../../hooks/useTapToPayBrandFacts", () => ({ useTapToPayBrandFacts: () => null }));
jest.mock("../../../../hooks/useTapToPayRelease", () => ({ useTapToPayRelease: () => ({ live: false }) }));
jest.mock("../../../../hooks/useUnsavedChangesGuard", () => ({ useUnsavedChangesGuard: () => undefined }));
jest.mock("../../../../services/terminal/tapToPayDevice", () => ({ currentTapToPayDevice: () => null }));
jest.mock("../../../../services/terminal/tapToPaySession", () => ({ setTapToPayScope: () => undefined }));
jest.mock("../../../../utils/floorPdf", () => ({ openFloorPdf: jest.fn() }));
jest.mock("../tillTapAvailability", () => ({ tillTapOffer: () => ({ kind: "hidden" }) }));
jest.mock("../ReceiptStep", () => ({ ReceiptStep: () => null }));
jest.mock("../TillTapPanel", () => ({ TillTapPanel: () => null }));
jest.mock("../TillScanPanel", () => ({ TillScanPanel: () => null }));

// eslint-disable-next-line import/first -- the mocks above must be registered first
import { TillScreen } from "../TillScreen";
// eslint-disable-next-line import/first
import { answerStepUp, clearAllTillStaffSessions, setTillStaffSession } from "../../../../services/tillStaffSession";
// eslint-disable-next-line import/first
import { basketSheetsNest, presenterStacks } from "../tillSheetModel";

const VENUE = "00000000-5022-4000-8000-0000000000a1";
const SALE = "11111111-5022-4111-8111-111111111111";
const OLD_SALE = "22222222-5022-4222-8222-222222222222";
const PAY = "33333333-5022-4333-8333-333333333333";

/** One payment of $9.00, as the server sends it. */
const payment = (over: Json = {}): Json => ({
  id: PAY, method: "scan", state: "paid", amountMinor: 900, tipMinor: 0, refundedMinor: 0, reference: "D80FA9C3",
  refundStatus: null, refundStatusMinor: null, refundCanSort: false, ...over,
});
const FAILED = { refundStatus: "failed", refundStatusMinor: 900, refundCanSort: true, refundCanRetry: true };
const SENT = { refundStatus: "sent", refundStatusMinor: 900, state: "refunded", refundedMinor: 900 };
const RETURNED = { refundStatus: "returned", refundStatusMinor: 900, state: "refunded", refundedMinor: 900 };
const saleOf = (pay: Json, id = SALE): Json => ({
  id, venueId: VENUE, state: "paid", checkLabel: "Table 3", currency: "USD", totalDueMinor: 900, paidMinor: 900,
  version: 4, lines: [], payments: [pay],
});
const paidRow = (over: Json = {}): Json => ({ id: SALE, checkLabel: "Table 3", state: "paid", currency: "USD", totalDueMinor: 900, paidMinor: 900, ...over });
const toSort = (over: Json = {}): Json => ({ saleId: SALE, checkLabel: "Table 3", spotLabel: null, paymentId: PAY, amountMinor: 900, currency: "USD", failedAt: "2026-12-27T20:00:00Z", ...over });

let pay: Json;
let checks: Json;
let canManageMoney: boolean;
/** What each write answers; a string is a refusal code ("lost": the answer never came). */
let answers: Record<string, () => Json | string | Promise<Json | string>>;
const refuse = (code: string): never => {
  throw new Error(code);
};
const serve = async (body: Json): Promise<Json> => {
  switch (body.action) {
    case "catalog":
      return { venueId: VENUE, brandId: "b1", venueName: "Harmattan Club", currency: "USD", canManageMoney, menus: [], spots: [] };
    case "checks":
      return checks;
    case "sale":
      return body.saleId === SALE || body.saleId === OLD_SALE ? { sale: saleOf(pay, body.saleId as string) } : refuse("till_sale_not_found");
    default: {
      const answer = await (answers[body.action as string] ?? (() => "unknown_action"))();
      return typeof answer === "string" ? refuse(answer) : answer;
    }
  }
};
const sent = (action: string): Json[] => mockServer.sent.filter((b) => b.action === action);

let client: QueryClient;
/** Until every read and write has answered (a waiting PIN never does, so not for ever). */
const settle = async (): Promise<void> => {
  let quiet = 0;
  for (let i = 0; i < 25 && quiet < 2; i += 1) {
    await TestRenderer.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    quiet = client.isFetching() + client.isMutating() === 0 ? quiet + 1 : 0;
  }
};
const mount = async (props: Partial<React.ComponentProps<typeof TillScreen>> = {}): Promise<RenderTree> => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree: RenderTree | null = null;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}><TillScreen venueId={VENUE} initialCheckId={SALE} openChecksOnStart {...props} /></QueryClientProvider>,
    );
  });
  await settle();
  return tree as unknown as RenderTree;
};
const has = (t: RenderTree, testID: string): boolean => t.root.findAll((n) => n.props.testID === testID).length > 0;
const button = (t: RenderTree, testID: string): RenderTreeNode => {
  const node = t.root.findAll((n) => n.props.testID === testID && typeof n.props.onPress === "function")[0];
  expect({ testID, found: node !== undefined }).toEqual({ testID, found: true });
  return node;
};
const press = async (t: RenderTree, testID: string, times = 1): Promise<void> => {
  const node = button(t, testID);
  await TestRenderer.act(async () => {
    for (let i = 0; i < times; i += 1) void (node.props.onPress as () => void)();
  });
  await settle();
};
const wordsIn = (node: RenderTreeNode): string[] => node.findAll((n) => n.type === Text)
  .map((n) => ([] as unknown[]).concat(n.props.children as unknown[]).filter((c) => typeof c === "string").join("").replace(/\u00a0/g, " "))
  .filter((s) => s.length > 0);
const within = (t: RenderTree, testID: string): string[] => wordsIn(t.root.findAll((n) => n.props.testID === testID)[0]);
const toast = (t: RenderTree): unknown =>
  t.root.findAll((n) => n.props.testID === "till-toast" && typeof n.props.message === "string" && n.props.visible === true)[0]?.props.message?.toString().replace(/\u00a0/g, " ");
const modals = (t: RenderTree): RenderTreeNode[] => t.root.findAll((n) => n.type === Modal && n.props.visible === true);
/** Whether the sheet holding this control is asked to be open (its slide out is not waited for). */
const sheetOpen = (t: RenderTree, testID: string): boolean => {
  let node = t.root.findAll((n) => n.props.testID === testID)[0]?.parent ?? null;
  while (node !== null && !(typeof node.props.visible === "boolean" && typeof node.props.onClose === "function")) node = node.parent;
  return node?.props.visible === true;
};

jest.setTimeout(30_000);
const setPhone = (): void =>
  Dimensions.set({ window: { width: 375, height: 667, scale: 2, fontScale: 1 }, screen: { width: 375, height: 667, scale: 2, fontScale: 1 } });
beforeAll(setPhone);
let tree: RenderTree | null = null;
beforeEach(() => {
  clearAllTillStaffSessions();
  mockServer.sent = [];
  mockServer.live = [];
  mockServer.handle = serve;
  pay = payment();
  checks = { open: [], paid: [paidRow({ refundStatus: null })], refundsToSort: [] };
  canManageMoney = true;
  answers = {};
});
afterEach(async () => {
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
  client?.clear();
});

const WORDS = `till-refund-words-${PAY}`;
const GIVE = `till-refund-give-back-${PAY}`;
const RETRY = `till-refund-retry-${PAY}`;

describe("rule 1: the payment says where its refund stands", () => {
  test.each([
    ["sent", SENT, ["Refund sent, $9.00", "It can take a few days to reach the guest."]],
    ["refunded", { ...SENT, refundStatus: "refunded" }, ["Refunded, $9.00"]],
    ["returned", RETURNED, ["Refunded, $9.00"]],
    ["failed", FAILED, ["Refund didn’t go through", "The guest still needs their $9.00 back."]],
  ])("%s", async (_name, over, words) => {
    pay = payment(over);
    tree = await mount();
    expect(within(tree, WORDS)).toEqual(words);
    // Rule 6: a screen reader hears the same words, as one sentence.
    expect(tree.root.findAll((n) => n.props.testID === WORDS)[0].props.accessibilityLabel).toBe(words.join(". "));
    expect(has(tree, GIVE)).toBe(_name === "failed");
    expect(has(tree, RETRY)).toBe(_name === "failed");
  });

  test("rule 6: beside a refund the method is never shortened, and with larger text neither are the lists' names", async () => {
    pay = payment(SENT);
    Dimensions.set({ window: { width: 375, height: 667, scale: 2, fontScale: 1.5 }, screen: { width: 375, height: 667, scale: 2, fontScale: 1.5 } });
    try {
      tree = await mount();
      const method = tree.root.findAll((n) => n.type === Text && n.props.testID === `till-paid-method-${PAY}`)[0];
      expect(method.props.numberOfLines).toBeUndefined();
      expect(tree.root.findAll((n) => n.props.value === "open" && Array.isArray(n.props.options))[0].props.fit).toBe(true);
    } finally {
      setPhone();
    }
  });

  test("the buttons follow refundCanSort alone: someone who may refund but not sort sees the message only", async () => {
    pay = payment({ ...FAILED, refundCanSort: false });
    tree = await mount();
    expect(within(tree, WORDS)[0]).toBe("Refund didn’t go through");
    expect(has(tree, GIVE)).toBe(false);
    expect(has(tree, RETRY)).toBe(false);
  });

  test("a refund to sort is above the menu, with Send receipt and without a second Refund", async () => {
    pay = payment(FAILED);
    tree = await mount();
    const order = tree.root.findAll((n) => typeof n.type === "string" && (n.props.testID === `till-paid-row-${PAY}` || n.props.testID === "till-empty"))
      .map((n) => n.props.testID);
    expect(order[0]).toBe(`till-paid-row-${PAY}`);
    const labels = tree.root.findAll((n) => typeof n.props.label === "string").map((n) => n.props.label);
    expect(labels).toContain("Send receipt");
    expect(labels).not.toContain("Refund");
  });
});

describe("the provider has not answered", () => {
  // The same words for both: Host never names who takes the payment.
  const CHECKING = "We’re still checking this refund with our payment partner. Don’t pay the guest again yet.";
  const labels = (t: RenderTree): unknown[] => t.root.findAll((n) => typeof n.props.label === "string").map((n) => n.props.label);

  test.each([
    ["a cancel", { ...SENT, refundStatusMinor: 400, refundedMinor: 400, state: "partially_refunded", refundChecking: "stripe" }],
    ["a refund on Paystack", { ...SENT, refundChecking: "paystack" }],
    ["one stopped after a day", { ...FAILED, refundChecking: "stripe" }],
  ])("%s: one sentence and no button that moves money, until it answers by itself", async (_name, over) => {
    pay = payment(over);
    checks = { open: [], paid: [paidRow({ id: OLD_SALE, refundStatus: "sent", refundChecking: "paystack" })],
      refundsToSort: over.refundStatus === "failed" ? [toSort({ refundChecking: "stripe" })] : [] };
    tree = await mount();
    expect(within(tree, WORDS)).toEqual([CHECKING]);
    expect(String(tree.root.findAll((n) => n.props.testID === WORDS)[0].props.accessibilityLabel).replace(/\u00a0/g, " ")).toBe(CHECKING);
    for (const label of ["Refund", "Refund it", "Give it back another way", "Try the card again"]) expect(labels(tree)).not.toContain(label);
    if (over.refundStatus === "failed") expect(within(tree, `till-refund-to-sort-${PAY}`)).toContain(CHECKING);
    const tabs = tree.root.findAll((n) => n.props.value === "open" && Array.isArray(n.props.options))[0];
    await TestRenderer.act(async () => (tabs.props.onChange as (k: string) => void)("paid"));
    expect(within(tree, `till-check-${OLD_SALE}`)).toContain(CHECKING);

    pay = payment(FAILED);
    checks = { open: [], paid: [], refundsToSort: [toSort()] };
    await TestRenderer.act(async () => mockServer.live.filter((l) => l.table === "venue_till_sales").forEach((l) => l.handler({ new: { id: SALE } })));
    await settle();
    expect(within(tree, WORDS)).toEqual(["Refund didn’t go through", "The guest still needs their $9.00 back."]);
    expect([has(tree, GIVE), has(tree, RETRY)]).toEqual([true, true]);
  });
});

describe("rule 1: Give it back another way", () => {
  test("the approved sheet, cash chosen first; the choice sent is the one on screen", async () => {
    pay = payment(FAILED);
    answers.refund_give_back = () => {
      pay = payment(RETURNED);
      checks = { open: [], paid: [paidRow({ refundStatus: "returned" })], refundsToSort: [] };
      return { sale: saleOf(pay) };
    };
    tree = await mount();
    await press(tree, GIVE);
    const words = within(tree, "till-give-back");
    for (const line of ["Give $9.00 back", "This stops the card refund for good, so the guest can’t be paid twice.", "Cash", "Chosen",
      "Card machine (yours)", "I gave $9.00 back"]) expect(words).toContain(line);
    expect(words.filter((w) => w === "Chosen")).toHaveLength(1);
    expect(button(tree, "till-give-back-cash").props.accessibilityState).toMatchObject({ checked: true });
    // Heard, not only seen: aria-checked on the web, the state on phones, and the word in the name.
    const heard = (key: string): unknown[] => {
      const p = button(tree as RenderTree, `till-give-back-${key}`).props;
      return [p["aria-checked"], (p.accessibilityState as Json).checked, p.accessibilityLabel];
    };
    expect([heard("cash"), heard("own_machine")]).toEqual([[true, true, "Cash, Chosen"], [false, false, "Card machine (yours)"]]);
    await press(tree, "till-give-back-own_machine");
    expect([heard("cash"), heard("own_machine")]).toEqual([[false, false, "Cash"], [true, true, "Card machine (yours), Chosen"]]);
    expect(button(tree, "till-give-back-own_machine").props.accessibilityState).toMatchObject({ checked: true });
    expect(button(tree, "till-give-back-cash").props.accessibilityState).toMatchObject({ checked: false });
    await press(tree, "till-give-back-confirm");
    expect(sent("refund_give_back")).toEqual([
      { action: "refund_give_back", venueId: VENUE, paymentId: PAY, amountMinor: 900, method: "own_machine", clientRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    ]);
    expect(toast(tree)).toBe("Saved. The guest has been paid back.");
    expect(sheetOpen(tree, "till-give-back-confirm")).toBe(false);
    expect(within(tree, WORDS)).toEqual(["Refunded, $9.00"]);
    expect(has(tree, GIVE)).toBe(false);
    // Sliding away, it never turns into "Give $0.00 back".
    expect(JSON.stringify(wordsIn(tree.root))).not.toContain("$0.00 back");
  });

  test("someone else got there first: said in words, the sheet goes and the check is read again", async () => {
    pay = payment(FAILED);
    answers.refund_give_back = () => {
      pay = payment(RETURNED);
      return "till_refund_already_sorted";
    };
    tree = await mount();
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    expect(toast(tree)).toBe("Someone already sorted this refund.");
    expect(sheetOpen(tree, "till-give-back-confirm")).toBe(false);
    expect(within(tree, WORDS)).toEqual(["Refunded, $9.00"]);
  });
});

describe("what staff saw is what moves", () => {
  const CHANGED = "The amount to give back has changed. We've refreshed it.";
  test("give back: another amount is owed by now, so nothing is recorded, the sheet shows it and staff confirm again", async () => {
    pay = payment(FAILED);
    answers.refund_give_back = () => {
      if (sent("refund_give_back").length === 1) {
        pay = payment({ ...FAILED, refundStatusMinor: 700 });
        return "till_refund_amount_changed";
      }
      pay = payment(RETURNED);
      return { sale: saleOf(pay) };
    };
    tree = await mount();
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    expect(toast(tree)).toBe(CHANGED);
    expect(sheetOpen(tree, "till-give-back-confirm")).toBe(true);
    const words = within(tree, "till-give-back");
    for (const line of ["Give $7.00 back", "I gave $7.00 back"]) expect(words).toContain(line);
    await press(tree, "till-give-back-confirm");
    const asked = sent("refund_give_back");
    expect(asked.map((b) => b.amountMinor)).toEqual([900, 700]);
    expect(asked[1].clientRequestId).not.toBe(asked[0].clientRequestId);
    expect(toast(tree)).toBe("Saved. The guest has been paid back.");
  });

  test("the card: the same, and after part of it went back it is sent what is still owed", async () => {
    pay = payment(FAILED);
    answers.refund_retry = () => {
      if (sent("refund_retry").length === 1) {
        pay = payment({ ...FAILED, refundStatusMinor: 700 });
        return "till_refund_amount_changed";
      }
      pay = payment({ ...SENT, refundStatusMinor: 700 });
      return { sale: saleOf(pay) };
    };
    tree = await mount();
    await press(tree, RETRY);
    expect(toast(tree)).toBe(CHANGED);
    expect(within(tree, WORDS)).toEqual(["Refund didn’t go through", "The guest still needs their $7.00 back."]);
    await press(tree, RETRY);
    expect(sent("refund_retry").map((b) => b.amountMinor)).toEqual([900, 700]);
    expect(within(tree, WORDS)[0]).toBe("Refund sent, $7.00");
  });

  test("the card can't get it: only the other way is offered", async () => {
    pay = payment({ ...FAILED, refundCanRetry: false });
    tree = await mount();
    expect([has(tree, GIVE), has(tree, RETRY)]).toEqual([true, false]);
  });
});

describe("rule 1: Try the card again", () => {
  test("refused as already sorted: Give it back closes even before the new state is here", async () => {
    pay = payment(FAILED);
    answers.refund_give_back = () => "till_refund_already_sorted";
    tree = await mount();
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    expect(sheetOpen(tree, "till-give-back-confirm")).toBe(false);
  });


  test("one tap asks again and the payment says it is on its way", async () => {
    pay = payment(FAILED);
    answers.refund_retry = () => {
      pay = payment(SENT);
      return { sale: saleOf(pay) };
    };
    tree = await mount();
    await press(tree, RETRY);
    expect(sent("refund_retry")).toEqual([{ action: "refund_retry", venueId: VENUE, paymentId: PAY, amountMinor: 900, clientRequestId: expect.any(String) }]);
    expect(toast(tree)).toBe("Refund sent. It can take a few days to reach the guest.");
    expect(within(tree, WORDS)[0]).toBe("Refund sent, $9.00");
  });

  test("refused by the card again: never called sent, and the next try is a new one", async () => {
    pay = payment(FAILED);
    answers.refund_retry = () => ({ sale: saleOf(pay) });
    tree = await mount();
    await press(tree, RETRY);
    expect(toast(tree)).toBe("Refund didn’t go through");
    await press(tree, RETRY);
    const ids = sent("refund_retry").map((b) => b.clientRequestId);
    expect(new Set(ids).size).toBe(2);
  });

  test("a Till device asks for the PIN in a sheet of its own, and Cancel changes nothing", async () => {
    setTillStaffSession({ venueId: VENUE, token: "ab".repeat(32), memberId: "m1", memberUserId: "u1", name: "Ada", canApprove: true, autoLockMinutes: 2 });
    pay = payment(FAILED);
    answers.refund_retry = () => {
      const last = mockServer.sent[mockServer.sent.length - 1];
      if (last.stepUp === undefined) return "pin_step_up_required";
      pay = payment(SENT);
      return { sale: saleOf(pay) };
    };
    tree = await mount();
    await press(tree, RETRY);
    expect(modals(tree)).toHaveLength(1);
    expect(sheetOpen(tree, "till-step-up-pad")).toBe(true);
    await press(tree, "till-step-up-cancel");
    expect(toast(tree)).toBe("Nothing was changed.");
    expect(sheetOpen(tree, "till-step-up-pad")).toBe(false);
    expect(within(tree, WORDS)[0]).toBe("Refund didn’t go through");
    await press(tree, RETRY);
    await TestRenderer.act(async () => answerStepUp({ pin: "2580", memberId: null }));
    await settle();
    expect(sent("refund_retry").filter((b) => b.stepUp !== undefined)).toHaveLength(1);
    expect(within(tree, WORDS)[0]).toBe("Refund sent, $9.00");
  });
});

describe("rule 2: only card money is on its way", () => {
  const refundOnce = async (method: string, status: Json): Promise<unknown> => {
    pay = payment({ method });
    answers.refund = () => {
      pay = payment({ method, state: "refunded", refundedMinor: 900, ...status });
      return { sale: saleOf(pay) };
    };
    tree = await mount();
    const refund = tree.root.findAll((n) => n.props.label === "Refund" && typeof n.props.onPress === "function")[0];
    await TestRenderer.act(async () => (refund.props.onPress as () => void)());
    await press(tree, "till-refund-confirm");
    return toast(tree);
  };
  test.each([
    ["a scan payment", "scan", { refundStatus: "sent", refundStatusMinor: 900 }, "Refund sent. It can take a few days to reach the guest."],
    ["a tap payment", "tap", { refundStatus: "sent", refundStatusMinor: 900 }, "Refund sent. It can take a few days to reach the guest."],
    ["cash", "cash", { refundStatus: "refunded", refundStatusMinor: 900 }, "Refunded"],
    ["the venue's own machine", "own_machine", { refundStatus: "refunded", refundStatusMinor: 900 }, "Refunded"],
    ["a card that said no at once", "scan", { state: "paid", refundedMinor: 0, ...FAILED }, "Refund didn’t go through"],
  ])("%s", async (_name, method, status, words) => {
    expect(await refundOnce(method, status)).toBe(words);
  });
  test("rule 3: a server that does not say where the refund stands keeps today's word", async () => {
    expect(await refundOnce("scan", { refundStatus: undefined, refundStatusMinor: undefined, refundCanSort: undefined })).toBe("Refunded");
  });
});

describe("rule 3: an older server leaves the Till as it is today", () => {
  test("no refund words on the payment or in Checks; Refund still offered under the menu", async () => {
    const { refundStatus: _a, refundStatusMinor: _b, refundCanSort: _c, ...old } = payment({ refundedMinor: 0 });
    pay = old;
    checks = { open: [], paid: [paidRow()] };
    tree = await mount();
    expect(has(tree, WORDS)).toBe(false);
    expect(tree.root.findAll((n) => n.props.label === "Refund").length).toBeGreaterThan(0);
    const order = tree.root.findAll((n) => typeof n.type === "string" && (n.props.testID === `till-paid-row-${PAY}` || n.props.testID === "till-empty"))
      .map((n) => n.props.testID);
    expect(order[order.length - 1]).toBe(`till-paid-row-${PAY}`);
    await press(tree, "till-checks-open");
    expect(has(tree, "till-refunds-to-sort")).toBe(false);
  });
});

describe("rule 4: one request id for one attempt, and a double tap is one tap", () => {
  test("an unclear failure keeps the id; the next answered attempt starts a new one", async () => {
    pay = payment(FAILED);
    let tries = 0;
    answers.refund_give_back = () => {
      tries += 1;
      return tries === 1 ? "lost" : tries === 2 ? "till_failed" : "till_refund_not_failed";
    };
    tree = await mount();
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    expect(sheetOpen(tree, "till-give-back-confirm")).toBe(true);
    await press(tree, "till-give-back-confirm");
    await press(tree, "till-give-back-confirm");
    expect(toast(tree)).toBe("This card refund can still go through, so nothing changed.");
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    const ids = sent("refund_give_back").map((b) => b.clientRequestId);
    expect(ids).toHaveLength(4);
    expect(new Set(ids.slice(0, 3)).size).toBe(1);
    expect(ids[3]).not.toBe(ids[0]);
  });

  test("another way of giving it back is another attempt", async () => {
    pay = payment(FAILED);
    answers.refund_give_back = () => "lost";
    tree = await mount();
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    await press(tree, "till-give-back-own_machine");
    await press(tree, "till-give-back-confirm");
    const ids = sent("refund_give_back").map((b) => b.clientRequestId);
    expect(new Set(ids).size).toBe(2);
  });

  test("a lost try the card then refused is over: the next tap is a new try, on both ways of sorting it", async () => {
    pay = payment(FAILED);
    checks = { open: [], paid: [], refundsToSort: [toSort({ failedAt: "2026-12-27T20:00:00.5+00:00" })] };
    // The try lands, the card says no a moment later, and only the answer is lost.
    const failsAgain = (at: string) => () => {
      checks = { open: [], paid: [], refundsToSort: [toSort({ failedAt: at })] };
      return "lost";
    };
    answers.refund_retry = failsAgain("2026-12-27T20:00:00.75+00:00");
    tree = await mount();
    await press(tree, RETRY);
    answers.refund_retry = () => {
      pay = payment(SENT);
      return { sale: saleOf(pay) };
    };
    await press(tree, RETRY);
    const ids = sent("refund_retry").map((b) => b.clientRequestId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
    expect(toast(tree)).toBe("Refund sent. It can take a few days to reach the guest.");
  });

  test("give back: failed again since a lost answer is a new request, with no wait for the list on screen", async () => {
    pay = payment(FAILED);
    checks = { open: [], paid: [], refundsToSort: [toSort()] };
    answers.refund_give_back = () => {
      checks = { open: [], paid: [], refundsToSort: [toSort({ failedAt: "2026-12-27T21:00:00Z" })] };
      return "lost";
    };
    tree = await mount();
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    await press(tree, "till-give-back-confirm");
    const ids = sent("refund_give_back").map((b) => b.clientRequestId);
    expect(new Set(ids).size).toBe(2);
  });

  test("the card refused it after the list on screen was read: the tap still starts a new try", async () => {
    pay = payment(FAILED);
    checks = { open: [], paid: [], refundsToSort: [toSort()] };
    answers.refund_retry = () => "lost";
    tree = await mount();
    await press(tree, RETRY);
    // No refresh in between: only the read made at the tap can know.
    checks = { open: [], paid: [], refundsToSort: [toSort({ failedAt: "2026-12-27T21:00:00Z" })] };
    await press(tree, RETRY);
    const ids = sent("refund_retry").map((b) => b.clientRequestId);
    expect(new Set(ids).size).toBe(2);
  });

  test.each([
    ["the refund has not failed since", () => ({ open: [], paid: [], refundsToSort: [toSort()] })],
    ["another payment's refund failed since", () => ({ open: [], paid: [], refundsToSort: [toSort(), toSort({ paymentId: "p2", failedAt: "2026-12-28T09:00:00Z" })] })],
    ["it is on its way, so no longer to sort", () => ({ open: [], paid: [], refundsToSort: [] })],
    ["nobody can say", () => refuse("lost")],
  ])("a lost try keeps its id while its outcome is unknown: %s", async (_why, later) => {
    pay = payment(FAILED);
    checks = { open: [], paid: [], refundsToSort: [toSort()] };
    let gone = false;
    mockServer.handle = async (body) => (body.action === "checks" && gone ? later() : serve(body));
    answers.refund_retry = () => {
      gone = true;
      return "lost";
    };
    tree = await mount();
    await press(tree, RETRY);
    await press(tree, RETRY);
    const ids = sent("refund_retry").map((b) => b.clientRequestId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  test("a lost try keeps its id even when the other way was tried in between", async () => {
    pay = payment(FAILED);
    checks = { open: [], paid: [], refundsToSort: [toSort()] };
    answers.refund_retry = () => "lost";
    answers.refund_give_back = () => "lost";
    tree = await mount();
    await press(tree, RETRY);
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm");
    await press(tree, RETRY);
    const [first, second] = sent("refund_retry").map((b) => b.clientRequestId);
    expect(second).toBe(first);
    expect(sent("refund_give_back")[0].clientRequestId).not.toBe(first);
  });

  test("two taps before the screen redraws send one request, on both buttons", async () => {
    pay = payment(FAILED);
    answers.refund_retry = () => "lost";
    answers.refund_give_back = () => "lost";
    tree = await mount();
    await press(tree, RETRY, 2);
    expect(sent("refund_retry")).toHaveLength(1);
    await press(tree, GIVE);
    await press(tree, "till-give-back-confirm", 2);
    expect(sent("refund_give_back")).toHaveLength(1);
  });
});

describe("rule 5: the screen catches up by itself", () => {
  test("a change on the check brings the new state to the payment and to Checks, with no timer", async () => {
    pay = payment(SENT);
    checks = { open: [], paid: [paidRow({ refundStatus: "sent" })], refundsToSort: [] };
    tree = await mount();
    expect(within(tree, WORDS)[0]).toBe("Refund sent, $9.00");
    pay = payment(FAILED);
    checks = { open: [], paid: [paidRow({ refundStatus: "failed" })], refundsToSort: [toSort()] };
    const before = sent("checks").length;
    await TestRenderer.act(async () => {
      for (const l of mockServer.live) if (l.table === "venue_till_sales") l.handler({ new: { id: SALE } });
    });
    await settle();
    expect(within(tree, WORDS)[0]).toBe("Refund didn’t go through");
    expect(sent("checks").length).toBe(before + 1);
    await press(tree, "till-checks-open");
    expect(within(tree, "till-refunds-to-sort")[0]).toBe("1 refund to sort out");
  });

  test("sorted elsewhere while the sheet is up: the sheet goes", async () => {
    pay = payment(FAILED);
    tree = await mount();
    await press(tree, GIVE);
    pay = payment(RETURNED);
    await TestRenderer.act(async () => {
      for (const l of mockServer.live) if (l.table === "venue_till_sales") l.handler({ new: { id: SALE } });
    });
    await settle();
    expect(sheetOpen(tree, "till-give-back-confirm")).toBe(false);
  });
});

describe("rule 1: Checks", () => {
  test("refunds to sort are on top of both lists, from any day, once each; the rest say Refunded or nothing", async () => {
    checks = {
      open: [{ ...paidRow(), id: "open-1", state: "open", checkLabel: "Bar" }],
      paid: [paidRow({ refundStatus: "failed" }), paidRow({ id: "p5", checkLabel: "Table 5", refundStatus: "returned" }),
        paidRow({ id: "p4", checkLabel: "Table 4", refundStatus: null })],
      refundsToSort: [toSort(), toSort({ saleId: OLD_SALE, paymentId: "older", checkLabel: "Table 9", failedAt: "2026-12-20T20:00:00Z" })],
    };
    tree = await mount({ initialCheckId: null });
    expect(within(tree, "till-refunds-to-sort")).toEqual(["2 refunds to sort out", "Table 3", "$9.00", "Refund didn’t go through",
      "Table 9", "$9.00", "Refund didn’t go through"]);
    await TestRenderer.act(async () => {
      const seg = tree!.root.findAll((n) => typeof n.props.onChange === "function" && Array.isArray(n.props.options) && n.props.value === "open")[0];
      (seg.props.onChange as (k: string) => void)("paid");
    });
    expect(has(tree, "till-refunds-to-sort")).toBe(true);
    // Table 3 is on top already, so it is not listed a second time.
    expect(has(tree, `till-check-${SALE}`)).toBe(false);
    expect(within(tree, "till-check-p5")).toEqual(["Table 5", "$9.00", "Refunded"]);
    expect(within(tree, "till-check-p4").join()).not.toMatch(/refund/i);
    const labels = tree.root.findAll((n) => n.props.testID === "till-refund-to-sort-older").map((n) => n.props.accessibilityLabel);
    expect(labels).toContain("Table 9, $9.00, Refund didn’t go through");
    await press(tree, "till-refund-to-sort-older");
    expect(sent("sale").map((b) => b.saleId)).toContain(OLD_SALE);
    expect(has(tree, `till-paid-row-${PAY}`)).toBe(true);
  });

  test("someone who can't sort still sees the failed refund on the check's own row", async () => {
    checks = { open: [], paid: [paidRow({ refundStatus: "failed" })], refundsToSort: [] };
    tree = await mount({ initialCheckId: null });
    await TestRenderer.act(async () => {
      const seg = tree!.root.findAll((n) => typeof n.props.onChange === "function" && Array.isArray(n.props.options) && n.props.value === "open")[0];
      (seg.props.onChange as (k: string) => void)("paid");
    });
    const note = tree.root.findAll((n) => n.props.testID === `till-check-${SALE}-refund` && n.type === Text)[0];
    expect(note.props.children).toBe("Refund didn’t go through");
    expect((StyleSheet.flatten(note.props.style as never) as Json).color).toBeDefined();
  });
});

describe("rule 1: the alert opens the check", () => {
  test("a refund to sort from an older day opens straight away", async () => {
    pay = payment(FAILED);
    checks = { open: [], paid: [], refundsToSort: [toSort({ saleId: OLD_SALE })] };
    tree = await mount({ initialCheckId: OLD_SALE });
    expect(within(tree, WORDS)[0]).toBe("Refund didn’t go through");
    expect(sheetOpen(tree, "till-new-check")).toBe(false);
  });
  test("already sorted, on no list: the check is still found and opened", async () => {
    pay = payment(RETURNED);
    checks = { open: [], paid: [], refundsToSort: [] };
    tree = await mount({ initialCheckId: OLD_SALE });
    expect(within(tree, WORDS)).toEqual(["Refunded, $9.00"]);
    expect(sheetOpen(tree, "till-new-check")).toBe(false);
  });
  test("a check that can't be found leaves the list up", async () => {
    tree = await mount({ initialCheckId: "99999999-5022-4999-8999-999999999999" });
    expect(sheetOpen(tree, "till-new-check")).toBe(true);
    expect(has(tree, WORDS)).toBe(false);
  });
});

test("an iPhone never holds two sheets: sorting a refund presents from the screen, alone", () => {
  expect(basketSheetsNest("phone", Platform.OS)).toBe(true);
  const none = { pay: false, name: false, voidRow: false, lineRefund: false, check: null, refund: false, basket: false, receipt: false,
    choices: false, offer: false, checks: false, leave: false };
  expect(presenterStacks({ ...none, sortRefund: true }, "phone", "ios")).toEqual({ screen: ["sortRefund"], basket: [] });
});

describe("Checks before the menu is here", () => {
  test("each check is in its own currency, and one that names none shows no amount", async () => {
    checks = {
      open: [paidRow({ id: "c1", checkLabel: "Bar" }), paidRow({ id: "c2", checkLabel: "Door", currency: undefined })],
      paid: [paidRow({ id: "c3", checkLabel: "Table 5", refundStatus: "sent", currency: "GBP" })],
      refundsToSort: [toSort({ currency: undefined, checkLabel: "Table 9" })],
    };
    // The menu never answers.
    mockServer.handle = (body) => (body.action === "catalog" ? new Promise<Json>(() => undefined) : serve(body));
    tree = await mount({ initialCheckId: null });
    const value = (id: string): unknown => (tree as RenderTree).root.findAll((n) => n.props.testID === `till-check-${id}` && typeof n.props.value === "string")[0]?.props.value;
    expect([value("c1"), value("c2")]).toEqual(["$9.00", "--"]);
    expect(within(tree, "till-refunds-to-sort")).toContain("--");
    const tabs = tree.root.findAll((n) => n.props.value === "open" && Array.isArray(n.props.options))[0];
    await TestRenderer.act(async () => (tabs.props.onChange as (k: string) => void)("paid"));
    expect(within(tree, "till-check-c3")).toContain("£9.00");
    expect(wordsIn(tree.root).join(" ")).not.toContain("₦");
  });
});
