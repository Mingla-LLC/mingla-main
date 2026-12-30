// MINGLA-INVARIANT: I-4764-CATEGORY-GRID-CANNOT-GROW | issue #4764 | The sign-up categories grid is fixed rows of two that share the room: no worked-out tile size, no wrapping, no measuring itself.
/**
 * #4764
 *
 * Explorer closed on real phones at "pick your categories" when the person had
 * changed Android's Display size: two exact tile widths no longer fitted one
 * row, the tiles wrapped into one column, and the grid's own height
 * measurement then doubled the tiles on every pass.
 *
 * Renders the real grid, reads the styles it really has, and lays them out with
 * Yoga (the engine the app uses) at the screen settings of the phones that
 * crashed and at factory settings.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import React from "react";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { StyleSheet } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: "light" },
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));

import { CategoryGrid } from "../CategoryGrid";
import { CategoryTile } from "../../ui/CategoryTile";

const YOGA = path.resolve(
  __dirname,
  "../../../../../mingla-business/src/components/rsvp/__tests__/yogaRowLayout.mjs",
);
const SLUGS = [
  "nature", "icebreakers", "drinks_and_music", "brunch", "casual_food",
  "upscale_fine_dining", "movies", "theatre", "creative_arts", "play",
];
const item = (slug: string) => ({
  slug, name: slug, icon: "compass-outline", activeColor: "#123456", selected: slug === "brunch",
});

type Style = Record<string, unknown>;
type Spec = { id: string; style: Style; children: Spec[] };
type Box = { left: number; top: number; width: number; height: number };

const render = (slugs: string[], onToggle: (slug: string) => void = () => undefined) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CategoryGrid items={slugs.map(item)} onToggle={onToggle} />);
  });
  return tree.root;
};

const styleOf = (node: ReactTestInstance): Style =>
  (StyleSheet.flatten(node.props.style) ?? {}) as Style;

/** The outermost styled element inside a component, and what it holds. */
const styledChildren = (node: ReactTestInstance): ReactTestInstance[] =>
  node.children.flatMap((child) => {
    if (typeof child === "string") return [];
    return child.props.style === undefined ? styledChildren(child) : [child];
  });

/** Skips wrappers that pass the same style on (Pressable to View to div). */
const inside = (node: ReactTestInstance): ReactTestInstance[] => {
  const next = styledChildren(node);
  const same = next.length === 1 &&
    JSON.stringify(styleOf(next[0])) === JSON.stringify(styleOf(node));
  return same ? inside(next[0]) : next;
};

/** Grid → rows → each tile's outer box, with the styles the screen gives them. */
const specFor = (root: ReactTestInstance): Spec => {
  const grid = styledChildren(root)[0];
  return {
    id: "grid",
    style: styleOf(grid),
    children: inside(grid).map((row, r) => ({
      id: `row${r}`,
      style: styleOf(row),
      children: inside(row).map((tile, c) => ({ id: `tile${r}-${c}`, style: styleOf(tile), children: [] })),
    })),
  };
};

const layout = (spec: Spec, width: number, viewport: number): Record<string, Box> => {
  const { width: _full, ...grid } = spec.style;
  const node = {
    id: "scroll", style: { overflow: "scroll" }, children: [{
      id: "content", style: { flexGrow: 1, paddingLeft: 24, paddingRight: 24 },
      children: [{ ...spec, style: grid }],
    }],
  };
  const run = spawnSync(process.execPath, [YOGA], {
    input: JSON.stringify({ width, height: viewport, node }), encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout) as Record<string, Box>;
};

/** [phone, screen width in pixels, dots per inch] */
const SCREENS: [string, number, number][] = [
  ["Redmi, Oppo, POCO and Honor that crashed", 720, 272],
  ["Samsung S10e that crashed", 1080, 384],
  ["Moto phones that crashed", 720, 238],
  ["Infinix X6531B that crashed", 720, 288],
  ["Infinix X6728B that crashed", 720, 209],
  ["factory setting, 720 wide", 720, 320],
  ["factory setting, 1080 wide", 1080, 450],
];

describe("#4764 sign-up categories grid", () => {
  it.each(SCREENS)("%s: five rows of two that fill the room and no more", (_name, px, dpi) => {
    const spec = specFor(render(SLUGS));
    expect(spec.children.map((row) => row.children.length)).toEqual([2, 2, 2, 2, 2]);
    const width = Math.fround(px / Math.fround(dpi / 160));
    const box = layout(spec, width, 520);
    // The grid (with its 4 px top margin) fills the 520 px there is, no more.
    expect(box.grid.height).toBeLessThanOrEqual(520);
    expect(box.grid.height).toBeGreaterThan(510);
    for (let r = 0; r < 5; r += 1) {
      const [left, right] = [box[`tile${r}-0`], box[`tile${r}-1`]];
      expect(right.top).toBe(left.top);
      expect(right.left).toBeGreaterThan(left.left);
      expect(Math.abs(left.width - right.width)).toBeLessThanOrEqual(1);
      expect(left.height).toBeGreaterThanOrEqual(56);
      expect(left.height).toBeLessThan(110);
      expect(right.left + right.width).toBeLessThanOrEqual(width - 24 + 1);
    }
  });

  it("keeps every tile readable when there is too little room", () => {
    const box = layout(specFor(render(SLUGS)), 360, 200);
    for (let r = 0; r < 5; r += 1) expect(box[`tile${r}-0`].height).toBe(56);
  });

  it("never measures itself, wraps, or gives a tile a worked-out size", () => {
    const root = render(SLUGS);
    expect(root.findAll((node) => node.props.onLayout !== undefined)).toHaveLength(0);
    const spec = specFor(root);
    for (const node of [spec, ...spec.children]) expect(node.style.flexWrap).toBeUndefined();
    for (const tile of spec.children.flatMap((row) => row.children)) {
      expect(tile.style).toEqual(expect.objectContaining({ flex: 1 }));
      expect(tile.style.width).toBeUndefined();
      expect(tile.style.height).toBeUndefined();
    }
  });

  it("an odd last tile keeps its half of the row", () => {
    const box = layout(specFor(render(SLUGS.slice(0, 3))), 360, 520);
    expect(box["tile1-0"].width).toBe(box["tile0-0"].width);
  });

  it("tells the screen which tile was tapped and which are chosen", () => {
    const onToggle = jest.fn();
    const tiles = render(SLUGS, onToggle).findAllByType(CategoryTile);
    expect(tiles.map((tile) => tile.props.selected).filter(Boolean)).toHaveLength(1);
    act(() => tiles[4].props.onPress());
    expect(onToggle).toHaveBeenCalledWith("casual_food");
  });
});
