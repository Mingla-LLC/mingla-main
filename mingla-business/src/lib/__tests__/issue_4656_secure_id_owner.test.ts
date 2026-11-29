// MINGLA-INVARIANT: I-4656-ONE-SECURE-ID-OWNER-HOST | issue #4656 | In the Host app, secure random IDs come only from lib/secureId (installed at app entry); no other non-web file calls crypto.randomUUID or getRandomValues or hand-builds a UUID, and every generator yields a strict v4 UUID with crypto removed.
/**
 * #4656 — Hermes has no crypto.randomUUID, and jest on Node always has it, so
 * every old fallback (the Blast `Date.now()…-0000-4000-8000-…` id, randomId's
 * base36 key) never ran in CI. These tests run the PHONE path: crypto removed,
 * the react-native-get-random-values polyfill mocked to install only
 * getRandomValues, and every generator checked against the strict v4 pattern.
 *
 * FAILS-ON-REVERT: restore campaignChannelGroupService's old fallback, or
 * randomId's base36 fallback, and the generator cases fail; drop the v4 bit
 * setting in secureId and SC-1 fails; re-add a hand-built UUID anywhere under
 * src/ or app/ and the scan fails.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

const STRICT_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ORIGINAL_CRYPTO = Object.getOwnPropertyDescriptor(globalThis, "crypto");

type Profile = "polyfill" | "getRandomValuesOnly" | "none";

function setCrypto(value: unknown): void {
  Object.defineProperty(globalThis, "crypto", { configurable: true, writable: true, value });
}

const nodeGetRandomValues = (array: Uint8Array): Uint8Array => {
  array.set(randomBytes(array.length));
  return array;
};

/** Load a module fresh under a Hermes-like crypto profile. */
function loadUnder<T>(profile: Profile, modulePath: string): T {
  jest.resetModules();
  jest.doMock("../../services/supabase", () => ({ supabase: {} }));
  if (profile === "polyfill") {
    // Hermes: no global crypto until the polyfill installs getRandomValues.
    setCrypto(undefined);
    jest.doMock("react-native-get-random-values", () => {
      setCrypto({ getRandomValues: nodeGetRandomValues });
      return {};
    });
  } else if (profile === "getRandomValuesOnly") {
    setCrypto({ getRandomValues: nodeGetRandomValues });
    jest.doMock("react-native-get-random-values", () => ({}));
  } else {
    setCrypto(undefined);
    jest.doMock("react-native-get-random-values", () => {
      throw new Error("NativeModule.RNGetRandomValues is null");
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(modulePath) as T;
}

beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  if (ORIGINAL_CRYPTO) Object.defineProperty(globalThis, "crypto", ORIGINAL_CRYPTO);
  jest.restoreAllMocks();
});

/** Run `mint`, counting Math.random calls made by it alone; returns the error it threw. */
function thrownWithoutMathRandom(mint: () => unknown): unknown {
  const weak = jest.spyOn(Math, "random");
  weak.mockClear();
  let caught: unknown = null;
  try {
    mint();
  } catch (error) {
    caught = error;
  }
  const calls = weak.mock.calls.length;
  weak.mockRestore();
  expect(calls).toBe(0);
  return caught;
}

function expectStrictDistinct(mint: () => string, count = 1000): void {
  const seen = new Set<string>();
  for (let i = 0; i < count; i += 1) {
    const value = mint();
    expect(value).toMatch(STRICT_V4);
    seen.add(value);
  }
  expect(seen.size).toBe(count);
}

describe("#4656 SC-1 newUuid on the phone path", () => {
  it.each<Profile>(["polyfill", "getRandomValuesOnly"])(
    "%s: 1,000 distinct strict v4 UUIDs, never Math.random",
    (profile) => {
      const owner = loadUnder<typeof import("../secureId")>(profile, "../secureId");
      expect(thrownWithoutMathRandom(() => expectStrictDistinct(owner.newUuid))).toBeNull();
      expect(owner.secureRandomBytes(32)).toHaveLength(32);
      expect(owner.UUID_V4_PATTERN.source).toBe(STRICT_V4.source);
    },
  );

  it("no secure source: throws secure_random_unavailable and never returns a value", () => {
    const owner = loadUnder<typeof import("../secureId")>("none", "../secureId");
    expect(String(thrownWithoutMathRandom(owner.newUuid))).toContain("secure_random_unavailable");
    expect(String(thrownWithoutMathRandom(() => owner.secureRandomBytes(16)))).toContain(
      "secure_random_unavailable");
  });
});

type Generator = { name: string; module: string; exportName: string };
const GENERATORS: Generator[] = [
  { name: "Blast sibling request id", module: "../../services/marketing/campaignChannelGroupService", exportName: "newSiblingRequestId" },
  { name: "randomId (contacts import idempotency key)", module: "../../utils/randomId", exportName: "randomId" },
  { name: "randomUuid", module: "../../utils/randomId", exportName: "randomUuid" },
  { name: "wizard invite request id", module: "../../services/offeringInvitePlanService", exportName: "createWizardInviteRequestId" },
  { name: "people request id", module: "../../components/people/peopleRequestId", exportName: "createPeopleRequestId" },
  { name: "menu modifier draft id", module: "../../components/venue/menuModifierDraftId", exportName: "createMenuModifierDraftId" },
  { name: "support request id", module: "../../components/support/supportRequestModel", exportName: "createSupportRequestId" },
  { name: "brand id", module: "../../services/brandSetupCore", exportName: "newBrandId" },
  { name: "growth client ref", module: "../../services/growthToolsService", exportName: "mintClientRef" },
  { name: "guest roster request id", module: "../../services/guestRosterService", exportName: "createGuestRosterRequestId" },
  { name: "trip operation id", module: "../../services/tripsService", exportName: "newTripOperationId" },
  { name: "add-on photo id", module: "../../components/addOns/addOnPhotoRules", exportName: "newAddOnPhotoId" },
  { name: "Recent operation id", module: "../../services/businessRecentService", exportName: "newRecentOperationId" },
];

describe("#4656 SC-2 every generator yields a strict v4 UUID with crypto removed", () => {
  it.each(GENERATORS)("$name", ({ module, exportName }) => {
    const mod = loadUnder<Record<string, () => string>>("polyfill", module);
    const mint = mod[exportName];
    expect(typeof mint).toBe("function");
    expectStrictDistinct(mint, 200);
  });

  it("Blast sibling id and contacts-import key fail closed with no secure source", () => {
    const blast = loadUnder<Record<string, () => string>>("none", GENERATORS[0].module);
    expect(() => blast.newSiblingRequestId()).toThrow("secure_random_unavailable");
    const ids = loadUnder<Record<string, () => string>>("none", "../../utils/randomId");
    expect(() => ids.randomId()).toThrow("secure_random_unavailable");
  });

  it("wizard invite id maps a missing source into its typed error", () => {
    const svc = loadUnder<typeof import("../../services/offeringInvitePlanService")>(
      "none", "../../services/offeringInvitePlanService");
    let caught: unknown = null;
    try {
      svc.createWizardInviteRequestId();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(svc.WizardInvitePlanError);
    expect((caught as { code: string }).code).toBe("wizard_invite_secure_random_unavailable");
  });

  it("random byte keys use the secure source: cart key and queue device token", () => {
    const tokens = loadUnder<typeof import("../../utils/venueOfferBookingTokens")>(
      "polyfill", "../../utils/venueOfferBookingTokens");
    expect(tokens.newCartKey()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const queue = loadUnder<typeof import("../../services/queueDeviceToken")>(
      "polyfill", "../../services/queueDeviceToken");
    expect(queue.mintQueueDeviceToken()).toMatch(/^[0-9a-f]{64}$/);
    const none = loadUnder<typeof import("../../utils/venueOfferBookingTokens")>(
      "none", "../../utils/venueOfferBookingTokens");
    expect(String(thrownWithoutMathRandom(none.newCartKey))).toContain("secure_random_unavailable");
  });
});

// --- SC-14: the source scan -------------------------------------------------

const ROOT = path.resolve(__dirname, "../../..");
const OWNERS = new Set(["src/lib/secureId.ts", "src/lib/secureRandomSafe.ts"]);
/** Not ID makers: a fixed all-zero sample link used only for its length. */
const NOT_ID_MAKERS = new Set(["src/utils/marketing/blastFormLink.ts"]);
const FORBIDDEN: Array<[string, RegExp]> = [
  ["crypto.randomUUID", /randomUUID/],
  ["crypto.getRandomValues", /getRandomValues/],
  ["hand-built v4 template", /4xxx-yxxx/],
  ["fixed -4000-8000- UUID", /-4000-8000-/],
  ["Math.random hex", /Math\.random\(\)\.toString\(16/],
];

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

export function scanSource(file: string, source: string): string[] {
  if (OWNERS.has(file) || NOT_ID_MAKERS.has(file)) return [];
  const code = stripComments(source);
  return FORBIDDEN.filter(([, pattern]) => pattern.test(code)).map(
    ([label]) => `${file}: ${label} outside lib/secureId`,
  );
}

function walk(relativeDir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, relativeDir), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    const child = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) out.push(...walk(child));
    else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.web\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      out.push(child);
    }
  }
  return out;
}

describe("#4656 SC-14 one secure ID owner (source scan)", () => {
  it("no non-owner, non-web file under src/ or app/ mints its own id", () => {
    const files = [...walk("src"), ...walk("app")];
    expect(files.length).toBeGreaterThan(500);
    const failures = files.flatMap((file) =>
      scanSource(file, fs.readFileSync(path.join(ROOT, file), "utf8")));
    expect(failures).toEqual([]);
  });

  it("self-test: a planted fallback in any non-owner file is caught", () => {
    const planted = [
      "const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16)}-0000-4000-8000-000000000000`;",
      'return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, f);',
      "crypto.getRandomValues(bytes);",
      "const r = Math.random().toString(16).slice(2);",
    ];
    for (const line of planted) {
      expect(scanSource("src/services/someNewService.ts", line)).not.toEqual([]);
      expect(scanSource("app/(tabs)/new.tsx", line)).not.toEqual([]);
    }
    expect(scanSource("src/lib/secureId.ts", planted[0])).toEqual([]);
  });

  it("the app entry installs the secure source before expo-router", () => {
    const entry = fs.readFileSync(path.join(ROOT, "index.js"), "utf8");
    const install = entry.indexOf('import "./src/lib/installSecureRandom"');
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(entry.indexOf('import "expo-router/entry"'));
    const native = fs.readFileSync(path.join(ROOT, "src/lib/installSecureRandom.native.ts"), "utf8");
    expect(native).toMatch(/ensureSecureRandom\(\)/);
    const web = stripComments(fs.readFileSync(path.join(ROOT, "src/lib/installSecureRandom.ts"), "utf8"));
    expect(web).not.toMatch(/secureRandomSafe|react-native-get-random-values/);
  });
});
