/* eslint-disable import/first */
/**
 * #4677 rework (tester P3-4) — the notifications list follows the brand
 * picked in the top bar, like the bell.
 *
 * Before: the bell counted the selected brand's alerts (plus Mingla-wide
 * ones), but the list behind it showed every brand, and "Mark all read" /
 * "Clear read" acted on every brand's rows too.
 *
 * Asserts (one scope rule, `notificationInBrandScope`):
 *   1. with a brand, the list = that brand's rows + brand_id null rows; the
 *      unread count is the same number the bell shows;
 *   2. Mingla-wide rows (brand_id null) show on EVERY brand, in list and count;
 *   3. "Mark all read" / "Clear read" touch only the rows that list shows
 *      (`.in("id", …)`), in the cache and on the server;
 *   4. no brand argument keeps the old every-row behaviour.
 *
 * Same node-env hook pattern as useBusinessNotificationsInbox.test.ts.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient } from "@tanstack/react-query";

const queryClient = new QueryClient();
let mockQueryData: ReadonlyArray<Record<string, unknown>> = [];

/** A recording, awaitable PostgREST builder. */
const calls: Array<[string, unknown[]]> = [];
const builder = (): Record<string, unknown> => {
  const b: Record<string, unknown> = {};
  for (const m of ["update", "eq", "is", "not", "or", "in"]) {
    b[m] = (...args: unknown[]) => {
      calls.push([m, args]);
      return b;
    };
  }
  b.then = (resolve: (v: { error: null }) => void) => resolve({ error: null });
  return b;
};

jest.mock("../../services/supabase", () => ({
  supabase: {
    from: jest.fn(() => builder()),
    channel: jest.fn(() => ({ on: jest.fn().mockReturnThis(), subscribe: jest.fn() })),
    removeChannel: jest.fn(),
  },
}));
jest.mock("../../services/oneSignalService", () => ({ clearNotificationBadge: jest.fn() }));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "u1" }, session: { access_token: "t" }, loading: false }),
}));
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return { ...actual, useEffect: jest.fn(), useMemo: (fn: () => unknown) => fn(), useCallback: (fn: unknown) => fn };
});
jest.mock("@tanstack/react-query", () => {
  const actual = jest.requireActual<typeof import("@tanstack/react-query")>("@tanstack/react-query");
  return {
    ...actual,
    useQueryClient: () => queryClient,
    useMutation: (config: { mutationFn: (id: string) => Promise<void> }) => ({
      mutateAsync: (id: string) => config.mutationFn(id),
    }),
    useQuery: () => ({ data: mockQueryData }),
  };
});

import { businessNotificationKeys, useBusinessNotificationsInbox } from "../useBusinessNotifications";
import { brandScopedUnreadCount } from "../../utils/brandEnquiryWaiting";

const USER = "user-1";
const HARMATTAN = "brand-harmattan-club";
const LANTERN = "brand-lantern-room";
const READ = "2026-11-30T10:00:00.000Z";
const row = (id: string, brand_id: string | null, read_at: string | null) => ({
  id,
  user_id: USER,
  brand_id,
  type: brand_id === null ? "stripe.payout_paid" : "business.order_paid",
  title: "t",
  body: "b",
  deep_link: null,
  read_at,
  created_at: READ,
});
const ROWS = [
  row("h1", HARMATTAN, null),
  row("h2", HARMATTAN, READ),
  row("l1", LANTERN, null),
  row("l2", LANTERN, READ),
  row("m1", null, null), // Mingla-wide
  row("m2", null, READ),
];

const cached = () =>
  queryClient.getQueryData<ReadonlyArray<{ id: string; read_at: string | null }>>(
    businessNotificationKeys.all(USER),
  ) ?? [];

beforeEach(() => {
  queryClient.clear();
  calls.length = 0;
  mockQueryData = ROWS;
  queryClient.setQueryData(businessNotificationKeys.all(USER), ROWS);
});

describe("#4677 the notifications list follows the selected brand", () => {
  test("the list is that brand's alerts plus Mingla-wide ones; the count matches the bell", () => {
    const h = useBusinessNotificationsInbox(USER, HARMATTAN);
    expect(h.notifications.map((n) => n.id)).toEqual(["h1", "h2", "m1", "m2"]);
    expect(h.unreadCount).toBe(2);
    expect(h.unreadCount).toBe(brandScopedUnreadCount(ROWS, HARMATTAN));
    const l = useBusinessNotificationsInbox(USER, LANTERN);
    expect(l.notifications.map((n) => n.id)).toEqual(["l1", "l2", "m1", "m2"]);
    expect(l.unreadCount).toBe(brandScopedUnreadCount(ROWS, LANTERN));
  });

  test("no brand selected: Mingla-wide alerts only", () => {
    const none = useBusinessNotificationsInbox(USER, null);
    expect(none.notifications.map((n) => n.id)).toEqual(["m1", "m2"]);
    expect(none.unreadCount).toBe(1);
  });

  test("Mark all read touches only the rows this brand's list shows", async () => {
    await useBusinessNotificationsInbox(USER, HARMATTAN).markAllAsRead();
    const byId = Object.fromEntries(cached().map((n) => [n.id, n.read_at]));
    expect(byId.h1).not.toBeNull();
    expect(byId.m1).not.toBeNull();
    expect(byId.l1).toBeNull(); // Lantern Room's alert is still unread
    expect(calls).toContainEqual(["in", ["id", ["h1", "m1"]]]);
  });

  test("Clear read removes only this brand's read rows (and Mingla-wide read ones)", async () => {
    await useBusinessNotificationsInbox(USER, LANTERN).clearRead();
    expect(cached().map((n) => n.id).sort()).toEqual(["h1", "h2", "l1", "m1"]);
    expect(calls).toContainEqual(["in", ["id", ["l2", "m2"]]]);
  });

  test("without a brand argument every row is listed and acted on (old behaviour)", async () => {
    const all = useBusinessNotificationsInbox(USER);
    expect(all.notifications).toHaveLength(6);
    expect(all.unreadCount).toBe(3);
    await all.markAllAsRead();
    expect(cached().every((n) => n.read_at !== null)).toBe(true);
    expect(calls.some(([m]) => m === "in")).toBe(false);
  });
});
