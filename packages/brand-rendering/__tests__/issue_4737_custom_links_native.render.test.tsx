/**
 * #4737 rework (P1-1) — the links block still renders on iOS / Android now
 * that it loads on demand (customLinksLoader + React.lazy), under the
 * react-native preset (native renderer, Platform.OS "ios"), not RN-web.
 *
 *   N-1 the lazy block resolves through the loader and draws the valid rows
 *       (invalid stored ones dropped), with "See more" past 3;
 *   N-2 on native a row is not an anchor (no href); a press calls onOpen with
 *       the link and its 1-based position;
 *   N-3 the loader hands back the rules from the same chunk.
 *
 * fails-on-revert: a loader that resolves something without CustomLinksBlock,
 * or a block that ignores `raw`, fails N-1.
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

import React, { Suspense } from "react";
import { Platform } from "react-native";

import { loadCustomLinks } from "../customLinksLoader";
import { createThemePalette } from "../../offering-rendering/themePalette";

type Node = { type: unknown; props: Record<string, unknown> };
type Tree = {
  root: { findAll: (fn: (node: Node) => boolean) => Node[] };
  unmount: () => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: unknown) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const palette = createThemePalette({
  color: "#2266cc",
  foregroundColor: "#ffffff",
  font: "inter",
  fontFamilyValue: "TestFont",
  animation: "none",
});

const LazyBlock = React.lazy(() =>
  loadCustomLinks().then((m) => ({ default: m.CustomLinksBlock })),
);

const raw = [
  { label: "Tickets", url: "https://dice.fm/lantern" },
  { label: "Old", url: "http://lantern.example" },
  { label: "Menu", url: "https://lantern.example/menu" },
  { label: "Playlist", url: "https://open.spotify.com/playlist/1" },
  { label: "Shop", url: "https://lantern.myshopify.com" },
];

describe("#4737 links block on native (lazy)", () => {
  test("N-1/N-2 renders through the loader; a press reports the link and position", async () => {
    expect(Platform.OS).not.toBe("web");
    const onOpen = jest.fn();
    let tree: Tree | undefined;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <Suspense fallback={null}>
          <LazyBlock raw={raw} palette={palette} onOpen={onOpen} resetKey="brand-1" />
        </Suspense>,
      );
    });
    await TestRenderer.act(async () => {
      await Promise.resolve();
    });
    if (tree === undefined) throw new Error("did not mount");
    const row = (i: number): Node | undefined =>
      tree?.root
        .findAll((n) => n.props.testID === `issue-4737-custom-link-${i}`)
        .find((n) => n.props.accessibilityRole === "link" && typeof n.props.onPress === "function");
    expect(row(1)).toBeDefined();
    expect(row(3)).toBeDefined();
    expect(row(4)).toBeUndefined(); // 4 valid links: the 4th sits under See more
    expect(
      tree.root.findAll((n) => n.props.testID === "issue-4737-custom-links-toggle").length,
    ).toBeGreaterThan(0);
    expect(row(2)?.props.href).toBeUndefined();
    await TestRenderer.act(() => {
      (row(2)?.props.onPress as () => void)();
    });
    expect(onOpen).toHaveBeenCalledWith({ label: "Menu", url: "https://lantern.example/menu" }, 2);
    tree.unmount();
  });

  test("N-3 the loader carries the rules in the same chunk", async () => {
    const kit = await loadCustomLinks();
    expect(typeof kit.CustomLinkRow).toBe("object"); // forwardRef component
    expect(kit.readCustomLinks(raw)).toHaveLength(4);
    expect(kit.normalizeCustomLinkUrl("spotify.com/abc")).toEqual({
      ok: true,
      url: "https://spotify.com/abc",
    });
  });
});
