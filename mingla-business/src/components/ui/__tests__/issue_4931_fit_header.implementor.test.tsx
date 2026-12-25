/**
 * #4931 — a screen title is never cut: beside the buttons while it fits, then on
 * its own line, and never larger than its longest word allows.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

let mockFontScale = 1;
jest.mock("react-native", () => ({
  ...jest.requireActual<Record<string, unknown>>("react-native"),
  useWindowDimensions: () => ({ width: 320, height: 640, scale: 2, fontScale: mockFontScale }),
}));

import { FitHeader, fitTitle } from "../FitHeader";

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
  findAll: (test: (node: Node) => boolean) => Node[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: Node };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A letter is this wide per point of text size; enough to stand in for real type. */
const LETTER = 0.62;
const PLAIN = 17;
const FULL = 288;

function draw(title: string, fontScale: number, slot: number) {
  mockFontScale = fontScale;
  let tree!: { root: Node };
  act(() => {
    tree = create(<FitHeader title={title} titleStyle={{ fontSize: PLAIN }} left={null} />);
  });
  const { root } = tree;
  const host = (id: string): Node[] => root.findAll((n) => n.type === "Text" && n.props.testID === id);
  const send = (node: Node, width: number): void =>
    act(() => (node.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { width } } }));
  const longest = Math.max(...title.split(" ").map((w) => w.length));
  const measured = root.findAll((n) => n.type === "View" && n.props.onLayout !== undefined);
  send(measured[0], FULL);
  send(measured[1], slot);
  send(host("fit-title-line")[0], title.length * PLAIN * LETTER * fontScale);
  send(host("fit-title-word")[0], longest * PLAIN * LETTER);
  const shown = [...host("fit-title"), ...host("fit-title-capped")];
  expect(shown).toHaveLength(1);
  const style = Object.assign({}, ...[shown[0].props.style].flat(9).filter(Boolean)) as { fontSize: number };
  const size = shown[0].props.allowFontScaling === false ? style.fontSize : style.fontSize * fontScale;
  // In the row the title sits inside the slot, a View that measures itself.
  let inSlot = false;
  for (let n = shown[0].parent; n !== null; n = n.parent) if (n === measured[1]) inSlot = true;
  return { shown: shown[0], inSlot, size, wordWidth: longest * size * LETTER };
}

describe("FitHeader", () => {
  test("a title that fits stays beside the buttons at its own size", () => {
    const { inSlot, size } = draw("Notifications", 1, 160);
    expect(inSlot).toBe(true);
    expect(size).toBe(PLAIN);
  });

  test("one that does not fit takes its own line, whatever the text size", () => {
    expect(draw("Benachrichtigungen", 1, 160).inSlot).toBe(false);
    expect(draw("Notifications", 1.3, 160).inSlot).toBe(false);
  });

  test.each(["Notifications", "Benachrichtigungen", "Help & Support", "Hilfe & Unterstützung", "الإشعارات", "المساعدة والدعم"])(
    "%s: at the largest text on a 320 screen every word is whole",
    (title) => {
      const { shown, inSlot, size, wordWidth } = draw(title, 3.1, 120);
      expect(inSlot).toBe(false);
      expect(wordWidth).toBeLessThanOrEqual(FULL);
      expect(size).toBeGreaterThan(PLAIN);
      expect(shown.props.numberOfLines).toBeUndefined();
      expect(shown.props.adjustsFontSizeToFit).toBeUndefined();
    },
  );

  test("text is only held back as far as it must be", () => {
    expect(fitTitle({ slot: 100, full: 288, title: 200, word: 90 }, 2)).toEqual({ ownLine: true, cap: null });
    expect(fitTitle({ slot: 100, full: 288, title: 400, word: 120 }, 3.1)).toEqual({ ownLine: true, cap: 2.4 });
    expect(fitTitle({}, 1)).toEqual({ ownLine: false, cap: null });
    expect(fitTitle({}, 2)).toEqual({ ownLine: true, cap: null });
  });
});
