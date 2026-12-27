/**
 * #4931 R3-3 — in Messages the "Notifications are off" card is part of the
 * scrolling list: at the largest text it can be taller than the screen, and what
 * is under it must stay reachable.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

let mockWide = false;
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [], isError: false }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../hooks/useBrandGroups", () => ({ useBrandGroups: () => ({ groups: [], loading: false, error: null, refresh: jest.fn() }) }));
jest.mock("../../../hooks/useBrandGuestChats", () => ({ useBrandGuestChats: () => ({ chats: [], activity: [], refresh: jest.fn() }) }));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: false }) }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: mockWide }) }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: "InboxScroll" }));
jest.mock("../../notifications/LazyPushOffBanner", () => ({ LazyPushOffBanner: "PushOff" }));
jest.mock("../../support/LazySupportScreens", () => ({ loadSupportScreens: jest.fn() }));
jest.mock("../BrandEnquiryScreens", () => ({ BrandEnquiryListSection: () => null }));
jest.mock("../BrandGroupTile", () => ({ BrandGroupTile: "Tile" }));
jest.mock("../../ui/SafeScreen", () => ({ SafeScreen: "SafeScreen" }));
jest.mock("../../ui/TopBar", () => ({ TopBar: "TopBar" }));
jest.mock("../../ui/Button", () => ({ Button: "Button" }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));

import { BrandGroupInboxScreen } from "../BrandGroupInboxScreen";

type Node = { type: unknown; props: Record<string, unknown>; findAll: (is: (n: Node) => boolean) => Node[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => { root: Node; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the notifications-off card in Messages", () => {
  test.each([["phone", false], ["desktop", true]])("%s: it is there once, first in the scrolling list", async (_where, wide) => {
    mockWide = wide;
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<BrandGroupInboxScreen />); });
    const ofType = (root: Node, type: string): Node[] => root.findAll((n) => n.type === type);
    expect(ofType(tree.root, "PushOff")).toHaveLength(1);
    const scroll = ofType(tree.root, "InboxScroll");
    expect(scroll).toHaveLength(1);
    const order = scroll[0].findAll((n) => n.type === "PushOff" || n.type === "TextInput").map((n) => n.type);
    expect(order).toEqual(["PushOff", "TextInput"]);
    await act(async () => { tree.unmount(); });
  });
});
