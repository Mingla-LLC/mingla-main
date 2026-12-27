/**
 * #4931 R3-3 — the "Notifications are off" card at 320 and 375 wide, from normal
 * to the largest text, laid out with the phone's own layout engine: no word
 * breaks, nothing is cut, and the button goes under the words when space is tight.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { phoneLayout, type Layout } from "../../../test/phoneLayout";

let mockFontScale = 1;
let mockWidth = 375;
let mockState = "unsubscribed";
jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  return {
    ...actual,
    Platform: { ...(actual.Platform as object), OS: "ios", select: (by: Record<string, unknown>) => by.ios ?? by.native ?? by.default },
    StyleSheet: { ...(actual.StyleSheet as object), absoluteFill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } },
    useWindowDimensions: () => ({ width: mockWidth, height: 667, scale: 2, fontScale: mockFontScale }),
  };
});
jest.mock("expo-blur", () => ({ BlurView: "BlurView" }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" } }) }));
jest.mock("../../../hooks/usePushHealth", () => ({
  usePushHealth: () => ({ state: mockState, dismissed: false, busy: false, act: async () => undefined, dismiss: async () => undefined }),
}));

import { PUSH_OFF_BODY, PUSH_OFF_TITLE, PushOffBanner, pushOffActionLabel } from "../PushOffBanner";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: unknown; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: ReturnType<typeof create>;
async function draw(width: number, fontScale: number, state: string): Promise<Layout> {
  mockWidth = width;
  mockFontScale = fontScale;
  mockState = state;
  act(() => { tree = create(<PushOffBanner testID="card" />); });
  return phoneLayout(tree, act, { width, fontScale });
}
afterEach(() => act(() => tree.unmount()));

const STATES = ["never_asked", "denied", "unsubscribed", "unavailable_build"] as const;
const SIZES = [1, 1.2, 1.35, 1.6, 2.35, 3.57];

describe.each([320, 375])("%i wide", (width) => {
  test.each(SIZES.flatMap((size) => STATES.map((state) => [size, state] as const)))("text × %d, %s: every word is whole and in the card", async (size, state) => {
    const card = await draw(width, size, state);
    expect(card.texts.map((t) => t.text)).toEqual([PUSH_OFF_TITLE, PUSH_OFF_BODY, pushOffActionLabel(state), "Not now"]);
    for (const text of card.texts) {
      expect(text.lines.filter((line) => line.broken)).toEqual([]);
      expect(text.cut).toBe(false);
      expect(text.x).toBeGreaterThanOrEqual(0);
      expect(text.x + text.width).toBeLessThanOrEqual(width);
    }
    // One thing under the other, never over it.
    const button = card.box("card-action");
    const dismiss = card.box("card-dismiss");
    expect(dismiss.y).toBeGreaterThanOrEqual(button.y + button.height);
    expect(button.height + 16).toBeGreaterThanOrEqual(44);
    expect(dismiss.height + 16).toBeGreaterThanOrEqual(44);
    if (size >= 1.35) expect(button.y).toBeGreaterThanOrEqual(card.text(PUSH_OFF_BODY).y + card.text(PUSH_OFF_BODY).height);
  });

  test.each(STATES)("at normal text the button of %s stays beside the words", async (state) => {
    const card = await draw(width, 1, state);
    const words = card.text(PUSH_OFF_TITLE);
    const button = card.box("card-action");
    expect(button.x).toBeGreaterThanOrEqual(words.x + words.width);
    expect(button.y).toBeLessThan(card.text(PUSH_OFF_BODY).y + card.text(PUSH_OFF_BODY).height);
    expect(words.size).toBe(16);
  });
});
