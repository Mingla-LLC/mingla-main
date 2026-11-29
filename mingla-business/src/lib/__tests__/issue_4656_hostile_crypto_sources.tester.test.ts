/**
 * #4656 tester adversarial test (different angle from the implementor's
 * issue_4656_secure_id_owner suite, which covers "source present / absent").
 *
 * This suite attacks the owner with HOSTILE or DEGENERATE sources:
 * - getRandomValues returning boundary bytes (all 0x00, all 0xFF): the version
 *   and variant bits must still be forced, so the id is a strict v4 UUID.
 * - a randomUUID that returns a non-v4 value (the exact production Blast
 *   fallback shape, an uppercase v4, a v1 UUID, an empty string): the owner
 *   must never pass it through; it rebuilds from getRandomValues, or throws
 *   `secure_random_unavailable` when there is none.
 * - the real "binary without RNGetRandomValues" shape: the polyfill's require
 *   SUCCEEDS and installs a getRandomValues that throws when called. The owner
 *   must throw, never return a value.
 *
 * FAILS-ON-REVERT: delete the two version/variant bit lines in
 * src/lib/secureId.ts and the boundary-byte cases fail; drop the
 * UUID_V4_PATTERN check on the randomUUID branch and the hostile randomUUID
 * cases fail.
 */
const STRICT_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ORIGINAL_CRYPTO = Object.getOwnPropertyDescriptor(globalThis, "crypto");

type Owner = { newUuid: () => string; secureRandomBytes: (n: number) => Uint8Array };

function setCrypto(value: unknown): void {
  Object.defineProperty(globalThis, "crypto", { configurable: true, writable: true, value });
}

function fill(byte: number) {
  return (array: Uint8Array): Uint8Array => {
    array.fill(byte);
    return array;
  };
}

function loadOwner(cryptoValue: unknown, polyfill: () => unknown = () => ({})): Owner {
  jest.resetModules();
  setCrypto(cryptoValue);
  jest.doMock("react-native-get-random-values", polyfill);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("../secureId") as Owner;
}

beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.dontMock("react-native-get-random-values");
  if (ORIGINAL_CRYPTO) Object.defineProperty(globalThis, "crypto", ORIGINAL_CRYPTO);
});

describe("#4656 secure id owner under hostile sources", () => {
  it.each([
    ["all 0x00", 0x00, "00000000-0000-4000-8000-000000000000"],
    ["all 0xFF", 0xff, "ffffffff-ffff-4fff-bfff-ffffffffffff"],
  ])("forces version 4 and variant 10xx when getRandomValues returns %s", (_label, byte, expected) => {
    const owner = loadOwner({ getRandomValues: fill(byte) });
    const id = owner.newUuid();
    expect(id).toBe(expected);
    expect(id).toMatch(STRICT_V4);
  });

  it.each([
    ["the production Blast fallback shape", "1a224c42b67-0000-4000-8000-000000000000"],
    ["an uppercase-only non-v4 value", "NOT-A-UUID"],
    ["a v1 UUID", "c232ab00-9414-11ec-b3c8-9e6bdeced846"],
    ["an empty string", ""],
  ])("never passes through a randomUUID that returns %s", (_label, bad) => {
    const owner = loadOwner({ randomUUID: () => bad, getRandomValues: fill(0x5a) });
    const id = owner.newUuid();
    expect(id).not.toBe(bad);
    expect(id).toMatch(STRICT_V4);
  });

  it("throws secure_random_unavailable (never returns) when randomUUID is malformed and getRandomValues is absent", () => {
    const owner = loadOwner({ randomUUID: () => "1a224c42b67-0000-4000-8000-000000000000" });
    expect(() => owner.newUuid()).toThrow("secure_random_unavailable");
  });

  it("lowercases a well-formed uppercase v4 from randomUUID", () => {
    const owner = loadOwner({ randomUUID: () => "3F2504E0-4F89-41D3-9A0C-0305E82C3301" });
    expect(owner.newUuid()).toBe("3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  });

  it("throws (never returns an id) when the polyfill installs but its native module is missing", () => {
    // react-native-get-random-values@1.11: require succeeds, getRandomValues
    // throws "Native module not found" only when called.
    const owner = loadOwner(undefined, () => {
      setCrypto({
        getRandomValues: () => {
          throw new Error("Native module not found");
        },
      });
      return {};
    });
    let returned: unknown = "<none>";
    expect(() => {
      returned = owner.newUuid();
    }).toThrow();
    expect(returned).toBe("<none>");
    expect(() => owner.secureRandomBytes(32)).toThrow();
  });
});
