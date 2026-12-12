// @ts-nocheck -- the test supplies a minimal host-component RN runtime (same harness as issue_2052).
// issue #4420 — sign-in errors never showed on Host web: the screen raised
// them with `Alert.alert`, which react-native-web implements as a no-op, and
// the web Google / Apple redirect failure came back as `{ error }` that the
// sign-in routes threw away.
//
// #4764 Phase 1: one inline notice for every failure on every platform (F5).
// AuthContext no longer shows native Alerts; it returns an AuthFlowError with
// a code and the screen says its own words from en/auth.json — never the raw
// server text. A cancel shows a neutral "Sign-in cancelled" note (contract F5
// "one cancelled toast"), and a native RETURNED error now shows inline too
// (it used to rely on AuthContext's native Alert).
//
// WHAT THIS FILE PROVES (the REAL BusinessWelcomeScreen, mounted as web)
//   SE-1 a failed "Send code" shows an inline notice in the screen's words.
//   SE-2 a wrong 6-digit code shows an inline notice and returns to code
//        entry; a code older than its lifetime says "Code expired" and offers
//        "Send a new code".
//   SE-3 a failed web Google redirect (returned `{ error }`) shows a notice.
//   SE-4 a cancelled sign-in shows the neutral "Sign-in cancelled" note.
//   SE-5 native: a returned AND a thrown provider failure both show inline.
//   SE-6 the notice clears on the next attempt.
//   No path calls Alert.alert.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const replaceAsync = jest.fn(() => Promise.resolve());
const play = jest.fn();
const pause = jest.fn();
let statusListener: ((event: { status: string }) => void) | undefined;
let firstFrame: (() => void) | undefined;
const reducedMotion = false;
let platformOS = "web";
const windowSize = { width: 390, height: 844 };
const colorScheme = "dark";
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
import { AuthFlowError } from "../../../utils/authFlowError";
import { describeReportedError } from "../../../utils/paidPublishGuards";
import { DARK_THEME } from "../../../hooks/useHostTheme";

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

// Unmounted after each test so the 60 s resend countdown never outlives it.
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

const noticeNode = (tree: TestRenderer.ReactTestRenderer) => {
  const nodes = hostAll(tree, (p) => p.testID === "welcome-auth-error");
  return nodes.length === 0 ? null : nodes[0];
};

const errorText = (tree: TestRenderer.ReactTestRenderer): string | null => {
  const node = noticeNode(tree);
  if (node === null) return null;
  expect(node.props.accessibilityRole).toBe("alert");
  return node
    .findAll((n) => n.type === "Text")
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join("") : n.props.children))
    .join(" | ");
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

const toCodeStep = async (tree: TestRenderer.ReactTestRenderer) => {
  await press(tree, "Continue with email");
  await typeEmail(tree, "host@example.com");
  await press(tree, "Send code");
};

describe("#4420 sign-in errors show inline on Host web", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    platformOS = "web";
    statusListener = undefined;
    firstFrame = undefined;
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    act(() => { for (const tree of mounted.splice(0)) tree.unmount(); });
    jest.restoreAllMocks();
  });

  // #4764 Phase 1: the notice says the screen's words for the error's code
  // (was "Couldn't send code | <raw server text>").
  test("SE-1 a failed Send code shows the reason inline", async () => {
    const tree = await mount({
      onEmailSignIn: jest.fn(() =>
        Promise.resolve({ error: new AuthFlowError("rate_limited", "Email rate limit exceeded") }),
      ),
    });
    await press(tree, "Continue with email");
    await typeEmail(tree, "host@example.com");
    expect(errorText(tree)).toBeNull();
    await press(tree, "Send code");
    expect(errorText(tree)).toBe("Too many tries | Wait a little, then try again.");
    // Still on the email step, and engineering hears about the rate limit (#4677).
    expect(hostAll(tree, (p) => p.testID === "welcome-email-field")).toHaveLength(1);
    expect(describeReportedError).toHaveBeenCalledTimes(1);
    expect(describeReportedError).toHaveBeenCalledWith(
      expect.objectContaining({ screen: "sign_in_send_code", code: "rate_limited" }),
    );
    expect(mockAlert).not.toHaveBeenCalled();
  });

  test("SE-1b a plain send failure never shows the raw server text", async () => {
    const tree = await mount({
      onEmailSignIn: jest.fn(() => Promise.resolve({ error: new Error("Email rate limit exceeded") })),
    });
    await press(tree, "Continue with email");
    await typeEmail(tree, "host@example.com");
    await press(tree, "Send code");
    expect(errorText(tree)).toBe("Couldn't send the code | Try again.");
    expect(mockAlert).not.toHaveBeenCalled();
  });

  // #4764 Phase 1 (F3): a refused code inside its lifetime may be wrong OR
  // replaced by a resend, so the words are true for both.
  test("SE-2 a wrong code shows the reason inline and returns to code entry", async () => {
    const tree = await mount({
      onVerifyEmailOtp: jest.fn(() =>
        Promise.resolve({ error: new AuthFlowError("code_rejected", "Token has expired or is invalid") }),
      ),
    });
    await toCodeStep(tree);
    await typeCode(tree, "123456");
    expect(errorText(tree)).toBe("That code didn't work | Check it or send a new one.");
    const field = hostBy(tree, (p) => p.accessibilityLabel === "6-digit code");
    expect(field.props.value).toBe("");
    expect(hostAll(tree, (p) => p.testID === "welcome-notice-action")).toHaveLength(0);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  test("SE-2b a code older than its lifetime says it expired and offers a new one", async () => {
    let clock = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);
    const onEmailSignIn = jest.fn(() => Promise.resolve({ error: null }));
    const tree = await mount({
      onEmailSignIn,
      onVerifyEmailOtp: jest.fn(() =>
        Promise.resolve({ error: new AuthFlowError("code_rejected", "Token has expired or is invalid") }),
      ),
    });
    await toCodeStep(tree);
    // #4764 follow-up: production codes last 10 minutes (mailer_otp_exp 600 s).
    clock += 10 * 60 * 1000;
    // Let the resend countdown tick once against the advanced clock (ten
    // minutes later it has long reached zero).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    await typeCode(tree, "123456");
    expect(errorText(tree)).toBe("Code expired | This code is more than 10 minutes old. | Send a new code");
    // #4764 follow-up: a real (filled) button, not a text link.
    const action = () => hostBy(tree, (p) => p.testID === "welcome-notice-action");
    const actionStyle = flattenStyle(
      typeof action().props.style === "function" ? action().props.style({ pressed: false }) : action().props.style,
    );
    expect(action().props.accessibilityRole).toBe("button");
    // The primary fill of the theme shown (this harness renders dark), never
    // the secondary or a bare link, set off from the body.
    const { DARK_THEME } = jest.requireActual("../../../hooks/useHostTheme");
    const { space } = jest.requireActual("../../../constants/designSystem");
    expect(colorScheme).toBe("dark");
    expect(DARK_THEME.primaryFill).not.toBe(DARK_THEME.secondaryFill);
    expect(actionStyle.backgroundColor).toBe(DARK_THEME.primaryFill);
    expect(actionStyle.marginTop).toBe(space[2]);
    expect(actionStyle.minHeight).toBeGreaterThanOrEqual(44);
    let finishSend!: (value: { error: null }) => void;
    onEmailSignIn.mockImplementationOnce(() => new Promise((resolve) => { finishSend = resolve; }));
    const sendNewCode = action().props.onPress;
    await act(async () => { sendNewCode(); });
    expect(onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(onEmailSignIn).toHaveBeenLastCalledWith("host@example.com");
    // The note clears as the send starts; a second tap while it runs sends nothing more.
    expect(errorText(tree)).toBeNull();
    await act(async () => { sendNewCode(); });
    expect(onEmailSignIn).toHaveBeenCalledTimes(2);
    await act(async () => finishSend({ error: null }));
    expect(errorText(tree)).toBeNull();
  });

  test("SE-3 a failed web Google redirect shows an inline notice", async () => {
    const tree = await mount({
      onGoogleSignIn: jest.fn(() => Promise.resolve({ error: new Error("Unsupported provider") })),
    });
    await press(tree, "Continue with Google");
    expect(errorText(tree)).toBe(
      "Couldn't sign you in | Try again. If it keeps happening, email support@usemingla.com.",
    );
    expect(flattenStyle(noticeNode(tree)!.props.style).backgroundColor).toBe(DARK_THEME.errorFill);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  // #4764 Phase 1 (contract F5 "one cancelled toast"): a cancel used to show
  // nothing; it now shows one neutral note, styled unlike an error.
  test("SE-4 a cancelled sign-in shows the neutral cancelled note", async () => {
    const tree = await mount({
      onAppleSignIn: jest.fn(() =>
        Promise.resolve({ error: new AuthFlowError("cancelled", "The user cancelled the sign-in") }),
      ),
    });
    await press(tree, "Continue with Apple");
    expect(errorText(tree)).toBe("Sign-in cancelled | Pick a way to continue.");
    const style = flattenStyle(noticeNode(tree)!.props.style);
    expect(style.backgroundColor).toBe(DARK_THEME.neutralFill);
    expect(style.backgroundColor).not.toBe(DARK_THEME.errorFill);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  // #4764 Phase 1: AuthContext no longer alerts on native, so a RETURNED
  // error must show inline (it used to show nothing to avoid doubling up).
  test("SE-5 native: a returned and a thrown provider failure both show inline", async () => {
    platformOS = "ios";
    const tree = await mount({
      onAppleSignIn: jest.fn(() =>
        Promise.resolve({ error: new AuthFlowError("offline", "network") }),
      ),
      onGoogleSignIn: jest.fn(() => Promise.reject(new Error("boom"))),
    });
    await press(tree, "Continue with Apple");
    expect(errorText(tree)).toBe("You're offline | Check your connection and try again.");
    await press(tree, "Continue with Google");
    expect(errorText(tree)).toBe(
      "Couldn't sign you in | Try again. If it keeps happening, email support@usemingla.com.",
    );
    expect(mockAlert).not.toHaveBeenCalled();
  });

  test("SE-6 the notice clears on the next attempt", async () => {
    const onGoogleSignIn = jest
      .fn()
      .mockResolvedValueOnce({ error: new AuthFlowError("provider_failed", "Unsupported provider") })
      .mockResolvedValueOnce({ error: null });
    const tree = await mount({ onGoogleSignIn });
    await press(tree, "Continue with Google");
    expect(errorText(tree)).not.toBeNull();
    await press(tree, "Continue with Google");
    expect(errorText(tree)).toBeNull();
  });
});
