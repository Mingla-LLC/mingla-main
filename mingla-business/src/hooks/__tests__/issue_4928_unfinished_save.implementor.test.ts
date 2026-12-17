/**
 * #4928 S1 — buyer web saves Your details as they type.
 *
 *  SC-A1  a valid value saves after 1.5 s idle, or at once on blur, and shows "Saved"
 *  SC-A2  a half-typed (invalid) value is never sent and shows no tick
 *  SC-A3  nothing is sent before the first valid field
 *  SC-A4  a failed save shows "Not saved yet", retries in the background, and saves when the
 *         network returns
 *  spacing: never more than one save per 1.5 s
 *  flag:  the switch read failing reads as off (no tick may claim a save that is not happening)
 *  wire:  the save body carries the cart and only valid contact; the paid create forwards the
 *         cart attempt's unfinishedKey and omits it when absent (byte-identical)
 *
 * FAILS-ON-REVERT: delete the `unfinishedKey` spread in ticketCheckoutService.createTicketCheckout
 * and the forwarding test fails; make the controller send on every change and SC-A2/spacing fail.
 */
import { describe, expect, jest, test, beforeEach } from "@jest/globals";

const invoke = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../services/supabase", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}));
jest.mock("../../analytics/webAnalytics", () => ({
  fireAdInitiateCheckout: jest.fn(),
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

import {
  createUnfinishedSaveController,
  UNFINISHED_IDLE_MS,
  type UnfinishedFieldValues,
  type UnfinishedStatuses,
} from "../useUnfinishedCheckoutSave";
import {
  buildUnfinishedSaveBody,
  isUnfinishedCheckoutEnabled,
  resetUnfinishedCheckoutEnabledCache,
} from "../../services/unfinishedCheckoutService";
import { createTicketCheckout } from "../../services/ticketCheckoutService";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const TT = "22222222-2222-4222-8222-222222222222";
const KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** A fake clock driving the controller. */
const fakeTimers = () => {
  let now = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      set: (fn: () => void, ms: number) => {
        seq += 1;
        pending.set(seq, { at: now + ms, fn });
        return seq;
      },
      clear: (handle: unknown) => {
        pending.delete(handle as number);
      },
      now: () => now,
    },
    advance: async (ms: number) => {
      const target = now + ms;
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      now = target;
      await Promise.resolve();
      await Promise.resolve();
    },
  };
};

const setup = (fail: () => boolean = () => false) => {
  const clock = fakeTimers();
  const sent: UnfinishedFieldValues[] = [];
  let last: UnfinishedStatuses = { name: "idle", email: "idle", phone: "idle" };
  const controller = createUnfinishedSaveController(
    (values) => {
      sent.push(values);
      return fail() ? Promise.reject(new Error("offline")) : Promise.resolve();
    },
    (statuses) => {
      last = statuses;
    },
    clock.timers,
  );
  return { clock, sent, controller, statuses: () => last };
};

describe("#4928 save-as-you-type controller", () => {
  test("SC-A3 + SC-A2: nothing is sent before a valid field; a half-typed email is never sent", async () => {
    const t = setup();
    t.controller.change("email", null); // "tolu@example" — invalid, handed over as null
    t.controller.blur("email");
    await t.clock.advance(5000);
    expect(t.sent).toHaveLength(0);
    expect(t.statuses().email).toBe("idle");
  });

  test("SC-A1: a valid email saves 1.5 s after the last keystroke and shows Saved", async () => {
    const t = setup();
    t.controller.change("email", "ada@guest.ng");
    await t.clock.advance(UNFINISHED_IDLE_MS - 1);
    expect(t.sent).toHaveLength(0);
    await t.clock.advance(1);
    expect(t.sent).toEqual([{ name: null, email: "ada@guest.ng", phone: null }]);
    expect(t.statuses().email).toBe("saved");
  });

  test("SC-A1: blur saves at once; editing again clears the tick until the new value saves", async () => {
    const t = setup();
    t.controller.change("name", "Ada Lovelace");
    t.controller.blur("name");
    await t.clock.advance(0);
    expect(t.sent).toHaveLength(1);
    expect(t.statuses().name).toBe("saved");
    t.controller.change("name", null); // cleared to one character
    expect(t.statuses().name).toBe("idle");
  });

  test("spacing: never more than one save per 1.5 s; the latest values go in the next one", async () => {
    const t = setup();
    t.controller.change("name", "Ada Lovelace");
    t.controller.blur("name");
    await t.clock.advance(0);
    t.controller.change("email", "ada@guest.ng");
    t.controller.blur("email");
    await t.clock.advance(100);
    expect(t.sent).toHaveLength(1);
    await t.clock.advance(UNFINISHED_IDLE_MS);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]).toEqual({ name: "Ada Lovelace", email: "ada@guest.ng", phone: null });
    expect(t.statuses()).toEqual({ name: "saved", email: "saved", phone: "idle" });
  });

  test("SC-A4: offline shows Not saved yet, retries, and saves when the network returns", async () => {
    let offline = true;
    const t = setup(() => offline);
    t.controller.change("phone", "+2348030000000");
    t.controller.blur("phone");
    await t.clock.advance(0);
    expect(t.statuses().phone).toBe("failed");
    await t.clock.advance(2000); // first background retry, still offline
    expect(t.sent.length).toBeGreaterThanOrEqual(2);
    expect(t.statuses().phone).toBe("failed");
    offline = false;
    t.controller.online();
    await t.clock.advance(UNFINISHED_IDLE_MS);
    expect(t.statuses().phone).toBe("saved");
  });

  test("dispose stops every timer", async () => {
    const t = setup();
    t.controller.change("email", "ada@guest.ng");
    t.controller.dispose();
    await t.clock.advance(10000);
    expect(t.sent).toHaveLength(0);
  });
});

describe("#4928 wire contract", () => {
  beforeEach(() => {
    invoke.mockReset();
    resetUnfinishedCheckoutEnabledCache();
  });

  test("the save body carries the cart and only the fields given; never a price", () => {
    const body = buildUnfinishedSaveBody({
      eventId: EVENT_ID,
      unfinishedKey: KEY,
      eventDateId: null,
      eventDateIds: [],
      lines: [
        { ticketTypeId: TT, quantity: 2 },
        { ticketTypeId: "33333333-3333-4333-8333-333333333333", quantity: 0 },
      ],
      email: "ada@guest.ng",
      step: "details",
    });
    expect(body).toEqual(expect.objectContaining({
      action: "save",
      eventId: EVENT_ID,
      unfinishedKey: KEY,
      cart: { lines: [{ ticketTypeId: TT, quantity: 2 }] },
      email: "ada@guest.ng",
      step: "details",
      surface: "web",
    }));
    expect(body).not.toHaveProperty("name");
    expect(body).not.toHaveProperty("phone");
    expect(JSON.stringify(body)).not.toMatch(/price|total|currency/i);
  });

  test("the switch read failing reads as off", async () => {
    invoke.mockResolvedValueOnce({ data: null, error: new Error("down") });
    await expect(isUnfinishedCheckoutEnabled()).resolves.toBe(false);
    resetUnfinishedCheckoutEnabledCache();
    invoke.mockResolvedValueOnce({ data: { enabled: true }, error: null });
    await expect(isUnfinishedCheckoutEnabled()).resolves.toBe(true);
  });

  const createInput = {
    eventId: EVENT_ID,
    buyer: {
      name: "Ada Lovelace",
      email: "ada@guest.ng",
      phone: "+2348030000000",
      marketingOptIn: true,
      termsAccepted: true,
    },
    lines: [
      {
        ticketTypeId: TT,
        ticketName: "General",
        quantity: 2,
        unitPrice: 25,
        currency: "NGN",
        isFree: false,
        paymentPlanChoice: "full" as const,
      },
    ],
    surface: "web" as const,
    checkoutContractVersion: 2 as const,
    checkoutAttemptId: KEY,
  };

  test("the paid create forwards the cart attempt's unfinishedKey; absent, the body has no key", async () => {
    invoke.mockResolvedValue({
      data: { kind: "free_completed", orderId: "o", checkoutSessionId: "cs", totalCents: 0, currency: "NGN", tickets: [] },
      error: null,
    });
    await createTicketCheckout({ ...createInput, unfinishedKey: KEY });
    const withKey = (invoke.mock.calls[0][1] as { body: Record<string, unknown> }).body;
    expect(withKey.unfinishedKey).toBe(KEY);
    await createTicketCheckout(createInput);
    const without = (invoke.mock.calls[1][1] as { body: Record<string, unknown> }).body;
    expect(without).not.toHaveProperty("unfinishedKey");
  });
});
