// MINGLA-INVARIANT: I-4943-HOST-SHARED-CHANNEL | issue #4943 | however many Host screens show Brand groups or customer enquiries, each list has ONE live channel per person and ONE refresh per burst of changes.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockListGroups = jest.fn();
const mockListEnquiries = jest.fn();
const mockChannel = jest.fn();
const mockRemoveChannel = jest.fn(() => Promise.resolve("ok"));
const mockHandlers: Array<() => void> = [];

jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "host-1" }, isAuthReady: true }),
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
const mount = async (node: React.ReactElement): Promise<{ unmount: () => void }> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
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
afterEach(() => { jest.useRealTimers(); });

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

test("a refresh asked for during a read runs one more read after it (it must see the caller's write)", async () => {
  const tree = await mount(<GroupsProbe />);
  const finish: Array<() => void> = [];
  mockListGroups.mockImplementation(() => new Promise((resolve) => {
    finish.push(() => resolve({ groups: [], error: null }));
  }));
  let done = 0;
  await act(async () => {
    for (let i = 0; i < 3; i += 1) void latest.refresh().then(() => { done += 1; });
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(mockListGroups).toHaveBeenCalledTimes(2); // the mount's and the first refresh
  await act(async () => { finish[0](); await jest.advanceTimersByTimeAsync(0); });
  expect(done).toBe(1);
  expect(mockListGroups).toHaveBeenCalledTimes(3);
  await act(async () => { finish[1](); await jest.advanceTimersByTimeAsync(0); });
  expect(done).toBe(3);
  expect(mockListGroups).toHaveBeenCalledTimes(3);
  await act(async () => { tree.unmount(); });
});

test("a change that lands during a read is not missed", async () => {
  const tree = await mount(<><GroupsProbe /><GroupsProbe /></>);
  let finish!: () => void;
  mockListGroups.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ groups: [], error: null });
  }));
  await act(async () => { void latest.refresh(); await jest.advanceTimersByTimeAsync(0); });
  await burst();
  expect(mockListGroups).toHaveBeenCalledTimes(2);
  await act(async () => { finish(); await jest.advanceTimersByTimeAsync(0); });
  expect(mockListGroups).toHaveBeenCalledTimes(3);
  await act(async () => { tree.unmount(); });
});

test("a screen opened long after the last read shows loading until its own read finishes", async () => {
  const first = await mount(<GroupsProbe />);
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
  let finish!: () => void;
  mockListGroups.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ groups: [], error: null });
  }));
  const second = await mount(<GroupsProbe />);
  expect(latest.loading).toBe(true);
  await act(async () => { finish(); await jest.advanceTimersByTimeAsync(0); });
  expect(latest.loading).toBe(false);
  await act(async () => { first.unmount(); second.unmount(); });
});
