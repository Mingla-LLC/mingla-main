/**
 * #4734 wave 2 — one way into support, claim parity with the Admin desk.
 *
 *   SC-18  Support is a tab of the team chat home; counts and filters.
 *   SC-19  Hosts: Mingla Support in Messages; Account has no support rows; the
 *          four "Message support" buttons start a host conversation.
 *   SC-20  Rota staff who are not Admin teammates get the Support tab only;
 *          a host who is neither deep-linking to /team?tab=support is locked.
 *   SC-21  Opening a chat never claims it; Claim is its own action; a
 *          teammate's chat reads only until Take over.
 *   SC-15  Back and id-less pushes land on the Support tab / Messages.
 *
 * FAILS ON REVERT: put a claim back on opening a row, let a non-rota host
 * through the team gate, drop the Support tab, or point Back at the old
 * console, and a test below fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
const mockClaim = jest.fn();
const mockStaff = { isStaff: true, isResolving: false, available: true };
const mockQueue: { data: unknown[]; isLoading: boolean; isError: boolean; refetch: () => Promise<unknown> } = {
  data: [],
  isLoading: false,
  isError: false,
  refetch: () => Promise.resolve(),
};

jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => false }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => mockStaff }));
jest.mock("../../../hooks/useSupportQueue", () => ({ useSupportQueue: () => mockQueue }));
jest.mock("../../../services/supportStaffService", () => ({
  claimSupportTicket: (...args: unknown[]) => mockClaim(...args),
  listSupportHolderNames: () => Promise.resolve({ zara: "Zara Bello" }),
  setSupportAvailable: (v: boolean) => Promise.resolve(v),
}));
jest.mock("../supportChatKit", () => ({ supportChatKit: () => ({ chatTimeLabel: () => "09:03" }) }));
jest.mock("../supportRequestModel", () => ({ supportCopy: (key: string) => key }));
jest.mock("../../ui/Button", () => ({ Button: () => null }));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] };
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { SupportInboxScreen } = require("../SupportInboxScreen") as typeof import("../SupportInboxScreen");
const claimModel = require("../staffInboxClaim") as typeof import("../staffInboxClaim");
const { teamHomeAccess } = require("../../minglaTeam/teamHomeAccess") as typeof import("../../minglaTeam/teamHomeAccess");
const { resolveBusinessNavTarget } = require("../../../services/businessNotificationRouting") as typeof import("../../../services/businessNotificationRouting");
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, "..", "..", "..", "..");
const source = (relative: string): string => readFileSync(join(ROOT, relative), "utf8");

const ticket = (id: string, assigned: string | null, status = "open", extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, assigned_staff_id: assigned, status, priority: "normal", subject: `Subject ${id}`, origin: "customer", requester_segment: "host",
  visibility: "person", last_sender_kind: "customer", last_message_at: "2026-12-03T09:03:00Z", ticket_number: 1, ...extra,
});

async function renderInbox(onCounts?: (c: { mine: number; unassigned: number }) => void): Promise<ReturnType<typeof TestRenderer.create>> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: ReturnType<typeof TestRenderer.create>;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <SupportInboxScreen onCounts={onCounts} />
      </QueryClientProvider>,
    );
  });
  return tree;
}

describe("SC-21 opening a support chat never claims it", () => {
  test("tapping an UNASSIGNED row opens the staff view and calls no claim", async () => {
    mockPush.mockClear();
    mockClaim.mockClear();
    mockQueue.data = [ticket("t-1", null)];
    const tree = await renderInbox();
    const row = tree.root.findAll((node) => node.props.testID === "support-row-t-1" && typeof node.props.onPress === "function")[0];
    await TestRenderer.act(async () => { (row.props.onPress as () => void)(); });
    expect(mockPush).toHaveBeenCalledWith("/support/t-1?mode=staff");
    expect(mockClaim).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });

  test("adversarial: a teammate's chat is read only (no reply) until Take over; nobody's chat keeps the reply box open with Claim", () => {
    expect(claimModel.staffClaimBar("zara", "me", "open")).toBe("teammate");
    expect(claimModel.staffThreadReadOnly("zara", "me")).toBe(true);
    expect(claimModel.staffClaimBar(null, "me", "open")).toBe("claim");
    expect(claimModel.staffThreadReadOnly(null, "me")).toBe(false);
    expect(claimModel.staffClaimBar("me", "me", "pending")).toBe("mine");
    expect(claimModel.staffClaimBar(null, "me", "closed")).toBe("none");
    const thread = source("src/components/support/SupportThreadCore.tsx");
    // The read-only branch replaces the composer; the claim bar sits ABOVE an open composer.
    expect(thread).toMatch(/\) : readOnlyForStaff \? \(\s*<View/);
    expect(thread).toMatch(/\{claimBar === "claim" \? \(\s*<View style=\{styles\.claimBar\}/);
    expect(thread).toContain("claimSupportTicket(ticket.id)");
    // No Release button (D12).
    expect(thread).not.toMatch(/Release/);
  });
});

describe("SC-18 the queue's counts and filters", () => {
  test("Mine and Unassigned count chats still being worked; filters pick rows in the Admin order", async () => {
    const queue = [ticket("a", null), ticket("b", "me"), ticket("c", "zara"), ticket("d", null, "resolved"), ticket("e", "me", "pending")];
    expect(claimModel.supportQueueCounts(queue as never, "me")).toEqual({ mine: 2, unassigned: 1, all: 4 });
    expect(claimModel.filterSupportQueue(queue as never, { owner: "all", status: "open" }, "me").map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(claimModel.filterSupportQueue(queue as never, { owner: "mine", status: "pending" }, "me").map((t) => t.id)).toEqual(["e"]);
    expect(claimModel.filterSupportQueue(queue as never, { owner: "unassigned", status: "resolved" }, "me").map((t) => t.id)).toEqual(["d"]);
    expect(claimModel.supportNeedsReply({ last_sender_kind: "customer", status: "open" })).toBe(true);
    expect(claimModel.supportNeedsReply({ last_sender_kind: "customer", status: "closed" })).toBe(false);

    mockQueue.data = queue;
    const counts: { mine: number; unassigned: number }[] = [];
    const tree = await renderInbox((c) => counts.push(c));
    expect(counts[counts.length - 1]).toEqual({ mine: 2, unassigned: 1 });
    await TestRenderer.act(async () => tree.unmount());
  });

  test("Support is a tab of the team chat home; the old console and both old entries are gone", () => {
    const home = source("src/components/minglaTeam/TeamScreens.tsx");
    expect(home).toContain('const tabs: TeamHomeTab[] = supportOnly ? ["support"] : supportStaff ? ["chats", "support", "mentions"] : ["chats", "mentions"];');
    expect(home).toContain("<LazySupportInboxScreen onCounts={setSupportCounts} />");
    expect(source("app/support/inbox.tsx")).toContain('<Redirect href={"/team?tab=support" as never} />');
    expect(source("app/(tabs)/account.tsx")).not.toContain("Open support inbox");
    expect(source("src/components/messages/BrandGroupInboxScreen.tsx")).not.toContain('router.push("/support/inbox"');
  });
});

describe("SC-20 who opens the chat home", () => {
  test("Admin teammates get everything, rota-only staff the Support tab only, everyone else the lock", () => {
    expect(teamHomeAccess({ staff: true }, { isStaff: false })).toBe("full");
    expect(teamHomeAccess({ staff: true }, { isStaff: true })).toBe("full");
    expect(teamHomeAccess({ staff: false }, { isStaff: true })).toBe("support_only");
    // Adversarial: a host who is neither, deep-linking to /team?tab=support, is locked out.
    expect(teamHomeAccess({ staff: false }, { isStaff: false })).toBe("locked");
  });

  test("support-only staff never read team chats or updates", () => {
    const home = source("src/components/minglaTeam/TeamScreens.tsx");
    expect(home).toContain("const teamOn = !supportOnly;");
    expect(home).toContain("useTeamThreads(userId, teamOn)");
    expect(home).toContain("useTeamMentions(userId, teamOn)");
    expect(source("src/components/minglaTeam/teamBadge.tsx")).toContain('router.push((teammate ? "/team" : "/team?tab=support") as never)');
  });
});

describe("SC-19 hosts have one way in", () => {
  test("Mingla Support sits at the top of Messages, Account has no Help & Support, Message support starts a conversation", () => {
    const messages = source("src/components/messages/BrandGroupInboxScreen.tsx");
    expect(messages).toContain("<MinglaSupportGroup />");
    expect(messages).toContain("router.push(HELP_SUPPORT_NEW_CONVERSATION_ROUTE as never)");
    expect(messages).toContain("router.push(HELP_SUPPORT_ARI_ROUTE as never)");
    expect(messages).toContain("router.push(NOTIFICATIONS_NEWS_ROUTE as never)");
    expect(source("app/(tabs)/account.tsx")).not.toContain('label="Help & Support"');
    for (const file of ["app/venue/create.tsx", "src/components/venue/VenueAddressMatchPrompt.tsx", "src/components/venue/VenueCreatorWizard.tsx", "src/components/sites/setup/WebsiteSetupScreen.tsx"]) {
      const text = source(file);
      expect(`${file}: ${text.includes('"/support/inbox"')}`).toBe(`${file}: false`);
      expect(text).toContain("router.push(HELP_SUPPORT_NEW_CONVERSATION_ROUTE as never)");
    }
  });
});

describe("SC-15 Back and pushes land on the new homes", () => {
  test("Back with no history: the Support tab for staff, Messages for hosts", () => {
    const thread = source("src/components/support/SupportThreadCore.tsx");
    expect(thread).toContain('export const STAFF_SUPPORT_HOME = "/team?tab=support";');
    expect(thread).toContain('export const HOST_SUPPORT_HOME = "/messages";');
    expect(thread).toContain("router.replace((staffMode ? STAFF_SUPPORT_HOME : HOST_SUPPORT_HOME) as never);");
  });

  test("a support push with no ticket lands on the support home for its audience", () => {
    expect(resolveBusinessNavTarget({ type: "business.support_new_ticket" })).toBe("/team?tab=support");
    expect(resolveBusinessNavTarget({ type: "business.support_message" })).toBe("/messages");
    expect(resolveBusinessNavTarget({ type: "business.support_ticket_reply", ticketId: "6f1c2a9e-8f3d-4b7a-9c1e-2d3f4a5b6c7d" })).toBe("/support/6f1c2a9e-8f3d-4b7a-9c1e-2d3f4a5b6c7d?mode=staff");
  });
});
