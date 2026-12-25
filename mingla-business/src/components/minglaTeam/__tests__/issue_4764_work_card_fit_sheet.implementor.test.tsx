/**
 * #4764 — the Work update card sheet fits its content; "Open in Mingla Admin"
 * and the read-only footnote are pinned under it.
 * FAILS ON REVERT: the sheet was a plain View in a "half" sheet.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockMention = {
  id: "m1", read_at: "2026-12-10T10:00:00Z", body_excerpt: "Step 2 is done", actor_name: "Ada",
  created_at: "2026-12-10T10:00:00Z", card: null, kind: "mention",
};
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useLocalSearchParams: () => ({ tab: "mentions" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: jest.fn(), from: jest.fn(), channel: jest.fn(), removeChannel: jest.fn() } }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../hooks/useBusinessNotifications", () => ({ teamChatKey: (u: string, k: string) => ["team", u, k] }));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: false, isResolving: false }) }));
jest.mock("../useTeamChat", () => ({
  useTeamAccess: () => ({ userId: "u", checking: false, staff: true, admin: false, error: null, retry: () => undefined }),
  useTeamThreads: () => ({ data: { threads: [] } }),
  useTeamMentions: () => ({ data: [mockMention] }),
  useTeamPeople: () => ({ data: [] }),
  useTeamRealtime: () => undefined,
}));
jest.mock("../../support/LazySupportScreens", () => ({ LazySupportInboxScreen: (): null => null, LazySupportThread: (): null => null }));
jest.mock("../TeamThreadScreen", () => ({ TeamThreadScreen: (): null => null }));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("../../ui/Toast", () => ({ Toast: (): null => null }));
jest.mock("../../ui/Sheet", () => ({ Sheet: (): null => null }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    // The three areas FitSheet draws: the pinned header, the scrolling body, the pinned footer.
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitHeader", null, props.header as React.ReactNode),
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));

/* eslint-disable @typescript-eslint/no-require-imports */
interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { root: Node };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { TeamScreen } = require("../TeamScreens") as typeof import("../TeamScreens");
/* eslint-enable @typescript-eslint/no-require-imports */

const within = (root: Node, type: string, id: string): number =>
  root.findAll((n) => n.type === type)[0]!.findAll((n) => n.props.testID === id).length;

describe("#4764 Work update card sheet", () => {
  test("Close, Open in Mingla Admin and the footnote are pinned, not in the scroll area", async () => {
    let tree!: { root: Node };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<QueryClientProvider client={new QueryClient()}><TeamScreen /></QueryClientProvider>);
    });
    const card = tree.root.findAll((n) => n.props.testID === "team-mention-m1" && typeof n.props.onPress === "function")[0]!;
    await TestRenderer.act(async () => { (card.props.onPress as () => void)(); });
    expect(tree.root.findAll((n) => n.type === "FitSheetProbe")[0]!.props.visible).toBe(true);
    expect(within(tree.root, "FitFooter", "team-card-sheet-admin")).toBeGreaterThan(0);
    expect(within(tree.root, "FitScroll", "team-card-sheet-admin")).toBe(0);
    expect(within(tree.root, "FitHeader", "team-card-sheet-close")).toBeGreaterThan(0);
    expect(within(tree.root, "FitScroll", "team-card-sheet-close")).toBe(0);
    const footer = tree.root.findAll((n) => n.type === "FitFooter")[0]!;
    expect(footer.findAll((n) => n.type === "Text").length).toBe(2);
  });
});
