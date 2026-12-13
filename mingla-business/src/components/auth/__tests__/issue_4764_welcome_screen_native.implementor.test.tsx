// @ts-nocheck -- the test supplies a minimal host-component RN runtime (same harness as issue_4420_sign_in_errors_web).
/**
 * #4764 Phase 1 — the REAL BusinessWelcomeScreen on iOS and Android.
 *
 * WHAT THIS FILE PROVES
 *   F8   hardware back (the BackHandler "hardwareBackPress" listener):
 *        code → email and email → choices consume it (true); the first step
 *        with no onBack lets the app leave (false); with onBack it calls it
 *        (true); while "Signing you in…" it is consumed and nothing moves,
 *        both while the check is pending and after it succeeded.
 *   L    native layouts (phoneLandscape 844×390, tabletPortrait 820×1180,
 *        wide 1180×820): one logo, at most one back control, and the split
 *        panel is exactly pickWelcomeLayout(size).panelWidth wide.
 *   R    a failed send hands focus back to the email field.
 *
 * fails-on-revert (each proven by mutating the product file):
 *   goBack's final `return false` → `return true`      → F8-3 red
 *   the `if (onBack)` branch deleted                   → F8-4 red
 *   `if (flow.verifying) return true` deleted          → F8-5b red
 *   the refocus effect in WelcomeEmailStep deleted     → R-1 red
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { getDoneBarSuppressed, setDoneBarSuppressed } from "../../../wrappers/doneBarSuppression";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let platformOS = "ios";
let windowSize = { width: 390, height: 844 };
const colorScheme = "dark";
// RN calls the newest hardwareBackPress listener first, until one returns true.
const backListeners: Array<() => boolean> = [];
// Keyboard show/hide listeners, so a test can open the phone keyboard.
const keyboardListeners: Array<{ event: string; listener: (e?: any) => void }> = [];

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
      addEventListener: (event: string, listener: () => boolean) => {
        if (event !== "hardwareBackPress") throw new Error(`unexpected ${event}`);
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
    Keyboard: {
      addListener: (event: string, listener: (e?: any) => void) => {
        const entry = { event, listener };
        keyboardListeners.push(entry);
        return {
          remove: () => {
            const at = keyboardListeners.indexOf(entry);
            if (at >= 0) keyboardListeners.splice(at, 1);
          },
        };
      },
      dismiss: jest.fn(),
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: jest.fn() }) },
    useWindowDimensions: () => windowSize,
    useColorScheme: () => colorScheme,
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
// Metro picks signInDoneBar.native.ts on iOS and Android; plain ts-jest would load the web twin.
jest.mock("../welcome/signInDoneBar", () => jest.requireActual("../welcome/signInDoneBar.native"));
jest.mock("../../../utils/responsive", () => ({ s: (value: number) => value, vs: (value: number) => value }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../../../utils/paidPublishGuards", () => ({ describeReportedError: jest.fn() }));
jest.mock("../../../analytics/webAnalytics", () => ({ fireHostSignUpStarted: jest.fn() }));
jest.mock("../../ui/BrandIcons", () => ({ AppleLogo: () => React.createElement("AppleLogo") }));
jest.mock("../../ui/Icon", () => ({ Icon: () => React.createElement("Icon") }));
jest.mock("@mingla/brand-assets", () => ({ MINGLA_BUSINESS_LOGO: 4764 }));
jest.mock("../../../../assets/google_icon.png", () => 2053);
jest.mock("../WelcomeVideoBackground", () => ({
  WelcomeVideoBackground: () => React.createElement("WelcomeVideoBackground"),
}), { virtual: true });

import BusinessWelcomeScreen from "../BusinessWelcomeScreen";
import { pickWelcomeLayout } from "../welcome/welcomeLayout";
import { space } from "../../../constants/designSystem";
import { EMAIL_CODE_LIFETIME_MS } from "../welcome/welcomeNotices";
import { AuthFlowError } from "../../../utils/authFlowError";

const flush = async () => {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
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

const mounted: TestRenderer.ReactTestRenderer[] = [];
let focusSpy: jest.Mock;
let scrollToEndSpy: jest.Mock = jest.fn();

// react-test-renderer's own deprecation notice is noise; any other error shows.
const realConsoleError = console.error;
beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (String(args[0]).includes("react-test-renderer is deprecated")) return;
    realConsoleError(...args);
  });
});
afterEach(() => {
  (console.error as jest.Mock).mockRestore?.();
});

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
      {
        createNodeMock: (element: any) =>
          element.type === "TextInput"
            ? { focus: focusSpy, blur: jest.fn() }
            : element.type === "ScrollView"
              ? { scrollToEnd: scrollToEndSpy }
              : null,
      },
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

const toEmailStep = (tree: TestRenderer.ReactTestRenderer) => press(tree, "Continue with email");
const toCodeStep = async (tree: TestRenderer.ReactTestRenderer) => {
  await toEmailStep(tree);
  await typeEmail(tree, "host@example.com");
  await press(tree, "Send code");
};

/** Press the hardware back button the way RN dispatches it. */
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

const onStep = (tree: TestRenderer.ReactTestRenderer) => {
  if (textShown(tree, "Signing you in…")) return "verifying";
  if (countID(tree, "welcome-code-field") === 1) return "code";
  if (countID(tree, "welcome-email-field") === 1) return "email";
  if (countID(tree, "welcome-choice-email") === 1) return "choices";
  return "unknown";
};

describe.each(["ios", "android"])("#4764 F8 hardware back on %s", (os) => {
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = os;
    windowSize = { width: 390, height: 844 };
    focusSpy = jest.fn();
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    expect(backListeners).toHaveLength(0);
  });

  test("F8-1 code → email consumes back", async () => {
    const tree = await mount();
    await toCodeStep(tree);
    expect(onStep(tree)).toBe("code");
    expect(backListeners).toHaveLength(1);
    expect(await hardwareBack()).toBe(true);
    expect(onStep(tree)).toBe("email");
  });

  test("F8-2 email → choices consumes back", async () => {
    const tree = await mount();
    await toEmailStep(tree);
    expect(onStep(tree)).toBe("email");
    expect(await hardwareBack()).toBe(true);
    expect(onStep(tree)).toBe("choices");
  });

  test("F8-3 the first step with no onBack lets the app leave (false)", async () => {
    const tree = await mount();
    expect(onStep(tree)).toBe("choices");
    expect(await hardwareBack()).toBe(false);
    expect(onStep(tree)).toBe("choices");
    // Code → email → choices → leave: the whole walk.
    await toCodeStep(tree);
    expect(await hardwareBack()).toBe(true);
    expect(await hardwareBack()).toBe(true);
    expect(await hardwareBack()).toBe(false);
  });

  test("F8-4 the first step with onBack calls it and consumes back", async () => {
    const onBack = jest.fn();
    const tree = await mount({ onBack });
    expect(await hardwareBack()).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onStep(tree)).toBe("choices");
    // On a later step back goes to the step before, not to onBack.
    await toEmailStep(tree);
    expect(await hardwareBack()).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  test("F8-5a while the code is being checked, back is consumed and nothing moves", async () => {
    const onBack = jest.fn();
    const tree = await mount({
      onBack,
      onVerifyEmailOtp: jest.fn(() => new Promise(() => undefined)),
    });
    await toCodeStep(tree);
    await typeCode(tree, "123456");
    expect(onStep(tree)).toBe("verifying");
    expect(await hardwareBack()).toBe(true);
    expect(onStep(tree)).toBe("verifying");
    expect(onBack).not.toHaveBeenCalled();
  });

  test("F8-5b after the code was accepted (still 'Signing you in…'), back is consumed and nothing moves", async () => {
    const onBack = jest.fn();
    const tree = await mount({ onBack });
    await toCodeStep(tree);
    await typeCode(tree, "123456");
    expect(onStep(tree)).toBe("verifying");
    expect(await hardwareBack()).toBe(true);
    expect(onStep(tree)).toBe("verifying");
    expect(await hardwareBack()).toBe(true);
    expect(onStep(tree)).toBe("verifying");
    expect(onBack).not.toHaveBeenCalled();
  });
});

describe.each(["ios", "android"])("#4764 native layouts on %s", (os) => {
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = os;
    focusSpy = jest.fn();
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    windowSize = { width: 390, height: 844 };
  });

  const sizes = [
    { width: 844, height: 390, kind: "phoneLandscape" },
    { width: 820, height: 1180, kind: "tabletPortrait" },
    { width: 1180, height: 820, kind: "wide" },
  ];

  test.each(sizes)("L-1 $width×$height ($kind): one logo, at most one back, panel width", async ({ width, height, kind }) => {
    windowSize = { width, height };
    const layout = pickWelcomeLayout(windowSize);
    expect(layout.kind).toBe(kind);
    const tree = await mount({ onBack: jest.fn() });

    const check = () => {
      expect(countID(tree, "welcome-logo")).toBe(1);
      expect(countID(tree, "welcome-back")).toBeLessThanOrEqual(1);
      const safe = tree.root.findAll((n: any) => n.type === "SafeAreaView");
      expect(safe).toHaveLength(1);
      const style = flattenStyle(safe[0].props.style);
      if (kind === "wide" || kind === "phoneLandscape") {
        expect(style.width).toBe(layout.panelWidth);
        expect(layout.panelWidth).toBeGreaterThan(0);
      } else {
        expect(style.width).toBeUndefined();
      }
    };
    // Choices (with onBack, the back control shows), email and code.
    check();
    expect(countID(tree, "welcome-back")).toBe(1);
    await toEmailStep(tree);
    check();
    expect(countID(tree, "welcome-back")).toBe(1);
    await typeEmail(tree, "host@example.com");
    await press(tree, "Send code");
    expect(onStep(tree)).toBe("code");
    check();
  });
});

describe.each(["ios", "android", "web"])("#4764 email step refocus on %s", (os) => {
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = os;
    windowSize = { width: 390, height: 844 };
    focusSpy = jest.fn();
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
  });

  test("R-1 a failed send hands focus back to the email field", async () => {
    let finish: (value: { error: Error | null }) => void = () => undefined;
    const tree = await mount({
      onEmailSignIn: jest.fn(() => new Promise((resolve) => { finish = resolve; })),
    });
    await toEmailStep(tree);
    await typeEmail(tree, "host@example.com");
    await press(tree, "Send code");
    // Locked while sending.
    expect(hostBy(tree, (p) => p.testID === "welcome-email-field").props.editable).toBe(false);
    focusSpy.mockClear();
    await act(async () => { finish({ error: new Error("nope") }); });
    await flush();
    expect(onStep(tree)).toBe("email");
    expect(hostBy(tree, (p) => p.testID === "welcome-email-field").props.editable).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  test("R-2 nothing steals focus while the field is idle", async () => {
    const tree = await mount();
    await toEmailStep(tree);
    await typeEmail(tree, "host@example.com");
    expect(focusSpy).not.toHaveBeenCalled();
  });
});

describe.each(["ios", "android", "web"])("#4764 PR review: every step scrolls on %s", (os) => {
  const KEYBOARD = 300;
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = os;
    windowSize = { width: 390, height: 844 };
    focusSpy = jest.fn();
    scrollToEndSpy = jest.fn();
    setDoneBarSuppressed(false);
    setDoneBarSuppressed(false, "signIn");
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
  });

  const scroll = (tree: TestRenderer.ReactTestRenderer) => hostBy(tree, (p) => p.testID === "welcome-scroll");
  const insideScroll = (tree: TestRenderer.ReactTestRenderer, testID: string) =>
    scroll(tree).findAll((node) => typeof node.type === "string" && node.props.testID === testID).length === 1;
  /** Opens the keyboard; the keyboard room then grows the scroll's content. */
  const openKeyboard = async (tree: TestRenderer.ReactTestRenderer) => {
    await act(async () => {
      for (const { event, listener } of [...keyboardListeners]) {
        if (event.endsWith("Show")) listener({ endCoordinates: { height: KEYBOARD } });
      }
    });
    await act(async () => {
      scroll(tree).props.onContentSizeChange?.(390, 844 + KEYBOARD);
    });
  };

  test("S-1 the email field, Send code, the code field, Resend and Change email all sit in the scroll", async () => {
    const tree = await mount();
    expect(insideScroll(tree, "welcome-choice-email")).toBe(true);
    await toEmailStep(tree);
    expect(insideScroll(tree, "welcome-email-field")).toBe(true);
    expect(insideScroll(tree, "welcome-send-code")).toBe(true);
    await typeEmail(tree, "host@example.com");
    await press(tree, "Send code");
    expect(onStep(tree)).toBe("code");
    expect(insideScroll(tree, "welcome-code-field")).toBe(true);
    expect(insideScroll(tree, "welcome-resend")).toBe(true);
    expect(insideScroll(tree, "welcome-change-email")).toBe(true);
  });

  test("S-2 a notice on the code step is inside the scroll too", async () => {
    const tree = await mount({ onVerifyEmailOtp: jest.fn(() => Promise.resolve({ error: new Error("bad") })) });
    await toCodeStep(tree);
    await typeCode(tree, "123456");
    expect(insideScroll(tree, "welcome-auth-error")).toBe(true);
  });

  test("S-3 one keyboard offset: the scroll's own keyboard padding is off on native", async () => {
    const tree = await mount();
    await toEmailStep(tree);
    if (os === "web") expect(scroll(tree).props.enabled).toBeUndefined();
    else expect(scroll(tree).props.enabled).toBe(false);
  });

  if (os !== "web") {
    test("S-4 the keyboard opening on the email or code step shows the end of the form", async () => {
      const tree = await mount();
      await openKeyboard(tree);
      expect(scrollToEndSpy).not.toHaveBeenCalled();
      await toEmailStep(tree);
      // Keyboard closed: a content change (a notice) does not jump the scroll.
      for (const { event, listener } of [...keyboardListeners]) {
        if (event.endsWith("Hide")) await act(async () => listener());
      }
      await act(async () => {
        scroll(tree).props.onContentSizeChange?.(390, 900);
      });
      expect(scrollToEndSpy).not.toHaveBeenCalled();
      await openKeyboard(tree);
      expect(scrollToEndSpy).toHaveBeenCalledWith({ animated: false });
    });
  }

  // #4764 follow-up (Seth, 7653065561 / 7653917460).
  const field = (tree: TestRenderer.ReactTestRenderer, testID: string) => hostBy(tree, (p) => p.testID === testID);
  const sheetPad = (tree: TestRenderer.ReactTestRenderer) =>
    flattenStyle(hostBy(tree, (p) => p.testID === "welcome-sheet").props.style).paddingBottom as number;

  test.each([
    { width: 820, height: 1180, kind: "tabletPortrait" },
    { width: 1180, height: 820, kind: "wide" },
    { width: 844, height: 390, kind: "phoneLandscape" },
  ])("P-1 $kind: the back arrow sits above the scroll, so the keyboard never scrolls it away", async ({ width, height }) => {
    windowSize = { width, height };
    const tree = await mount();
    await toEmailStep(tree);
    await openKeyboard(tree);
    expect(countID(tree, "welcome-back")).toBe(1);
    expect(insideScroll(tree, "welcome-back")).toBe(false);
    await typeEmail(tree, "host@example.com");
    await press(tree, "Send code");
    expect(onStep(tree)).toBe("code");
    expect(countID(tree, "welcome-back")).toBe(1);
    expect(insideScroll(tree, "welcome-back")).toBe(false);
  });

  test("P-2 portrait phone keeps its back arrow over the video (unchanged; passed on iPhone SE)", async () => {
    const tree = await mount();
    await toEmailStep(tree);
    expect(insideScroll(tree, "welcome-back")).toBe(true);
  });

  test("P-3 the panel's first step with no onBack shows no back row and keeps its top room", async () => {
    windowSize = { width: 820, height: 1180 };
    const tree = await mount();
    expect(countID(tree, "welcome-back")).toBe(0);
  });

  test("D-1 the email and code fields raise the Done-bar flag only on Android, and lower it on blur and unmount", async () => {
    const tree = await mount();
    await toEmailStep(tree);
    await act(async () => field(tree, "welcome-email-field").props.onFocus?.());
    expect(getDoneBarSuppressed()).toBe(os === "android");
    await act(async () => field(tree, "welcome-email-field").props.onBlur?.());
    expect(getDoneBarSuppressed()).toBe(false);
    await typeEmail(tree, "host@example.com");
    await press(tree, "Send code");
    await act(async () => field(tree, "welcome-code-field").props.onFocus?.());
    expect(getDoneBarSuppressed()).toBe(os === "android");
    // Leaving while focused: the field unmounts without a blur.
    act(() => tree.unmount());
    mounted.splice(mounted.indexOf(tree), 1);
    expect(getDoneBarSuppressed()).toBe(false);
  });

  // Native only: web has no Done bar, and its Change email goes through browser history.
  if (os !== "web") test("D-3 the code field's blur lowers the flag; the email field unmounting while focused lowers it", async () => {
    const tree = await mount();
    await toCodeStep(tree);
    await act(async () => field(tree, "welcome-code-field").props.onFocus?.());
    expect(getDoneBarSuppressed()).toBe(os === "android");
    await act(async () => field(tree, "welcome-code-field").props.onBlur?.());
    expect(getDoneBarSuppressed()).toBe(false);
    // Change email → the email field, focused; then back to the choices unmounts it with no blur.
    await press(tree, "Change email");
    await act(async () => field(tree, "welcome-email-field").props.onFocus?.());
    expect(getDoneBarSuppressed()).toBe(os === "android");
    await press(tree, "Back");
    expect(onStep(tree)).toBe("choices");
    expect(getDoneBarSuppressed()).toBe(false);
  });

  test("D-4 sign-in never lowers another owner's claim (Ari's composer)", async () => {
    setDoneBarSuppressed(true); // Ari's call: no owner → "ariComposer"
    const tree = await mount();
    await toEmailStep(tree);
    await act(async () => field(tree, "welcome-email-field").props.onFocus?.());
    await act(async () => field(tree, "welcome-email-field").props.onBlur?.());
    act(() => tree.unmount());
    mounted.splice(mounted.indexOf(tree), 1);
    expect(getDoneBarSuppressed()).toBe(true);
  });

  const panelBody = (tree: TestRenderer.ReactTestRenderer) =>
    flattenStyle(hostBy(tree, (p) => p.testID === "welcome-panel-body").props.style);
  const panelBack = (tree: TestRenderer.ReactTestRenderer) =>
    tree.root.findAll((n: any) => typeof n.type === "string" && n.props.testID === "welcome-panel-back");

  test.each([
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
    { width: 844, height: 390 },
  ])("P-4 $width×$height: top room is the panel's own with no arrow, and moves to the arrow row with one", async ({ width, height }) => {
    windowSize = { width, height };
    const top = pickWelcomeLayout(windowSize).compact ? space[2] : space[4];
    const side = pickWelcomeLayout(windowSize).compact ? space[6] : space[8];
    const tree = await mount();
    // First step, no onBack: no arrow row, the body keeps its top room.
    expect(panelBack(tree)).toHaveLength(0);
    expect(panelBody(tree).paddingTop).toBe(top);
    await toEmailStep(tree);
    // With the arrow: the row carries the top room and the body none (no double gap).
    expect(panelBack(tree)).toHaveLength(1);
    const row = flattenStyle(panelBack(tree)[0].props.style);
    expect(row.paddingTop).toBe(top);
    expect(row.paddingHorizontal).toBe(side);
    expect(panelBody(tree).paddingTop).toBe(0);
  });

  test("P-5 while 'Signing you in…' the panel shows no arrow row and gets its top room back", async () => {
    windowSize = { width: 820, height: 1180 };
    const tree = await mount({ onVerifyEmailOtp: jest.fn(() => new Promise(() => undefined)) });
    await toCodeStep(tree);
    await typeCode(tree, "123456");
    expect(onStep(tree)).toBe("verifying");
    expect(panelBack(tree)).toHaveLength(0);
    expect(panelBody(tree).paddingTop).toBe(space[4]);
  });

  test("H-1 the expired note's button sends a new code even while the Resend countdown still runs", async () => {
    let clock = 5_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);
    const onEmailSignIn = jest.fn(() => Promise.resolve({ error: null }));
    const tree = await mount({
      onEmailSignIn,
      onVerifyEmailOtp: jest.fn(() =>
        Promise.resolve({ error: new AuthFlowError("code_rejected", "Token has expired or is invalid") }),
      ),
    });
    await toCodeStep(tree);
    // The clock jumps (the app was in the background) before the countdown ticks again.
    clock += EMAIL_CODE_LIFETIME_MS;
    await typeCode(tree, "123456");
    expect(textShown(tree, "Code expired")).toBe(true);
    expect(textShown(tree, "Resend in 60s")).toBe(true);
    await act(async () => hostBy(tree, (p) => p.testID === "welcome-notice-action").props.onPress());
    expect(onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(textShown(tree, "Code expired")).toBe(false);
    (Date.now as unknown as jest.Mock).mockRestore?.();
  });

  if (os !== "web") {
    test.each([
      { width: 820, height: 1180 },
      { width: 1180, height: 820 },
    ])("D-5 $width×$height panel: keyboard room adds 42pt only where the Done bar draws", async ({ width, height }) => {
      windowSize = { width, height };
      const tree = await mount();
      await toEmailStep(tree);
      const closed = panelBody(tree).paddingBottom as number;
      await openKeyboard(tree);
      expect((panelBody(tree).paddingBottom as number) - closed).toBe(KEYBOARD + (os === "android" ? 0 : 42));
    });

    test("D-2 keyboard room adds the Done bar's 42pt only where the bar draws (not Android)", async () => {
      const tree = await mount();
      await toEmailStep(tree);
      const closed = sheetPad(tree);
      await openKeyboard(tree);
      expect(sheetPad(tree) - closed).toBe(KEYBOARD + (os === "android" ? 0 : 42));
    });
  }
});
