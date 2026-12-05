/* eslint-disable import/first -- auth and the stops service must be controlled before importing the hook. */
/**
 * issue #3281 3e rework (tester P1-1) — the "I'll send it" stops read waits
 * for sign-in readiness and is keyed by the signed-in user.
 *
 *   READY   before isAuthReady (or with no user) the read never runs, and the
 *           result reads as loading, not as "no meeting point needed".
 *   USER    the query key carries the user, so one account's cached answer is
 *           never served to another account on the same device.
 *   ERROR   a failed read is an error (callers show a retry), never cached as
 *           an empty list.
 *
 * FAILS-ON-REVERT: drop `isAuthReady &&` from `enabled` (READY red); drop the
 * userId from meetingPointKeys.hostSendsStops (USER red); make the service
 * swallow its error into [] (ERROR red).
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider, type UseQueryResult } from "@tanstack/react-query";

let auth: { isAuthReady: boolean; user: { id: string } | null } = {
  isAuthReady: false,
  user: null,
};
type StopsResult = { data: unknown; error: { message: string } | null };
const mockSelect = jest.fn<(eventId: string) => Promise<StopsResult>>();

jest.mock("../../context/AuthContext", () => ({ useAuth: () => auth }));
jest.mock("../../services/supabase", () => ({
  supabase: {
    from: () => {
      let eventId = "";
      const chain = {
        select: () => chain,
        eq: (column: string, value: string) => {
          if (column === "event_id") eventId = value;
          return chain;
        },
        order: () => mockSelect(eventId),
      };
      return chain;
    },
  },
}));

import { meetingPointKeys, useHostSendsStops, type HostSendsStop } from "../useMeetingPointStops";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TR = require("react-test-renderer") as {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => {
    unmount: () => void;
    update: (node: React.ReactElement) => void;
  };
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let latest: UseQueryResult<HostSendsStop[]> | null = null;
const Probe: React.FC<{ eventId: string }> = ({ eventId }) => {
  latest = useHostSendsStops(eventId, true);
  return null;
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await TR.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

describe("#3281 3e useHostSendsStops waits for sign-in and is keyed by the user", () => {
  let client: QueryClient;
  let root: ReturnType<typeof TR.create> | null = null;
  const mount = async (): Promise<void> => {
    await TR.act(async () => {
      root = TR.create(
        <QueryClientProvider client={client}>
          <Probe eventId="ev-3281" />
        </QueryClientProvider>,
      );
    });
    await flush();
  };
  const rerender = async (): Promise<void> => {
    await TR.act(async () => {
      root?.update(
        <QueryClientProvider client={client}>
          <Probe eventId="ev-3281" />
        </QueryClientProvider>,
      );
    });
    await flush();
  };

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockSelect.mockReset();
    mockSelect.mockResolvedValue({
      data: [{ id: "s2", stop_order: 1, place_name: "Boat to Tarkwa Bay" }],
      error: null,
    });
    auth = { isAuthReady: false, user: null };
    latest = null;
  });
  afterEach(async () => {
    await TR.act(async () => {
      root?.unmount();
    });
    root = null;
    client.clear();
  });

  test("READY: no read before sign-in is ready; it reads as loading, not empty", async () => {
    auth = { isAuthReady: false, user: { id: "host-a" } };
    await mount();
    expect(mockSelect).not.toHaveBeenCalled();
    expect(latest?.data).toBeUndefined();
    expect(latest?.isPending).toBe(true);

    auth = { isAuthReady: true, user: { id: "host-a" } };
    await rerender();
    expect(mockSelect).toHaveBeenCalledWith("ev-3281");
    expect(latest?.data).toEqual([{ id: "s2", stopOrder: 1, placeName: "Boat to Tarkwa Bay" }]);
  });

  test("USER: the key carries the user, so another account reads for itself", async () => {
    expect(meetingPointKeys.hostSendsStops("ev-3281", "host-a")).toEqual([
      "meeting-point",
      "host-sends-stops",
      "ev-3281",
      "host-a",
    ]);
    auth = { isAuthReady: true, user: { id: "host-a" } };
    await mount();
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(meetingPointKeys.hostSendsStops("ev-3281", "host-a"))).toHaveLength(1);

    mockSelect.mockResolvedValue({ data: [], error: null });
    auth = { isAuthReady: true, user: { id: "host-b" } };
    await rerender();
    expect(mockSelect).toHaveBeenCalledTimes(2);
    expect(latest?.data).toEqual([]);
    expect(client.getQueryData(meetingPointKeys.hostSendsStops("ev-3281", "host-a"))).toHaveLength(1);
  });

  test("ERROR: a failed read is an error, never an empty list", async () => {
    mockSelect.mockResolvedValue({ data: null, error: { message: "permission denied" } });
    auth = { isAuthReady: true, user: { id: "host-a" } };
    await mount();
    expect(latest?.isError).toBe(true);
    expect(latest?.data).toBeUndefined();
  });
});
