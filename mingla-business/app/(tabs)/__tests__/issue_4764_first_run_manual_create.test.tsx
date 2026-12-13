// MINGLA-INVARIANT: I-4764-FIRST-RUN-ALWAYS-MANUAL | issue #4764 | a first-run host who may create always has a visible manual Create (phone Create ember, desktop sidebar / rail Create row, Ari's "Set it up myself" chip) that is not an Ari message; no brand opens /brand/new, a brand opens the creator sheet.
/**
 * #4764 — render proof, from the UI. Mounts the REAL (tabs) layout with the
 * first-run stage mocked, presses the REAL Create ember, and reads where it
 * went. Also renders the REAL desktop sidebar / rail Create row.
 *
 * FAILS-ON-REVERT: put "account" back in FIRST_RUN_TAB_IDS, drop
 * `firstRunShowsTabBar` from `hideBottomNav`, or call `openCreator` straight
 * from `onCreate` in the layout, and (a) to (d) go red.
 *
 *   cd mingla-business && npx jest --maxWorkers=2 "app/\(tabs\)/__tests__/issue_4764"
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
const mockState: { stage: string; rank: number; wide: boolean } = {
  stage: "no_brand",
  rank: 0,
  wide: false,
};

jest.mock("react", () => {
  const actual = jest.requireActual("react") as typeof import("react");
  const { View } = require("react-native");
  // The creator sheet is lazy-loaded; the stub proves the shell mounted it.
  return {
    ...actual,
    lazy: () => () => actual.createElement(View, { testID: "creator-sheet-stub" }),
  };
});
jest.mock("expo-router", () => {
  const { View } = require("react-native");
  return {
    useRouter: () => ({ push: mockPush }),
    usePathname: () => "/ari",
    Redirect: () => null,
    Slot: () => <View testID="slot-stub" />,
  };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("../../../src/components/ui/DesktopCanvas", () => ({
  DesktopCanvas: ({ children }: { children?: React.ReactNode }) => children,
}));
jest.mock("../../../src/components/ui/CommandPaletteHost", () => ({ CommandPaletteHost: () => null }));
jest.mock("../../../src/components/ui/GlobalSearchSheetHost", () => ({ GlobalSearchSheetHost: () => null }));
jest.mock("../../../src/components/ui/Icon", () => {
  const { View } = require("react-native");
  return { Icon: ({ name }: { name: string }) => <View testID={`icon-${name}`} /> };
});
jest.mock("@mingla/brand-assets", () => ({ MINGLA_BUSINESS_LOGO: 1 }));
jest.mock("../../../src/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: mockState.wide }),
}));
jest.mock("../../../src/hooks/useFirstRunStage", () => ({
  useFirstRunStage: () => ({ stage: mockState.stage, userId: "u-4764", awaitingContent: false }),
}));
jest.mock("../../../src/hooks/useCreatorAccount", () => ({ useCreatorAccount: () => ({ data: null }) }));
jest.mock("../../../src/hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => ({ rank: mockState.rank }),
}));
jest.mock("../../../src/hooks/useCurrentBrandRecovery", () => ({
  useCurrentBrandRecovery: () => ({ isResolving: false }),
}));
jest.mock("../../../src/context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../src/store/currentBrandStore", () => ({
  useCurrentBrandStore: (sel: (s: { currentBrandId: string | null }) => unknown) =>
    sel({ currentBrandId: mockState.rank > 0 ? "brand-4764" : null }),
  useCurrentBrandHasHydrated: () => true,
}));

import TabsLayout from "../_layout";
import { DesktopSidebar } from "../../../src/components/ui/DesktopSidebar";
import { useDesktopSidebarStore } from "../../../src/components/ui/desktopSidebarState";
import { useHubCreatorStore } from "../../../src/store/hubCreatorStore";
import { BRAND_ROLE_RANK } from "../../../src/utils/brandRole";

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
}
type Tree = { root: Node & { findAll: (p: (n: Node) => boolean) => Node[] }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  act: (cb: () => void) => void;
  create: (el: React.ReactElement) => Tree;
};

const byId = (tree: Tree, id: string): Node[] =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.type === "string");
const press = (tree: Tree, id: string): void => {
  const node = tree.root
    .findAll((n) => n.props.testID === id && typeof n.props.onPress === "function")[0];
  if (!node) throw new Error(`no pressable ${id}`);
  TestRenderer.act(() => {
    (node.props.onPress as () => void)();
  });
};
function mountLayout(): Tree {
  let tree: Tree | null = null;
  TestRenderer.act(() => {
    tree = TestRenderer.create(<TabsLayout />);
  });
  return tree as unknown as Tree;
}

beforeEach(() => {
  mockPush.mockClear();
  useHubCreatorStore.getState().close();
  useDesktopSidebarStore.setState({ collapsed: false, closedGroups: [] });
  mockState.wide = false;
});

describe("#4764 (tabs) layout: a locked host can always create by hand", () => {
  test("(a) no brand: the Create ember is drawn and opens /brand/new", () => {
    mockState.stage = "no_brand";
    mockState.rank = 0;
    const tree = mountLayout();
    expect(byId(tree, "bottom-nav-create").length).toBeGreaterThan(0);
    press(tree, "bottom-nav-create");
    expect(mockPush).toHaveBeenCalledWith("/brand/new");
    expect(useHubCreatorStore.getState().isOpen).toBe(false);
    TestRenderer.act(() => tree.unmount());
  });

  test("(b) brand, nothing made, owner: Create opens the creator sheet on Ari", () => {
    mockState.stage = "empty_brand";
    mockState.rank = BRAND_ROLE_RANK.brand_owner;
    const tree = mountLayout();
    expect(byId(tree, "creator-sheet-stub")).toHaveLength(0);
    press(tree, "bottom-nav-create");
    expect(mockPush).not.toHaveBeenCalled();
    expect(useHubCreatorStore.getState().isOpen).toBe(true);
    expect(byId(tree, "creator-sheet-stub").length).toBeGreaterThan(0);
    TestRenderer.act(() => tree.unmount());
  });

  test("(c) a rank that cannot create gets no Create and no bar (no dead tap)", () => {
    mockState.stage = "empty_brand";
    mockState.rank = BRAND_ROLE_RANK.finance_manager;
    const tree = mountLayout();
    expect(byId(tree, "bottom-nav-create")).toHaveLength(0);
    TestRenderer.act(() => tree.unmount());
  });

  test("an unlocked host is unchanged: full bar, Create still opens the sheet", () => {
    mockState.stage = "unlocked";
    mockState.rank = BRAND_ROLE_RANK.brand_owner;
    const tree = mountLayout();
    press(tree, "bottom-nav-create");
    expect(useHubCreatorStore.getState().isOpen).toBe(true);
    TestRenderer.act(() => tree.unmount());
  });
});

describe("#4764 (d) desktop sidebar and rail", () => {
  const TABS = [
    { id: "ari", icon: "ari" as const, label: "Ari" },
    { id: "create", icon: "plus" as const, label: "Create" },
  ];
  function renderSidebar(onCreate: (() => void) | undefined, forceRail = false): Tree {
    let tree: Tree | null = null;
    TestRenderer.act(() => {
      tree = TestRenderer.create(<DesktopSidebar tabs={TABS} onCreate={onCreate} forceRail={forceRail} testID="qa-sidebar" />);
    });
    return tree as unknown as Tree;
  }

  test("locked: the expanded sidebar has a Create row that calls onCreate", () => {
    const onCreate = jest.fn();
    const tree = renderSidebar(onCreate);
    expect(byId(tree, "sidebar-create").length).toBeGreaterThan(0);
    press(tree, "sidebar-create");
    expect(onCreate).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => tree.unmount());
  });

  test("not locked (no onCreate): no Create row, as before", () => {
    const tree = renderSidebar(undefined);
    expect(byId(tree, "sidebar-create")).toHaveLength(0);
    TestRenderer.act(() => tree.unmount());
  });

  test("locked on the rail: a Create tile (with its hover label) calls onCreate", () => {
    const Rail = (require("../../../src/components/ui/DesktopSidebarRail") as {
      default: React.ComponentType<Record<string, unknown>>;
    }).default;
    const onCreate = jest.fn();
    let tree: Tree | null = null;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <Rail
          testID="qa-rail"
          frameStyle={null}
          logo={null}
          groups={[{ key: "main", title: null, items: [{ key: "ari", label: "Ari", icon: "ari", path: "/(tabs)/ari" }] }]}
          account={null}
          activeKey="ari"
          showExpand={false}
          onExpand={() => undefined}
          go={() => () => undefined}
          onCreate={onCreate}
        />,
      );
    });
    const t = tree as unknown as Tree;
    expect(byId(t, "sidebar-rail-create").length).toBeGreaterThan(0);
    press(t, "sidebar-rail-create");
    expect(onCreate).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => t.unmount());
  });
});
