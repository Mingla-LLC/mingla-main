/**
 * #4931 fault 1 — the shell tells a screen how much it draws above it on a
 * phone browser (the brand strip), measured, so the Messages thread can size
 * itself to the slot that is left.
 *
 * FAILS ON REVERT: drop HostShellTopContext from HostDesktopShell, or stop
 * reading the strip's own layout.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GAMELAND = { id: "brand-gameland", displayName: "Gameland Lagos" };
const LANTERN = { id: "brand-lantern", displayName: "Lantern Room" };

let mockPathname = `/brand/${GAMELAND.id}/website`;
let mockParams: Record<string, string> = { id: GAMELAND.id };
let mockWide = true;
let mockItemBrandId: string | null = null;
const mockItemRefs: Array<{ table: string; id: string } | null> = [];
let mockStoreBrandId: string | null = LANTERN.id;
const mockSetCurrentBrandId = jest.fn((id: string | null) => {
  mockStoreBrandId = id;
});

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
  useSegments: () => mockPathname.split("/").filter(Boolean),
  useGlobalSearchParams: () => mockParams,
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: mockWide }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => ({ rank: 60 }) }));
jest.mock("../../../hooks/useItemRouteBrand", () => ({
  useItemRouteBrand: (ref: { table: string; id: string } | null) => {
    mockItemRefs.push(ref);
    return { brandId: ref === null ? null : mockItemBrandId, pending: false };
  },
}));
jest.mock("../../../hooks/useCurrentBrand", () => ({
  useCurrentBrand: () => (mockStoreBrandId === LANTERN.id ? LANTERN : mockStoreBrandId === GAMELAND.id ? GAMELAND : null),
}));
jest.mock("../../../store/currentBrandStore", () => ({
  useCurrentBrandStore: (
    sel: (s: { currentBrandId: string | null; hasHydrated: boolean; setCurrentBrandId: (id: string | null) => void }) => unknown,
  ) => sel({ currentBrandId: mockStoreBrandId, hasHydrated: true, setCurrentBrandId: mockSetCurrentBrandId }),
}));
jest.mock("../../../hooks/brandCache", () => ({
  getBrandFromCache: (id: string | null) => [GAMELAND, LANTERN].find((b) => b.id === id) ?? null,
}));
jest.mock("../../../config/queryClient", () => ({
  queryClient: {
    // A brand list has answered (read through the query cache, as useWorkspaceBrand does).
    getQueryCache: () => ({
      subscribe: () => () => undefined,
      findAll: () => [{ state: { data: [GAMELAND, LANTERN], status: "success", fetchStatus: "idle" } }],
    }),
  },
}));
jest.mock("../DesktopSidebar", () => {
  const { View } = require("react-native");
  return { SIDEBAR_SOURCE_TABS: [], DesktopSidebar: () => <View testID="mock-sidebar" /> };
});
jest.mock("../TopBar", () => {
  const { View } = require("react-native");
  return { TopBar: () => <View testID="mock-topbar" /> };
});
jest.mock("../../brand/BrandMark", () => ({ BrandMark: (): null => null }));
jest.mock("../Icon", () => ({ Icon: (): null => null }));

import { Platform } from "react-native";
import { HostDesktopShell } from "../HostDesktopShell";
import { HostShellTopContext } from "../hostShellContext";

interface Node { type: unknown; props: Record<string, unknown> }
type Tree = { root: { findAll: (p: (n: Node) => boolean) => Node[] }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  act: (cb: () => void | Promise<void>) => Promise<void>;
  create: (el: React.ReactElement) => Tree;
};

let seenTop = -1;
const Screen: React.FC = () => {
  seenTop = React.useContext(HostShellTopContext);
  return null;
};
async function mount(): Promise<Tree> {
  let tree: Tree | null = null;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<HostDesktopShell><Screen /></HostDesktopShell>);
  });
  return tree as unknown as Tree;
}
const strip = (tree: Tree): Node | undefined => tree.root.findAll((n) => n.props.testID === "host-phone-brand-strip")[0];

beforeEach(() => {
  (Platform as { OS: string }).OS = "web";
  mockPathname = "/messages/5f0c2f0e-0000-4000-8000-000000000001";
  mockParams = {};
  mockWide = false;
  mockItemBrandId = null;
  mockItemRefs.length = 0;
  seenTop = -1;
  (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback = () => 0;
  (globalThis as { cancelIdleCallback?: unknown }).cancelIdleCallback = () => undefined;
});

describe("#4931 the shell says how much it draws above the screen", () => {
  test("a phone thread gets the strip's height, then its measured one (large text)", async () => {
    const tree = await mount();
    expect(seenTop).toBe(48);
    await TestRenderer.act(async () => {
      (strip(tree)!.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { height: 71 } } });
    });
    expect(seenTop).toBe(71);
  });
  test("desktop and a screen without the strip get nothing taken off", async () => {
    mockWide = true;
    expect(strip(await mount())).toBeUndefined();
    expect(seenTop).toBe(0);
    mockWide = false;
    mockPathname = "/account/settings";
    expect(strip(await mount())).toBeUndefined();
    expect(seenTop).toBe(0);
  });
});
