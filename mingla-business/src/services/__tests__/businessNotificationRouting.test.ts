/* eslint-disable import/first */
/**
 * META-ORCH-1074 Sub-B — happy-path regression for the business push
 * deep-link routing map (`resolveBusinessNavTarget` + `parseBusinessDeepLink`
 * + `processBusinessNotification`).
 *
 * Asserts each of the 11 v1 types (plus the stripe.* set) resolves its
 * `mingla-business://…` deep_link / type to the correct expo-router path, and
 * that a tap while authenticated marks the row read + navigates, while a tap
 * while unauthenticated stashes the target instead of navigating.
 *
 * # Fails-on-revert
 * Revert `businessNotificationRouting.ts` (delete it) → module resolution
 * error → every case RED. Break the routing switch (e.g. point payments at
 * `/event/...`) → the per-type assertions go RED.
 *
 * Append-only post-merge (historical; append-only CI gate retired under #4127).
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

// Stub the current-brand store so id-less targets (payments) resolve.
let mockBrandId: string | null = "brand-123";
jest.mock("../../store/currentBrandStore", () => ({
  useCurrentBrandStore: {
    getState: () => ({ currentBrandId: mockBrandId }),
  },
}));

// Capture the fire-and-forget mark-clicked UPDATE chain.
// #1062 [biz-jest-residual-burndown] Wave 1 / B3c [TEST-MOD-APPROVED ORCH-1062] —
// the SUT now chains `.select("id")` after `.eq(...)` (I-PROPOSED-I: the update
// returns affected rows so a 0-row / RLS-blocked write is surfaced, never silently
// swallowed — businessNotificationRouting.ts:191). The eq result must therefore
// expose a thenable `.select()` resolving to a 1-row payload. Plumbing only — the
// updateFn / updateEq spy assertions below are unchanged.
const updateEq = jest.fn(() => ({
  select: () => ({
    then: (cb: (r: { data: { id: string }[]; error: null }) => void) =>
      cb({ data: [{ id: "n" }], error: null }),
  }),
  then: (cb: () => void) => cb(),
}));
const updateFn = jest.fn(() => ({ eq: updateEq }));
// #4931: reading goes through the inbox function, not a direct write.
const rpcFn = jest.fn((_name: string, _args: unknown) => Promise.resolve({ data: ["n"], error: null }));
jest.mock("../supabase", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => rpcFn(name, args),
    from: jest.fn(() => ({ update: updateFn })),
  },
}));

const trackFn = jest.fn();
jest.mock("../mixpanelService", () => ({
  mixpanelService: { track: trackFn },
}));

// expo-router is only used as a type in the SUT; stub to satisfy the import.
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

import {
  type BusinessPushData,
  parseBusinessDeepLink,
  processBusinessNotification,
  resolveBusinessNavTarget,
} from "../businessNotificationRouting";

beforeEach(() => {
  mockBrandId = "brand-123";
  updateFn.mockClear();
  rpcFn.mockClear();
  updateEq.mockClear();
  trackFn.mockClear();
});

describe("parseBusinessDeepLink", () => {
  test("event → /event/{id}", () => {
    expect(parseBusinessDeepLink("mingla-business://event/evt-1")).toBe(
      "/event/evt-1",
    );
  });
  test("payments → current brand payments", () => {
    expect(parseBusinessDeepLink("mingla-business://payments")).toBe(
      "/brand/brand-123/payments",
    );
  });
  test("payments with no brand → account fallback", () => {
    mockBrandId = null;
    expect(parseBusinessDeepLink("mingla-business://payments")).toBe(
      "/(tabs)/account",
    );
  });
  test("brand listing + team", () => {
    expect(parseBusinessDeepLink("mingla-business://brand/b-9/listing")).toBe(
      "/brand/b-9/listing",
    );
    expect(parseBusinessDeepLink("mingla-business://brand/b-9/team")).toBe(
      "/brand/b-9/team",
    );
  });
  test("non-mingla scheme → null", () => {
    expect(parseBusinessDeepLink("https://example.com")).toBeNull();
  });

  // [TEST-MOD-APPROVED #3720] Push and bell must share the exact Community target.
  // #4931: messages from Mingla live in the notifications list, so an announcement
  // opens there and the retired roadmap opens the list.
  test("Community announcement and roadmap land on the intended content", () => {
    expect(
      parseBusinessDeepLink(
        "mingla-business://community/announcement/a3720000-0000-4000-8000-000000000001",
      ),
    ).toBe(
      "/notifications?update=a3720000-0000-4000-8000-000000000001",
    );
    expect(parseBusinessDeepLink("mingla-business://community/roadmap")).toBe(
      "/notifications",
    );
  });

  // ORCH-1082 Gap 15 + 17b — happy-path FAILS-on-revert cases. Reverting the
  // `payments` sub-branch makes brand/{id}/payments/onboard fall through to
  // `/brand/{id}` (RED); reverting the `partner` head case makes
  // partner/earnings return null (RED).
  describe("ORCH-1082 residual routing", () => {
    test("Gap 15: brand payments/onboard → onboarding screen", () => {
      expect(
        parseBusinessDeepLink("mingla-business://brand/B/payments/onboard"),
      ).toBe("/brand/B/payments/onboard");
    });
    test("Gap 15: brand payments (bare) → payments hub", () => {
      expect(parseBusinessDeepLink("mingla-business://brand/B/payments")).toBe(
        "/brand/B/payments",
      );
    });
    test("Gap 17b: partner/earnings → /partner/earnings", () => {
      expect(parseBusinessDeepLink("mingla-business://partner/earnings")).toBe(
        "/partner/earnings",
      );
    });
    test("Gap 17b: unknown partner sub → null", () => {
      expect(
        parseBusinessDeepLink("mingla-business://partner/bogus"),
      ).toBeNull();
    });
    // Regression guards: pre-existing brand cases unchanged by the new branches.
    test("regression: brand team/listing + bare brand unchanged", () => {
      expect(parseBusinessDeepLink("mingla-business://brand/B/team")).toBe(
        "/brand/B/team",
      );
      expect(parseBusinessDeepLink("mingla-business://brand/B/listing")).toBe(
        "/brand/B/listing",
      );
      expect(parseBusinessDeepLink("mingla-business://brand/B")).toBe(
        "/brand/B",
      );
    });
    test("regression: missing brandId → null", () => {
      expect(parseBusinessDeepLink("mingla-business://brand")).toBeNull();
    });
    test("regression: unknown head → null", () => {
      expect(parseBusinessDeepLink("mingla-business://account/foo")).toBeNull();
    });
  });
});

describe("resolveBusinessNavTarget — per type", () => {
  const cases: readonly [BusinessPushData, string][] = [
    [
      { type: "business.order_paid", deepLink: "mingla-business://event/e1" },
      "/event/e1",
    ],
    [
      {
        type: "business.event_sold_out",
        deepLink: "mingla-business://event/e2",
      },
      "/event/e2",
    ],
    [
      {
        type: "business.low_inventory",
        deepLink: "mingla-business://event/e3",
      },
      "/event/e3",
    ],
    [
      {
        type: "business.refund_processed",
        deepLink: "mingla-business://event/e4",
      },
      "/event/e4",
    ],
    [
      {
        type: "business.dispute_opened",
        deepLink: "mingla-business://payments",
      },
      "/brand/brand-123/payments",
    ],
    [
      {
        type: "business.dispute_action_needed",
        deepLink: "mingla-business://payments",
      },
      "/brand/brand-123/payments",
    ],
    [
      { type: "business.payout_paid", deepLink: "mingla-business://payments" },
      "/brand/brand-123/payments",
    ],
    [
      {
        type: "business.account_status_changed",
        deepLink: "mingla-business://payments",
      },
      "/brand/brand-123/payments",
    ],
    [
      { type: "business.new_review", deepLink: "mingla-business://event/e5" },
      "/event/e5",
    ],
    [
      {
        type: "business.claim_decision",
        deepLink: "mingla-business://brand/b-7/listing",
      },
      "/brand/b-7/listing",
    ],
    [
      {
        type: "business.team_member_joined",
        deepLink: "mingla-business://brand/b-7/team",
      },
      "/brand/b-7/team",
    ],
    // stripe.* compliance type → payments
    [{ type: "stripe.payout_failed" }, "/brand/brand-123/payments"],
    // #4931: both open the notifications list, the announcement on its message.
    [
      { type: "business.community_roadmap_updated" },
      "/notifications",
    ],
    [
      {
        type: "business.community_announcement",
        announcementId: "a3720000-0000-4000-8000-000000000001",
      },
      "/notifications?update=a3720000-0000-4000-8000-000000000001",
    ],
  ];

  test.each(cases)("%o → %s", (data, expected) => {
    expect(resolveBusinessNavTarget(data)).toBe(expected);
  });

  test("type fallback when deepLink absent (order_paid uses eventId)", () => {
    expect(
      resolveBusinessNavTarget({ type: "business.order_paid", eventId: "e9" }),
    ).toBe("/event/e9");
  });

  test("unknown type → account fallback", () => {
    expect(resolveBusinessNavTarget({ type: "totally.unknown" })).toBe(
      "/(tabs)/account",
    );
  });

  // #4931: a malformed id opens the list on "From Mingla".
  test("malformed Community id fails safely to the list", () => {
    expect(
      resolveBusinessNavTarget({
        type: "business.community_announcement",
        deepLink: "mingla-business://community/announcement/not-a-uuid",
      }),
    ).toBe("/notifications?open=news");
  });
});

describe("processBusinessNotification", () => {
  test("authenticated → marks row read + navigates", () => {
    const push = jest.fn();
    const stashDeferred = jest.fn();
    const holdLaunchTarget = jest.fn();
    processBusinessNotification(
      {
        type: "business.payout_paid",
        notificationId: "n-1",
        deepLink: "mingla-business://payments",
      },
      {
        router: { push },
        isAuthenticated: true,
        navigationStartupSettled: true,
        holdLaunchTarget,
        stashDeferred,
      },
    );
    expect(rpcFn).toHaveBeenCalledWith("inbox_read_v1", { p_app: "host", p_ids: ["n-1"], p_brand: null });
    expect(updateFn).toHaveBeenCalledTimes(1); // the push_clicked stamp only
    expect(updateFn).toHaveBeenCalledWith({ push_clicked: true, push_clicked_at: expect.any(String) });
    expect(updateEq).toHaveBeenCalledWith("id", "n-1");
    expect(push).toHaveBeenCalledWith("/brand/brand-123/payments");
    expect(stashDeferred).not.toHaveBeenCalled();
    expect(holdLaunchTarget).not.toHaveBeenCalled();
  });

  test("authenticated but startup unsettled → holds, does not push", () => {
    const push = jest.fn();
    const stashDeferred = jest.fn();
    const holdLaunchTarget = jest.fn();
    processBusinessNotification(
      {
        type: "business.community_roadmap_updated",
        notificationId: "n-roadmap",
        deepLink: "mingla-business://community/roadmap",
      },
      {
        router: { push },
        isAuthenticated: true,
        navigationStartupSettled: false,
        holdLaunchTarget,
        stashDeferred,
      },
    );
    expect(updateFn).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    expect(stashDeferred).not.toHaveBeenCalled();
    expect(holdLaunchTarget).toHaveBeenCalledWith("/notifications");
  });

  test("unauthenticated → stashes target, does not navigate", () => {
    const push = jest.fn();
    const stashDeferred = jest.fn();
    const holdLaunchTarget = jest.fn();
    processBusinessNotification(
      {
        type: "business.claim_decision",
        deepLink: "mingla-business://brand/b-2/listing",
      },
      {
        router: { push },
        isAuthenticated: false,
        navigationStartupSettled: false,
        holdLaunchTarget,
        stashDeferred,
      },
    );
    expect(push).not.toHaveBeenCalled();
    expect(stashDeferred).toHaveBeenCalledWith("/brand/b-2/listing");
    expect(holdLaunchTarget).not.toHaveBeenCalled();
    expect(updateFn).not.toHaveBeenCalled();
  });
});
