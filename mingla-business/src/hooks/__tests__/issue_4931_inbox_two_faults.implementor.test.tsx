/**
 * #4931: "Mingla team" is for people on the team only, and a request answered on another device or by
 * a teammate leaves "Needs you" in a list that is already open.
 * FAILS-ON-REVERT: the support row counted as staff again shows the row to someone who is not on the
 * team; a live change that does not ask inbox_open_v1 leaves the answered request waiting.
 */
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Row = Record<string, unknown> & { id: string };
let mockRows: Row[] = [];
let mockOpen: string[] = [];
let mockAsks = 0;
let mockOnTeam = true;
const row = (over: Partial<Row>): Row => ({
  id: "ask", user_id: "u1", brand_id: "b1", type: "business.rsvp_approval_requested", title: "RSVP to approve", body: "Ada asked to join Supper",
  short_line: "Waiting for your approval", picture_url: null, deep_link: null, data: { eventId: "e1" }, read_at: null, stack: null,
  deleted_at: null, in_app_suppressed_at: null, created_at: "2026-12-28T10:00:00Z", ...over,
});

jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, isAuthReady: true }) }));
// Support access is a row of its own, and it is on throughout.
jest.mock("../useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: true }) }));
jest.mock("../../components/minglaTeam/teamBadge", () => ({ fetchTeamBadge: async () => ({ staff: mockOnTeam }) }));
jest.mock("../../services/oneSignalService", () => ({ clearNotificationBadge: jest.fn() }));
jest.mock("../../services/postHogService", () => ({ postHogService: { capture: jest.fn() } }));
jest.mock("../../services/supabase", () => {
  const from = (): object => {
    let stack: unknown = null;
    const chain: object = new Proxy({}, {
      get: (_t, name: string) => {
        if (name === "then") {
          const p = Promise.resolve({ data: mockRows.filter((r) => r.stack === stack), error: null });
          return p.then.bind(p);
        }
        return (...args: unknown[]) => { if (name === "eq" && args[0] === "stack") stack = args[1]; return chain; };
      },
    });
    return chain;
  };
  const channel: Record<string, unknown> = {};
  channel.on = () => channel;
  channel.subscribe = () => channel;
  const rpc = async (name: string): Promise<object> => {
    if (name !== "inbox_open_v1") return { data: null, error: null };
    mockAsks += 1;
    return { data: { open: mockOpen, done: [] }, error: null };
  };
  return { supabase: { from, rpc, channel: () => channel, removeChannel: async () => "ok" } };
});

/* eslint-disable import/first */
import { buildSections } from "../../components/notifications/hostItems";
import { patchRows } from "../../utils/businessInboxLive";
import { useHostInbox, type HostInbox } from "../useHostInbox";
/* eslint-enable import/first */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => { unmount: () => void };
};

let inbox: HostInbox;
function Probe(): null {
  inbox = useHostInbox("u1", "b1");
  return null;
}
let client: QueryClient;
let tree: { unmount: () => void } | null = null;
const settle = (ms = 0): Promise<void> => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const open = async (): Promise<void> => {
  await act(async () => { tree = create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>); });
  await settle();
  await settle();
};
const live = async (...rows: Row[]): Promise<void> => {
  await act(async () => patchRows(client, "u1", rows as never[]));
  await settle(100);
  await settle(20);
};
const needsYou = (): string[] =>
  (buildSections({
    rows: inbox.rows, news: [], team: [], waiting: inbox.waiting, kept: new Set(), brandName: null, brandId: "b1",
    now: new Date("2026-12-28T11:00:00Z"),
  }).find((s) => s.key === "needs")?.items ?? []).map((i) => i.id);

beforeEach(() => {
  jest.useFakeTimers();
  mockAsks = 0;
  mockOnTeam = true;
  mockRows = [];
  mockOpen = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); tree = null; });
  client.clear();
  focusManager.setFocused(undefined);
  jest.useRealTimers();
});

describe("Mingla team", () => {
  const alert = row({ id: "team", type: "business.support_new_ticket", stack: "mingla_team", data: {} });

  test("support staff on the team have the row; someone who is not on the team does not", async () => {
    mockRows = [alert];
    await open();
    expect(inbox.team.map((n) => n.id)).toEqual(["team"]);
    await act(async () => { tree?.unmount(); });
    client.clear();
    mockOnTeam = false;
    await open();
    expect(inbox.team).toEqual([]);
  });

  test("the row leaves an open list when they come back to the app after leaving the team", async () => {
    mockRows = [alert];
    await open();
    expect(inbox.team).toHaveLength(1);
    mockOnTeam = false;
    await act(async () => { focusManager.setFocused(false); });
    await settle(31_000);
    await act(async () => { focusManager.setFocused(true); });
    await settle();
    expect(inbox.team).toEqual([]);
  });
});

describe("a request answered somewhere else", () => {
  // As rsvp_asks_follow_v1 settles it.
  const settled = row({ read_at: "2026-12-28T10:05:00Z", short_line: null, data: { eventId: "e1", settled: "Waiting for your approval" } });

  test("leaves Needs you in the open list, and the answer is asked for once though the change comes on both live paths", async () => {
    mockRows = [row({})];
    mockOpen = ["ask"];
    await open();
    expect(needsYou()).toEqual(["ask"]);
    const before = mockAsks;
    mockOpen = [];
    await live(settled);
    await live(settled);
    expect(needsYou()).toEqual([]);
    expect(inbox.unreadCount).toBe(0);
    expect(mockAsks - before).toBe(1);
  });

  test("comes back when the guest asks again", async () => {
    mockRows = [settled];
    await open();
    expect(needsYou()).toEqual([]);
    mockOpen = ["ask"];
    await live(row({ read_at: "2026-12-28T10:05:00Z" }));
    expect(needsYou()).toEqual(["ask"]);
  });

  test("one of several guests answered: the alert stays", async () => {
    mockRows = [row({ data: { eventId: "e1", count: 2 } })];
    mockOpen = ["ask"];
    await open();
    await live(row({ data: { eventId: "e1", count: 2 }, title: "RSVP to approve " }));
    expect(needsYou()).toEqual(["ask"]);
  });

  test("a row that was only read asks the server nothing", async () => {
    mockRows = [row({})];
    mockOpen = ["ask"];
    await open();
    const before = mockAsks;
    await live(row({ read_at: "2026-12-28T10:05:00Z" }));
    expect(mockAsks).toBe(before);
    expect(needsYou()).toEqual(["ask"]);
  });

  test("many rows brought back on another device are one ask", async () => {
    await open();
    const before = mockAsks;
    const back = Array.from({ length: 20 }, (_, n) => row({ id: `r${n}` }));
    mockOpen = back.map((r) => r.id);
    await act(async () => { for (const one of back) patchRows(client, "u1", [one] as never[]); });
    await settle(100);
    await settle(20);
    expect(mockAsks - before).toBe(1);
    expect(needsYou()).toHaveLength(20);
  });
});
