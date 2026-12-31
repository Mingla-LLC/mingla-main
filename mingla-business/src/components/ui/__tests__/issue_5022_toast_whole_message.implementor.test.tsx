// MINGLA-INVARIANT: I-5022-TOAST-NEVER-CUTS | issue #5022 | A toast shows its whole message at any length and text size: the card grows, and the close button stays inside it.
/**
 * The real toast, laid out with the phone's own layout engine.
 * FAILS ON REVERT: give the message a line limit again.
 */
import { afterEach, expect, jest, test } from "@jest/globals";
import React from "react";

import { phoneLayout } from "../../../test/phoneLayout";

const mockSwipe: Record<string, (event: object) => void> = {};
jest.mock("react-native-gesture-handler", () => {
  const pan: Record<string, unknown> = {};
  for (const key of ["onUpdate", "onEnd"]) pan[key] = (run: (event: object) => void) => { mockSwipe[key] = run; return pan; };
  for (const key of ["activeOffsetY", "failOffsetX"]) pan[key] = () => pan;
  return { Gesture: { Pan: () => pan }, GestureHandlerRootView: "View" };
});
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: "View" },
  Easing: { out: () => 0, cubic: 0 },
  cancelAnimation: () => undefined,
  runOnJS: (run: unknown) => run,
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }),
  withSpring: (value: number) => value,
  withTiming: (value: number) => value,
}));
jest.mock("../WebSafeGestureDetector", () => ({ WebSafeGestureDetector: (p: { children: React.ReactNode }) => p.children }));
jest.mock("../Material", () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Material: (p: object) => (require("react") as typeof import("react")).createElement("View", { ...p, testID: "card" }),
}));
jest.mock("../Icon", () => ({ Icon: "Icon" }));
jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  return { ...actual, Platform: { ...(actual.Platform as object), OS: "ios", select: (by: Record<string, unknown>) => by.ios ?? by.native ?? by.default } };
});

/* eslint-disable import/first, @typescript-eslint/no-require-imports */
import { Toast } from "../Toast";

interface Host { type: unknown; props: Record<string, unknown> }
interface Tree { root: { findAll(p: (n: Host) => boolean): Host[] }; unmount(): void }
const { act, create } = require("react-test-renderer") as { act: (run: () => void) => void; create: (element: React.ReactElement) => Tree };
/* eslint-enable import/first, @typescript-eslint/no-require-imports */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: Tree;
const show = (message: string, onDismiss: () => void = () => undefined): void => act(() => {
  tree = create(<Toast visible kind="error" message={message} onDismiss={onDismiss} />);
});
afterEach(() => act(() => tree.unmount()));

const LONG = "Someone else changed this floor a moment ago. Reload to see their changes, then try again.";

test.each([
  ["a long sentence, normal text", LONG, 1],
  ["a long sentence, the largest ordinary text", LONG, 1.353],
  ["a long sentence, the largest text there is", LONG, 3.12],
  ["one very long word", "W".repeat(60), 1.353],
])("%s: whole, inside a card that grew, with Close inside it", async (_what, message, fontScale) => {
  show(message);
  const shown = await phoneLayout(tree, act, { width: 320, fontScale });
  const text = shown.text(message);
  expect(text.props.numberOfLines).toBeUndefined();
  expect(text.lines.length).toBeGreaterThan(3);
  expect(text.cut).toBe(false);
  const card = shown.box("card");
  expect(text.y).toBeGreaterThanOrEqual(card.y);
  expect(text.y + text.height).toBeLessThanOrEqual(card.y + card.height);
  // 32 for Close, its 8 to the edge and the 12 before it stay free.
  expect(text.x + text.width).toBeLessThanOrEqual(card.x + card.width - 52);
});

test("a tall toast still goes on a tap, on Close and on a swipe up", () => {
  const onDismiss = jest.fn();
  show(LONG, onDismiss);
  const buttons = tree.root.findAll((n) => n.type === "Pressable");
  expect(buttons).toHaveLength(2);
  for (const button of buttons) act(() => (button.props.onPress as () => void)());
  act(() => mockSwipe.onEnd!({ translationY: -60, velocityY: 0 }));
  expect(onDismiss).toHaveBeenCalledTimes(3);
});
