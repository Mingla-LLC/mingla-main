/* eslint-disable import/first */
/**
 * #4931 S-5 — the number on the bell is whole at every text size, 9+ and 99+
 * included, on iPhone and Android: the pill grows with it. Laid out with the
 * phone's own layout engine.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { phoneLayout } from "../../../test/phoneLayout";

let mockOS = "ios";
jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  return { ...actual, Platform: { ...(actual.Platform as object), get OS() { return mockOS; }, select: (by: Record<string, unknown>) => by[mockOS] ?? by.native ?? by.default } };
});
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: "View" },
  Easing: { bezier: () => 0, out: () => 0, ease: 0, cubic: 0, inOut: () => 0 },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }),
  withSpring: (value: number) => value,
  withTiming: (value: number) => value,
}));
jest.mock("../GlassChrome", () => ({ GlassChrome: "View" }));
jest.mock("../Icon", () => ({ Icon: "Icon" }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));

import { IconChrome } from "../IconChrome";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: unknown; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe.each(["ios", "android"])("%s", (os) => {
  test.each<[number, number, string]>(
    [1, 1.3, 2, 3.57].flatMap((size) => [[size, 6, "6"], [size, 12, "9+"], [size, 140, "99+"]] as [number, number, string][]),
  )("text × %d, %i unread: the pill holds the whole number", async (fontScale, badge, words) => {
    mockOS = os;
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<IconChrome icon="bell" size={36} badge={badge} badgeCap={words === "9+" ? 9 : 99} accessibilityLabel="Notifications" />);
    });
    const page = await phoneLayout(tree, act, { width: 36, fontScale });
    const number = page.text(words);
    expect(number.cut).toBe(false);
    expect(number.lines).toEqual([{ text: words, broken: false }]);
    act(() => tree.unmount());
  });
});
