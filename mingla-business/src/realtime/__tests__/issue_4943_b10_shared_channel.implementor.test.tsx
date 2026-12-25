// MINGLA-INVARIANT: I-4943-HOST-SHARED-CHANNEL | issue #4943 | however many Host screens show Brand groups or customer enquiries, each list has ONE live channel per person and ONE refresh per burst of changes.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockAuth = { ready: true };
const mockListGroups = jest.fn();
const mockListEnquiries = jest.fn();
const mockChannel = jest.fn();
const mockRemoveChannel = jest.fn(() => Promise.resolve("ok"));
const mockHandlers: Array<() => void> = [];

jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "host-1" }, isAuthReady: mockAuth.ready }),
}));
jest.mock("../../services/brandGroupsService", () => ({
  listBrandGroups: () => mockListGroups(),
  setBrandGroupMuted: jest.fn(),
}));
jest.mock("../../services/brandEnquiryList", () => ({
  listBrandEnquiries: (...args: unknown[]) => mockListEnquiries(...args),
}));
jest.mock("../../services/supabase", () => ({
  supabase: {
    channel: (topic: string) => {
      mockChannel(topic);
      const channel = {
        on: (_kind: string, _filter: unknown, handler: () => void) => {
          mockHandlers.push(handler);
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
    removeChannel: () => mockRemoveChannel(),
  },
}));

/* eslint-disable import/first */
import { useBrandEnquiries } from "../../hooks/useBrandEnquiries";
import { useBrandGroups } from "../../hooks/useBrandGroups";
import { SHARED_CHANNEL_FLUSH_MS } from "../sharedTableChannel";
/* eslint-enable import/first */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => { unmount: () => void };
};

type Groups = ReturnType<typeof useBrandGroups>;
let latest: Groups;
const GroupsProbe = (): null => {
  latest = useBrandGroups();
  return null;
};
const EnquiriesProbe = ({ filter, brandId }: { filter: "open" | "resolved"; brandId?: string }): null => {
  useBrandEnquiries(filter, { brandId });
  return null;
};

const settle = async (): Promise<void> => {
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
};
const burst = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) for (const handler of mockHandlers) handler();
    await jest.advanceTimersByTimeAsync(SHARED_CHANNEL_FLUSH_MS);
  });
  await settle();
};
const newClient = (): QueryClient => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
const mount = async (node: React.ReactElement, client = newClient()): Promise<{ unmount: () => void }> => {
  let tree!: { unmount: () => void };
  await act(async () => {
    tree = create(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  await settle();
  return tree;
};

beforeEach(() => {
  jest.useFakeTimers();
  mockHandlers.length = 0;
  for (const mock of [mockListGroups, mockListEnquiries, mockChannel, mockRemoveChannel]) mock.mockClear();
  mockListGroups.mockResolvedValue({ groups: [], error: null });
  mockListEnquiries.mockResolvedValue({ items: [], counts: {} });
});
afterEach(() => { mockAuth.ready = true; jest.useRealTimers(); });

test("four enquiry mounts share one channel, and a burst refreshes each list once", async () => {
  const tree = await mount(
    <>
      <EnquiriesProbe filter="open" />
      <EnquiriesProbe filter="open" />
      <EnquiriesProbe filter="open" brandId="b1" />
      <EnquiriesProbe filter="resolved" />
    </>,
  );
  expect(mockChannel).toHaveBeenCalledTimes(1);
  expect(mockListEnquiries).toHaveBeenCalledTimes(3); // three different lists
  await burst();
  expect(mockListEnquiries).toHaveBeenCalledTimes(6);
  await act(async () => { tree.unmount(); });
  expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
});

test("four Brand group mounts share one read and one channel, and a burst re-reads once", async () => {
  const tree = await mount(<><GroupsProbe /><GroupsProbe /><GroupsProbe /><GroupsProbe /></>);
  expect(mockListGroups).toHaveBeenCalledTimes(1);
  expect(mockChannel).toHaveBeenCalledTimes(1);
  await burst();
  expect(mockListGroups).toHaveBeenCalledTimes(2);
  await act(async () => { tree.unmount(); });
  expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
});

const holdReads = (): Array<(names: string[]) => void> => {
  const finish: Array<(names: string[]) => void> = [];
  mockListGroups.mockImplementation(() => new Promise((resolve) => {
    finish.push((names) => resolve({ groups: names.map((conversation_id) => ({ conversation_id, unread_count: 0 })), error: null }));
  }));
  return finish;
};
const shown = (): string[] => latest.groups.map((group) => group.conversation_id);

test("a refresh asked for during a read shows a read that started after it (it must see the caller's write)", async () => {
  const tree = await mount(<GroupsProbe />);
  const finish = holdReads();
  await act(async () => { void latest.refresh(); await jest.advanceTimersByTimeAsync(0); });
  let done = false;
  await act(async () => { void latest.refresh().then(() => { done = true; }); await jest.advanceTimersByTimeAsync(0); });
  expect(finish).toHaveLength(2);
  await act(async () => { finish[0](["before the write"]); await jest.advanceTimersByTimeAsync(0); });
  expect(done).toBe(false);
  expect(shown()).toEqual([]);
  await act(async () => { finish[1](["after the write"]); await jest.advanceTimersByTimeAsync(0); });
  expect(done).toBe(true);
  expect(shown()).toEqual(["after the write"]);
  await act(async () => { tree.unmount(); });
});

test("a change that lands during a read is not missed", async () => {
  const tree = await mount(<><GroupsProbe /><GroupsProbe /></>);
  const finish = holdReads();
  await act(async () => { void latest.refresh(); await jest.advanceTimersByTimeAsync(0); });
  await burst();
  expect(finish).toHaveLength(2); // one more read for the whole burst
  await act(async () => { finish[1](["new"]); finish[0](["old"]); await jest.advanceTimersByTimeAsync(0); });
  expect(shown()).toEqual(["new"]);
  await act(async () => { tree.unmount(); });
});

test("a screen opened long after the last read shows loading until its own read finishes", async () => {
  const client = newClient();
  const first = await mount(<GroupsProbe />, client);
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
  let finish!: () => void;
  mockListGroups.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ groups: [], error: null });
  }));
  const second = await mount(<GroupsProbe />, client);
  expect(latest.loading).toBe(true);
  await act(async () => { finish(); await jest.advanceTimersByTimeAsync(0); });
  expect(latest.loading).toBe(false);
  await act(async () => { first.unmount(); second.unmount(); });
});

test("Brand groups wait for the restored session, so a signed-out read is never cached", async () => {
  mockAuth.ready = false;
  const tree = await mount(<GroupsProbe />);
  await act(async () => { await latest.refresh(); });
  expect(mockListGroups).not.toHaveBeenCalled();
  expect(latest.loading).toBe(true);
  await act(async () => { tree.unmount(); });
});
