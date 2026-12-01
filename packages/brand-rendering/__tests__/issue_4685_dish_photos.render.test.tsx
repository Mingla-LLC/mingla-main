/**
 * #4685 — dish photos on the guest menu (behaviour proof, real RNW mount).
 *
 *   P-1 Menu tab: a dish with a photo draws a 68 square, radius 12, as the
 *       row's FIRST child (photo left, text middle, price right: the
 *       explainer-video layout Seth approved);
 *   P-2 Menu tab: a dish with no photo, or a blank one, draws no image at all
 *       (no empty placeholder box, ever);
 *   P-3 Ordering list: the same photo leads the row, and Add still renders;
 *   P-4 Ordering list: a dish with no photo draws no image.
 *
 * fails-on-revert: moving the photo back to the row's end fails P-1/P-3;
 * rendering a placeholder for a missing or blank photo fails P-2/P-4.
 */

jest.mock("lucide-react-native", () => {
  const mockReact = require("react");
  const icon = (name: string) => {
    const MockIcon = (props: Record<string, unknown>) =>
      mockReact.createElement("mock-icon", { "data-icon": name, ...props });
    MockIcon.displayName = name;
    return MockIcon;
  };
  return new Proxy(
    {},
    {
      get: (_target, prop: string) =>
        prop === "__esModule" ? true : icon(prop),
    },
  );
});

jest.mock("expo-video", () => {
  const mockReact = require("react");
  return {
    __esModule: true,
    VideoView: (props: Record<string, unknown>) =>
      mockReact.createElement("mock-video", props),
    useVideoPlayer: () => ({
      play: () => undefined,
      pause: () => undefined,
      replace: () => undefined,
      release: () => undefined,
      muted: true,
      loop: true,
    }),
  };
});

jest.mock("react-native-svg", () => {
  const mockReact = require("react");
  const el =
    (name: string) =>
    (props: Record<string, unknown>) =>
      mockReact.createElement(`mock-svg-${name.toLowerCase()}`, props);
  return new Proxy(
    { __esModule: true, default: el("Svg") },
    {
      get: (target: Record<string, unknown>, prop: string) =>
        prop in target ? target[prop] : el(prop),
    },
  );
});

jest.mock("lottie-react-native", () => {
  const mockReact = require("react");
  return {
    __esModule: true,
    default: (props: Record<string, unknown>) =>
      mockReact.createElement("mock-lottie", props),
  };
});

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: null, manifest2: null },
}));

jest.mock(
  "../../../mingla-business/node_modules/expo-modules-core/src/polyfill",
  () =>
    jest.requireActual(
      "../../../mingla-business/node_modules/expo-modules-core/src/polyfill/index.web",
    ),
);

jest.mock("expo-haptics", () => ({
  __esModule: true,
  impactAsync: async () => undefined,
  notificationAsync: async () => undefined,
  selectionAsync: async () => undefined,
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: {
    Success: "success",
    Warning: "warning",
    Error: "error",
  },
}));

jest.mock("expo-blur", () => {
  const mockReact = require("react");
  return {
    __esModule: true,
    BlurView: (props: Record<string, unknown>) =>
      mockReact.createElement("mock-blur", props),
  };
});

import React from "react";
import { Image } from "react-native";

import { PublicMenuSections } from "../PublicMenuSections";
import { VenueOrderingMenuList } from "../venueOrdering/VenueOrderingMenuList";
import type { VenueOrderingMenuGroupView } from "../venueOrdering/venueOrderingRules";
import type { PublicMenuGroup } from "../types";
import {
  createThemePalette,
  offeringSurfaceStyles,
} from "../../offering-rendering/themePalette";
import { resolveTheme } from "../../offering-rendering/themeResolver";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
  children: Array<Node | string>;
  findAll: (predicate: (node: Node) => boolean) => Node[];
};
const TestRenderer = require("react-test-renderer") as {
  create: (element: unknown) => { root: Node; unmount: () => void };
  act: (callback: () => void) => void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof (globalThis as { window?: unknown }).window === "undefined") {
  class StubImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    src = "";
  }
  Object.assign(globalThis, { window: { Image: StubImage } });
}

const theme = resolveTheme(null, null);
const palette = createThemePalette(theme);
const surface = offeringSurfaceStyles(palette);

const PHOTO = "https://example.supabase.co/storage/v1/object/public/brand_covers/b/menu/jollof.jpg";
const item = (id: string, photoUrl: string | null | undefined) => ({
  id,
  name: id === "jollof" ? "Jollof Rice Bowl" : `Dish ${id}`,
  description: "Smoky party jollof.",
  priceCents: 1450000,
  currency: "NGN",
  allowsNotes: false,
  photoUrl,
});
const groups: PublicMenuGroup[] = [
  {
    menuId: "mains",
    menuName: "Mains",
    menuDescription: null,
    items: [item("jollof", PHOTO), item("nophoto", null), item("blank", "  "), item("missing", undefined)],
  },
];

const mount = (element: React.ReactElement): { root: Node; unmount: () => void } => {
  let tree: { root: Node; unmount: () => void } | null = null;
  TestRenderer.act(() => {
    tree = TestRenderer.create(element);
  });
  return tree!;
};
const flat = (style: unknown): Record<string, unknown> =>
  Array.isArray(style)
    ? Object.assign({}, ...style.map(flat))
    : style && typeof style === "object"
      ? (style as Record<string, unknown>)
      : {};
const byTestId = (root: Node, id: string): Node[] =>
  root.findAll((n) => n.props.testID === id && typeof n.type !== "string");
const images = (root: Node): Node[] => root.findAll((n) => n.type === Image);
// A Menu tab row carries its own accessibility label, starting "<name>.".
const rowOf = (root: Node, name: string): Node => {
  const [row] = root.findAll(
    (n) =>
      typeof n.type !== "string" &&
      typeof n.props.accessibilityLabel === "string" &&
      (n.props.accessibilityLabel as string).startsWith(`${name}.`),
  );
  if (row === undefined) throw new Error(`row for ${name} not found`);
  return row;
};

describe("#4685 guest Menu tab", () => {
  const tree = mount(
    <PublicMenuSections groups={groups} palette={palette} surface={surface} theme={theme} />,
  );
  afterAll(() => tree.unmount());

  it("P-1 a dish photo is a 68 square, radius 12, leading its row", () => {
    const [photo] = byTestId(tree.root, "issue-4685-menu-photo-jollof");
    expect(photo).toBeDefined();
    const style = flat(photo!.props.style);
    expect(style).toMatchObject({ width: 68, height: 68, borderRadius: 12 });
    expect((photo!.props.source as { uri: string }).uri).toBe(PHOTO);
    const siblings = photo!.parent!.children.filter((c) => typeof c !== "string");
    expect(siblings[0]).toBe(photo);
  });

  it("P-2 a dish with no photo, a blank or a missing one draws no image", () => {
    expect(byTestId(tree.root, "issue-4685-menu-photo-nophoto")).toHaveLength(0);
    expect(byTestId(tree.root, "issue-4685-menu-photo-blank")).toHaveLength(0);
    expect(byTestId(tree.root, "issue-4685-menu-photo-missing")).toHaveLength(0);
    for (const name of ["Dish nophoto", "Dish blank", "Dish missing"]) {
      expect(images(rowOf(tree.root, name))).toHaveLength(0);
    }
    expect(images(tree.root)).toHaveLength(1);
  });
});

describe("#4685 ordering list", () => {
  const orderGroups: VenueOrderingMenuGroupView[] = groups.map((g) => ({
    ...g,
    orderable: true,
    window: { start: null, end: null, days: null },
  }));
  const tree = mount(
    <VenueOrderingMenuList
      groups={orderGroups}
      modifiersByItemId={{}}
      cart={[]}
      palette={palette}
      surface={surface}
      theme={theme}
      openItemId={null}
      onToggleItem={() => undefined}
      onAdd={() => undefined}
      onSetQuantity={() => undefined}
    />,
  );
  afterAll(() => tree.unmount());

  it("P-3 the photo leads the row and Add still renders", () => {
    const [photo] = byTestId(tree.root, "issue-4685-order-photo-jollof");
    expect(photo).toBeDefined();
    expect(flat(photo!.props.style)).toMatchObject({ width: 68, height: 68, borderRadius: 12 });
    const siblings = photo!.parent!.children.filter((c) => typeof c !== "string");
    expect(siblings[0]).toBe(photo);
    expect(
      tree.root.findAll((n) => n.props.accessibilityLabel === "Add Jollof Rice Bowl to your order"),
    ).not.toHaveLength(0);
  });

  it("P-4 a dish with no photo draws no image", () => {
    expect(byTestId(tree.root, "issue-4685-order-photo-nophoto")).toHaveLength(0);
    expect(byTestId(tree.root, "issue-4685-order-photo-blank")).toHaveLength(0);
    expect(byTestId(tree.root, "issue-4685-order-photo-missing")).toHaveLength(0);
    expect(images(tree.root)).toHaveLength(1);
  });
});
