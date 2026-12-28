/* eslint-disable import/first */
/**
 * #4420: a long value beside a long title. The value wraps inside its share of
 * the row, so the title always keeps the rest. Drawn in every shape a ListRow
 * takes: only to read, to press, and to press with a second button.
 * FAILS ON REVERT: let the value keep its full width, or take away its limit.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { Text } from "react-native";

jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: () => null }));
jest.mock("../../../wrappers/useKeyboardIsVisible", () => ({ useKeyboardIsVisible: () => false }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../hooks/useStickyFooterOffset", () => ({ useStickyFooterOffset: () => 0 }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../ProgramBackBar", () => ({ ProgramBackBar: () => null }));

import { ListRow } from "../ProgramKit";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (node: React.ReactElement) => { root: Root };
};
interface Root { findAll: (f: (n: Node) => boolean) => Node[] }
interface Node { type: unknown; props: Record<string, any>; parent: Node | null }

const TITLE = "Anniversary Celebrations at the Lantern Room";
const VALUE = "Every Thursday, Friday and Saturday until the end of the season";
const whole = (style: unknown): Record<string, any> => Object.assign({}, ...[style].flat(9).filter(Boolean));

describe("#4420 a long value beside a long title", () => {
  it.each<[string, Partial<React.ComponentProps<typeof ListRow>>]>([
    ["only to read", {}],
    ["to press", { onPress: () => undefined }],
    ["to press, with a second button", { onPress: () => undefined, action: <Text>Copy</Text> }],
  ])("%s", (_shape, props) => {
    const draw = (node: React.ReactElement): Root => {
      let tree!: { root: Root };
      TestRenderer.act(() => { tree = TestRenderer.create(node); });
      return tree.root;
    };
    const root = draw(<ListRow title={TITLE} right={VALUE} {...props} />);
    // The stand-in for Pressable leaves words given as a function undrawn.
    const roots = [root, ...root.findAll((one) => typeof one.props.children === "function" && typeof one.type === "string").map((one) => draw(<>{one.props.children({ hovered: false })}</>))];
    const said = (words: string): Node => roots.flatMap((one) => one.findAll((node) => node.type === Text && node.props.children === words))[0];
    const value = whole(said(VALUE).props.style);
    expect(value).toMatchObject({ flexShrink: 1, maxWidth: "58%" });
    for (const fixed of ["width", "minWidth", "flexBasis", "flex", "flexGrow"]) expect(value[fixed]).toBeUndefined();
    expect(said(VALUE).props.numberOfLines).toBeUndefined();
    // The title's column takes everything the value leaves.
    let column = said(TITLE).parent;
    while (column !== null && whole(typeof column.props.style === "function" ? {} : column.props.style).flex !== 1) column = column.parent;
    expect(column).not.toBeNull();
  });
});
