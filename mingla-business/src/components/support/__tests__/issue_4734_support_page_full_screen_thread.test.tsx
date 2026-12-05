/**
 * #4734 — Help & Support never opens a conversation inline on a phone.
 *
 * Proven on a real Samsung: the inline thread sat under the page chrome (hub
 * tabs, Ari / A person switch, online banner), so with the keyboard open the
 * composer had no room. Below the desktop columns, opening a request (a row
 * under My requests, or the one just sent) goes to the full-screen thread route
 * Messages uses, /support/<ticketId>. Desktop keeps the inline thread.
 *
 * FAILS ON REVERT: render the thread inline on a phone, and (1)-(3) fail.
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
const mockLayout = { isWideDesktop: false };
const mockTickets = { data: [] as unknown[], isLoading: false, isError: false, refetch: jest.fn() };

jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => mockLayout }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" } }) }));
jest.mock("../../../hooks/useSupportTickets", () => ({ useSupportTickets: () => mockTickets }));
jest.mock("../../../wrappers/SmartScrollView", () => ({
  ScrollView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("../../ui/Button", () => ({ Button: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../supportRequestModel", () => ({ supportCopy: (key: string) => key }));
jest.mock("../SupportThread", () => ({
  SupportThread: (props: { ticketId: string }) => {
    const { createElement } = require("react") as typeof import("react");
    return createElement("ThreadProbe", props);
  },
}));
jest.mock("../SupportTabPanel", () => ({
  SupportOnlineBanner: () => null,
  SupportTabPanel: (props: { onOpenTicket: (id: string) => void }) => {
    const { createElement } = require("react") as typeof import("react");
    return createElement("PanelProbe", props);
  },
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAllByType: (type: string) => { props: Record<string, unknown> }[] };
    update: (node: React.ReactElement) => void;
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const { SupportPersonPane } = require("../SupportPersonPane") as typeof import("../SupportPersonPane");
/* eslint-enable @typescript-eslint/no-require-imports */

const element = (focusTicketId: string | null = null): React.ReactElement => (
  <SupportPersonPane
    startNew={false}
    focusTicketId={focusTicketId}
    notices={[]}
    onDismissNotices={() => undefined}
    onToast={() => undefined}
    bottomInset={0}
  />
);

async function mount(focusTicketId: string | null = null): Promise<ReturnType<typeof TestRenderer.create>> {
  let tree!: ReturnType<typeof TestRenderer.create>;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(element(focusTicketId));
  });
  return tree;
}

const openTicket = (tree: ReturnType<typeof TestRenderer.create>, id: string): Promise<void> =>
  TestRenderer.act(async () => {
    (tree.root.findAllByType("PanelProbe")[0].props.onOpenTicket as (id: string) => void)(id);
  });

beforeEach(() => {
  mockPush.mockClear();
  mockLayout.isWideDesktop = false;
  mockTickets.data = [];
});

describe("phone layout: a conversation opens full screen", () => {
  test("(1) tapping a request (or the one just sent) pushes /support/<id>, no inline thread", async () => {
    const tree = await mount();
    await openTicket(tree, "t-123");
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/support/t-123");
    expect(tree.root.findAllByType("ThreadProbe")).toHaveLength(0);
    tree.unmount();
  });

  test("(2) a hand-over from Ari opens that conversation full screen", async () => {
    await mount("t-handover");
    expect(mockPush).toHaveBeenCalledWith("/support/t-handover");
  });

  test("(3) an open conversation no longer auto-opens inline: the request list shows", async () => {
    mockTickets.data = [{ id: "t-open", requester_user_id: "me", status: "open" }];
    const tree = await mount();
    expect(tree.root.findAllByType("ThreadProbe")).toHaveLength(0);
    expect(tree.root.findAllByType("PanelProbe")).toHaveLength(1);
    expect(mockPush).not.toHaveBeenCalled();
    tree.unmount();
  });
});

describe("desktop layout: the thread stays inline", () => {
  beforeEach(() => {
    mockLayout.isWideDesktop = true;
  });

  test("(4) tapping a request renders the thread in the pane and navigates nowhere", async () => {
    const tree = await mount();
    await openTicket(tree, "t-123");
    expect(mockPush).not.toHaveBeenCalled();
    expect(tree.root.findAllByType("ThreadProbe")[0].props.ticketId).toBe("t-123");
    tree.unmount();
  });

  test("(5) an open conversation auto-opens inline", async () => {
    mockTickets.data = [{ id: "t-open", requester_user_id: "me", status: "open" }];
    const tree = await mount();
    expect(tree.root.findAllByType("ThreadProbe")[0].props.ticketId).toBe("t-open");
    tree.unmount();
  });

  test("(6) a hand-over shows inline", async () => {
    const tree = await mount("t-handover");
    expect(mockPush).not.toHaveBeenCalled();
    expect(tree.root.findAllByType("ThreadProbe")[0].props.ticketId).toBe("t-handover");
    tree.unmount();
  });
});
