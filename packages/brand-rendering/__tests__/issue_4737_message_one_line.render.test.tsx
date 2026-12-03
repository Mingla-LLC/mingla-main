/**
 * #4737 (Seth, 3 Dec 2026) — the page-foot Message button reads just
 * "Message", always on one line, whatever the brand name's length; its
 * accessibility label keeps the brand name.
 *
 *   M-1 a 60-character brand name: the visible text is exactly "Message",
 *       numberOfLines is 1, and the a11y label is "Message {name}".
 *
 * fails-on-revert: restoring `Message ${brandName}` or numberOfLines={2}
 * fails M-1.
 */
jest.mock("lucide-react-native", () => {
  const mockReact = require("react");
  const icon = (name: string) => (props: Record<string, unknown>) =>
    mockReact.createElement("mock-icon", { ...props, name });
  return new Proxy(
    {},
    { get: (_target, key: string) => (key === "__esModule" ? true : icon(key)) },
  );
});

import React from "react";

import { BrandPageFoot } from "../enquiry/BrandPageFoot";
import { createThemePalette } from "../../offering-rendering/themePalette";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children?: Array<Node | string>;
};
type Tree = {
  root: { findAll: (fn: (node: Node) => boolean) => Node[] };
  unmount: () => void;
};
const TestRenderer = require("react-test-renderer") as {
  create: (element: unknown) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const THEME = {
  color: "#2266cc",
  foregroundColor: "#ffffff" as const,
  font: "inter" as const,
  fontFamilyValue: "TestFont",
  animation: "none" as const,
};

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");

describe("#4737 — the page-foot Message button", () => {
  test("M-1 a 60-character brand name: one line, just \"Message\"", async () => {
    const name = "The Harmattan Club Late Night Listening Room And Kitchen Co.";
    expect(name).toHaveLength(60);
    let tree: Tree | undefined;
    await TestRenderer.act(() => {
      tree = TestRenderer.create(
        React.createElement(BrandPageFoot, {
          brandName: name,
          palette: createThemePalette(THEME),
          theme: THEME,
          message: { onPress: () => undefined, replyMinutes: null },
        }),
      );
    });
    if (tree === undefined) throw new Error("did not mount");
    const button = tree.root
      .findAll((n) => n.props.testID === "brand-page-foot-message-button")
      .find((n) => typeof n.props.onPress === "function");
    expect(button?.props.accessibilityLabel).toBe(`Message ${name}`);
    const label = button === undefined
      ? undefined
      : button.props.children !== undefined
        ? tree.root
            .findAll((n) => n.props.numberOfLines !== undefined)
            .find((n) => textOf(n).trim() === "Message")
        : undefined;
    expect(label).toBeDefined();
    expect(label?.props.numberOfLines).toBe(1);
    expect(textOf(button as Node).trim()).toBe("Message");
    tree.unmount();
  });
});
