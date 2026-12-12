// @ts-nocheck -- the test supplies a minimal host-component RN runtime (same harness as issue_4420_sign_in_errors_web).
/**
 * #4764 Phase 1 — the REAL BusinessWelcomeScreen on web, wired to a fake
 * browser: an array-backed window.history whose back/forward/go fire
 * "popstate" asynchronously (as browsers do), plus a router-like listener,
 * registered before the screen mounts, that rewrites the landed entry's state
 * to `{ id }` the way expo-router does. performance.getEntriesByType and
 * sessionStorage are stubbed.
 *
 * WHAT THIS FILE PROVES
 *   F13-1  a forward step pushes exactly one entry, keeping the router id.
 *   F13-2  browser Back moves the screen to the entry's step, pushing nothing.
 *   F13-3  the landed entry is restamped with its own step, so Forward
 *          reaches the step again.
 *   F13-4  in-app Back and "Change email" walk the history (history.back()).
 *   F13-5  Forward to the code entry after the email changed lands on the
 *          email step and steps back off the code entry, which keeps "code".
 *   F13-6  Back during "Signing you in…" keeps the code step and adds the
 *          code entry back; the email entry keeps its "email" stamp.
 *   F13-7  a reload on a step rewinds to the first step's entry; any other
 *          load does not, and forgets the stored step.
 *   F13-8  the stored step follows the screen, never the email address.
 *   F13-9  an accepted code rewinds the step entries once; later popstates
 *          are ignored.
 *   F6     the web OAuth return note: "cancelled" shows the neutral note once,
 *          "failed" an error note with its reference; native never.
 *
 * fails-on-revert (each proven by mutating BusinessWelcomeScreen.tsx):
 *   no pushWelcomeStep on a forward step      → F13-1, F13-2, F13-3 … red
 *   popstate not calling showStep             → F13-2, F13-3 red
 *   no restamp after popstate                 → F13-3, F13-5, F13-6 red
 *   no rewind on reload                       → F13-7a red
 *   no rewind on success                      → F13-9 red
 *   the `leaving` check removed               → F13-9 red
 *   the F6 setNotice call removed             → F6-1 red
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let platformOS = "web";
const windowSize = { width: 390, height: 844 };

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
    BackHandler: { addEventListener: () => ({ remove: jest.fn() }) },
    AccessibilityInfo: {
      isReduceMotionEnabled: jest.fn(() => Promise.resolve(false)),
      addEventListener: () => ({ remove: jest.fn() }),
    },
    Keyboard: { addListener: () => ({ remove: jest.fn() }), dismiss: jest.fn() },
    AppState: { currentState: "active", addEventListener: () => ({ remove: jest.fn() }) },
    useWindowDimensions: () => windowSize,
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
jest.mock("../../../constants/designSystem", () => jest.requireActual("../../../constants/designSystem"));
jest.mock("../../../utils/responsive", () => ({ s: (value: number) => value, vs: (value: number) => value }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../../../utils/paidPublishGuards", () => ({
  describeReportedError: jest.fn(
    (input: { fallback: string }) => `${input.fallback} We've told the team. Reference TEST4764.`,
  ),
}));
jest.mock("../../../analytics/webAnalytics", () => ({ fireHostSignUpStarted: jest.fn() }));
jest.mock("../../ui/BrandIcons", () => ({ AppleLogo: () => React.createElement("AppleLogo") }));
jest.mock("../../ui/Icon", () => ({ Icon: () => React.createElement("Icon") }));
jest.mock("@mingla/brand-assets", () => ({ MINGLA_BUSINESS_LOGO: 4764 }));
jest.mock("../../../../assets/google_icon.png", () => 2053);
jest.mock("../WelcomeVideoBackground", () => ({
  WelcomeVideoBackground: () => React.createElement("WelcomeVideoBackground"),
}), { virtual: true });

import BusinessWelcomeScreen from "../BusinessWelcomeScreen";
import { describeReportedError } from "../../../utils/paidPublishGuards";
import { DARK_THEME } from "../../../hooks/useHostTheme";
import {
  WELCOME_STEP_KEY,
  WELCOME_STEP_STORAGE_KEY,
  resetReloadCheckForTests,
} from "../welcome/welcomeHistory";
import { OAUTH_RETURN_KEY, resetOAuthReturnForTests } from "../welcome/oauthReturn";
import { resetSignedInRedirectHoldForTests, useSignedInRedirectReady } from "../welcome/signedInRedirectHold";

// ---------------------------------------------------------------- fake browser

type Entry = { state: any };

function makeStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: jest.fn((key: string) => (data.has(key) ? data.get(key)! : null)),
    setItem: jest.fn((key: string, value: string) => { data.set(key, String(value)); }),
    removeItem: jest.fn((key: string) => { data.delete(key); }),
    clear: () => data.clear(),
  };
}

function makeBrowser(initialEntries: Entry[] = [{ state: { id: "router-0" } }], initialIndex = initialEntries.length - 1) {
  const entries: Entry[] = initialEntries.map((entry) => ({ state: entry.state }));
  let index = initialIndex;
  const listeners: Array<(event: { state: any }) => void> = [];
  const traverse = (delta: number) => {
    const target = Math.max(0, Math.min(entries.length - 1, index + delta));
    if (target === index) return;
    index = target;
    const state = entries[index].state;
    // Browsers fire popstate asynchronously after a traversal.
    setTimeout(() => {
      for (const listener of [...listeners]) listener({ state });
    }, 0);
  };
  const history = {
    get state() { return entries[index].state; },
    get length() { return entries.length; },
    pushState: jest.fn((state: any) => {
      entries.splice(index + 1);
      entries.push({ state });
      index = entries.length - 1;
    }),
    replaceState: jest.fn((state: any) => {
      entries[index] = { state };
    }),
    back: jest.fn(() => traverse(-1)),
    forward: jest.fn(() => traverse(1)),
    go: jest.fn((delta: number) => traverse(delta)),
  };
  const win = {
    history,
    sessionStorage: makeStorage(),
    addEventListener: jest.fn((type: string, listener: any) => {
      if (type === "popstate") listeners.push(listener);
    }),
    removeEventListener: jest.fn((type: string, listener: any) => {
      const at = listeners.indexOf(listener);
      if (type === "popstate" && at >= 0) listeners.splice(at, 1);
    }),
  };
  // The router's own popstate handling, registered first (it mounted first):
  // it rewrites the entry it lands on to its own `{ id }`, dropping the step.
  win.addEventListener("popstate", (event: { state: any }) => {
    const id = event.state && typeof event.state === "object" ? event.state.id : undefined;
    entries[index] = { state: { id } };
  });
  return {
    win,
    history,
    entries,
    get index() { return index; },
    listenerCount: () => listeners.length,
    /** The person pressing the browser's own Back / Forward (not the screen). */
    userBack: () => traverse(-1),
    userForward: () => traverse(1),
  };
}

let browser: ReturnType<typeof makeBrowser>;
let navigationType = "navigate";

const installBrowser = (b: ReturnType<typeof makeBrowser>) => {
  browser = b;
  (globalThis as any).window = b.win;
};

// ---------------------------------------------------------------- harness

const flush = async () => {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
};
/** Let queued popstate events and the screen's own setTimeout(0) work run. */
const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
};

const flattenStyle = (style: unknown): Record<string, unknown> => {
  const resolved = typeof style === "function" ? style({ pressed: false }) : style;
  return Array.isArray(resolved)
    ? resolved.reduce((acc, item) => ({ ...acc, ...flattenStyle(item) }), {})
    : resolved && typeof resolved === "object" ? resolved : {};
};

const hostBy = (tree: TestRenderer.ReactTestRenderer, match: (props: any) => boolean) =>
  tree.root.find((n: any) => typeof n.type === "string" && match(n.props));
const hostAll = (tree: TestRenderer.ReactTestRenderer, match: (props: any) => boolean) =>
  tree.root.findAll((n: any) => typeof n.type === "string" && match(n.props));
const countID = (tree: TestRenderer.ReactTestRenderer, id: string) =>
  hostAll(tree, (p) => p.testID === id).length;
const textShown = (tree: TestRenderer.ReactTestRenderer, text: string) =>
  tree.root.findAll((n: any) => n.type === "Text" && n.props.children === text).length > 0;

const onStep = (tree: TestRenderer.ReactTestRenderer) => {
  if (textShown(tree, "Signing you in…")) return "verifying";
  if (countID(tree, "welcome-code-field") === 1) return "code";
  if (countID(tree, "welcome-email-field") === 1) return "email";
  if (countID(tree, "welcome-choice-email") === 1) return "choices";
  return "unknown";
};

const mounted: TestRenderer.ReactTestRenderer[] = [];

const mount = async (props: Record<string, unknown> = {}) => {
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <BusinessWelcomeScreen
        onAppleSignIn={jest.fn(() => Promise.resolve({ error: null }))}
        onGoogleSignIn={jest.fn(() => Promise.resolve({ error: null }))}
        onEmailSignIn={jest.fn(() => Promise.resolve({ error: null }))}
        onVerifyEmailOtp={jest.fn(() => Promise.resolve({ error: null }))}
        {...props}
      />,
    );
  });
  mounted.push(tree!);
  await flush();
  return tree!;
};

const press = async (tree: TestRenderer.ReactTestRenderer, label: string) => {
  await act(async () => {
    await hostBy(tree, (p) => p.accessibilityLabel === label).props.onPress();
  });
  await flush();
};
const pressID = async (tree: TestRenderer.ReactTestRenderer, id: string) => {
  await act(async () => {
    await hostBy(tree, (p) => p.testID === id).props.onPress();
  });
  await flush();
};
const typeEmail = async (tree: TestRenderer.ReactTestRenderer, value: string) => {
  await act(async () => {
    hostBy(tree, (p) => p.accessibilityLabel === "Email").props.onChangeText(value);
  });
};
const typeCode = async (tree: TestRenderer.ReactTestRenderer, value: string) => {
  await act(async () => {
    hostBy(tree, (p) => p.accessibilityLabel === "6-digit code").props.onChangeText(value);
  });
  await flush();
};

const EMAIL = "test-4764@example.com";

const toEmailStep = (tree: TestRenderer.ReactTestRenderer) => press(tree, "Continue with email");
const toCodeStep = async (tree: TestRenderer.ReactTestRenderer, email = EMAIL) => {
  await toEmailStep(tree);
  await typeEmail(tree, email);
  await press(tree, "Send code");
};
const userBack = async () => { browser.userBack(); await settle(); };
const userForward = async () => { browser.userForward(); await settle(); };
const stepOf = (at: number) => browser.entries[at]?.state?.[WELCOME_STEP_KEY];

const setUp = () => {
  jest.clearAllMocks();
  platformOS = "web";
  navigationType = "navigate";
  installBrowser(makeBrowser());
  resetReloadCheckForTests();
  resetOAuthReturnForTests();
  jest
    .spyOn(performance, "getEntriesByType")
    .mockImplementation((kind: string) => (kind === "navigation" ? [{ type: navigationType }] : []));
  const realError = console.error;
  jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (String(args[0]).includes("react-test-renderer is deprecated")) return;
    realError(...args);
  });
};
const tearDown = async () => {
  act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
  // Drain anything the screen queued (popstate, restamp, the F6 task).
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  jest.restoreAllMocks();
  delete (globalThis as any).window;
};

// ---------------------------------------------------------------- F13

describe("#4764 F13 web history wiring (real screen, fake browser)", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  test("F13-1 a forward step pushes exactly one entry, keeping the router id", async () => {
    const tree = await mount();
    await settle();
    expect(browser.history.pushState).not.toHaveBeenCalled();
    await toEmailStep(tree);
    await settle();
    expect(browser.history.pushState).toHaveBeenCalledTimes(1);
    expect(browser.history.pushState.mock.calls[0][0]).toEqual({ id: "router-0", [WELCOME_STEP_KEY]: "email" });
    expect(browser.entries).toHaveLength(2);

    await typeEmail(tree, EMAIL);
    await press(tree, "Send code");
    await settle();
    expect(onStep(tree)).toBe("code");
    expect(browser.history.pushState).toHaveBeenCalledTimes(2);
    expect(browser.history.pushState.mock.calls[1][0]).toEqual({ id: "router-0", [WELCOME_STEP_KEY]: "code" });
    expect(browser.entries).toHaveLength(3);
    // The email address never goes into history.
    expect(JSON.stringify(browser.entries)).not.toContain(EMAIL);
  });

  test("F13-2 browser Back moves the screen to the entry's step and pushes nothing", async () => {
    const tree = await mount();
    await toCodeStep(tree);
    await settle();
    expect(browser.history.pushState).toHaveBeenCalledTimes(2);

    await userBack();
    expect(browser.index).toBe(1);
    expect(onStep(tree)).toBe("email");
    // The email is still there (the screen did not remount).
    expect(hostBy(tree, (p) => p.testID === "welcome-email-field").props.value).toBe(EMAIL);

    await userBack();
    expect(browser.index).toBe(0);
    expect(onStep(tree)).toBe("choices");
    expect(browser.history.pushState).toHaveBeenCalledTimes(2);
    expect(browser.history.back).not.toHaveBeenCalled();
    expect(browser.history.go).not.toHaveBeenCalled();
  });

  test("F13-3 the landed entry is restamped with its own step, so Forward reaches it again", async () => {
    const tree = await mount();
    await toCodeStep(tree);
    await settle();

    await userBack(); // code → email entry; the router rewrote it to { id }
    expect(onStep(tree)).toBe("email");
    expect(browser.entries[1].state).toEqual({ id: "router-0", [WELCOME_STEP_KEY]: "email" });

    await userBack(); // → choices entry
    expect(onStep(tree)).toBe("choices");
    expect(stepOf(1)).toBe("email");

    await userForward(); // → the email entry again
    expect(browser.index).toBe(1);
    expect(onStep(tree)).toBe("email");
    expect(stepOf(1)).toBe("email");

    await userForward(); // → the code entry (same address the code went to)
    expect(browser.index).toBe(2);
    expect(onStep(tree)).toBe("code");
    expect(stepOf(2)).toBe("code");
    expect(browser.history.pushState).toHaveBeenCalledTimes(2);
  });

  test("F13-4 in-app Back and 'Change email' walk the browser history", async () => {
    const tree = await mount();
    await toCodeStep(tree);
    await settle();

    await pressID(tree, "welcome-change-email");
    expect(browser.history.back).toHaveBeenCalledTimes(1);
    await settle();
    expect(browser.index).toBe(1);
    expect(onStep(tree)).toBe("email");

    await pressID(tree, "welcome-back");
    expect(browser.history.back).toHaveBeenCalledTimes(2);
    await settle();
    expect(browser.index).toBe(0);
    expect(onStep(tree)).toBe("choices");
    // Walking back adds nothing.
    expect(browser.history.pushState).toHaveBeenCalledTimes(2);

    // From the email step, in-app Back is one history.back() too.
    await toEmailStep(tree);
    await settle();
    expect(browser.history.pushState).toHaveBeenCalledTimes(3);
    await pressID(tree, "welcome-back");
    expect(browser.history.back).toHaveBeenCalledTimes(3);
    await settle();
    expect(onStep(tree)).toBe("choices");
  });

  test("F13-5 Forward to the code entry after the email changed lands on the email step", async () => {
    const tree = await mount();
    await toCodeStep(tree);
    await settle();
    await userBack();
    expect(onStep(tree)).toBe("email");

    await typeEmail(tree, "other-4764@example.com");
    await userForward();
    // The code went to another address: back on the email step and its entry.
    expect(onStep(tree)).toBe("email");
    expect(browser.history.back).toHaveBeenCalledTimes(1);
    expect(browser.index).toBe(1);
    // The code entry still leads to the code step.
    expect(stepOf(2)).toBe("code");
    expect(stepOf(1)).toBe("email");
    expect(browser.history.pushState).toHaveBeenCalledTimes(2);

    // With the original address back, Forward reaches the code step.
    await typeEmail(tree, EMAIL);
    await userForward();
    expect(browser.index).toBe(2);
    expect(onStep(tree)).toBe("code");
    expect(browser.history.back).toHaveBeenCalledTimes(1);
  });

  test("F13-6 Back during 'Signing you in…' keeps the code step and adds the code entry back", async () => {
    const onVerifyEmailOtp = jest.fn(() => new Promise(() => undefined));
    const tree = await mount({ onVerifyEmailOtp });
    await toCodeStep(tree);
    await settle();
    await typeCode(tree, "123456");
    expect(onStep(tree)).toBe("verifying");

    await userBack();
    expect(onStep(tree)).toBe("verifying");
    expect(browser.history.pushState).toHaveBeenCalledTimes(3);
    expect(browser.history.pushState.mock.calls[2][0]).toEqual({ id: "router-0", [WELCOME_STEP_KEY]: "code" });
    expect(browser.index).toBe(2);
    expect(stepOf(2)).toBe("code");
    // The email entry under it keeps its own step.
    expect(stepOf(1)).toBe("email");
    expect(onVerifyEmailOtp).toHaveBeenCalledTimes(1);
  });

  test("F13-7a a reload on the code step rewinds to the first step's entry on mount", async () => {
    installBrowser(
      makeBrowser([
        { state: { id: "router-0" } },
        { state: { id: "router-0", [WELCOME_STEP_KEY]: "email" } },
        // The router rewrote the reloaded entry to its own { id }.
        { state: { id: "router-0" } },
      ]),
    );
    navigationType = "reload";
    browser.win.sessionStorage.setItem(WELCOME_STEP_STORAGE_KEY, "code");
    browser.win.sessionStorage.setItem.mockClear();
    const tree = await mount();
    expect(browser.history.go).toHaveBeenCalledTimes(1);
    expect(browser.history.go).toHaveBeenCalledWith(-2);
    await settle();
    expect(browser.index).toBe(0);
    expect(onStep(tree)).toBe("choices");
    expect(browser.win.sessionStorage.data.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
    expect(browser.history.pushState).not.toHaveBeenCalled();
  });

  test("F13-7b a load that is not a reload does not rewind, and forgets the stored step", async () => {
    navigationType = "navigate";
    browser.win.sessionStorage.setItem(WELCOME_STEP_STORAGE_KEY, "code");
    const tree = await mount();
    await settle();
    expect(browser.history.go).not.toHaveBeenCalled();
    expect(browser.win.sessionStorage.removeItem).toHaveBeenCalledWith(WELCOME_STEP_STORAGE_KEY);
    expect(browser.win.sessionStorage.data.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
    expect(onStep(tree)).toBe("choices");
  });

  test("F13-7c only the first mount in a page load checks for a reload", async () => {
    navigationType = "reload";
    browser.win.sessionStorage.setItem(WELCOME_STEP_STORAGE_KEY, "email");
    await mount();
    expect(browser.history.go).toHaveBeenCalledTimes(1);
    expect(browser.history.go).toHaveBeenCalledWith(-1);
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    browser.win.sessionStorage.setItem(WELCOME_STEP_STORAGE_KEY, "email");
    await mount();
    expect(browser.history.go).toHaveBeenCalledTimes(1);
  });

  test("F13-8 the stored step follows the screen, never the email address", async () => {
    const storage = browser.win.sessionStorage;
    const tree = await mount();
    expect(storage.data.get(WELCOME_STEP_STORAGE_KEY)).toBeUndefined();
    await toEmailStep(tree);
    await settle();
    expect(storage.data.get(WELCOME_STEP_STORAGE_KEY)).toBe("email");
    await typeEmail(tree, EMAIL);
    await press(tree, "Send code");
    await settle();
    expect(storage.data.get(WELCOME_STEP_STORAGE_KEY)).toBe("code");
    await userBack();
    expect(storage.data.get(WELCOME_STEP_STORAGE_KEY)).toBe("email");
    await userForward();
    expect(storage.data.get(WELCOME_STEP_STORAGE_KEY)).toBe("code");
    await userBack();
    await userBack();
    expect(onStep(tree)).toBe("choices");
    expect(storage.data.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
    await userForward();
    expect(storage.data.get(WELCOME_STEP_STORAGE_KEY)).toBe("email");

    // Never the address, in any value ever written.
    for (const [, value] of storage.setItem.mock.calls) expect(String(value)).not.toContain(EMAIL);
    for (const value of storage.data.values()) expect(value).not.toContain(EMAIL);

    act(() => { for (const t of mounted.splice(0)) t.unmount(); });
    expect(storage.data.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
  });

  test("F13-9 an accepted code rewinds the step entries once, and later popstates are ignored", async () => {
    const onVerifyEmailOtp = jest.fn(() => Promise.resolve({ error: null }));
    const tree = await mount({ onVerifyEmailOtp });
    await toCodeStep(tree);
    await settle();
    expect(browser.index).toBe(2);
    await typeCode(tree, "123456");
    await settle();
    expect(onVerifyEmailOtp).toHaveBeenCalledTimes(1);
    expect(browser.history.go).toHaveBeenCalledTimes(1);
    expect(browser.history.go).toHaveBeenCalledWith(-2);
    expect(browser.index).toBe(0);
    // The screen stays on "Signing you in…" until the route moves on.
    expect(onStep(tree)).toBe("verifying");

    const pushes = browser.history.pushState.mock.calls.length;
    await userForward();
    await userBack();
    expect(onStep(tree)).toBe("verifying");
    expect(browser.history.pushState).toHaveBeenCalledTimes(pushes);
    expect(browser.history.back).not.toHaveBeenCalled();
    expect(browser.history.go).toHaveBeenCalledTimes(1);
    expect(browser.win.sessionStorage.data.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
  });

  test("F13-10 the popstate listener goes away on unmount", async () => {
    await mount();
    // The router's listener plus the screen's.
    expect(browser.listenerCount()).toBe(2);
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    expect(browser.listenerCount()).toBe(1);
  });
});

// ---------------------------------------------------------------- PR review: rewind before redirect

describe("#4764 PR review: the signed-in redirect waits for the rewind", () => {
  beforeEach(() => {
    setUp();
    resetSignedInRedirectHoldForTests();
  });
  afterEach(tearDown);

  // A stand-in for app/auth/index.tsx: it redirects once there is a user and
  // the hold allows it, replacing whichever entry the browser is on.
  const replacedAt: number[] = [];
  let signIn: () => void = () => undefined;
  function SignInRoute({ verify }: { verify: (email: string, code: string) => Promise<{ error: Error | null }> }) {
    const [user, setUser] = React.useState(false);
    signIn = () => setUser(true);
    const ready = useSignedInRedirectReady();
    React.useEffect(() => {
      if (!user || !ready) return;
      replacedAt.push(browser.index);
      browser.history.replaceState({ id: "router-home" });
    }, [user, ready]);
    return (
      <BusinessWelcomeScreen
        onAppleSignIn={jest.fn(() => Promise.resolve({ error: null }))}
        onGoogleSignIn={jest.fn(() => Promise.resolve({ error: null }))}
        onEmailSignIn={jest.fn(() => Promise.resolve({ error: null }))}
        onVerifyEmailOtp={verify}
      />
    );
  }
  const mountRoute = async (verify: (email: string, code: string) => Promise<{ error: Error | null }>) => {
    replacedAt.length = 0;
    let tree: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(<SignInRoute verify={verify} />);
    });
    mounted.push(tree!);
    await flush();
    return tree!;
  };
  const pendingVerify = () => {
    let answer: (result: { error: Error | null }) => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const verify = jest.fn(
      () =>
        new Promise<{ error: Error | null }>((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    );
    return { verify, answer: (r: { error: Error | null }) => answer(r), fail: (e: Error) => fail(e) };
  };

  test("H-1 a session reported before verifyOtp resolves: the redirect replaces the first step's entry, once", async () => {
    const pending = pendingVerify();
    const tree = await mountRoute(pending.verify);
    await toCodeStep(tree);
    await settle();
    expect(browser.index).toBe(2);
    await typeCode(tree, "123456");
    // Supabase's SIGNED_IN arrives first.
    await act(async () => { signIn(); });
    await settle();
    expect(replacedAt).toEqual([]);
    await act(async () => { pending.answer({ error: null }); });
    await settle();
    expect(browser.history.go).toHaveBeenCalledWith(-2);
    expect(replacedAt).toEqual([0]);
    // The step entries above stay as forward history only; the landed entry is the redirect's.
    expect(browser.entries[0].state).toEqual({ id: "router-home" });
  });

  test("H-2 the session after verifyOtp resolves: still the first step's entry", async () => {
    const pending = pendingVerify();
    const tree = await mountRoute(pending.verify);
    await toCodeStep(tree);
    await settle();
    await typeCode(tree, "123456");
    await act(async () => { pending.answer({ error: null }); });
    await act(async () => { signIn(); });
    await settle();
    expect(replacedAt).toEqual([0]);
  });

  test("H-3 a refused code lets go at once (no rewind), so a later sign-in is not held", async () => {
    const pending = pendingVerify();
    const tree = await mountRoute(pending.verify);
    await toCodeStep(tree);
    await settle();
    await typeCode(tree, "123456");
    await act(async () => { pending.answer({ error: new Error("bad code") }); });
    await flush();
    expect(browser.history.go).not.toHaveBeenCalled();
    await act(async () => { signIn(); });
    await flush();
    expect(replacedAt).toEqual([2]);
  });

  test("H-4 a thrown verify lets go too", async () => {
    const pending = pendingVerify();
    const tree = await mountRoute(pending.verify);
    await toCodeStep(tree);
    await settle();
    await typeCode(tree, "123456");
    await act(async () => { pending.fail(new Error("network")); });
    await flush();
    await act(async () => { signIn(); });
    await flush();
    expect(replacedAt).toEqual([2]);
  });

  test("H-5 unmounting while held lets go", async () => {
    const pending = pendingVerify();
    const tree = await mountRoute(pending.verify);
    await toCodeStep(tree);
    await settle();
    await typeCode(tree, "123456");
    const readiness: boolean[] = [];
    function Probe() {
      readiness.push(useSignedInRedirectReady());
      return null;
    }
    let probe: TestRenderer.ReactTestRenderer;
    await act(async () => { probe = TestRenderer.create(<Probe />); });
    mounted.push(probe!);
    expect(readiness.at(-1)).toBe(false);
    act(() => { tree.unmount(); });
    mounted.splice(mounted.indexOf(tree), 1);
    expect(readiness.at(-1)).toBe(true);
  });

  test("H-6 on native nothing is held", async () => {
    platformOS = "ios";
    const pending = pendingVerify();
    const tree = await mountRoute(pending.verify);
    await toCodeStep(tree);
    await typeCode(tree, "123456");
    await act(async () => { signIn(); });
    await flush();
    expect(replacedAt.length).toBe(1);
  });
});

// ---------------------------------------------------------------- F6

const noticeText = (tree: TestRenderer.ReactTestRenderer): string | null => {
  const nodes = hostAll(tree, (p) => p.testID === "welcome-auth-error");
  if (nodes.length === 0) return null;
  expect(nodes).toHaveLength(1);
  return nodes[0]
    .findAll((n) => n.type === "Text")
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join("") : n.props.children))
    .join(" | ");
};

describe("#4764 F6 the web OAuth return note on the screen", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  test("F6-1 'cancelled' shows the neutral note once, then never again in this page load", async () => {
    browser.win.sessionStorage.setItem(OAUTH_RETURN_KEY, "cancelled");
    const tree = await mount();
    expect(noticeText(tree)).toBe("Sign-in cancelled | Pick a way to continue.");
    const style = flattenStyle(hostBy(tree, (p) => p.testID === "welcome-auth-error").props.style);
    expect(style.backgroundColor).toBe(DARK_THEME.neutralFill);
    expect(browser.win.sessionStorage.data.has(OAUTH_RETURN_KEY)).toBe(false);
    expect(describeReportedError).not.toHaveBeenCalled();

    act(() => { for (const t of mounted.splice(0)) t.unmount(); });
    // After the current task ends the answer is forgotten.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const again = await mount();
    expect(noticeText(again)).toBeNull();
  });

  test("F6-2 'failed' shows an error note that carries the reference, and reports it", async () => {
    browser.win.sessionStorage.setItem(OAUTH_RETURN_KEY, "failed");
    const tree = await mount();
    const text = noticeText(tree);
    expect(text).toContain("Couldn't sign you in");
    expect(text).toContain("Reference");
    expect(text).toContain("TEST4764");
    const style = flattenStyle(hostBy(tree, (p) => p.testID === "welcome-auth-error").props.style);
    expect(style.backgroundColor).toBe(DARK_THEME.errorFill);
    expect(describeReportedError).toHaveBeenCalledTimes(1);
    expect(describeReportedError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "oauth_return_failed", screen: "sign_in_oauth_return" }),
    );
  });

  test("F6-3 no stored return, or a value that is not one of ours: no note", async () => {
    const plain = await mount();
    expect(noticeText(plain)).toBeNull();
    act(() => { for (const t of mounted.splice(0)) t.unmount(); });
    browser.win.sessionStorage.setItem(OAUTH_RETURN_KEY, "<script>");
    const odd = await mount();
    expect(noticeText(odd)).toBeNull();
    expect(describeReportedError).not.toHaveBeenCalled();
  });

  test.each(["ios", "android"])("F6-4 %s never shows the return note", async (os) => {
    platformOS = os;
    browser.win.sessionStorage.setItem(OAUTH_RETURN_KEY, "failed");
    const tree = await mount();
    expect(noticeText(tree)).toBeNull();
    // Native never reads (or consumes) it.
    expect(browser.win.sessionStorage.data.get(OAUTH_RETURN_KEY)).toBe("failed");
    expect(describeReportedError).not.toHaveBeenCalled();
  });

  test("F6-5 a note with a key the screen does not know renders nothing", async () => {
    const notices = require("../welcome/welcomeNotices");
    jest.spyOn(notices, "noticeForOAuthReturn").mockReturnValue({ key: "notARealKey", tone: "error" });
    browser.win.sessionStorage.setItem(OAUTH_RETURN_KEY, "cancelled");
    const tree = await mount();
    expect(notices.noticeForOAuthReturn).toHaveBeenCalled();
    expect(countID(tree, "welcome-auth-error")).toBe(0);
  });
});
