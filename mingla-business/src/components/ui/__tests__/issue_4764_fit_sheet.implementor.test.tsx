// MINGLA-INVARIANT: I-4764-SHEETS-FIT-OR-SCROLL | issue #4764 | A bottom sheet whose content can grow is sized to that content and scrolls past the maximum height; its content is never cut off at a fixed share of the screen.
/**
 * #4764 — FitSheet measures its body and opens the sheet exactly that tall.
 *
 * FAILS ON REVERT: give FitSheet a fixed snap point, measure the panel instead
 * of the content, or drop the footer from the sum, and a case below fails.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";
import { ScrollView, Text, View } from "react-native";

jest.mock("../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView, DONE_BAR_OCCUPIED: 53 };
});
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => 0 }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 34, left: 0, right: 0 }) }));
let mockSheetRenders = 0;
jest.mock("../Sheet", () => ({
  Sheet: (props: { children: React.ReactNode }) => {
    mockSheetRenders += 1;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("react").createElement("SheetProbe", props, props.children);
  },
}));

/* eslint-disable import/first */
import { FitSheet, type FitSheetProps } from "../FitSheet";
import { keyboardSheetHeight } from "../overlayKeyboard";
import { SheetScrollLayout } from "../SheetScrollLayout";
import { computeSheetHeight } from "../sheetSnapHeight";
/* eslint-enable import/first */

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  findAll(p: (n: Node) => boolean): Node[];
}
interface Tree { root: Node; update(el: React.ReactElement): void; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): Tree; act(cb: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: Tree | null = null;
afterEach(() => {
  if (tree !== null) TestRenderer.act(() => tree?.unmount());
  tree = null;
});

const element = (props: Partial<FitSheetProps>): React.ReactElement => (
  <FitSheet visible onClose={() => undefined} testID="s" {...props}>
    <Text>body</Text>
  </FitSheet>
);
const mount = (props: Partial<FitSheetProps> = {}): Tree => {
  TestRenderer.act(() => { tree = TestRenderer.create(element(props)); });
  return tree as unknown as Tree;
};
const update = (props: Partial<FitSheetProps>): void => TestRenderer.act(() => tree?.update(element(props)));
const sheet = (): Record<string, unknown> => (tree as Tree).root.findAll((n) => n.type === "SheetProbe")[0]!.props;
const measured = (): Node[] => (tree as Tree).root.findAll((n) => typeof n.type === "string" && typeof n.props.onLayout === "function");
const isFooter = (n: Node): boolean => n.props.testID === "s-fit-footer";
const isHeader = (n: Node): boolean => n.props.testID === "s-fit-header";
const layout = (which: "content" | "footer" | "header", height: number): void => {
  const node = measured().find((n) =>
    which === "footer" ? isFooter(n) : which === "header" ? isHeader(n) : !isFooter(n) && !isHeader(n))!;
  TestRenderer.act(() => {
    (node.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { height } } });
  });
};
// 24 handle band + content + 24 body padding + 34 safe area.
const snapFor = (content: number): number => 24 + content + 24 + 34;

describe("#4764 — FitSheet", () => {
  test("opens at full until measured, then exactly as tall as the content", () => {
    mount();
    expect(sheet().snapPoint).toBe("full");
    layout("content", 300);
    expect(sheet().snapPoint).toBe(snapFor(300));
  });

  test("waits for content, header and footer, and counts all three", () => {
    mount({ header: <Text>h</Text>, footer: <Text>Go</Text> });
    layout("content", 300);
    expect(sheet().snapPoint).toBe("full");
    layout("footer", 70);
    expect(sheet().snapPoint).toBe("full");
    layout("header", 40);
    expect(sheet().snapPoint).toBe(snapFor(410));
  });

  test("follows the content when it changes, and drops a footer that goes away", () => {
    mount({ footer: <Text>Go</Text> });
    layout("content", 200);
    layout("footer", 70);
    layout("content", 260);
    expect(sheet().snapPoint).toBe(snapFor(330));
    update({});
    expect(sheet().snapPoint).toBe(snapFor(260));
  });

  test("ignores sub-point jitter and does not loop", () => {
    mount();
    layout("content", 300);
    mockSheetRenders = 0;
    layout("content", 300.4);
    layout("content", 300);
    expect(sheet().snapPoint).toBe(snapFor(300));
    expect(mockSheetRenders).toBeLessThanOrEqual(1);
  });

  test("tall content is capped by the Sheet and scrolls above the footer", () => {
    mount({ footer: <Text>Go</Text> });
    layout("content", 2000);
    layout("footer", 70);
    expect(computeSheetHeight(sheet().snapPoint as number, 667)).toBeCloseTo(667 * 0.95);
    expect((tree as Tree).root.findAll((n) => n.type === ScrollView)).toHaveLength(1);
  });

  test("keeps the height it closes from when the content empties", () => {
    mount();
    layout("content", 300);
    update({ visible: false });
    layout("content", 0);
    expect(sheet().snapPoint).toBe(snapFor(300));
  });

  test("holdTallest grows but never shrinks while open, and starts again next time", () => {
    mount({ holdTallest: true });
    layout("content", 400);
    layout("content", 120);
    expect(sheet().snapPoint).toBe(snapFor(400));
    update({ holdTallest: true, visible: false });
    update({ holdTallest: true });
    layout("content", 150);
    expect(sheet().snapPoint).toBe(snapFor(150));
  });

  test("only a keyboard-aware sheet asks to keep its content above the keyboard", () => {
    mount();
    layout("content", 300);
    expect(sheet().keyboardMinVisible).toBeUndefined();
    update({ keyboardAware: true });
    layout("content", 300);
    expect(sheet().keyboardMinVisible as number).toBeGreaterThan(324);
  });
});

describe("#4764 — keyboard room and existing callers", () => {
  test("the panel rises for the asked room, never past the safe area; the default is unchanged", () => {
    const base = keyboardSheetHeight(400, 336, 852, 59);
    expect(keyboardSheetHeight(400, 336, 852, 59, 100)).toBe(base);
    expect(keyboardSheetHeight(400, 336, 852, 59, 300)).toBeGreaterThan(base);
    expect(keyboardSheetHeight(400, 336, 852, 59, 5000)).toBe(852 - 59 - 8);
    expect(keyboardSheetHeight(400, 0, 852, 59, 300)).toBe(400);
  });

  test("SheetScrollLayout without onNaturalHeight adds no wrapper and measures nothing", () => {
    TestRenderer.act(() => {
      tree = TestRenderer.create(<SheetScrollLayout footer={<Text>Go</Text>}><Text testID="child">x</Text></SheetScrollLayout>);
    });
    expect(measured().filter((n) => n.type === View)).toHaveLength(0);
    const scroll = (tree as unknown as Tree).root.findAll((n) => n.type === ScrollView)[0]!;
    expect(scroll.props.contentContainerStyle).toBeDefined();
  });
});
