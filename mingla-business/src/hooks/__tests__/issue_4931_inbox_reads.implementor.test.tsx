/**
 * #4931 with #4943: when the notifications screen reads "From Mingla", "Mingla team"
 * and the older rows that need the host.
 * FAILS-ON-REVERT: `refetchOnMount: "always"` gone and opening shows kept rows; `staleTime: 0`
 * or `refetchOnWindowFocus: "always"` back and a quick return reads again.
 */
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Filter = [name: string, ...args: unknown[]];
const mockReads: string[] = [];
/** Which of the three lists a request asks for; the main list is not one of them. */
const mockListOf = (filters: Filter[]): string => {
  const has = (name: string, column: string, value?: unknown): boolean =>
    filters.some((f) => f[0] === name && f[1] === column && (value === undefined || f[2] === value));
  if (has("eq", "stack", "mingla_news")) return "news";
  if (has("eq", "stack", "mingla_team")) return "team";
  return has("lt", "created_at") ? "older" : "main";
};
// A full first page, so there are older rows to ask for.
const mockMain = Array.from({ length: 100 }, (_, n) => ({
  id: `n${String(n).padStart(3, "0")}`, user_id: "u1", brand_id: null, type: "business.new_follower", title: "t", body: "b",
  data: {}, read_at: null, stack: null, deleted_at: null, in_app_suppressed_at: null,
  created_at: new Date(Date.UTC(2026, 11, 25, 10, 0, 0) - n * 60_000).toISOString(),
}));
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, isAuthReady: true }) }));
jest.mock("../useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: true }) }));
jest.mock("../../components/minglaTeam/teamBadge", () => ({ fetchTeamBadge: async () => ({ staff: true }) }));
jest.mock("../../services/oneSignalService", () => ({ clearNotificationBadge: jest.fn() }));
jest.mock("../../services/supabase", () => {
  const from = (): object => {
    const filters: Filter[] = [];
    const answer = () => {
      const list = mockListOf(filters);
      mockReads.push(list);
      return Promise.resolve({ data: list === "main" ? mockMain : [], error: null });
    };
    const chain: object = new Proxy({}, {
      get: (_t, name: string) => {
        if (name === "then") { const p = answer(); return p.then.bind(p); }
        return (...args: unknown[]) => { filters.push([name, ...args]); return chain; };
      },
    });
    return chain;
  };
  const channel: Record<string, unknown> = {};
  channel.on = () => channel;
  channel.subscribe = () => channel;
  return { supabase: { from, rpc: async () => ({ data: null, error: null }), channel: () => channel, removeChannel: async () => "ok" } };
});

/* eslint-disable import/first */
import { useHostInbox, type HostInbox } from "../useHostInbox";
/* eslint-enable import/first */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => { unmount: () => void };
};

let inbox: HostInbox;
function Probe(): null {
  inbox = useHostInbox("u1", null);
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
const close = async (): Promise<void> => { await act(async () => { tree?.unmount(); tree = null; }); };
const awayFor = async (ms: number): Promise<void> => {
  await act(async () => { focusManager.setFocused(false); });
  await settle(ms);
  await act(async () => { focusManager.setFocused(true); await jest.advanceTimersByTimeAsync(0); });
};
const readSince = (from: number): string[] => mockReads.slice(from).filter((list) => list !== "main").sort();
const ALL = ["news", "older", "team"];

beforeEach(() => {
  jest.useFakeTimers();
  mockReads.length = 0;
  // The app's own default (src/config/queryClient.ts).
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
});
afterEach(async () => {
  await close();
  client.clear();
  focusManager.setFocused(undefined);
  jest.useRealTimers();
});

test("opening always reads all three lists, also right after it was closed", async () => {
  await open();
  expect(readSince(0)).toEqual(ALL);
  await close();
  const from = mockReads.length;
  await settle(1_000);
  await open();
  expect(readSince(from)).toEqual(ALL);
});

test("a return within 30 seconds reads none of them; a later one reads each once", async () => {
  await open();
  const from = mockReads.length;
  await awayFor(10_000);
  await awayFor(10_000);
  expect(readSince(from)).toEqual([]);
  await awayFor(31_000);
  expect(readSince(from)).toEqual(ALL);
});

test("pull to refresh reads at once, however fresh the rows are", async () => {
  await open();
  const from = mockReads.length;
  await act(async () => { await inbox.refresh(); });
  await settle();
  expect(mockReads.slice(from)).toContain("main");
  expect(readSince(from)).toEqual(expect.arrayContaining(["news", "team"]));
});
