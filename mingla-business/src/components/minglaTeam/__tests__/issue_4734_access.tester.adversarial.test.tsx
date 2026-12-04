/**
 * #4734 tester adversarial (no-device leg) — who gets into the staff areas.
 *
 * Different angle from the implementor's wave-2 test (which pins source
 * strings and the pure teamHomeAccess): this RENDERS the real TeamScreen and
 * the real /support/[ticketId] route with the access hooks stubbed, and checks
 * what mounts and which team queries are switched on.
 *
 *   A1  A signed-in host who is neither an Admin teammate nor on the support
 *       rota, deep-linking to /team, /team?tab=support (where /support/inbox
 *       redirects) and /team?tab=mentions, gets the lock: the support queue
 *       never mounts and no team query is enabled.
 *   A2  A rota-only staffer gets exactly one tab (Support), even when the
 *       link asks for ?tab=mentions; every team-chat query is disabled.
 *   A3  /support/<id>?mode=staff for a non-staff host renders the HOST view
 *       (staffMode false); while the check resolves only a loader shows; a
 *       failed check shows Retry and no thread at all.
 *   A4  A staffer opening their OWN ticket from a host push (no mode) gets the
 *       host view (SC-12).
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockParams: { current: Record<string, string> } = { current: {} };
const mockAccess = { current: { userId: "u-host" as string | null, checking: false, staff: false, admin: false, error: null as Error | null, retry: () => undefined } };
const mockSupport = {
  current: { isStaff: false, isResolving: false, isError: false, available: false, enabled: false, role: null as string | null, isLoading: false, refetch: jest.fn() },
};
const mockThreads = jest.fn((_u: string | null, _enabled: boolean) => ({ data: undefined }));
const mockMentions = jest.fn((_u: string | null, _enabled: boolean) => ({ data: undefined }));
const mockPeople = jest.fn((_u: string | null, _enabled: boolean) => ({ data: undefined }));
const mockRealtime = jest.fn((_u: string | null, _t: string | null, _enabled: boolean) => undefined);
const mockInboxMounted = jest.fn();
const mockThreadProps = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useLocalSearchParams: () => mockParams.current,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: jest.fn(), from: jest.fn(), channel: jest.fn(), removeChannel: jest.fn() } }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../hooks/useBusinessNotifications", () => ({ teamChatKey: (u: string, k: string) => ["team", u, k] }));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => mockSupport.current }));
jest.mock("../useTeamChat", () => ({
  useTeamAccess: () => mockAccess.current,
  useTeamThreads: (u: string | null, e: boolean) => mockThreads(u, e),
  useTeamMentions: (u: string | null, e: boolean) => mockMentions(u, e),
  useTeamPeople: (u: string | null, e: boolean) => mockPeople(u, e),
  useTeamRealtime: (u: string | null, t: string | null, e: boolean) => mockRealtime(u, t, e),
}));
jest.mock("../../support/LazySupportScreens", () => ({
  LazySupportInboxScreen: () => {
    mockInboxMounted();
    return null;
  },
  LazySupportThread: (props: Record<string, unknown>) => {
    mockThreadProps(props);
    return null;
  },
}));
jest.mock("../TeamThreadScreen", () => ({ TeamThreadScreen: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../ui/Sheet", () => ({ Sheet: () => null }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] };
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { TeamScreen } = require("../TeamScreens") as typeof import("../TeamScreens");
const SupportThreadRoute = (require("../../../../app/support/[ticketId]") as { default: React.ComponentType }).default;
/* eslint-enable @typescript-eslint/no-require-imports */

type Tree = ReturnType<typeof TestRenderer.create>;

async function render(node: React.ReactElement): Promise<Tree> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: Tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  return tree;
}

const testIds = (tree: Tree): string[] =>
  [...new Set(tree.root.findAll((n) => typeof n.props.testID === "string").map((n) => n.props.testID as string))];

const anyTeamQueryEnabled = (): boolean =>
  [...mockThreads.mock.calls, ...mockMentions.mock.calls, ...mockPeople.mock.calls].some((call) => call[1] === true) ||
  mockRealtime.mock.calls.some((call) => call[2] === true);

function reset(): void {
  mockThreads.mockClear();
  mockMentions.mockClear();
  mockPeople.mockClear();
  mockRealtime.mockClear();
  mockInboxMounted.mockClear();
  mockThreadProps.mockClear();
  mockSupport.current = { ...mockSupport.current, isStaff: false, isResolving: false, isError: false };
  mockAccess.current = { ...mockAccess.current, userId: "u-host", checking: false, staff: false, error: null };
}

describe("A1 a plain host is locked out of the team home by every deep link", () => {
  test.each([[{}], [{ tab: "support" }], [{ tab: "mentions" }], [{ tab: "support", mention: "x" }]])(
    "params %j: lock screen, no queue, no team query",
    async (params) => {
      reset();
      mockParams.current = params as Record<string, string>;
      const tree = await render(<TeamScreen />);
      const ids = testIds(tree);
      expect(ids).not.toContain("team-home");
      expect(ids.some((id) => id.startsWith("team-tab-"))).toBe(false);
      expect(mockInboxMounted).not.toHaveBeenCalled();
      expect(anyTeamQueryEnabled()).toBe(false);
      await TestRenderer.act(async () => tree.unmount());
    },
  );

  test("while the rota check is still resolving, nothing but a loader shows (no flash of the home)", async () => {
    reset();
    mockSupport.current = { ...mockSupport.current, isResolving: true };
    mockParams.current = { tab: "support" };
    const tree = await render(<TeamScreen />);
    const ids = testIds(tree);
    expect(ids).toContain("team-checking");
    expect(ids).not.toContain("team-home");
    expect(mockInboxMounted).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });
});

describe("A2 a rota-only staffer gets the Support tab and nothing of team chat", () => {
  test.each([[{}], [{ tab: "mentions" }], [{ tab: "chats" }], [{ tab: "support" }]])(
    "params %j: exactly one tab, Support; every team query disabled",
    async (params) => {
      reset();
      mockSupport.current = { ...mockSupport.current, isStaff: true };
      mockParams.current = params as Record<string, string>;
      const tree = await render(<TeamScreen />);
      const tabs = testIds(tree).filter((id) => id.startsWith("team-tab-"));
      expect(tabs).toEqual(["team-tab-support"]);
      expect(mockInboxMounted).toHaveBeenCalled();
      expect(mockThreads).toHaveBeenCalled();
      expect(anyTeamQueryEnabled()).toBe(false);
      // Neither the chats list nor the updates list is drawn.
      expect(testIds(tree).filter((id) => /^team-(thread|mention|find|new)/.test(id))).toEqual([]);
      await TestRenderer.act(async () => tree.unmount());
    },
  );

  test("an Admin teammate who is NOT on the rota never mounts the support queue, even with ?tab=support", async () => {
    reset();
    mockAccess.current = { ...mockAccess.current, staff: true };
    mockParams.current = { tab: "support" };
    const tree = await render(<TeamScreen />);
    const tabs = testIds(tree).filter((id) => id.startsWith("team-tab-"));
    expect(tabs).not.toContain("team-tab-support");
    expect(mockInboxMounted).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });
});

describe("A3/A4 the support thread route never hands staff view to the wrong person", () => {
  test("a host (not staff) opening /support/<id>?mode=staff gets the host view", async () => {
    reset();
    mockParams.current = { ticketId: "t-1", mode: "staff" };
    const tree = await render(<SupportThreadRoute />);
    expect(mockThreadProps).toHaveBeenLastCalledWith(expect.objectContaining({ ticketId: "t-1", staffMode: false }));
    await TestRenderer.act(async () => tree.unmount());
  });

  test("?mode=STAFF (other casing) or mode given twice never unlocks anything for a host", async () => {
    for (const mode of ["STAFF", ["staff", "staff"]] as unknown as string[]) {
      reset();
      mockParams.current = { ticketId: "t-1", mode } as Record<string, string>;
      const tree = await render(<SupportThreadRoute />);
      expect(mockThreadProps).toHaveBeenLastCalledWith(expect.objectContaining({ staffMode: false }));
      await TestRenderer.act(async () => tree.unmount());
    }
  });

  test("while the staff check resolves, a mode=staff open shows a loader and mounts no thread", async () => {
    reset();
    mockSupport.current = { ...mockSupport.current, isResolving: true };
    mockParams.current = { ticketId: "t-1", mode: "staff" };
    const tree = await render(<SupportThreadRoute />);
    expect(testIds(tree)).toContain("support-route-staff-resolving");
    expect(mockThreadProps).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });

  test("a failed staff check shows Retry, wires it to refetch, and mounts no thread (so no composer)", async () => {
    reset();
    const refetch = jest.fn();
    mockSupport.current = { ...mockSupport.current, isError: true, refetch };
    mockParams.current = { ticketId: "t-1", mode: "staff" };
    const tree = await render(<SupportThreadRoute />);
    expect(mockThreadProps).not.toHaveBeenCalled();
    const retry = tree.root.findAll((n) => n.props.testID === "support-route-staff-retry" && typeof n.props.onPress === "function")[0];
    await TestRenderer.act(async () => { (retry.props.onPress as () => void)(); });
    expect(refetch).toHaveBeenCalledTimes(1);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("a staffer opening their OWN ticket (host push, no mode) reads it as the requester", async () => {
    reset();
    mockSupport.current = { ...mockSupport.current, isStaff: true };
    mockParams.current = { ticketId: "t-own" };
    const tree = await render(<SupportThreadRoute />);
    expect(mockThreadProps).toHaveBeenLastCalledWith(expect.objectContaining({ ticketId: "t-own", staffMode: false }));
    await TestRenderer.act(async () => tree.unmount());
  });

  test("a host-view open does not wait on the staff check at all (no loader for hosts)", async () => {
    reset();
    mockSupport.current = { ...mockSupport.current, isResolving: true };
    mockParams.current = { ticketId: "t-own" };
    const tree = await render(<SupportThreadRoute />);
    expect(testIds(tree)).not.toContain("support-route-staff-resolving");
    expect(mockThreadProps).toHaveBeenLastCalledWith(expect.objectContaining({ staffMode: false }));
    await TestRenderer.act(async () => tree.unmount());
  });
});
