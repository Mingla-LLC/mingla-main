// @ts-nocheck -- the test supplies a minimal host-component RN runtime (same harness as issue_4420_sign_in_errors_web).
/**
 * #4764 Phase 1 — the /auth route (app/auth/index.tsx) mounted with the REAL
 * BusinessWelcomeScreen. Back on the first step only when there is somewhere
 * to go: a signed-out deep link and the OAuth return open /auth with nothing
 * behind it, where router.back() is a dead tap and would swallow Android back.
 *
 * fails-on-revert: passing `onBack={() => router.back()}` unconditionally
 * turns AR-1 red (proven by mutating app/auth/index.tsx).
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let platformOS = "ios";
const backListeners: Array<() => boolean> = [];

let mockUser: unknown = null;
const mockRouter = {
  canGoBack: jest.fn(() => false),
  back: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
};

jest.mock("react-native", () => {
  const ReactLocal = require("react");
  const host = (name: string) =>
    ReactLocal.forwardRef((props: any, ref: any) =>
      ReactLocal.createElement(name, { ...props, ref }, props.children),
    );
  class Value {
    value: number;
    constructor(value: number) { this.value = value; }
    setValue(value: number) { this.value = value; }
    stopAnimation() {}
  }
  const animation = () => ({ start: (done?: () => void) => done?.() });
  return {
    View: host("View"), Text: host("Text"), Pressable: host("Pressable"),
    Image: host("Image"),
    ActivityIndicator: host("ActivityIndicator"), ScrollView: host("ScrollView"),
    TextInput: host("TextInput"), StatusBar: host("StatusBar"),
    Animated: {
      View: host("Animated.View"), Text: host("Animated.Text"), Value,
      timing: animation, parallel: animation, sequence: animation, stagger: animation,
      delay: animation,
    },
    Easing: { out: (value: unknown) => value, cubic: "cubic" },
    StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {}, absoluteFillObject: {}, hairlineWidth: 0.5 },
    Platform: {
      get OS() { return platformOS; },
      select: (options: any) => options[platformOS] ?? options.default,
    },
    Alert: { alert: jest.fn() },
    BackHandler: {
      addEventListener: (_event: string, listener: () => boolean) => {
        backListeners.push(listener);
        return {
          remove: () => {
            const at = backListeners.indexOf(listener);
            if (at >= 0) backListeners.splice(at, 1);
          },
        };
      },
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: jest.fn(() => Promise.resolve(false)),
      addEventListener: () => ({ remove: jest.fn() }),
    },
    Keyboard: { addListener: () => ({ remove: jest.fn() }), dismiss: jest.fn() },
    AppState: { currentState: "active", addEventListener: () => ({ remove: jest.fn() }) },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    useColorScheme: () => "dark",
  };
});

jest.mock("react-native-safe-area-context", () => {
  const ReactLocal = require("react");
  return {
    SafeAreaView: (props: any) => ReactLocal.createElement("SafeAreaView", props, props.children),
    useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
  };
});
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
  Redirect: (props: { href: string }) => require("react").createElement("Redirect", props),
}));
jest.mock("../../src/context/AuthContext", () => ({
  useAuth: () => ({
    user: mockUser,
    loading: false,
    signInWithGoogle: jest.fn(() => Promise.resolve({ error: null })),
    signInWithApple: jest.fn(() => Promise.resolve({ error: null })),
    signInWithEmail: jest.fn(() => Promise.resolve({ error: null })),
    verifyEmailOtp: jest.fn(() => Promise.resolve({ error: null })),
  }),
}));
jest.mock("../../src/utils/authNextHandoff", () => ({
  captureNextRoute: jest.fn(),
  consumeNextRoute: jest.fn(() => null),
}));
jest.mock("../../src/utils/nextRoute", () => ({ sanitizeNextRoute: jest.fn(() => null) }));
jest.mock("../../src/utils/responsive", () => ({ s: (value: number) => value, vs: (value: number) => value }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("../../src/utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../../src/utils/paidPublishGuards", () => ({ describeReportedError: jest.fn() }));
jest.mock("../../src/analytics/webAnalytics", () => ({ fireHostSignUpStarted: jest.fn() }));
jest.mock("../../src/components/ui/BrandIcons", () => ({ AppleLogo: () => React.createElement("AppleLogo") }));
jest.mock("../../src/components/ui/Icon", () => ({ Icon: () => React.createElement("Icon") }));
jest.mock("@mingla/brand-assets", () => ({ MINGLA_BUSINESS_LOGO: 4764 }));
jest.mock("../../assets/google_icon.png", () => 2053);
jest.mock("../../src/components/auth/WelcomeVideoBackground", () => ({
  WelcomeVideoBackground: () => React.createElement("WelcomeVideoBackground"),
}), { virtual: true });

import AuthIndex from "../auth/index";

const flush = async () => {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
};
const hostAll = (tree: TestRenderer.ReactTestRenderer, match: (props: any) => boolean) =>
  tree.root.findAll((n: any) => typeof n.type === "string" && match(n.props));
const backControls = (tree: TestRenderer.ReactTestRenderer) =>
  hostAll(tree, (p) => p.testID === "welcome-back");

const mounted: TestRenderer.ReactTestRenderer[] = [];
const mount = async () => {
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<AuthIndex />);
  });
  mounted.push(tree!);
  await flush();
  return tree!;
};
const hardwareBack = async (): Promise<boolean> => {
  let handled = false;
  await act(async () => {
    for (const listener of [...backListeners].reverse()) {
      if (listener()) {
        handled = true;
        break;
      }
    }
  });
  await flush();
  return handled;
};

describe.each(["ios", "android", "web"])("#4764 /auth route back control on %s", (os) => {
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = os;
    mockRouter.canGoBack.mockReturnValue(false);
    const realError = console.error;
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      realError(...args);
    });
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    jest.restoreAllMocks();
  });

  test("AR-1 nothing behind /auth: no back control on the first step, and hardware back is not swallowed", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    const tree = await mount();
    expect(hostAll(tree, (p) => p.testID === "welcome-choice-email")).toHaveLength(1);
    expect(backControls(tree)).toHaveLength(0);
    expect(await hardwareBack()).toBe(false);
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("AR-2 somewhere to go back to: the back control shows and calls router.back()", async () => {
    mockRouter.canGoBack.mockReturnValue(true);
    const tree = await mount();
    const controls = backControls(tree);
    expect(controls).toHaveLength(1);
    await act(async () => { controls[0].props.onPress(); });
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(await hardwareBack()).toBe(true);
    expect(mockRouter.back).toHaveBeenCalledTimes(2);
  });

  // Native only: on web the in-app Back walks window.history (no window in
  // this node environment); the web walk is proven against a fake browser in
  // src/components/auth/__tests__/issue_4764_welcome_screen_web (F13-4).
  (os === "web" ? test.skip : test)("AR-3 on a later step the back control steps back, not out of /auth", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    const tree = await mount();
    await act(async () => {
      hostAll(tree, (p) => p.testID === "welcome-choice-email")[0].props.onPress();
    });
    await flush();
    expect(backControls(tree)).toHaveLength(1);
    await act(async () => { backControls(tree)[0].props.onPress(); });
    await flush();
    expect(hostAll(tree, (p) => p.testID === "welcome-choice-email")).toHaveLength(1);
    expect(backControls(tree)).toHaveLength(0);
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});

describe("#4764 PR review: /auth waits for the sign-in screen's rewind before it redirects", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const hold = require("../../src/components/auth/welcome/signedInRedirectHold");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const handoff = require("../../src/utils/authNextHandoff");
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = "web";
    hold.resetSignedInRedirectHoldForTests();
    const realError = console.error;
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      realError(...args);
    });
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    mockUser = null;
    jest.restoreAllMocks();
  });

  test("AR-W1 a signed-in user while held: no replace and the stored next is not used up; let go: one replace", async () => {
    mockUser = { id: "user-4764" };
    let release!: () => void;
    act(() => { release = hold.holdSignedInRedirect(); });
    await mount();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(handoff.consumeNextRoute).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await flush();
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(handoff.consumeNextRoute).toHaveBeenCalledTimes(1);
  });

  test("AR-W2 nothing held: a signed-in user is redirected at once", async () => {
    mockUser = { id: "user-4764" };
    await mount();
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
  });
});

describe("#4764 PR review: / keeps the sign-in screen up while the rewind is held", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const hold = require("../../src/components/auth/welcome/signedInRedirectHold");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Index = require("../index").default;
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = "web";
    hold.resetSignedInRedirectHoldForTests();
    const realError = console.error;
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      realError(...args);
    });
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    mockUser = null;
    jest.restoreAllMocks();
  });

  const redirects = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAll((n: any) => n.type === "Redirect");

  test("IX-1 signed in while held: still the sign-in screen, no Redirect; let go: the Redirect", async () => {
    mockUser = { id: "user-4764" };
    let release!: () => void;
    act(() => { release = hold.holdSignedInRedirect(); });
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Index />); });
    mounted.push(tree);
    await flush();
    expect(redirects(tree)).toHaveLength(0);
    expect(hostAll(tree, (p) => p.testID === "welcome-choice-email")).toHaveLength(1);
    await act(async () => { release(); });
    await flush();
    expect(redirects(tree)).toHaveLength(1);
  });

  test("IX-2 nothing held: a signed-in user gets the Redirect at once", async () => {
    mockUser = { id: "user-4764" };
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Index />); });
    mounted.push(tree);
    await flush();
    expect(redirects(tree)).toHaveLength(1);
  });
});
