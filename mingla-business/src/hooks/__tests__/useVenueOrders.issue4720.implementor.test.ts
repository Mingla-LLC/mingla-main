/* eslint-disable import/first */
/* eslint-disable react-hooks/rules-of-hooks -- the harness invokes the hook
   directly (react-query + AuthContext + supabase mocked), as in
   useVenueOrders.issue1791.test.ts; no React tree is rendered. */
/**
 * Issue #4720 item 2: Orders > New order crashed the Till ("Something broke").
 *
 * Production console: `cannot add postgres_changes callbacks for
 * realtime:venue-orders:<brand>:<venue> after subscribe()`. The Till mounts
 * several users of `useVenueOrders` for the same venue. Supabase's
 * `channel(name)` hands back the EXISTING channel for a repeated topic, and
 * `.on()` on an already-subscribed channel throws.
 *
 * The fake client below copies that real behaviour, so mounting the hook twice
 * for one venue throws again if the per-subscription topic suffix is removed.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const topics = new Map<string, { subscribed: boolean }>();

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isLoading: false, isError: false }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));

jest.mock("../../services/supabase", () => {
  const channel = (name: string) => {
    const state = topics.get(name) ?? { subscribed: false };
    topics.set(name, state);
    const self: Record<string, unknown> = {};
    self.on = () => {
      if (state.subscribed) {
        throw new Error(
          `cannot add \`postgres_changes\` callbacks for realtime:${name} after \`subscribe()\`.`,
        );
      }
      return self;
    };
    self.subscribe = () => {
      state.subscribed = true;
      return self;
    };
    return self;
  };
  return {
    supabase: {
      channel,
      removeChannel: jest.fn(),
      from: jest.fn(),
      functions: { invoke: jest.fn() },
    },
  };
});

jest.mock("react", () => ({
  ...(jest.requireActual("react") as object),
  useEffect: (fn: () => void | (() => void)) => {
    fn();
  },
}));

import { nextVenueOrdersChannelSuffix, useVenueOrders } from "../useVenueOrders";

describe("issue #4720: several Till widgets can watch one venue's orders", () => {
  beforeEach(() => {
    topics.clear();
  });

  test("mounting the hook twice for the same venue does not throw", () => {
    useVenueOrders("brand-1", "venue-1");
    expect(() => useVenueOrders("brand-1", "venue-1")).not.toThrow();
    expect(topics.size).toBe(2);
  });

  test("each topic still names the brand and venue it watches", () => {
    useVenueOrders("brand-1", "venue-1");
    const [topic] = [...topics.keys()];
    expect(topic.startsWith("feed:venue-orders:brand-1:venue-1:")).toBe(true);
  });

  test("suffixes never repeat", () => {
    const seen = new Set(Array.from({ length: 50 }, () => nextVenueOrdersChannelSuffix()));
    expect(seen.size).toBe(50);
  });
});
