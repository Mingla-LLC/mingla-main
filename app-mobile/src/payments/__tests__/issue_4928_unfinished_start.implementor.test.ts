/**
 * #4928 S1 (SC-A5) — Explorer: a signed-in buyer whose paid ticket cart reaches the pay step
 * starts an unfinished-checkout record; the same attempt key rides on the native create.
 *
 *  - the start body carries the cart and NO contact (the server resolves it from the account)
 *  - one key per event per attempt; peek is empty until a start ran; cleared after the create
 *  - a failed start never throws (it must never affect the checkout)
 *  - the native create spreads the key only when a start ran (byte-identical otherwise)
 *  - the cart sheet starts only for a signed-in buyer with a paid quote, once per opening
 *
 * FAILS-ON-REVERT: delete `...unfinishedKeyField(input.eventId)` from nativeCheckoutFlow, or the
 * `startUnfinished` effect from TicketCartSheet, and the source-contract tests fail.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const mockInvoke = jest.fn();
jest.mock("../../services/supabase", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
  },
}));

import {
  buildStartUnfinishedBody,
  clearUnfinishedKey,
  peekUnfinishedKey,
  startUnfinished,
  unfinishedKeyFor,
} from "../../services/unfinishedCheckoutService";

const EVENT = "11111111-1111-4111-8111-111111111111";
const TT = "22222222-2222-4222-8222-222222222222";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

beforeEach(() => {
  mockInvoke.mockReset();
  clearUnfinishedKey(EVENT);
});

test("the start body carries the cart, step=payment, surface=native, and no contact", () => {
  const body = buildStartUnfinishedBody(
    { eventId: EVENT, eventDateIds: [], lines: [{ ticketTypeId: TT, quantity: 2 }] },
    "k",
  );
  expect(body).toEqual({
    action: "save",
    eventId: EVENT,
    unfinishedKey: "k",
    cart: { lines: [{ ticketTypeId: TT, quantity: 2 }] },
    step: "payment",
    surface: "native",
  });
  expect(JSON.stringify(body)).not.toMatch(/email|phone|name|total|price/i);
});

test("one key per event attempt; peek is empty until a start ran; cleared after the create", async () => {
  expect(peekUnfinishedKey(EVENT)).toBeUndefined();
  mockInvoke.mockResolvedValue({ data: { saved: true }, error: null });
  await expect(
    startUnfinished({ eventId: EVENT, eventDateIds: [], lines: [{ ticketTypeId: TT, quantity: 1 }] }),
  ).resolves.toBe(true);
  const key = peekUnfinishedKey(EVENT);
  expect(key).toMatch(UUID);
  expect(unfinishedKeyFor(EVENT)).toBe(key);
  expect(mockInvoke).toHaveBeenCalledWith("unfinished-checkout", {
    body: expect.objectContaining({ unfinishedKey: key, surface: "native" }),
  });
  clearUnfinishedKey(EVENT);
  expect(peekUnfinishedKey(EVENT)).toBeUndefined();
  expect(unfinishedKeyFor(EVENT)).not.toBe(key);
});

test("a failed or refused start never throws", async () => {
  mockInvoke.mockRejectedValueOnce(new Error("offline"));
  await expect(
    startUnfinished({ eventId: EVENT, eventDateIds: [], lines: [{ ticketTypeId: TT, quantity: 1 }] }),
  ).resolves.toBe(false);
  mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("429") });
  await expect(
    startUnfinished({ eventId: EVENT, eventDateIds: [], lines: [{ ticketTypeId: TT, quantity: 1 }] }),
  ).resolves.toBe(false);
});

test("an empty cart or a malformed event id never calls the server", async () => {
  await startUnfinished({ eventId: EVENT, eventDateIds: [], lines: [{ ticketTypeId: TT, quantity: 0 }] });
  await startUnfinished({ eventId: "nope", eventDateIds: [], lines: [{ ticketTypeId: TT, quantity: 1 }] });
  expect(mockInvoke).not.toHaveBeenCalled();
});

describe("source contract", () => {
  const flow = readFileSync(join(__dirname, "..", "nativeCheckoutFlow.ts"), "utf8");
  const sheet = readFileSync(
    join(__dirname, "..", "..", "components", "expandedCard", "TicketCartSheet.tsx"),
    "utf8",
  );

  test("the native create forwards the key only when a start ran, and clears it after the create", () => {
    expect(flow).toMatch(/surface: "native",[\s\S]{0,400}\.\.\.unfinishedKeyField\(input\.eventId\)/);
    expect(flow).toMatch(/const key = peekUnfinishedKey\(eventId\);\s*return key !== undefined \? \{ unfinishedKey: key \} : \{\};/);
    expect(flow).toMatch(/if \(!error\) clearUnfinishedKey\(input\.eventId\);/);
  });

  test("the cart sheet starts only for a signed-in buyer with a paid quote, once per opening", () => {
    const at = sheet.indexOf("void startUnfinished({");
    expect(at).toBeGreaterThan(-1);
    const effect = sheet.slice(sheet.lastIndexOf("unfinishedStartedRef = React.useRef(false)", at), at);
    expect(effect).toMatch(/!signedInBuyer/);
    expect(effect).toMatch(/quote\.buyerTotalCents <= 0/);
    expect(effect).toMatch(/unfinishedStartedRef\.current = true;/);
    expect(effect).toMatch(/if \(!visible\) \{\s*unfinishedStartedRef\.current = false;/);
  });
});
