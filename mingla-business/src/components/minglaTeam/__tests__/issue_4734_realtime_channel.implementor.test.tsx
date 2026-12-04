/**
 * #4734 — two mounted team screens must never share a realtime channel.
 * The mock mirrors supabase-js: channel(name) returns the SAME already-subscribed
 * object for a repeated topic, and `.on` after subscribe throws.
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type MockChannel = { topic: string; subscribed: boolean; on: jest.Mock; subscribe: jest.Mock };
const mockRegistry = new Map<string, MockChannel>();
const mockRemoved: string[] = [];
const mockTopics: string[] = [];

jest.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) } }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useInfiniteQuery: jest.fn(),
  useQuery: jest.fn(),
}));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
jest.mock("../../../hooks/useBusinessNotifications", () => ({ teamChatKey: (...a: string[]) => ["team", ...a] }));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    channel: (name: string) => {
      mockTopics.push(name);
      const existing = mockRegistry.get(name);
      if (existing) return existing;
      const ch: MockChannel = { topic: name, subscribed: false, on: jest.fn(), subscribe: jest.fn() };
      ch.on.mockImplementation(() => {
        if (ch.subscribed) throw new Error(`cannot add \`postgres_changes\` callbacks for realtime:${name} after \`subscribe()\`.`);
        return ch;
      });
      ch.subscribe.mockImplementation(() => {
        ch.subscribed = true;
        return ch;
      });
      mockRegistry.set(name, ch);
      return ch;
    },
    removeChannel: (ch: MockChannel) => {
      mockRemoved.push(ch.topic);
      mockRegistry.delete(ch.topic);
    },
  },
}));
jest.mock("../../../services/minglaTeamService", () => ({}), { virtual: true });

// eslint-disable-next-line import/first
import { useTeamRealtime } from "../useTeamChat";

type Tree = { unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (fn: () => void) => void;
};
const act = TestRenderer.act;

function Probe({ userId, threadId }: { userId: string; threadId: string | null }): null {
  useTeamRealtime(userId, threadId, true);
  return null;
}

beforeEach(() => {
  mockRegistry.clear();
  mockRemoved.length = 0;
  mockTopics.length = 0;
});

describe("#4734 team realtime channels are per instance", () => {
  it.each([
    ["two chat lists for the same user", null],
    ["two screens on the same thread", "thread-1"],
  ])("%s do not throw and use distinct topics", (_label, threadId) => {
    let a!: Tree;
    let b!: Tree;
    expect(() => {
      act(() => {
        a = TestRenderer.create(<Probe userId="u1" threadId={threadId} />);
      });
      act(() => {
        b = TestRenderer.create(<Probe userId="u1" threadId={threadId} />);
      });
    }).not.toThrow();
    expect(mockTopics).toHaveLength(2);
    expect(new Set(mockTopics).size).toBe(2);
    const [first, second] = mockTopics;
    act(() => a.unmount());
    expect(mockRemoved).toEqual([first]);
    act(() => b.unmount());
    expect(mockRemoved).toEqual([first, second]);
    expect(mockRegistry.size).toBe(0);
  });
});
