/**
 * #4656 rework — P3: a binary whose get-random-values require succeeds but whose
 * native module is missing throws "Native module not found" only when called;
 * the owner must map it to the named `secure_random_unavailable`.
 * P4: the failure warning is once per session, not once per ID.
 *
 * FAILS-ON-REVERT: drop fillRandom's try/catch and P3 fails; drop the `warned`
 * flag in secureRandomSafe and P4 fails.
 */
const ORIGINAL_CRYPTO = Object.getOwnPropertyDescriptor(globalThis, "crypto");

function setCrypto(value: unknown): void {
  Object.defineProperty(globalThis, "crypto", { configurable: true, writable: true, value });
}

afterEach(() => {
  if (ORIGINAL_CRYPTO) Object.defineProperty(globalThis, "crypto", ORIGINAL_CRYPTO);
  jest.restoreAllMocks();
  jest.resetModules();
});

describe("#4656 rework", () => {
  it("P3: getRandomValues throwing 'Native module not found' becomes secure_random_unavailable", () => {
    jest.resetModules();
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    setCrypto({
      getRandomValues: () => {
        throw new Error("Native module not found");
      },
    });
    jest.doMock("react-native-get-random-values", () => ({}));
    const owner = require("../secureId");
    expect(() => owner.newUuid()).toThrow("secure_random_unavailable");
    expect(() => owner.secureRandomBytes(16)).toThrow("secure_random_unavailable");
  });

  it("P4: with the module missing, 50 IDs warn exactly once", () => {
    jest.resetModules();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    setCrypto(undefined);
    jest.doMock("react-native-get-random-values", () => {
      throw new Error("NativeModule.RNGetRandomValues is null");
    });
    const owner = require("../secureId");
    for (let i = 0; i < 50; i += 1) {
      expect(() => owner.newUuid()).toThrow("secure_random_unavailable");
    }
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
