// MINGLA-INVARIANT: I-4736-CONNECT-INJECTION-SAFE | issue #4736 | Every string the native secure setup hands to the web view survives react-native-webview's template-literal injection (no ", \, backtick, ${ or control character), and a hazard fails fast as injection_unsafe instead of a blank screen.
/**
 * #4736 S1 — the native secure setup stayed blank on Android (and iPhone)
 * because the shared appearance's font list held double quotes. The web view
 * pastes the settings' JSON into a JavaScript template literal
 * (react-native-webview 13.17.0 RNCWebView.java:279, RNCWebViewImpl.m:1745),
 * where `\"` loses its escape, so the page's JSON.parse threw before anything
 * mounted.
 *
 * T1 (FAILS-ON-REVERT): putting the double-quoted font back in
 * connectAppearance.ts makes block 1 throw "Expected ',' or '}' after property
 * value in JSON at position …".
 * T2 (adversarial): every hazard in every string leaf is flagged by the guard
 * AND breaks the replay; the rendered native screen reports injection_unsafe
 * at once without loading the SDK; the failure report carries only the
 * allowed fields.
 */
import React from "react";

import { MINGLA_CONNECT_APPEARANCE } from "../connectAppearance";
import {
  buildNativeConnectInjectedObject,
  findWebViewInjectionHazards,
  secureSetupFailureReason,
} from "../nativeConnectOnboarding";

/**
 * Exact replay of the injection: WebView.android.tsx:294 stringifies the
 * object, RNCWebView.java:279 evaluates ``return `<json>`;`` in the page, and
 * the page's bridge runs JSON.parse on what comes back.
 */
const replayInjection = (obj: unknown): unknown => {
  const injected = JSON.stringify(obj);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  const injectedObjectJson = new Function("return `" + injected + "`;") as () => string;
  return JSON.parse(injectedObjectJson());
};

const roundTrips = (obj: unknown): boolean => {
  try {
    return JSON.stringify(replayInjection(obj)) === JSON.stringify(obj);
  } catch {
    return false;
  }
};

describe("#4736 S1 — 1. the settings the native screen hands over survive the injection (T1)", () => {
  test("the real injected object parses back deep-equal after the template-literal replay", () => {
    const injected = buildNativeConnectInjectedObject(MINGLA_CONNECT_APPEARANCE);
    expect(replayInjection(injected)).toEqual(JSON.parse(JSON.stringify(injected)));
  });
  test("the guard finds nothing in the shipped appearance", () => {
    expect(findWebViewInjectionHazards(buildNativeConnectInjectedObject(MINGLA_CONNECT_APPEARANCE))).toEqual([]);
  });
  test("the font list keeps the same families, single-quoted (equivalent CSS on web)", () => {
    expect(MINGLA_CONNECT_APPEARANCE.variables.fontFamily).toBe(
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
    );
  });
  test("control: the old double-quoted font is exactly what broke the page", () => {
    const old = {
      ...MINGLA_CONNECT_APPEARANCE,
      variables: {
        ...MINGLA_CONNECT_APPEARANCE.variables,
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
      },
    };
    expect(() => replayInjection(buildNativeConnectInjectedObject(old))).toThrow(/JSON/);
    expect(findWebViewInjectionHazards(buildNativeConnectInjectedObject(old))).toEqual([
      "$.initParams.appearance.variables.fontFamily",
    ]);
  });
});

describe("#4736 S1 — 2. adversarial: every hazard in every string leaf (T2)", () => {
  const HAZARDS = ['a"b', "a\\b", "a`b", "a${x}b", "a\nb", "a\u0001b", "a\u001fb"];
  const base = buildNativeConnectInjectedObject(MINGLA_CONNECT_APPEARANCE);
  const leaves: string[][] = [];
  const walk = (value: unknown, path: string[]): void => {
    if (typeof value === "string") leaves.push(path);
    else if (typeof value === "object" && value !== null) {
      for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
    }
  };
  walk(base, []);
  const withLeaf = (path: string[], text: string): unknown => {
    const copy = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    let node: Record<string, unknown> = copy;
    for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>;
    node[path[path.length - 1] as string] = text;
    return copy;
  };

  test("there are string leaves to attack (appearance, URLs, collection options)", () => {
    expect(leaves.length).toBeGreaterThan(40);
  });
  test.each(HAZARDS)("hazard %j: the guard flags it in every leaf and the replay never round-trips", (hazard) => {
    for (const path of leaves) {
      const poisoned = withLeaf(path, hazard);
      expect(findWebViewInjectionHazards(poisoned)).toEqual([`$.${path.join(".")}`]);
      expect([path.join("."), roundTrips(poisoned)]).toEqual([path.join("."), false]);
    }
  });
  test("safe punctuation the font list and URLs need is not flagged", () => {
    expect(findWebViewInjectionHazards({ a: "-apple-system, 'Segoe UI'", b: "https://x.test/a?b=c&d=e#f", c: "50% {x}" })).toEqual([]);
    expect(roundTrips({ a: "-apple-system, 'Segoe UI'", b: "https://x.test/a?b=c&d=e#f" })).toBe(true);
  });
  test("a hazard in a key is flagged too", () => {
    expect(findWebViewInjectionHazards({ 'a"b': "x" })).toEqual(["$.<key>"]);
  });
  test("the reason mapping for reporting", () => {
    expect(secureSetupFailureReason({ error: { type: "injection_unsafe" } })).toBe("injection_unsafe");
    expect(secureSetupFailureReason({ error: { type: "load_timeout" } })).toBe("load_timeout");
    expect(secureSetupFailureReason({ error: { type: "native_unavailable" } })).toBe("native_unavailable");
    expect(secureSetupFailureReason({ error: { type: "api_error", message: "free text" } })).toBe("sdk_load_error");
    expect(secureSetupFailureReason(null)).toBe("sdk_load_error");
  });
});

describe("#4736 S1 — 3. the rendered native screen fails fast on an unsafe setting (T2)", () => {
  afterEach(() => {
    jest.resetModules();
    jest.dontMock("react-native");
  });
  test("an unsafe appearance reports injection_unsafe at once and never loads the SDK", async () => {
    const sdkFactory = jest.fn(() => ({}));
    jest.doMock("react-native", () => ({ TurboModuleRegistry: { get: () => ({}) } }));
    jest.doMock("@stripe/stripe-react-native", sdkFactory);
    jest.doMock("expo-constants", () => ({
      __esModule: true,
      default: { expoConfig: { extra: { EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_demo" } } },
    }));
    jest.doMock("../../../services/brandStripeAccountSessionService", () => ({
      fetchBrandStripeAccountSession: jest.fn(),
    }));
    jest.doMock("../connectAppearance", () => ({
      MINGLA_CONNECT_APPEARANCE: { variables: { fontFamily: '"Segoe UI"', colorBackground: "#0f0f11" } },
    }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const native = require("../ConnectOnboardingNative.native") as typeof import("../ConnectOnboardingNative.native");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TestRenderer = require("react-test-renderer") as {
      create(el: React.ReactElement): { toJSON(): unknown; unmount(): void };
      act(cb: () => void | Promise<void>): Promise<void>;
    };
    expect(native.nativeConnectInjectionHazards()).toEqual(["$.initParams.appearance.variables.fontFamily"]);
    const onLoadError = jest.fn();
    let tree!: { toJSON(): unknown; unmount(): void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        React.createElement(native.ConnectOnboardingNative, {
          brandId: "lantern-room",
          clientSecret: "secret_demo",
          onExit: () => undefined,
          onLoadError,
        }),
      );
    });
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(onLoadError).toHaveBeenCalledWith({ error: { type: "injection_unsafe", message: "injection_unsafe" } });
    expect(sdkFactory).not.toHaveBeenCalled();
    expect(tree.toJSON()).toBeNull();
    tree.unmount();
  });
});

describe("#4736 S5 — 4. the failure report: one Sentry event, one analytics event, only the allowed fields", () => {
  afterEach(() => jest.resetModules());
  test("reportSecureSetupFailure sends exactly the spec fields", async () => {
    const captureException = jest.fn();
    const logAppsFlyerEvent = jest.fn();
    jest.doMock("../../../diagnostics/sentry", () => ({ captureException }));
    jest.doMock("../../../services/appsFlyerService", () => ({ logAppsFlyerEvent }));
    jest.doMock("expo-constants", () => ({ __esModule: true, default: { expoConfig: { version: "1.3.1" } } }));
    jest.doMock("expo-updates", () => ({ updateId: "00000000-0000-0000-0000-000000004736" }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { reportSecureSetupFailure } = require("../../brand/brandSetupAnalytics") as typeof import("../../brand/brandSetupAnalytics");
    reportSecureSetupFailure({
      surface: "onboarding",
      reason: "load_timeout",
      platform: "android",
      brandId: "lantern-room-id",
      secondsFromOpen: 25.4,
      attempt: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(captureException).toHaveBeenCalledTimes(1);
    const [error, context] = captureException.mock.calls[0] as [Error, Record<string, unknown>];
    expect(error.message).toBe("connect_secure_setup_failed");
    expect(context).toEqual({
      tags: { surface: "onboarding", reason: "load_timeout", platform: "android", app_version: "1.3.1", update_id: "00000000-0000-0000-0000-000000004736" },
      extra: { seconds_from_open: 25, attempt: 1 },
    });
    expect(logAppsFlyerEvent).toHaveBeenCalledTimes(1);
    expect(logAppsFlyerEvent).toHaveBeenCalledWith("brand_setup_secure_setup_failed", {
      brand_id: "lantern-room-id",
      platform: "android",
      source: "onboarding",
      step: "load_timeout",
      seconds_from_open: "25",
    });
  });
});
