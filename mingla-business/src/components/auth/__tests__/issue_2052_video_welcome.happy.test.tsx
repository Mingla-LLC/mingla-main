// @ts-nocheck -- the test intentionally supplies a minimal host-component RN runtime.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const replaceAsync = jest.fn(() => Promise.resolve());
const play = jest.fn();
const pause = jest.fn();
let statusListener: ((event: { status: string }) => void) | undefined;
let firstFrame: (() => void) | undefined;
let reducedMotion = false;
// [TEST-MOD-APPROVED #4420] — the screen now reads Graphite tokens, so the
// design-system mock is the real token file; the platform, width and keyboard
// events are switchable for the desktop split layout and the keyboard fix.
// #4764 Phase 1: the window is a full size (the layout picker reads width AND
// height), the colour scheme is switchable (light/dark decision), and the
// keyboard listeners are kept so a test can open the keyboard.
let platformOS = "ios";
let windowSize = { width: 390, height: 844 };
let colorScheme: "light" | "dark" | null = "dark";
const keyboardEvents: string[] = [];
const keyboardListeners: Record<string, (event?: any) => void> = {};
const mockAlert = jest.fn();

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
    Alert: { alert: (...args: unknown[]) => mockAlert(...args) },
    BackHandler: { addEventListener: () => ({ remove: jest.fn() }) },
    AccessibilityInfo: {
      isReduceMotionEnabled: jest.fn(() => Promise.resolve(reducedMotion)),
      addEventListener: () => ({ remove: jest.fn() }),
    },
    Keyboard: {
      addListener: (event: string, listener: (event?: any) => void) => {
        keyboardEvents.push(event);
        keyboardListeners[event] = listener;
        return { remove: jest.fn() };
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
jest.mock("../../../utils/responsive", () => ({ s: (value: number) => value, vs: (value: number) => value }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../../../utils/paidPublishGuards", () => ({ describeReportedError: jest.fn() }));
jest.mock("../../../analytics/webAnalytics", () => ({ fireHostSignUpStarted: jest.fn() }));
jest.mock("../../ui/BrandIcons", () => ({ AppleLogo: () => React.createElement("AppleLogo") }));
jest.mock("../../ui/Icon", () => ({ Icon: () => React.createElement("Icon") }));
// #4764 Phase 1: the screen shows the Mingla Host logo (HostLogo), not the
// Mingla wordmark.
jest.mock("@mingla/brand-assets", () => ({ MINGLA_BUSINESS_LOGO: 4764 }));
jest.mock("../../../../assets/google_icon.png", () => 2053);
jest.mock("../../../../assets/welcome/mingla-welcome-portrait.mp4", () => 2054);
jest.mock("../../../../assets/welcome/mingla-welcome-portrait-poster.jpg", () => 2055);
jest.mock("../WelcomeVideoBackground", () => ({
  WelcomeVideoBackground: () => React.createElement("WelcomeVideoBackground"),
}), { virtual: true });
jest.mock("expo-video", () => ({
  useVideoPlayer: (_source: unknown, setup: (player: any) => void) => {
    const player = {
      loop: false, muted: false, replaceAsync, play, pause,
      addListener: (_name: string, callback: typeof statusListener) => {
        statusListener = callback;
        return { remove: jest.fn() };
      },
    };
    setup(player);
    return player;
  },
  VideoView: (props: any) => {
    firstFrame = props.onFirstFrameRender;
    return React.createElement("VideoView", props);
  },
}));

import BusinessWelcomeScreen from "../BusinessWelcomeScreen";
import { WelcomeVideoBackground } from "../WelcomeVideoBackground.native";
import { color } from "../../../constants/designSystem";

const flush = async () => {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
};

// Pressable takes a style function; resolve it (not pressed) before flattening.
const flattenStyle = (style: unknown): Record<string, unknown> => {
  const resolved = typeof style === "function" ? style({ pressed: false }) : style;
  return Array.isArray(resolved)
    ? resolved.reduce((acc, item) => ({ ...acc, ...flattenStyle(item) }), {})
    : resolved && typeof resolved === "object" ? resolved : {};
};

/** The rendered host node (not the component that wraps it). */
const hostBy = (tree: TestRenderer.ReactTestRenderer, match: (props: any) => boolean) =>
  tree.root.find((n: any) => typeof n.type === "string" && match(n.props));
const hostAll = (tree: TestRenderer.ReactTestRenderer, match: (props: any) => boolean) =>
  tree.root.findAll((n: any) => typeof n.type === "string" && match(n.props));
const byLabel = (tree: TestRenderer.ReactTestRenderer, label: string) =>
  hostBy(tree, (props) => props.accessibilityLabel === label);
const byTestID = (tree: TestRenderer.ReactTestRenderer, id: string) =>
  hostBy(tree, (props) => props.testID === id);
const within = (node: any, ancestor: any): boolean => {
  for (let cur = node.parent; cur; cur = cur.parent) if (cur === ancestor) return true;
  return false;
};
/** Host nodes in render (document) order. */
const renderOrder = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAll((n: any) => typeof n.type === "string");

const mountScreen = async (props: Record<string, unknown> = {}) => {
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <BusinessWelcomeScreen
        onAppleSignIn={jest.fn(() => Promise.resolve())}
        onGoogleSignIn={jest.fn(() => Promise.resolve())}
        onEmailSignIn={jest.fn(() => Promise.resolve({ error: null }))}
        onVerifyEmailOtp={jest.fn(() => Promise.resolve({ error: null }))}
        {...props}
      />,
    );
  });
  await flush();
  return tree!;
};

const HEADLINE = "Great places and experiences deserve to be discovered.";

describe("issue #2052 video welcome happy path", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    reducedMotion = false;
    statusListener = undefined;
    firstFrame = undefined;
    platformOS = "ios";
    windowSize = { width: 390, height: 844 };
    colorScheme = "dark";
    keyboardEvents.length = 0;
    for (const key of Object.keys(keyboardListeners)) delete keyboardListeners[key];
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  test("poster mounts before video, first frame reveals, and error keeps poster", async () => {
    let tree: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<WelcomeVideoBackground />); });
    await flush();
    const poster = tree!.root.findByType("Image");
    const video = tree!.root.findByType("VideoView");
    expect(poster.props.accessible).toBe(false);
    expect(video.props.contentFit).toBe("cover");
    expect(replaceAsync).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
    expect(firstFrame).toEqual(expect.any(Function));
    act(() => firstFrame?.());
    act(() => statusListener?.({ status: "error" }));
    expect(tree!.root.findByType("Image")).toBeTruthy();
    expect(pause).toHaveBeenCalled();
  });

  test("reduced motion never loads or plays video", async () => {
    reducedMotion = true;
    await act(async () => { TestRenderer.create(<WelcomeVideoBackground />); });
    await flush();
    expect(replaceAsync).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  // #4764 Phase 1: the old pins (white "Mingla" wordmark pill 140x54, a
  // white Apple capsule, "Continue with Email", "Back to sign-in options")
  // are replaced by the redesign contract: the Mingla Host logo on every
  // step, words from en/auth.json, the first choice is the white primary
  // button, and one back control. The video, veil and white on-video
  // headline still hold.
  test("renders the Host hierarchy and keeps the provider and email actions", async () => {
    const onAppleSignIn = jest.fn(() => Promise.resolve());
    const onGoogleSignIn = jest.fn(() => Promise.resolve());
    const tree = await mountScreen({ onAppleSignIn, onGoogleSignIn });

    const logo = byTestID(tree, "welcome-logo");
    expect(logo.props.accessibilityLabel).toBe("Mingla Host");
    expect(logo.findByType("Image").props.source).toBe(4764);
    expect(flattenStyle(logo.props.style)).toMatchObject({ width: 120 });

    const headline = byTestID(tree, "welcome-headline");
    expect(headline.props.children).toBe(HEADLINE);
    expect(flattenStyle(headline.props.style)).toMatchObject({
      color: "#ffffff",
      textShadowColor: "rgba(0, 0, 0, 0.45)",
    });

    // iPhone: Apple, Google, email — Apple first and white (dark theme).
    const choices = hostAll(tree, (props) => /^welcome-choice-/.test(props.testID ?? ""));
    expect(choices.map((node) => node.props.testID)).toEqual([
      "welcome-choice-apple",
      "welcome-choice-google",
      "welcome-choice-email",
    ]);
    expect(choices.map((node) => node.props.accessibilityLabel)).toEqual([
      "Continue with Apple",
      "Continue with Google",
      "Continue with email",
    ]);
    expect(flattenStyle(choices[0].props.style).backgroundColor).toBe(color.paper);
    expect(flattenStyle(choices[1].props.style).backgroundColor).not.toBe(color.paper);
    expect(flattenStyle(choices[2].props.style).backgroundColor).not.toBe(color.paper);
    expect(tree.root.findAll((n: any) => n.type === "AppleLogo")).toHaveLength(1);

    await act(async () => byLabel(tree, "Continue with Apple").props.onPress());
    await flush();
    await act(async () => byLabel(tree, "Continue with Google").props.onPress());
    await flush();
    expect(onAppleSignIn).toHaveBeenCalledTimes(1);
    expect(onGoogleSignIn).toHaveBeenCalledTimes(1);

    // No back control on the first step of the in-app sign-in.
    expect(hostAll(tree, (props) => props.testID === "welcome-back")).toHaveLength(0);
    act(() => byLabel(tree, "Continue with email").props.onPress());
    expect(byLabel(tree, "Email")).toBeTruthy();
    expect(byTestID(tree, "welcome-send-code").props.accessibilityLabel).toBe("Send code");
    // The logo stays on the email step; the headline does not.
    expect(byTestID(tree, "welcome-logo")).toBeTruthy();
    expect(hostAll(tree, (props) => props.testID === "welcome-headline")).toHaveLength(0);
    const back = byTestID(tree, "welcome-back");
    expect(back.props.accessibilityLabel).toBe("Back");
    act(() => back.props.onPress());
    expect(byLabel(tree, "Continue with email")).toBeTruthy();
    expect(mockAlert).not.toHaveBeenCalled();
  });

  // #4764 Phase 1 (F12, ORCH-1102 "never stranded"): the one back control
  // walks code → email → choices, and the logo stays on every step.
  test("back walks code → email → choices with the logo on every step", async () => {
    const onEmailSignIn = jest.fn(() => Promise.resolve({ error: null }));
    const tree = await mountScreen({ onEmailSignIn });
    act(() => byLabel(tree, "Continue with email").props.onPress());
    await act(async () => byLabel(tree, "Email").props.onChangeText("host@example.com"));
    await act(async () => byTestID(tree, "welcome-send-code").props.onPress());
    await flush();
    expect(onEmailSignIn).toHaveBeenCalledWith("host@example.com");
    expect(byLabel(tree, "6-digit code")).toBeTruthy();
    expect(byTestID(tree, "welcome-logo")).toBeTruthy();
    act(() => byTestID(tree, "welcome-back").props.onPress());
    expect(byLabel(tree, "Email").props.value).toBe("host@example.com");
    expect(byTestID(tree, "welcome-logo")).toBeTruthy();
    act(() => byTestID(tree, "welcome-back").props.onPress());
    expect(byLabel(tree, "Continue with email")).toBeTruthy();
    expect(byTestID(tree, "welcome-logo")).toBeTruthy();
    expect(hostAll(tree, (props) => props.testID === "welcome-back")).toHaveLength(0);
    act(() => tree.unmount());
  });

  // #4764 Phase 1 (F7): Android has no Apple button, so Google is first and
  // the white primary.
  test("Android shows Google first as the primary button and no Apple", async () => {
    platformOS = "android";
    const tree = await mountScreen();
    const choices = hostAll(tree, (props) => /^welcome-choice-/.test(props.testID ?? ""));
    expect(choices.map((node) => node.props.testID)).toEqual(["welcome-choice-google", "welcome-choice-email"]);
    expect(flattenStyle(choices[0].props.style).backgroundColor).toBe(color.paper);
    expect(tree.root.findAll((n: any) => n.type === "AppleLogo")).toHaveLength(0);
  });

  // The video, veil and UI keep their stacking order: video, then the 0.74
  // veil over it, then the SafeAreaView with the controls.
  test("layer order is video < veil < SafeAreaView, with the 0.74 veil", async () => {
    const tree = await mountScreen();
    const order = renderOrder(tree);
    const video = order.findIndex((n: any) => n.type === "WelcomeVideoBackground");
    const veil = order.findIndex(
      (n: any) => n.type === "View" && flattenStyle(n.props.style).backgroundColor === "rgba(0, 0, 0, 0.74)",
    );
    const ui = order.findIndex((n: any) => n.type === "SafeAreaView");
    expect(video).toBeGreaterThanOrEqual(0);
    expect(veil).toBeGreaterThan(video);
    expect(ui).toBeGreaterThan(veil);
    expect(order[veil].props.pointerEvents).toBe("none");
  });

  // #4420 round-3 item 1 — desktop: the video pane carries the centred
  // headline; the sign-in panel on the right carries the logo and actions.
  // #4764 Phase 1 (F1): the panel is 40% of the width, 340 to 560 (it was a
  // fixed 560 from 768 up).
  test.each([
    [1440, 900, 560],
    [1000, 760, 400],
    [800, 600, 340],
  ])("wide web %ix%i splits video + headline (left) from a %i panel (right)", async (width, height, panelWidth) => {
    platformOS = "web";
    windowSize = { width, height };
    const tree = await mountScreen();
    const video = tree.root.findByType("WelcomeVideoBackground" as any);
    const headline = byTestID(tree, "welcome-headline");
    const panel = tree.root.findByType("SafeAreaView" as any);
    // The media pane is the first host View above the video.
    let pane: any = video.parent;
    while (pane && pane.type !== "View") pane = pane.parent;
    // Headline shares the video's pane, never the panel.
    expect(within(headline, pane)).toBe(true);
    expect(within(headline, panel)).toBe(false);
    expect(flattenStyle(pane.props.style)).toMatchObject({ right: panelWidth });
    // The logo and the actions live in the panel.
    expect(within(byTestID(tree, "welcome-logo"), panel)).toBe(true);
    expect(within(byLabel(tree, "Continue with Apple"), panel)).toBe(true);
    expect(flattenStyle(panel.props.style)).toMatchObject({ width: panelWidth });
  });

  // #4420 round-3 item 3 — iOS moves the email/code field WITH the keyboard.
  test("iOS listens to keyboardWillShow / keyboardWillHide", async () => {
    await mountScreen();
    expect(keyboardEvents).toEqual(expect.arrayContaining(["keyboardWillShow", "keyboardWillHide"]));
    expect(keyboardEvents).not.toContain("keyboardDidShow");
  });

  test("Android listens to keyboardDidShow / keyboardDidHide; web listens to neither", async () => {
    platformOS = "android";
    await mountScreen();
    expect(keyboardEvents).toEqual(expect.arrayContaining(["keyboardDidShow", "keyboardDidHide"]));
    expect(keyboardEvents).not.toContain("keyboardWillShow");
    keyboardEvents.length = 0;
    platformOS = "web";
    await mountScreen();
    expect(keyboardEvents).toEqual([]);
  });

  // ORCH-1165 — with the keyboard open the sheet adds the keyboard height plus
  // the 42pt Done bar, so the field and its button stay above both.
  test("the open keyboard lifts the sheet by its height plus the 42pt Done bar", async () => {
    const tree = await mountScreen();
    act(() => byLabel(tree, "Continue with email").props.onPress());
    const sheetPad = () => flattenStyle(byTestID(tree, "welcome-sheet").props.style).paddingBottom;
    expect(sheetPad()).toBe(24);
    act(() => keyboardListeners.keyboardWillShow({ endCoordinates: { height: 300 } }));
    expect(sheetPad()).toBe(24 + 300 + 42);
    act(() => keyboardListeners.keyboardWillHide());
    expect(sheetPad()).toBe(24);
  });

  // #4764 Phase 1 (Seth, comment 7474138938): web follows the browser's
  // light/dark setting; the video, veil and white headline look the same in
  // both, and the primary button turns dark on the light paper.
  test("web light theme keeps the on-video look and flips the primary button", async () => {
    platformOS = "web";
    colorScheme = "light";
    const tree = await mountScreen();
    expect(flattenStyle(byTestID(tree, "welcome-headline").props.style).color).toBe("#ffffff");
    const apple = byTestID(tree, "welcome-choice-apple");
    expect(flattenStyle(apple.props.style).backgroundColor).toBe(color.paperUi.text1);
    expect(tree.root.findByType("StatusBar" as any).props.barStyle).toBe("light-content");
  });
});
