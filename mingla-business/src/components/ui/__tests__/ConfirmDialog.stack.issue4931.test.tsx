/** Issue #4931: long confirm labels stack instead of truncating. */

import { shouldStackConfirmActions } from "../ConfirmDialog";

jest.mock("../Button", () => ({ Button: "Button" }));
jest.mock("../Input", () => ({ Input: "Input" }));
jest.mock("../Modal", () => ({ Modal: "Modal" }));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: "AnimatedView" },
  Easing: { linear: jest.fn() },
  cancelAnimation: jest.fn(),
  runOnJS: (cb: () => void) => cb,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
}));

describe("issue #4931 ConfirmDialog action stacking", () => {
  it("stacks the RSVP return-to-draft pair", () => {
    expect(shouldStackConfirmActions("Return to draft", "Keep it published")).toBe(true);
  });
  it("stacks when only one label is long", () => {
    expect(shouldStackConfirmActions("Delete", "Keep it published")).toBe(true);
    expect(shouldStackConfirmActions("Turn off Table reservations", "Cancel")).toBe(true);
  });
  it("keeps short pairs side by side", () => {
    expect(shouldStackConfirmActions("Delete", "Cancel")).toBe(false);
    expect(shouldStackConfirmActions("Discard", "Keep editing")).toBe(false);
  });
});
