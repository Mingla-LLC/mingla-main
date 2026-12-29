/**
 * #4931 fault 1 — on a phone browser the shell's brand strip sits above the
 * Messages thread, and the thread was sized to the whole window: the composer
 * and Send lay under the Privacy & ad choices strip by the strip's height.
 *
 * FAILS ON REVERT: stop taking `topInset` off the height or the cap.
 */
import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { Platform, StyleSheet } from "react-native";

import { messagesScreenWebSize, webPrivacyMaxHeight } from "../webViewportPin";

const platform = Platform as { OS: string };
const holder = globalThis as { document?: unknown };
const originalOs = platform.OS;
const originalDocument = holder.document;

/** The app root ends at the privacy strip: 752 of a 780 window. */
const ROOT = 752;
/** Where the screen's bottom edge lands in the app root, as the browser lays it out. */
const bottomEdge = (windowHeight: number, top: number): number => {
  const style = StyleSheet.flatten(messagesScreenWebSize(windowHeight, false, top) ?? []) as { height: number; maxHeight: number };
  return top + Math.min(style.height, style.maxHeight);
};

beforeEach(() => {
  platform.OS = "web";
  holder.document = { getElementById: () => ({ clientHeight: ROOT }) };
});
afterEach(() => {
  platform.OS = originalOs;
  holder.document = originalDocument;
});

describe("#4931 the phone-web thread fits the slot under the brand strip", () => {
  test.each([0, 48, 77])("keyboard closed: it ends on the privacy strip under a %s px strip", (top) => {
    expect(bottomEdge(780, top)).toBe(ROOT);
  });
  test.each([0, 48, 77])("keyboard open: it ends on the keyboard under a %s px strip (#2262)", (top) => {
    expect(bottomEdge(430, top)).toBe(430);
  });
  test("the cap on its own follows the strip too, and never goes negative", () => {
    expect(webPrivacyMaxHeight(48)).toEqual({ maxHeight: ROOT - 48 });
    expect(webPrivacyMaxHeight(9000)).toEqual({ maxHeight: 0 });
  });
  test("desktop still fills its slot, whatever is above it (#4420)", () => {
    expect(messagesScreenWebSize(900, true, 48)).toEqual([{ flex: 1, minHeight: 0 }]);
  });
});
