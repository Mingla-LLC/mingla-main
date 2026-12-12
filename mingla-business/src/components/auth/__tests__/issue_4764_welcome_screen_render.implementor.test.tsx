// @ts-nocheck -- the test supplies a minimal host-component RN runtime (same harness as issue_4420_sign_in_errors_web).
/**
 * #4764 Phase 1 — what the REAL BusinessWelcomeScreen renders: the props the
 * contract cares about, read off the rendered host tree.
 *
 * WHAT THIS FILE PROVES
 *   P-1  every button and link label is one line (numberOfLines 1).
 *   P-2  Send code is disabled for "seth@" and enabled for a whole address.
 *   P-3  the email field's box uses the focus ring only while focused.
 *   P-4  the active code cell is ringed only while the field is focused.
 *   P-5  the standalone spinner ("Signing you in…") is theme.spinner in dark
 *        and light; a busy button's spinner is its own label colour.
 *   P-6  the headline size is pickWelcomeLayout(size).headlineSize at
 *        768×1024, 1024×768 and 1280×800.
 *   P-7  light web phone: the choices sit on the paper sheet (#f6f5f2, 28 top
 *        radii); dark: no sheet background.
 *   P-8  while Apple is busy the other choices are disabled.
 *   P-9  Resend is disabled while a send is in flight.
 *
 * fails-on-revert (each proven by mutating the product file):
 *   numberOfLines dropped from WelcomeButton            → P-1 red
 *   Send code `disabled={false}`                        → P-2 red
 *   email box border always theme.focusRing             → P-3 red
 *   code cell border always theme.focusRing             → P-4 red
 *   the verifying spinner colour a literal              → P-5 red
 *   the headline a fixed fontSize                       → P-6 red
 *   the light sheet style dropped                       → P-7 red
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let platformOS = "ios";
let windowSize = { width: 390, height: 844 };
let colorScheme: "light" | "dark" | null = "dark";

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
import { DARK_THEME, LIGHT_THEME } from "../../../hooks/useHostTheme";
import { pickWelcomeLayout } from "../welcome/welcomeLayout";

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
const byTestID = (tree: TestRenderer.ReactTestRenderer, id: string) => hostBy(tree, (p) => p.testID === id);
const textShown = (tree: TestRenderer.ReactTestRenderer, text: string) =>
  tree.root.findAll((n: any) => n.type === "Text" && n.props.children === text).length > 0;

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
  await typeEmail(tree, "test-4764@example.com");
  await press(tree, "Send code");
};

/** Every button-role Pressable that carries a text label (not the back arrow). */
const labelledButtons = (tree: TestRenderer.ReactTestRenderer) =>
  hostAll(tree, (p) => p.accessibilityRole === "button").filter(
    (n: any) => n.type === "Pressable" && n.props.testID !== "welcome-back",
  );

const expectOneLineLabels = (tree: TestRenderer.ReactTestRenderer, expectedCount: number) => {
  const buttons = labelledButtons(tree);
  expect(buttons).toHaveLength(expectedCount);
  for (const button of buttons) {
    const texts = button.findAll((n: any) => n.type === "Text");
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect([button.props.testID, text.props.numberOfLines]).toEqual([button.props.testID, 1]);
  }
};

/** The View box that holds the email TextInput and draws its border. */
const emailBox = (tree: TestRenderer.ReactTestRenderer) => {
  let node: any = byTestID(tree, "welcome-email-field").parent;
  while (node && !(node.type === "View" && flattenStyle(node.props.style).borderColor !== undefined)) node = node.parent;
  return node;
};
const codeCells = (tree: TestRenderer.ReactTestRenderer) =>
  hostAll(tree, (p) => p.importantForAccessibility === "no").filter((n: any) => n.type === "View");

const setUp = () => {
  jest.clearAllMocks();
  platformOS = "ios";
  windowSize = { width: 390, height: 844 };
  colorScheme = "dark";
  const realError = console.error;
  jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (String(args[0]).includes("react-test-renderer is deprecated")) return;
    realError(...args);
  });
};
const tearDown = () => {
  act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
  jest.restoreAllMocks();
};

describe("#4764 rendered props of the real sign-in screen", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  test.each([
    ["ios", 3],
    ["android", 2],
    ["web", 3],
  ])("P-1 every button and link label is one line on %s", async (os, choices) => {
    platformOS = os;
    const tree = await mount();
    expectOneLineLabels(tree, choices);
    await toEmailStep(tree);
    expectOneLineLabels(tree, 1); // Send code
    await typeEmail(tree, "test-4764@example.com");
    await press(tree, "Send code");
    expectOneLineLabels(tree, 2); // Resend, Change email
  });

  test("P-1b a busy choice keeps a one-line label", async () => {
    const tree = await mount({ onAppleSignIn: jest.fn(() => new Promise(() => undefined)) });
    await press(tree, "Continue with Apple");
    expect(textShown(tree, "Connecting…")).toBe(true);
    expectOneLineLabels(tree, 3);
  });

  test("P-2 Send code is disabled for a half address and enabled for a whole one", async () => {
    const onEmailSignIn = jest.fn(() => Promise.resolve({ error: null }));
    const tree = await mount({ onEmailSignIn });
    await toEmailStep(tree);
    const send = () => byTestID(tree, "welcome-send-code");
    expect(send().props.accessibilityState.disabled).toBe(true);
    await typeEmail(tree, "seth@");
    expect(send().props.accessibilityState.disabled).toBe(true);
    expect(send().props.disabled).toBe(true);
    await typeEmail(tree, "test-4764@example.com");
    expect(send().props.accessibilityState.disabled).toBe(false);
    expect(send().props.disabled).toBe(false);
  });

  test.each(["dark", "light"])("P-3b the email placeholder is text2 on the field fill, the 4.5:1 pair (%s web)", async (scheme) => {
    platformOS = "web";
    colorScheme = scheme;
    const theme = scheme === "light" ? LIGHT_THEME : DARK_THEME;
    expect(theme.text2).not.toBe(theme.text3);
    const tree = await mount();
    await toEmailStep(tree);
    // issue_4764_host_theme holds ["text2", "field", 4.5] in both themes.
    expect(byTestID(tree, "welcome-email-field").props.placeholderTextColor).toBe(theme.text2);
    expect(flattenStyle(emailBox(tree).props.style).backgroundColor).toBe(theme.field);
  });

  test.each(["dark", "light"])("P-3 the email box uses the focus ring only while focused (%s web)", async (scheme) => {
    platformOS = "web";
    colorScheme = scheme;
    const theme = scheme === "light" ? LIGHT_THEME : DARK_THEME;
    expect(theme.focusRing).not.toBe(theme.fieldBorder);
    const tree = await mount();
    await toEmailStep(tree);
    const border = () => flattenStyle(emailBox(tree).props.style).borderColor;
    expect(border()).toBe(theme.fieldBorder);
    await act(async () => { byTestID(tree, "welcome-email-field").props.onFocus(); });
    expect(border()).toBe(theme.focusRing);
    await typeEmail(tree, "test-4764@example.com");
    expect(border()).toBe(theme.focusRing);
    await act(async () => { byTestID(tree, "welcome-email-field").props.onBlur(); });
    expect(border()).toBe(theme.fieldBorder);
  });

  test("P-4 the active code cell is ringed only while the field is focused", async () => {
    const tree = await mount();
    await toCodeStep(tree);
    const borders = () => codeCells(tree).map((cell: any) => flattenStyle(cell.props.style).borderColor);
    expect(codeCells(tree)).toHaveLength(6);
    expect(borders().every((c: string) => c === DARK_THEME.fieldBorder)).toBe(true);
    await act(async () => { byTestID(tree, "welcome-code-field").props.onFocus(); });
    expect(borders()).toEqual([DARK_THEME.focusRing, ...Array(5).fill(DARK_THEME.fieldBorder)]);
    await typeCode(tree, "12");
    expect(borders()).toEqual([
      DARK_THEME.fieldBorder, DARK_THEME.fieldBorder, DARK_THEME.focusRing,
      DARK_THEME.fieldBorder, DARK_THEME.fieldBorder, DARK_THEME.fieldBorder,
    ]);
    await act(async () => { byTestID(tree, "welcome-code-field").props.onBlur(); });
    expect(borders().every((c: string) => c === DARK_THEME.fieldBorder)).toBe(true);
  });

  test.each([
    ["ios", "dark", DARK_THEME],
    ["web", "dark", DARK_THEME],
    ["web", "light", LIGHT_THEME],
  ])("P-5 spinner colours on %s %s", async (os, scheme, theme) => {
    platformOS = os;
    colorScheme = scheme;
    expect(theme.spinner).not.toBe(scheme === "light" ? DARK_THEME.spinner : LIGHT_THEME.spinner);
    const tree = await mount({
      onAppleSignIn: jest.fn(() => new Promise(() => undefined)),
      onVerifyEmailOtp: jest.fn(() => new Promise(() => undefined)),
    });
    // A busy button's spinner is drawn in that button's own label colour.
    await press(tree, "Continue with Apple");
    const buttonSpinners = tree.root.findAll((n: any) => n.type === "ActivityIndicator");
    expect(buttonSpinners).toHaveLength(1);
    expect(buttonSpinners[0].props.color).toBe(theme.primaryText);
    tearDown();
    setUp();
    platformOS = os;
    colorScheme = scheme;

    // The standalone spinner ("Signing you in…") is theme.spinner.
    const verifying = await mount({ onVerifyEmailOtp: jest.fn(() => new Promise(() => undefined)) });
    await toCodeStep(verifying);
    await typeCode(verifying, "123456");
    expect(textShown(verifying, "Signing you in…")).toBe(true);
    const spinners = verifying.root.findAll((n: any) => n.type === "ActivityIndicator");
    expect(spinners.length).toBeGreaterThan(0);
    for (const spinner of spinners) expect(spinner.props.color).toBe(theme.spinner);
  });

  test.each([
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
  ])("P-6 the headline size follows the layout at $width×$height", async (size) => {
    windowSize = size;
    const tree = await mount();
    const headlines = hostAll(tree, (p) => p.testID === "welcome-headline");
    expect(headlines).toHaveLength(1);
    const style = flattenStyle(headlines[0].props.style);
    const expected = pickWelcomeLayout(size).headlineSize;
    expect(style.fontSize).toBe(expected);
    expect(style.lineHeight).toBe(Math.round(expected * 1.15));
  });

  test("P-7 light web phone: the choices sit on the paper sheet", async () => {
    platformOS = "web";
    colorScheme = "light";
    windowSize = { width: 390, height: 844 };
    const tree = await mount();
    const style = flattenStyle(byTestID(tree, "welcome-sheet").props.style);
    expect(String(style.backgroundColor).toLowerCase()).toBe("#f6f5f2");
    expect(style.borderTopLeftRadius).toBe(28);
    expect(style.borderTopRightRadius).toBe(28);
  });

  test.each([
    ["web", "dark"],
    ["ios", "light"], // phones stay dark (NATIVE_FOLLOWS_DEVICE false)
    ["ios", "dark"],
  ])("P-7b %s %s phone: no paper sheet", async (os, scheme) => {
    platformOS = os;
    colorScheme = scheme;
    const tree = await mount();
    const style = flattenStyle(byTestID(tree, "welcome-sheet").props.style);
    expect(style.backgroundColor).toBeUndefined();
    expect(style.borderTopLeftRadius).toBeUndefined();
  });

  test("P-8 while Apple is busy the other choices are disabled", async () => {
    const tree = await mount({ onAppleSignIn: jest.fn(() => new Promise(() => undefined)) });
    await press(tree, "Continue with Apple");
    const apple = byTestID(tree, "welcome-choice-apple");
    expect(apple.props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(apple.props.accessibilityLabel).toBe("Continue with Apple");
    for (const id of ["welcome-choice-google", "welcome-choice-email"]) {
      expect(byTestID(tree, id).props.accessibilityState.disabled).toBe(true);
      expect(byTestID(tree, id).props.disabled).toBe(true);
    }
  });

  test("P-9 Resend is disabled while a send is in flight", async () => {
    let clock = 1_800_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);
    let finish: (value: { error: Error | null }) => void = () => undefined;
    const onEmailSignIn = jest
      .fn()
      .mockResolvedValueOnce({ error: null })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const tree = await mount({ onEmailSignIn });
    await toCodeStep(tree);
    const resend = () => byTestID(tree, "welcome-resend");
    expect(resend().props.accessibilityState.disabled).toBe(true); // the 60 s hold
    clock += 61_000;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(resend().props.accessibilityState.disabled).toBe(false);
    await act(async () => { resend().props.onPress(); });
    await flush();
    expect(onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(resend().props.accessibilityState.disabled).toBe(true);
    expect(resend().props.disabled).toBe(true);
    await act(async () => { finish({ error: null }); });
    await flush();
  });
});
