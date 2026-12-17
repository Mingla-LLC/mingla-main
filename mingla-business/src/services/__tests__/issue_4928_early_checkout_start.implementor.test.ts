/**
 * #4928 S5 — the early checkout start, browser half (spec §4.6, SC-H1-Web, SC-H2-Web, SC-H4).
 *
 *  H1   a save that answers adStart.fire fires ONE browser InitiateCheckout whose eventID is the
 *       save's id (the id the server's send uses), with the cart value, currency, event and brand
 *  H2   the Payment-start test: continuing to payment for the same cart attempt fires no second
 *       InitiateCheckout (I-4928-ONE-CHECKOUT-START); a cart attempt that did not start early
 *       still fires its payment-step start, as before #4928
 *  H4   ads not allowed (adPixelsReady false) → nothing fires, and the payment step fires its own
 *       start later if ads are allowed by then
 *  test a person who looks like a test (Mingla's test name / address rule) fires nothing
 *  once the same attempt never fires twice (a later save answering fire again changes nothing)
 *
 * FAILS-ON-REVERT (Payment-start test): delete the "skip if started early" lines in
 * ticketCheckoutService.createTicketCheckout and H2 records two InitiateCheckout calls.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const fireAdInitiateCheckout = jest.fn();
let pixelsReady = true;

jest.mock("../supabase", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}));
jest.mock("../../analytics/webAnalytics", () => ({
  fireAdInitiateCheckout: (...args: unknown[]) => fireAdInitiateCheckout(...args),
  adPixelsReady: () => pixelsReady,
  identifyAdBuyer: jest.fn(() => Promise.resolve()),
  getStoredAdMatchData: () => ({
    fbp: null,
    fbc: null,
    scid: null,
    ttp: null,
    clientUserAgent: null,
    trackingOptOut: false,
  }),
  getStoredClickAttribution: () => ({ clickId: null }),
}));

import { createTicketCheckout } from "../ticketCheckoutService";
import {
  earlyCheckoutStartFired,
  fireUnfinishedEarlyCheckoutStart,
  looksLikeTestCheckout,
  resetUnfinishedCheckoutEnabledCache,
  saveUnfinished,
  type UnfinishedSaveAnswer,
} from "../unfinishedCheckoutService";
import {
  useUnfinishedCheckoutSave,
  type UnfinishedFieldValues,
  type UseUnfinishedCheckoutSave,
} from "../../hooks/useUnfinishedCheckoutSave";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { unmount: () => void };
  act: (callback: () => Promise<void> | void) => Promise<void>;
};

const EVENT_ID = "49280000-0000-4000-8000-000000000005";
const BRAND_ID = "49280000-0000-4000-8000-0000000000b0";
const TICKET = "49280000-0000-4000-8000-0000000000b5";
const SAVE_ID = "49280000-0000-4000-8000-0000000000f5";
const SESSION_ID = "49280000-0000-4000-8000-0000000000e5";
const ATTEMPT = "49280000-0000-4000-8000-0000000000c5";
let keySeq = 0;
const newKey = (): string =>
  `49280000-0000-4000-8000-${String(++keySeq).padStart(12, "0")}`;

// A tab: sessionStorage as buyer web has it.
const store = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  sessionStorage: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};

const buyer = {
  name: "Ada Lovelace",
  email: "ada.lovelace@guest.ng",
  phone: "+2348030000005",
  marketingOptIn: false,
  termsAccepted: true,
};
const lines = [
  {
    ticketTypeId: TICKET,
    ticketName: "General",
    quantity: 2,
    unitPrice: 26.25,
    currency: "NGN",
    isFree: false,
    paymentPlanChoice: "full" as const,
  },
];

function routeInvoke(fire: boolean): void {
  invoke.mockImplementation(async (name: unknown) => {
    if (name === "unfinished-checkout") {
      return { data: { saved: true, id: SAVE_ID, resumeHint: false, adStart: { fire } }, error: null };
    }
    if (name === "ticket-checkout-create") {
      return {
        data: {
          kind: "paid_pending",
          checkoutSessionId: SESSION_ID,
          totalCents: 5600,
          currency: "NGN",
        },
        error: null,
      };
    }
    return { data: null, error: { message: `unexpected ${String(name)}` } };
  });
}

/** Your details: one save with a valid email, then the browser call site's early start. */
async function saveDetails(unfinishedKey: string, who = buyer): Promise<boolean> {
  const answer = await saveUnfinished({
    eventId: EVENT_ID,
    unfinishedKey,
    eventDateId: null,
    eventDateIds: [],
    lines: [{ ticketTypeId: TICKET, quantity: 2 }],
    name: who.name,
    email: who.email,
    step: "details",
  });
  return fireUnfinishedEarlyCheckoutStart({
    answer,
    unfinishedKey,
    eventId: EVENT_ID,
    brandId: BRAND_ID,
    value: 52.5,
    currency: "NGN",
    name: who.name,
    email: who.email,
  });
}

/** Continue to payment, as payment.tsx calls it (the cart attempt's unfinishedKey forwarded). */
async function continueToPayment(unfinishedKey: string): Promise<void> {
  await createTicketCheckout({
    eventId: EVENT_ID,
    brandId: BRAND_ID,
    buyer,
    lines,
    surface: "web",
    checkoutContractVersion: 2,
    checkoutAttemptId: ATTEMPT,
    unfinishedKey,
  });
}

beforeEach(() => {
  invoke.mockReset();
  fireAdInitiateCheckout.mockReset();
  pixelsReady = true;
  store.clear();
});

describe("#4928 S5 early checkout start (browser)", () => {
  test("H1 a first valid email fires one InitiateCheckout with the save's id", async () => {
    routeInvoke(true);
    const key = newKey();
    expect(await saveDetails(key)).toBe(true);
    expect(fireAdInitiateCheckout).toHaveBeenCalledTimes(1);
    expect(fireAdInitiateCheckout).toHaveBeenCalledWith(SAVE_ID, {
      value: 52.5,
      currency: "NGN",
      contentId: EVENT_ID,
      brandId: BRAND_ID,
    });
    expect(earlyCheckoutStartFired(key)).toBe(true);
  });

  // The Payment-start test (spec §7 regression safeguards).
  test("H2 continuing to payment fires no second InitiateCheckout for the same cart attempt", async () => {
    routeInvoke(true);
    const key = newKey();
    await saveDetails(key);
    await continueToPayment(key);
    const startCalls = fireAdInitiateCheckout.mock.calls;
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0]?.[0]).toBe(SAVE_ID);
    // The create still forwards the attempt key, so the server pre-marks its channels.
    const createBody = (invoke.mock.calls.find((call) => call[0] === "ticket-checkout-create")?.[1] as {
      body: Record<string, unknown>;
    }).body;
    expect(createBody.unfinishedKey).toBe(key);
  });

  test("H2 going back, editing the email and continuing again still fires one start", async () => {
    routeInvoke(true);
    const key = newKey();
    await saveDetails(key);
    await saveDetails(key, { ...buyer, email: "ada.l@guest.ng" });
    await continueToPayment(key);
    await continueToPayment(key);
    expect(fireAdInitiateCheckout).toHaveBeenCalledTimes(1);
  });

  test("H2 a cart attempt that did not start early fires its payment-step start, as before", async () => {
    routeInvoke(false);
    const key = newKey();
    expect(await saveDetails(key)).toBe(false);
    await continueToPayment(key);
    expect(fireAdInitiateCheckout).toHaveBeenCalledTimes(1);
    expect(fireAdInitiateCheckout.mock.calls[0]?.[0]).toBe(SESSION_ID);
  });

  test("H2 another cart attempt in the same tab is not suppressed", async () => {
    routeInvoke(true);
    await saveDetails(newKey());
    await continueToPayment(newKey());
    expect(fireAdInitiateCheckout.mock.calls.map((call) => call[0])).toEqual([SAVE_ID, SESSION_ID]);
  });

  test("H4 ads not allowed at save → nothing fires early; payment fires once ads are allowed", async () => {
    routeInvoke(true);
    pixelsReady = false;
    const key = newKey();
    expect(await saveDetails(key)).toBe(false);
    expect(fireAdInitiateCheckout).not.toHaveBeenCalled();
    expect(earlyCheckoutStartFired(key)).toBe(false);
    pixelsReady = true;
    await continueToPayment(key);
    expect(fireAdInitiateCheckout.mock.calls.map((call) => call[0])).toEqual([SESSION_ID]);
  });

  test("test people fire nothing early (name words and test addresses)", async () => {
    routeInvoke(true);
    for (const who of [
      { ...buyer, name: "Demo Buyer" },
      { ...buyer, email: "ada+test@guest.ng" },
      { ...buyer, email: "testing.ada@guest.ng" },
      { ...buyer, email: "ada@usemingla.com" },
      { ...buyer, email: "ada@shop.example" },
    ]) {
      expect(await saveDetails(newKey(), who)).toBe(false);
    }
    expect(fireAdInitiateCheckout).not.toHaveBeenCalled();
    expect(looksLikeTestCheckout("Ada Lovelace", "ada.lovelace@guest.ng")).toBe(false);
    expect(looksLikeTestCheckout("Contestant", "latest@guest.ng")).toBe(false);
  });
});

describe("#4928 S5 the save hook hands each answer to the call site", () => {
  test("onSaved gets the answer and the values sent; the call site fires one start", async () => {
    resetUnfinishedCheckoutEnabledCache();
    invoke.mockImplementation(async (name: unknown, options: unknown) => {
      const body = (options as { body: Record<string, unknown> }).body;
      if (name === "unfinished-checkout" && body.action === "enabled") {
        return { data: { enabled: true }, error: null };
      }
      return { data: { saved: true, id: SAVE_ID, resumeHint: false, adStart: { fire: true } }, error: null };
    });
    const key = newKey();
    const seen: Array<[UnfinishedSaveAnswer, UnfinishedFieldValues]> = [];
    let api: UseUnfinishedCheckoutSave | null = null;
    function Probe(): null {
      api = useUnfinishedCheckoutSave({
        eligible: true,
        eventId: EVENT_ID,
        unfinishedKey: key,
        eventDateId: null,
        eventDateIds: [],
        lines: [{ ticketTypeId: TICKET, quantity: 2 }],
        phoneCountry: "NG",
        onSaved: (answer, sent) => {
          seen.push([answer, sent]);
          fireUnfinishedEarlyCheckoutStart({
            answer, unfinishedKey: key, eventId: EVENT_ID, brandId: BRAND_ID,
            value: 52.5, currency: "NGN", name: sent.name, email: sent.email,
          });
        },
      });
      return null;
    }
    let tree: { unmount: () => void } | null = null;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(React.createElement(Probe));
    });
    await TestRenderer.act(async () => {
      await Promise.resolve();
    });
    const hook = (): UseUnfinishedCheckoutSave => {
      if (api === null) throw new Error("hook not rendered");
      return api;
    };
    expect(hook().active).toBe(true);
    await TestRenderer.act(async () => {
      hook().change("email", buyer.email);
      hook().blur("email");
      await Promise.resolve();
    });
    await TestRenderer.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0].adStart.fire).toBe(true);
    expect(seen[0]?.[1]).toEqual({ name: null, email: buyer.email, phone: null });
    expect(fireAdInitiateCheckout).toHaveBeenCalledTimes(1);
    expect(fireAdInitiateCheckout.mock.calls[0]?.[0]).toBe(SAVE_ID);
    await TestRenderer.act(async () => {
      tree?.unmount();
    });
  });
});
