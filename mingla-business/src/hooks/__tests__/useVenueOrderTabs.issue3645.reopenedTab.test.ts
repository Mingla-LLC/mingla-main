/* eslint-disable import/first, react-hooks/rules-of-hooks -- the harness calls the hook outside a React tree to capture its mutation options. */
/**
 * Issue #3645 — a refused tab bill reopens the tab on the server, so the Host
 * must re-read the tab list after a refusal, not only after a success.
 *
 * The hook's mutation options are captured and then run through react-query's
 * REAL `MutationObserver` on a real `QueryClient`, so which lifecycle callback
 * fires on a refusal is react-query's answer, not this file's.
 *
 * # Fails-on-revert
 * Move the close-tab invalidation back to `onSuccess` → T-REOPEN1 goes RED: a
 * refused bill leaves the card on the stale `settling` row ("· bill sent",
 * rounds blocked) for a tab the server has already reopened.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const actualReactQuery = jest.requireActual(
  "@tanstack/react-query",
) as typeof import("@tanstack/react-query");

const mockClient = new actualReactQuery.QueryClient({
  defaultOptions: { mutations: { retry: false } },
});
let mockCapturedOptions: Record<string, unknown> | null = null;

jest.mock("@tanstack/react-query", () => ({
  ...(jest.requireActual("@tanstack/react-query") as Record<string, unknown>),
  useMutation: (opts: Record<string, unknown>) => {
    mockCapturedOptions = opts;
    return { mutate: jest.fn(), isPending: false };
  },
  useQueryClient: () => mockClient,
}));

jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));

let invokeResponse: { data: unknown; error: unknown } = { data: {}, error: null };

jest.mock("../../services/supabase", () => ({
  supabase: {
    functions: { invoke: () => Promise.resolve(invokeResponse) },
    rpc: jest.fn(),
    from: jest.fn(),
    channel: jest.fn(),
    removeChannel: jest.fn(),
  },
}));

import { useCloseVenueTab, venueTabKeys } from "../useVenueOrderTabs";
import { venueOrdersKeys } from "../useVenueOrders";

function refusal(code: string, message: string): unknown {
  // A faithful FunctionsHttpError: supabase-js puts the Response on `context`.
  return Object.assign(new Error("Edge Function returned a non-2xx status code"), {
    name: "FunctionsHttpError",
    context: { json: () => Promise.resolve({ error: code, message }) },
  });
}

async function runClose(
  vars: Record<string, unknown>,
): Promise<{ result: unknown; error: unknown; invalidated: unknown[] }> {
  const spy = jest.spyOn(mockClient, "invalidateQueries");
  spy.mockClear();
  useCloseVenueTab("brand-1");
  if (mockCapturedOptions === null) throw new Error("useMutation was not called");
  const observer = new actualReactQuery.MutationObserver(
    mockClient,
    mockCapturedOptions as never,
  );
  let result: unknown = null;
  let error: unknown = null;
  try {
    result = await observer.mutate(vars as never);
  } catch (caught) {
    error = caught;
  }
  const invalidated = spy.mock.calls.map(
    (call) => (call[0] as { queryKey?: unknown } | undefined)?.queryKey,
  );
  spy.mockRestore();
  return { result, error, invalidated };
}

const BILL = {
  sessionId: "session-1",
  method: "bill_to_phone",
  buyer: { name: "Ada", email: "ada@example.com", phone: "+15555550100" },
};

describe("issue #3645 — a refused tab bill re-reads the reopened tab", () => {
  beforeEach(() => {
    mockCapturedOptions = null;
    invokeResponse = { data: {}, error: null };
    mockClient.clear();
  });

  test("T-REOPEN1 — a refused bill_to_phone close refreshes the tab list and the orders list", async () => {
    invokeResponse = {
      data: null,
      error: refusal(
        "order_below_provider_minimum",
        "This bill is below the smallest amount the payment provider accepts.",
      ),
    };
    const { error, invalidated } = await runClose(BILL);
    expect((error as Error).message).toBe(
      "This bill is below the smallest amount the payment provider accepts.",
    );
    expect(invalidated).toContainEqual(venueTabKeys.list("brand-1"));
    expect(invalidated).toContainEqual(venueOrdersKeys.list("brand-1"));
  });

  test("T-REOPEN2 — tab_bill_not_sendable surfaces the server's staff copy and refreshes the tab", async () => {
    // The staff copy for this code lives in the server's error table
    // (`venueOrderErrorCopy`); the Host shows the server's words verbatim and
    // never maps a code to copy of its own.
    const copy =
      "This tab has changed since you opened it. Pull to refresh and try again. Nothing new has been charged.";
    invokeResponse = { data: null, error: refusal("tab_bill_not_sendable", copy) };
    const { error, invalidated } = await runClose(BILL);
    expect((error as Error).message).toBe(copy);
    expect((error as Error).name).toBe("tab_bill_not_sendable");
    expect(invalidated).toContainEqual(venueTabKeys.list("brand-1"));
  });

  test("T-REOPEN3 — a successful close still refreshes both lists", async () => {
    invokeResponse = {
      data: {
        kind: "tab_bill",
        tabState: "settling",
        authorizationUrl: "https://pay.example/abc",
        orderId: "order-1",
        totalCents: 4200,
        currency: "USD",
      },
      error: null,
    };
    const { result, error, invalidated } = await runClose(BILL);
    expect(error).toBeNull();
    expect((result as { tabState: string }).tabState).toBe("settling");
    expect(invalidated).toContainEqual(venueTabKeys.list("brand-1"));
    expect(invalidated).toContainEqual(venueOrdersKeys.list("brand-1"));
  });

  test("T-REOPEN4 — a refused venue_collected close also refreshes the tab list", async () => {
    invokeResponse = {
      data: null,
      error: refusal(
        "tab_bill_already_sent",
        "You've already sent this tab's bill to their phone.",
      ),
    };
    const { invalidated } = await runClose({
      sessionId: "session-1",
      method: "venue_collected",
    });
    expect(invalidated).toContainEqual(venueTabKeys.list("brand-1"));
  });

  // #4490 — a bill already out is handed back, never sent again.
  test("T-4490a — a resumed bill reads its link with no new status token", async () => {
    invokeResponse = {
      data: {
        kind: "requires_paystack_redirect",
        tabState: "settling",
        authorizationUrl: "https://checkout.paystack.com/same-bill",
        buyerStatusToken: null,
        orderId: "order-1",
        totalCents: 52500,
        currency: "NGN",
        resumed: true,
      },
      error: null,
    };
    const { result, error } = await runClose(BILL);
    expect(error).toBeNull();
    expect((result as { authorizationUrl: string | null }).authorizationUrl).toBe(
      "https://checkout.paystack.com/same-bill",
    );
    expect((result as { buyerStatusToken: string | null }).buyerStatusToken).toBeNull();
  });

  test("T-4490b — bill_already_sent surfaces the server's staff copy and refreshes the tab", async () => {
    const copy =
      "This bill was already sent and can't be sent again from here: a second bill could charge the guest twice. If they have the payment link, they can pay from it. Nothing new has been charged.";
    invokeResponse = { data: null, error: refusal("bill_already_sent", copy) };
    const { error, invalidated } = await runClose(BILL);
    expect((error as Error).message).toBe(copy);
    expect((error as Error).name).toBe("bill_already_sent");
    expect(invalidated).toContainEqual(venueTabKeys.list("brand-1"));
  });
});
