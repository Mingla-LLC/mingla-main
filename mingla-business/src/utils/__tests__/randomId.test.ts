/**
 * randomId regression tests — ORCH-0787, rewritten for #4656.
 *
 * ORCH-0787 made randomId never throw on Hermes by falling back to a
 * `Date.now() + Math.random` base36 string. #4656 proved that fallback was the
 * contacts-import failure on the phone: the key feeds a Postgres uuid argument
 * and the base36 value raised 22P02. randomId is now an alias of the one
 * secure ID owner (lib/secureId), decision D1 (fail closed):
 *   1. Always a strict RFC 4122 v4 UUID, inside ORCH-0787's 8..128 contract.
 *   2. Uses crypto.randomUUID() when available.
 *   3. Hermes (no randomUUID): built from crypto.getRandomValues.
 *   4. No secure source at all: throws `secure_random_unavailable`, never a
 *      Math.random value.
 */
import { randomBytes } from "node:crypto";
import { randomId } from "../randomId";

const STRICT_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("randomId", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const setCrypto = (value: unknown): void => {
    Object.defineProperty(globalThis, "crypto", { configurable: true, writable: true, value });
  };
  const getRandomValues = (array: Uint8Array): Uint8Array => {
    array.set(randomBytes(array.length));
    return array;
  };

  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    jest.restoreAllMocks();
  });

  it("returns a strict v4 UUID inside the Idempotency-Key 8..128 contract", () => {
    for (let i = 0; i < 50; i++) {
      const id = randomId();
      expect(id).toMatch(STRICT_V4);
      expect(id.length).toBeGreaterThanOrEqual(8);
      expect(id.length).toBeLessThanOrEqual(128);
    }
  });

  it("uses crypto.randomUUID() when available", () => {
    const spy = jest.fn(() => "11111111-2222-4333-8444-555555555555");
    setCrypto({ randomUUID: spy });
    expect(randomId()).toBe("11111111-2222-4333-8444-555555555555");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("Hermes (getRandomValues only): still a strict v4 UUID, and two calls differ", () => {
    setCrypto({ getRandomValues });
    const a = randomId();
    const b = randomId();
    expect(a).toMatch(STRICT_V4);
    expect(b).toMatch(STRICT_V4);
    expect(a).not.toBe(b);
  });

  it("no secure source: fails closed with secure_random_unavailable, never Math.random", () => {
    setCrypto(undefined);
    const weak = jest.spyOn(Math, "random");
    let caught: unknown = null;
    try {
      randomId();
    } catch (error) {
      caught = error;
    }
    const calls = weak.mock.calls.length;
    expect(String(caught)).toContain("secure_random_unavailable");
    expect(calls).toBe(0);
  });
});
