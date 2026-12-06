// MINGLA-INVARIANT: I-4737-ABOUT-DEFAULT-AND-SAFE-LINKS | issue #4737 | the public brand page opens on About on every surface, and a custom link renders only when its url is https.
/**
 * #4737 — a brand's own links in the About tab, and About as the default tab
 * (behaviour proof, real RNW mount of the shared PublicBrandPage).
 *
 *   A-1 About is selected on open with upcoming items, and without;
 *   A-2 an explicit selection wins (Upcoming), and `initialTab` seeds it;
 *   A-3 (rework, P3-5) an `initialTab` whose tab is not there yet (data still
 *       loading) shows About, then opens that tab when its data arrives; a
 *       guest's own pick of an emptied tab still falls back to About;
 *   L-0 0 valid links: no "Links" label, no box (invalid stored links dropped);
 *   L-2 2 links: 2 rows, no See more;
 *   L-6 6 links: 3 rows and "See more (3)"; tap → 6 rows and "See less"
 *       (a11y expanded true); tap again → 3 rows;
 *   L-C one column below 600 of measured width, two at 600 and above;
 *   L-R a row is a link (role, label, hint), an anchor with target _blank and
 *       rel noopener noreferrer on web, and a tap calls onOpenCustomLink with
 *       (link, 1-based position);
 *   P-4 empty About with 4 upcoming: the quiet line, 2 rows and
 *       "See all upcoming (4)", which selects Upcoming;
 *   P-C capped upcoming: "See all upcoming" with no number;
 *   P-0 nothing upcoming: the quiet line only.
 *
 * fails-on-revert: restoring the #4420 D-B2 default (`hasUpcomingTab ?
 * "upcoming" : "about"`) fails A-1; deleting the links block fails L-2/L-6;
 * letting an http url render fails L-0.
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
import { Dimensions } from "react-native";

import { PublicBrandPage } from "../PublicBrandPage";
import { createThemePalette } from "../../offering-rendering/themePalette";
import type { PublicBrandPageProps, PublicBrandUpcoming } from "../types";

type HostNode = {
  type: unknown;
  props: Record<string, unknown>;
  children?: Array<HostNode | string>;
};
type Tree = {
  root: { findAll: (predicate: (node: HostNode) => boolean) => HostNode[] };
  update: (element: unknown) => void;
  unmount: () => void;
};
const TestRenderer = require("react-test-renderer") as {
  create: (element: unknown) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
jest.setTimeout(120000);

const THEME = {
  color: "#2266cc",
  foregroundColor: "#ffffff" as const,
  font: "inter" as const,
  fontFamilyValue: "TestFont",
  animation: "none" as const,
};
const palette = createThemePalette(THEME);

const setViewport = (width: number): void => {
  const dims = { width, height: 900, scale: 2, fontScale: 1 };
  Dimensions.set({ window: dims, screen: dims });
};

const row = (id: string): PublicBrandUpcoming => ({
  offeringId: id,
  brandId: "brand-1",
  brandSlug: "lantern-room",
  brandName: "Lantern Room",
  offeringType: "event",
  offeringSlug: `slug-${id}`,
  name: `Night ${id}`,
  bio: null,
  coverMediaUrl: null,
  coverMediaType: null,
  theme: null,
  startsAt: "2099-03-04T19:00:00Z",
  priceFromMinorUnits: 2500,
  currency: "GBP",
  isFree: false,
  publishedAt: "2026-08-01T00:00:00Z",
});

const links = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    label: `Link ${i + 1}`,
    url: `https://lantern.example/${i + 1}`,
  }));

const onOpenUpcoming = jest.fn();
const onOpenCustomLink = jest.fn();
const props = (
  overrides: Partial<PublicBrandPageProps> = {},
  brand: Partial<PublicBrandPageProps["brand"]> = {},
): PublicBrandPageProps => ({
  brand: {
    id: "brand-1",
    slug: "lantern-room",
    displayName: "Lantern Room",
    address: null,
    coverHue: 210,
    tagline: "Records, small plates, late nights.",
    links: {},
    contact: {},
    ...brand,
  },
  events: [],
  trips: [],
  upcoming: [],
  theme: THEME,
  callbacks: {
    onClose: () => undefined,
    onShare: () => undefined,
    onOpenEvent: () => undefined,
    onOpenTrip: () => undefined,
    onOpenUpcoming,
    onOpenCustomLink,
  },
  ...overrides,
});

const mount = async (p: PublicBrandPageProps): Promise<Tree> => {
  let tree: Tree | undefined;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(
      React.createElement(
        PublicBrandPage as unknown as React.FC<PublicBrandPageProps>,
        p,
      ),
    );
  });
  if (tree === undefined) throw new Error("did not mount");
  return tree;
};

/** The outermost node per testID (the composite this code renders). */
const one = (tree: Tree, id: string): HostNode | undefined =>
  tree.root.findAll((n) => n.props.testID === id)[0];
const pressable = (tree: Tree, id: string): HostNode | undefined =>
  tree.root
    .findAll((n) => n.props.testID === id)
    .find((n) => typeof n.props.onPress === "function");
const has = (tree: Tree, id: string): boolean =>
  tree.root.findAll((n) => n.props.testID === id).length > 0;

const textOf = (node: HostNode | string | undefined): string => {
  if (node === undefined) return "";
  if (typeof node === "string") return node;
  return (node.children ?? []).map(textOf).join("");
};
const allText = (tree: Tree): string =>
  tree.root
    .findAll((n) => typeof n.type === "string")
    .flatMap((n) => (n.children ?? []).filter((c): c is string => typeof c === "string"))
    .join(" | ");

const selectedTab = (tree: Tree): string | null => {
  for (const tab of ["about", "upcoming", "past", "events", "trips", "experiences", "reservations"]) {
    const node = pressable(tree, `issue-4420-brand-tab-${tab}`);
    const state = node?.props.accessibilityState as { selected?: boolean } | undefined;
    if (state?.selected === true) return tab;
  }
  return null;
};

const linkRows = (tree: Tree): number => {
  let n = 0;
  for (let i = 1; i <= 10; i += 1) if (has(tree, `issue-4737-custom-link-${i}`)) n += 1;
  return n;
};

const press = async (node: HostNode | undefined): Promise<void> => {
  if (node === undefined) throw new Error("nothing to press");
  await TestRenderer.act(() => {
    (node.props.onPress as () => void)();
  });
};

beforeEach(() => {
  setViewport(390);
  onOpenUpcoming.mockClear();
  onOpenCustomLink.mockClear();
});

describe("#4737 — About is the default tab", () => {
  test("A-1 About is selected on open, with and without upcoming items", async () => {
    const withUpcoming = await mount(props({ upcoming: [row("a"), row("b")] }));
    expect(selectedTab(withUpcoming)).toBe("about");
    expect(has(withUpcoming, "issue-4420-brand-tab-upcoming")).toBe(true);
    withUpcoming.unmount();
    const without = await mount(props());
    expect(selectedTab(without)).toBe("about");
    without.unmount();
  });

  test("A-2 an explicit pick wins; initialTab seeds it, and an invisible one falls back to About", async () => {
    const tree = await mount(props({ upcoming: [row("a")] }));
    await press(pressable(tree, "issue-4420-brand-tab-upcoming"));
    expect(selectedTab(tree)).toBe("upcoming");
    expect(allText(tree)).toContain("Night a");
    tree.unmount();
    const seeded = await mount(props({ upcoming: [row("a")], initialTab: "upcoming" }));
    expect(selectedTab(seeded)).toBe("upcoming");
    seeded.unmount();
    const invisible = await mount(props({ initialTab: "trips" }));
    expect(selectedTab(invisible)).toBe("about");
    invisible.unmount();
  });
});

test("A-3 a seeded initialTab waits for its data; a guest's emptied pick falls back", async () => {
  const tree = await mount(props({ initialTab: "upcoming" }));
  expect(selectedTab(tree)).toBe("about");
  await TestRenderer.act(() => {
    tree.update(
      React.createElement(
        PublicBrandPage as unknown as React.FC<PublicBrandPageProps>,
        props({ initialTab: "upcoming", upcoming: [row("a")] }),
      ),
    );
  });
  expect(selectedTab(tree)).toBe("upcoming");
  tree.unmount();

  const picked = await mount(props({ upcoming: [row("a")] }));
  await press(pressable(picked, "issue-4420-brand-tab-upcoming"));
  expect(selectedTab(picked)).toBe("upcoming");
  await TestRenderer.act(() => {
    picked.update(
      React.createElement(
        PublicBrandPage as unknown as React.FC<PublicBrandPageProps>,
        props({ upcoming: [] }),
      ),
    );
  });
  expect(selectedTab(picked)).toBe("about");
  // Data coming back does not re-open the guest's emptied pick.
  await TestRenderer.act(() => {
    picked.update(
      React.createElement(
        PublicBrandPage as unknown as React.FC<PublicBrandPageProps>,
        props({ upcoming: [row("b")] }),
      ),
    );
  });
  expect(selectedTab(picked)).toBe("about");
  picked.unmount();
});

describe("#4737 — the brand's own links in About", () => {
  test("L-0 no valid links: no Links label and no box", async () => {
    const tree = await mount(
      props({}, { links: { custom: [{ label: "Old", url: "http://lantern.example" }, { label: "X", url: "javascript:alert(1)" }] } }),
    );
    expect(has(tree, "issue-4737-custom-links")).toBe(false);
    expect(allText(tree)).not.toContain("Links");
    tree.unmount();
  });

  test("L-2 two links: two rows and no See more", async () => {
    const tree = await mount(props({}, { links: { custom: links(2) } }));
    expect(has(tree, "issue-4737-custom-links")).toBe(true);
    expect(allText(tree)).toContain("Links");
    expect(linkRows(tree)).toBe(2);
    expect(has(tree, "issue-4737-custom-links-toggle")).toBe(false);
    tree.unmount();
  });

  test("L-6 six links: 3 rows + See more (3); expands to 6 + See less; collapses to 3", async () => {
    const tree = await mount(props({}, { links: { custom: links(6) } }));
    expect(linkRows(tree)).toBe(3);
    let toggle = pressable(tree, "issue-4737-custom-links-toggle");
    expect(textOf(toggle)).toContain("See more (3)");
    expect(toggle?.props.accessibilityLabel).toBe("See 3 more links");
    expect((toggle?.props.accessibilityState as { expanded?: boolean }).expanded).toBe(false);
    await press(toggle);
    expect(linkRows(tree)).toBe(6);
    toggle = pressable(tree, "issue-4737-custom-links-toggle");
    expect(textOf(toggle)).toContain("See less");
    expect(toggle?.props.accessibilityLabel).toBe("See fewer links");
    expect((toggle?.props.accessibilityState as { expanded?: boolean }).expanded).toBe(true);
    await press(toggle);
    expect(linkRows(tree)).toBe(3);
    tree.unmount();
  });

  test("L-C one column below 600 of measured width, two at 600 and above", async () => {
    const tree = await mount(props({}, { links: { custom: links(2) } }));
    expect(has(tree, "issue-4737-custom-links-one-column")).toBe(true);
    const block = tree.root
      .findAll((n) => n.props.testID === "issue-4737-custom-links")
      .find((n) => typeof n.props.onLayout === "function");
    const fire = async (width: number): Promise<void> => {
      await TestRenderer.act(() => {
        (block?.props.onLayout as (e: unknown) => void)({
          nativeEvent: { layout: { width, height: 120, x: 0, y: 0 } },
        });
      });
    };
    await fire(599);
    expect(has(tree, "issue-4737-custom-links-one-column")).toBe(true);
    expect(has(tree, "issue-4737-custom-links-two-columns")).toBe(false);
    await fire(600);
    expect(has(tree, "issue-4737-custom-links-two-columns")).toBe(true);
    tree.unmount();
  });

  test("L-R a row is an accessible link, an anchor on web, and reports its 1-based position", async () => {
    const tree = await mount(props({}, { links: { custom: links(6) } }));
    // The Pressable itself (the composite CustomLinkRow above it carries the
    // same testID but not the a11y props).
    const second = tree.root
      .findAll((n) => n.props.testID === "issue-4737-custom-link-2")
      .find((n) => n.props.accessibilityRole !== undefined && typeof n.props.style === "function");
    expect(second?.props.accessibilityRole).toBe("link");
    expect(second?.props.accessibilityLabel).toBe("Link 2");
    expect(second?.props.accessibilityHint).toBe("Opens an outside website");
    expect(second?.props.href).toBe("https://lantern.example/2");
    expect(second?.props.hrefAttrs).toEqual({ target: "_blank", rel: "noopener noreferrer" });
    await press(second);
    expect(onOpenCustomLink).toHaveBeenCalledTimes(1);
    expect(onOpenCustomLink).toHaveBeenCalledWith(
      { label: "Link 2", url: "https://lantern.example/2" },
      2,
    );
    // No accent fill on a row: Follow stays the only solid button.
    const style = (second?.props.style as (s: { pressed: boolean }) => unknown)({ pressed: false });
    const flat = (Array.isArray(style) ? style : [style])
      .flat(3)
      .filter((s): s is Record<string, unknown> => s !== null && typeof s === "object");
    const fill = flat.map((s) => s.backgroundColor).filter((v) => v !== undefined);
    expect(fill).toContain(palette.glass);
    expect(fill).not.toContain(palette.accent);
    tree.unmount();
  });
});

describe("#4737 — the empty-About peek", () => {
  const emptyBrand = { tagline: undefined, bio: undefined, links: {} };

  test("P-4 no intro, 4 upcoming: quiet line, 2 rows, See all upcoming (4) selects Upcoming", async () => {
    const tree = await mount(
      props({ upcoming: [row("a"), row("b"), row("c"), row("d")] }, emptyBrand),
    );
    expect(selectedTab(tree)).toBe("about");
    const text = allText(tree);
    expect(text).toContain("Lantern Room hasn't added an intro yet. Here's what's coming up.");
    const peek = one(tree, "issue-4737-about-peek");
    expect(textOf(peek)).toContain("Night a");
    expect(textOf(peek)).toContain("Night b");
    expect(textOf(peek)).not.toContain("Night c");
    const seeAll = pressable(tree, "issue-4737-about-see-all-upcoming");
    expect(textOf(seeAll)).toBe("See all upcoming (4)");
    await press(seeAll);
    expect(selectedTab(tree)).toBe("upcoming");
    tree.unmount();
  });

  test("P-C a capped upcoming list shows no number", async () => {
    const tree = await mount(
      props({ upcoming: [row("a"), row("b"), row("c")], upcomingHasMore: true }, emptyBrand),
    );
    expect(textOf(pressable(tree, "issue-4737-about-see-all-upcoming"))).toBe("See all upcoming");
    tree.unmount();
  });

  test("P-0 nothing upcoming: the quiet line only", async () => {
    const tree = await mount(props({}, emptyBrand));
    expect(allText(tree)).toContain("Lantern Room hasn't added an intro yet.");
    expect(allText(tree)).not.toContain("Here's what's coming up.");
    expect(has(tree, "issue-4737-about-peek")).toBe(false);
    tree.unmount();
  });
});
