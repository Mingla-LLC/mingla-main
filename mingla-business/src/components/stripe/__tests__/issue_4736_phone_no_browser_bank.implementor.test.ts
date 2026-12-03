// MINGLA-INVARIANT: I-4736-PHONE-NO-BROWSER-BANK | issue #4736 | On a phone, adding a bank, payout management, tax and partner payouts never open a browser: native secure setup or the in-app failure / paused / "on a computer" state; old connect-* links redirect to Payments or Account.
/**
 * #4736 S2 (T3) — Android hands every claimed host.usemingla.com/connect-*
 * page straight back to the app, so the browser sheet looped hosts to "Open
 * onboarding in the browser". Seth's decision D1: adding a bank stays in the
 * app.
 *
 * FAILS-ON-REVERT: putting any WebBrowser / openAuthSessionAsync call back on a
 * phone path in the four caller files fails block 1; the deleted fallback
 * screen coming back fails block 2; the redirect target logic fails block 3.
 */
import fs from "fs";
import path from "path";

import { decideConnectOnboardingSurface, unavailableSurfaceReason } from "../nativeConnectOnboarding";

jest.mock("expo-router", () => ({ Redirect: () => null, useLocalSearchParams: () => ({}) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { connectLinkRedirectTarget } = require("../ConnectLinkRedirect") as typeof import("../ConnectLinkRedirect");

const ROOT = path.resolve(__dirname, "../../../..");
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), "utf8");
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Body of `const <name> = useCallback(` up to the next top-level `const handle`. */
const handler = (source: string, name: string): string => {
  const start = source.indexOf(`const ${name} = useCallback(`);
  expect([name, start]).not.toEqual([name, -1]);
  const next = source.indexOf("\n  const ", start + 10);
  return source.slice(start, next === -1 ? undefined : next);
};

describe("#4736 T3 — 1. no browser on a phone path", () => {
  test("bank setup (BrandOnboardView) has no browser at all", () => {
    const view = stripComments(read("src/components/brand/BrandOnboardView.tsx"));
    expect(view).not.toMatch(/expo-web-browser|openAuthSessionAsync|openBrowserAsync/);
    // OD-1 (b): the phone check comes first and opens the native payouts flow.
    expect(handler(view, "handleAddBank")).toMatch(/if \(Platform\.OS !== "web"\) \{[\s\S]*?setPayoutsOpen\(true\);\s*return;/);
    expect(view).toMatch(/<NativePayoutsFlow[\s\S]*?surface="account_management"/);
  });
  test("partner earnings has no browser at all; manage opens the native payouts flow", () => {
    const earnings = stripComments(read("app/partner/earnings.tsx"));
    expect(earnings).not.toMatch(/expo-web-browser|openAuthSessionAsync|openBrowserAsync/);
    expect(handler(earnings, "handleManageStripe")).toMatch(
      /if \(Platform\.OS !== "web"\) \{\s*setPartnerPayoutsOpen\(true\);\s*return;/,
    );
    expect(earnings).toMatch(/refreshPartnerAccountSession\("payouts"\)/);
    expect(earnings).toMatch(/<ConnectOnboardingNative[\s\S]*fetchFreshClientSecret=\{fetchPartnerFreshSecret\}/);
  });
  test("Payments: add bank opens the native payouts flow and tax the computer state, BEFORE any session or browser", () => {
    const payments = stripComments(read("src/components/brand/BrandPaymentsView.tsx"));
    for (const [name, phone] of [["handleOpenAccountManagement", "setPayoutsOpen\\(true\\)"], ["handleOpenTaxDashboard", 'setPhoneStopGap\\(\\{ kind: "tax"']] as const) {
      const body = handler(payments, name);
      const phoneReturn = body.search(new RegExp(`if \\(Platform\\.OS !== "web"\\) \\{\\s*(//[^\\n]*\\s*)?${phone}`));
      expect([name, phoneReturn > -1]).toEqual([name, true]);
      for (const after of ["mutateAsync(", "mutate(", "openAuthSessionAsync("]) {
        const idx = body.indexOf(after);
        if (idx > -1) expect([name, after, idx > phoneReturn]).toEqual([name, after, true]);
      }
    }
  });
  test("the tax hook refuses to open a browser on a phone", () => {
    const hook = stripComments(read("src/hooks/useBrandStripeTaxAccountSession.ts"));
    const guard = hook.indexOf('if (Platform.OS !== "web") {');
    expect(guard).toBeGreaterThan(-1);
    expect(hook.indexOf("throw new Error(\"tax_tools_web_only\")")).toBeGreaterThan(guard);
    expect(hook.indexOf("WebBrowser.openAuthSessionAsync")).toBeGreaterThan(guard);
  });
  test("a phone never gets the browser surface", () => {
    for (const os of ["ios", "android"]) {
      for (const flagLive of [true, false]) for (const moduleAvailable of [true, false]) for (const loadFailed of [true, false]) {
        const input = { os, flagLive, devForce: false, moduleAvailable, loadFailed };
        expect(decideConnectOnboardingSurface(input)).not.toBe("browser");
      }
    }
    expect(unavailableSurfaceReason({ os: "android", flagLive: false, devForce: false, moduleAvailable: true, loadFailed: false })).toBe("flag_off");
    expect(unavailableSurfaceReason({ os: "android", flagLive: true, devForce: false, moduleAvailable: false, loadFailed: false })).toBe("native_unavailable");
    expect(unavailableSurfaceReason({ os: "android", flagLive: true, devForce: false, moduleAvailable: true, loadFailed: true })).toBe("sdk_load_error");
  });
});

describe("#4736 T3 — 2. the in-app states and the deleted fallback", () => {
  test("the 'Open onboarding in the browser' screen is gone", () => {
    expect(fs.existsSync(path.join(ROOT, "src/components/stripe/NativeConnectWebOnlyFallback.tsx"))).toBe(false);
  });
  test("the failure state copy never names the partner or says business", () => {
    const words = read("src/i18n/locales/en/brandSetup.secureSetup.json");
    expect(words).not.toMatch(/stripe|paystack|business/i);
    const component = stripComments(read("src/components/stripe/ConnectSetupFailedState.tsx"));
    expect(component).not.toMatch(/expo-web-browser|openAuthSessionAsync|Linking\.openURL\(`https/);
  });
});

describe("#4736 T3 — 3. old connect-* links on a phone", () => {
  test("a valid brand id lands on that brand's Payments page", () => {
    expect(connectLinkRedirectTarget("4736A0B1-0000-4000-8000-000000004736")).toBe(
      "/brand/4736a0b1-0000-4000-8000-000000004736/payments",
    );
    expect(connectLinkRedirectTarget(["4736a0b1-0000-4000-8000-000000004736"])).toBe(
      "/brand/4736a0b1-0000-4000-8000-000000004736/payments",
    );
  });
  test("anything else lands on Account (never a path built from raw input)", () => {
    for (const bad of [undefined, "", "lantern-room", "../../x", "4736a0b1-0000-4000-8000-000000004736/../../x", 7]) {
      expect(connectLinkRedirectTarget(bad)).toBe("/(tabs)/account");
    }
  });
});

describe("#4736 T4 — the apps stop claiming the secure-setup pages (S3)", () => {
  const CONNECT = /\/connect-(onboarding|account-management|partner-onboarding|partner-account-management|tax-registrations)/;
  test("Android intent filters claim no connect-* path (ships with the next store build)", () => {
    const appJson = JSON.parse(read("app.json")) as {
      expo: { android: { intentFilters: { data?: { path?: string; pathPrefix?: string }[] }[] } };
    };
    const paths = appJson.expo.android.intentFilters
      .flatMap((filter) => filter.data ?? [])
      .flatMap((item) => [item.path, item.pathPrefix])
      .filter((p): p is string => typeof p === "string");
    expect(paths.filter((p) => CONNECT.test(p))).toEqual([]);
    expect(paths).toContain("/accept-brand-invitation");
  });
  test("the Host iPhone associated-domains file claims no connect-* path", () => {
    const aasa = JSON.parse(read("public/.well-known/apple-app-site-association")) as {
      applinks: { details: { appIDs: string[]; components: { "/": string }[] }[] };
    };
    const host = aasa.applinks.details.find((d) => d.appIDs.includes("782KVMY869.com.sethogieva.minglabusiness"));
    expect(host).toBeDefined();
    expect(host?.components.map((c) => c["/"]).filter((p) => CONNECT.test(p))).toEqual([]);
  });
});
