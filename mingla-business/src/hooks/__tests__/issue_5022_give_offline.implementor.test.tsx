/**
 * @jest-environment node
 *
 * #5022 — giving or moving a table with no connection fails there and then and
 * is never sent later. The real query client and the real database client run
 * here; only the network under them is a stand-in.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

const mockSent: string[] = [];
let mockDown: string | null = null;
jest.mock("../../services/supabase", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createClient } = require("@supabase/supabase-js") as typeof import("@supabase/supabase-js");
  return {
    supabase: createClient("https://db.test", "anon", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input: unknown) => {
          if (mockDown !== null) throw new TypeError(mockDown);
          const url = String(input);
          mockSent.push(url.includes("/rpc/") ? "assign" : "version");
          return new Response(JSON.stringify(url.includes("/rpc/") ? { version: 8 } : [{ version: 7 }]), {
            status: 200, headers: { "content-type": "application/json" },
          });
        },
      },
    }),
  };
});
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));

/* eslint-disable import/first */
import { floorErrorCopy } from "../../components/venue/features/floor/floorModel";
import { useAssignTable } from "../useVenueTables";
/* eslint-enable import/first */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): { unmount(): void }; act(cb: () => Promise<void> | void): Promise<void> };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OFFLINE = "You're offline or the connection dropped. Your changes are still here, so try again.";
let assign: ReturnType<typeof useAssignTable>;
let tree: { unmount(): void };
let client: QueryClient;
const Probe = (): null => { assign = useAssignTable("b1", "v1"); return null; };
const wait = (ms: number): Promise<void> => TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  jest.useFakeTimers();
  mockSent.length = 0;
  client = new QueryClient({ defaultOptions: { mutations: { retry: 0 } } });
  await TestRenderer.act(() => { tree = TestRenderer.create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>); });
});
afterEach(async () => {
  mockDown = null;
  onlineManager.setOnline(true);
  await TestRenderer.act(() => tree.unmount());
  client.clear();
  jest.useRealTimers();
});

const start = async (expectedVersion: number | null): Promise<string[]> => {
  const said: string[] = [];
  await TestRenderer.act(() => {
    assign.mutateAsync({ reservationId: "r1", tableIds: ["t9"], expectedVersion }).then(
      () => said.push("done"),
      (e: { code: string }) => said.push(floorErrorCopy(e.code)),
    );
  });
  await wait(50);
  return said;
};

test.each<[string, number | null]>([["Give", 3], ["Move", null]])("#5022 %s with no connection says so at once and is never sent", async (_name, version) => {
  mockDown = "Failed to fetch";
  onlineManager.setOnline(false);
  const said = await start(version);
  expect(said).toEqual([OFFLINE]);
  expect(assign.isPending).toBe(false);
  mockDown = null;
  await TestRenderer.act(() => onlineManager.setOnline(true));
  await wait(60_000);
  expect(mockSent).toEqual([]);
  expect(said).toEqual([OFFLINE]);
});

test.each(["Failed to fetch", "Network request failed", "NetworkError when attempting to fetch resource.", "Load failed"])(
  "#5022 every browser's and phone's own words for no connection read as offline: %s", async (words) => {
    mockDown = words;
    expect(await start(3)).toEqual([OFFLINE]);
  },
);

test("#5022 with a connection, Move still reads the version and is sent once", async () => {
  expect(await start(null)).toEqual(["done"]);
  expect(mockSent).toEqual(["version", "assign"]);
});
