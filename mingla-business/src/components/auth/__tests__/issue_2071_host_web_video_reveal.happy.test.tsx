// @ts-nocheck -- this test supplies the minimal web runtime needed by the background.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const replaceAsync = jest.fn(() => Promise.resolve());
const play = jest.fn();
const pause = jest.fn();
const timing = jest.fn((value: { setValue: (next: number) => void }, config: { toValue: number }) => ({
  start: () => value.setValue(config.toValue),
}));
let resolveAccessibilityMotion: ((enabled: boolean) => void) | undefined;
let retainedFirstFrame: (() => void) | undefined;
let latestFirstFrame: (() => void) | undefined;
let upright = false;
const mediaListeners: Record<string, (event: { matches: boolean }) => void> = {};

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
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: jest.fn(() => new Promise<boolean>((resolve) => {
        resolveAccessibilityMotion = resolve;
      })),
      addEventListener: () => ({ remove: jest.fn() }),
    },
    Animated: { Value, View: host("Animated.View"), timing },
    AppState: {
      currentState: "active",
      addEventListener: () => ({ remove: jest.fn() }),
    },
    Easing: { out: (value: unknown) => value, cubic: "cubic" },
    Image: host("Image"),
    StyleSheet: { absoluteFill: {} },
    View: host("View"),
  };
});

jest.mock("expo-video", () => ({
  useVideoPlayer: (_source: unknown, setup: (player: any) => void) => {
    const player = {
      loop: false,
      muted: false,
      replaceAsync,
      play,
      pause,
      addListener: () => ({ remove: jest.fn() }),
    };
    setup(player);
    return player;
  },
  VideoView: (props: any) => {
    retainedFirstFrame ??= props.onFirstFrameRender;
    latestFirstFrame = props.onFirstFrameRender;
    return React.createElement("VideoView", props);
  },
}));

jest.mock("../../../../assets/welcome/mingla-welcome-landscape.mp4", () => 2071);
jest.mock("../../../../assets/welcome/mingla-welcome-landscape-poster.jpg", () => 2072);
// #4764 Phase 1 (F10): the web background now also requires the upright cut,
// played when the window is taller than wide.
jest.mock("../../../../assets/welcome/mingla-welcome-portrait.mp4", () => 4764);
jest.mock("../../../../assets/welcome/mingla-welcome-portrait-poster.jpg", () => 4765);

import { WelcomeVideoBackground } from "../WelcomeVideoBackground.web";

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe("issue #2071 Host web retained first-frame callback", () => {
  beforeAll(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        // #4764 Phase 1 (F10): answer per query, so a test can make the
        // window upright and turn it ("(orientation: portrait) and (max-width: 599px)").
        matchMedia: (query: string) => ({
          matches: query === "(orientation: portrait) and (max-width: 599px)" ? upright : false,
          addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
            mediaListeners[query] = listener;
          },
          removeEventListener: jest.fn(),
        }),
      },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { connection: { saveData: false } },
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    resolveAccessibilityMotion = undefined;
    retainedFirstFrame = undefined;
    latestFirstFrame = undefined;
    upright = false;
    for (const key of Object.keys(mediaListeners)) delete mediaListeners[key];
  });

  test("the initially retained callback reveals after eligibility resolves", async () => {
    let tree: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(<WelcomeVideoBackground />);
    });

    expect(retainedFirstFrame).toEqual(expect.any(Function));
    act(() => retainedFirstFrame?.());
    expect(timing).not.toHaveBeenCalled();
    expect(replaceAsync).not.toHaveBeenCalled();

    await act(async () => {
      resolveAccessibilityMotion?.(false);
    });
    await flush();

    expect(replaceAsync).toHaveBeenCalledWith(2071);
    expect(play).toHaveBeenCalledTimes(1);
    expect(latestFirstFrame).toBe(retainedFirstFrame);

    act(() => retainedFirstFrame?.());
    expect(timing).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ toValue: 1, duration: 200 }),
    );
    const videoWrapper = tree!.root.findByType("Animated.View");
    expect(videoWrapper.props.style[1].opacity.value).toBe(1);
  });

  // #4764 Phase 1 (F10): an upright browser window plays the portrait cut,
  // and the same retained first-frame callback still reveals it.
  test("an upright window loads the portrait cut and the retained callback reveals it", async () => {
    upright = true;
    let tree: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(<WelcomeVideoBackground />);
    });
    expect(tree!.root.findByType("Image").props.source).toBe(4765);
    await act(async () => {
      resolveAccessibilityMotion?.(false);
    });
    await flush();

    expect(replaceAsync).toHaveBeenCalledTimes(1);
    expect(replaceAsync).toHaveBeenCalledWith(4764);
    expect(play).toHaveBeenCalledTimes(1);
    act(() => retainedFirstFrame?.());
    expect(latestFirstFrame).toBe(retainedFirstFrame);
    expect(tree!.root.findByType("Animated.View").props.style[1].opacity.value).toBe(1);
  });
});
