// MINGLA-INVARIANT: I-4736-NATIVE-PAYOUTS-IN-APP | issue #4736 | On a phone, adding or changing a bank and managing payouts open the payment partner's native payouts component inside the app with a freshly minted "payouts" session; switch off, module missing, a refused session, unsafe settings or a load error show the in-app paused / failure state (reported once), never a browser.
/**
 * #4736 OD-1 (b) — NativePayoutsFlow and ConnectPayoutsNative.
 *
 * FAILS-ON-REVERT: dropping the injection guard from ConnectPayoutsNative
 * fails block 2; minting before the switch check, or swallowing a refused
 * session, fails block 1.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import React from "react";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
type Tree = { root: { findAllByProps: (p: Record<string, unknown>) => Node[] }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  act: (cb: () => Promise<void> | void) => Promise<void>;
  create: (el: React.ReactElement) => Tree;
};
const flush = async (): Promise<void> => {
  await TestRenderer.act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise<void>((r) => setTimeout(r, 0));
  });
};
const host = (tree: Tree, testID: string): Node[] =>
  tree.root.findAllByProps({ testID }).filter((n) => typeof n.type === "string");

describe("#4736 OD-1 (b) — 1. the in-app payouts flow", () => {
  let payoutsProps: { clientSecret: string; onLoadError: (e: unknown) => void; onClose: () => void } | null = null;
  const report = jest.fn();
  let moduleAvailable = true;
  beforeAll(() => {
    Object.defineProperty(require("react-native").Platform, "OS", { configurable: true, get: () => "android" });
    jest.doMock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
    jest.doMock("expo-haptics", () => ({ notificationAsync: jest.fn(async () => undefined), NotificationFeedbackType: { Warning: "w" } }));
    jest.doMock("../../brand/brandSetupAnalytics", () => ({ reportSecureSetupFailure: (...a: unknown[]) => report(...a) }));
    jest.doMock("../ConnectOnboardingNative", () => ({ isNativeConnectModuleAvailable: () => moduleAvailable }));
    jest.doMock("../ConnectPayoutsNative", () => {
      const { View } = require("react-native");
      return {
        ConnectPayoutsNative: (p: { clientSecret: string; onLoadError: (e: unknown) => void; onClose: () => void }) => {
          payoutsProps = p;
          return <View testID="native-payouts" />;
        },
      };
    });
  });
  beforeEach(() => {
    payoutsProps = null;
    report.mockClear();
    moduleAvailable = true;
  });

  const mount = async (props: { flagLive: boolean; mint: () => Promise<string>; onClose?: () => void }): Promise<Tree> => {
    const { NativePayoutsFlow } = require("../NativePayoutsFlow") as typeof import("../NativePayoutsFlow");
    let tree!: Tree;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <NativePayoutsFlow
          open
          title="Add a bank"
          surface="account_management"
          brandId="lantern-room-id"
          mintSecret={props.mint}
          native={{ flagLive: props.flagLive, devForce: false }}
          onClose={props.onClose ?? jest.fn()}
          onSupport={jest.fn()}
        />,
      );
    });
    await flush();
    return tree;
  };

  test("happy: switch on → a fresh payouts session is minted and the native payouts component opens with it", async () => {
    const mint = jest.fn(async () => "cs_test_payouts");
    const onClose = jest.fn();
    const tree = await mount({ flagLive: true, mint, onClose });
    expect(mint).toHaveBeenCalledTimes(1);
    expect(host(tree, "native-payouts")).toHaveLength(1);
    expect(payoutsProps?.clientSecret).toBe("cs_test_payouts");
    expect(report).not.toHaveBeenCalled();
    await TestRenderer.act(async () => payoutsProps?.onClose());
    expect(onClose).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test("a load error shows the failure state (reported once); Try again mints a fresh session and reopens", async () => {
    let n = 0;
    const mint = jest.fn(async (): Promise<string> => { n += 1; return `cs_${n}`; });
    const tree = await mount({ flagLive: true, mint });
    await TestRenderer.act(async () => payoutsProps?.onLoadError({ error: { type: "load_timeout" } }));
    await flush();
    expect(host(tree, "secure-setup-failed")).toHaveLength(1);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]![0]).toMatchObject({ surface: "account_management", reason: "load_timeout", platform: "android", attempt: 1 });
    const retry = tree.root.findAllByProps({ testID: "secure-setup-try-again" }).find((n) => typeof n.props.onPress === "function");
    await TestRenderer.act(async () => (retry?.props.onPress as () => void)());
    await flush();
    expect(mint).toHaveBeenCalledTimes(2);
    expect(host(tree, "native-payouts")).toHaveLength(1);
    tree.unmount();
  });

  test("adversarial: a refused session (e.g. not the brand owner, 403) is the failure state, reported, never a browser", async () => {
    const mint = jest.fn(async () => { throw new Error("forbidden"); });
    const tree = await mount({ flagLive: true, mint });
    expect(host(tree, "secure-setup-failed")).toHaveLength(1);
    expect(host(tree, "native-payouts")).toHaveLength(0);
    // #4736 rework 3 — a session that cannot be minted is not an SDK error.
    expect(report.mock.calls[0]![0]).toMatchObject({ reason: "session_unavailable" });
    tree.unmount();
  });

  test("adversarial: switch off or module missing → the paused state, nothing minted", async () => {
    const mint = jest.fn(async () => "cs");
    const off = await mount({ flagLive: false, mint });
    expect(host(off, "secure-setup-paused")).toHaveLength(1);
    expect(mint).not.toHaveBeenCalled();
    expect(report.mock.calls[0]![0]).toMatchObject({ reason: "flag_off" });
    off.unmount();
    moduleAvailable = false;
    const missing = await mount({ flagLive: true, mint });
    expect(host(missing, "secure-setup-paused")).toHaveLength(1);
    expect(mint).not.toHaveBeenCalled();
    missing.unmount();
  });
});

describe("#4736 OD-1 (b) — 2. the native payouts view keeps the injection guard", () => {
  afterEach(() => {
    jest.resetModules();
    jest.dontMock("react-native");
  });
  test("an unsafe appearance reports injection_unsafe at once and never loads the SDK", async () => {
    jest.resetModules();
    const sdkFactory = jest.fn(() => ({}));
    // The native module IS linked here, so only the guard keeps the SDK unloaded.
    jest.doMock("react-native", () => {
      const RN = jest.requireActual("react-native");
      return Object.assign(Object.create(RN), { TurboModuleRegistry: { get: () => ({}) } });
    });
    jest.doMock("@stripe/stripe-react-native", sdkFactory);
    jest.doMock("expo-constants", () => ({ __esModule: true, default: { expoConfig: { extra: { EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_demo" } } } }));
    jest.doMock("../../../services/brandStripeAccountSessionService", () => ({ fetchBrandStripeAccountSession: jest.fn() }));
    jest.doMock("../connectAppearance", () => ({ MINGLA_CONNECT_APPEARANCE: { variables: { fontFamily: '"Segoe UI"' } } }));
    const view = require("../ConnectPayoutsNative.native") as typeof import("../ConnectPayoutsNative.native");
    expect(view.nativePayoutsInjectionHazards()).toEqual(["$.initParams.appearance.variables.fontFamily"]);
    const onLoadError = jest.fn();
    // Fresh React + renderer from the same (reset) registry as the view.
    const FreshReact = require("react") as typeof React;
    const FreshRenderer = require("react-test-renderer") as typeof TestRenderer;
    let tree!: Tree;
    await FreshRenderer.act(async () => {
      tree = FreshRenderer.create(
        FreshReact.createElement(view.ConnectPayoutsNative, {
          title: "Add a bank",
          clientSecret: "cs",
          fetchFreshClientSecret: jest.fn(),
          onClose: jest.fn(),
          onLoadError,
        }),
      );
    });
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(onLoadError).toHaveBeenCalledWith({ error: { type: "injection_unsafe", message: "injection_unsafe" } });
    expect(sdkFactory).not.toHaveBeenCalled();
    tree.unmount();
  });
  test("the shipped appearance is safe for the payouts view too", () => {
    const { buildNativePayoutsInjectedObject, findWebViewInjectionHazards } = jest.requireActual("../nativeConnectOnboarding") as typeof import("../nativeConnectOnboarding");
    const { MINGLA_CONNECT_APPEARANCE } = jest.requireActual("../connectAppearance") as typeof import("../connectAppearance");
    expect(findWebViewInjectionHazards(buildNativePayoutsInjectedObject(MINGLA_CONNECT_APPEARANCE))).toEqual([]);
  });
});
