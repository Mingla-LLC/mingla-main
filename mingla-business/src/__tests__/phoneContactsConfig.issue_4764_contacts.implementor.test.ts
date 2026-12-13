/**
 * #4764 N1 — contacts permission lives in the Host app only; both app versions stay equal.
 *
 * Runs each app's REAL Expo config resolver (app.config.js, the function prebuild
 * and EAS call) over its app.json, and asserts on the config it produces, so a
 * plugin filter or override in app.config.js that drops or adds a contacts
 * permission turns this red (a text read of app.json alone would not).
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import * as path from "path";

type ExpoConfig = {
  version?: string;
  plugins?: unknown[];
  ios?: { infoPlist?: Record<string, unknown> };
  android?: { permissions?: string[]; blockedPermissions?: string[] };
};
type Resolver = (context: { config: ExpoConfig }) => ExpoConfig;

const BIZ = path.join(__dirname, "..", "..");
const MOBILE = path.join(BIZ, "..", "app-mobile");

// Local / `npx expo config` resolution: no EAS release profile, no release env.
const SAVED = process.env.EAS_BUILD_PROFILE;
beforeEach(() => { delete process.env.EAS_BUILD_PROFILE; });
afterEach(() => {
  if (SAVED === undefined) delete process.env.EAS_BUILD_PROFILE;
  else process.env.EAS_BUILD_PROFILE = SAVED;
});

function resolve(root: string): ExpoConfig {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const appJson = require(path.join(root, "app.json")) as { expo: ExpoConfig };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const resolver = require(path.join(root, "app.config.js")) as Resolver;
  return resolver({ config: JSON.parse(JSON.stringify(appJson.expo)) as ExpoConfig });
}

const pluginEntry = (config: ExpoConfig, name: string): unknown[] | undefined =>
  (config.plugins ?? []).find((p): p is unknown[] => Array.isArray(p) && p[0] === name);

describe("#4764 contacts native config (resolved by app.config.js)", () => {
  it("Host app declares NSContactsUsageDescription and READ_CONTACTS", () => {
    const business = resolve(BIZ);
    const usage = business.ios?.infoPlist?.NSContactsUsageDescription;
    expect(typeof usage).toBe("string");
    expect((usage as string).length).toBeGreaterThan(10);
    expect(business.android?.permissions).toContain("android.permission.READ_CONTACTS");
    const plugin = pluginEntry(business, "expo-contacts");
    expect((plugin?.[1] as { contactsPermission?: string } | undefined)?.contactsPermission).toBe(usage);
  });

  it("Host app never asks to write contacts", () => {
    const business = resolve(BIZ);
    expect(business.android?.permissions).not.toContain("android.permission.WRITE_CONTACTS");
    expect(business.android?.blockedPermissions).toContain("android.permission.WRITE_CONTACTS");
  });

  it("Explorer (app-mobile) does not gain contacts access", () => {
    const consumer = resolve(MOBILE);
    expect(consumer.ios?.infoPlist?.NSContactsUsageDescription).toBeUndefined();
    expect(consumer.android?.permissions ?? []).not.toContain("android.permission.READ_CONTACTS");
    expect(pluginEntry(consumer, "expo-contacts")).toBeUndefined();
  });

  it("both app versions are equal", () => {
    expect(resolve(BIZ).version).toBe(resolve(MOBILE).version);
  });
});
