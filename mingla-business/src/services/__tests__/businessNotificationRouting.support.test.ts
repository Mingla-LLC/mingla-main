/* eslint-disable import/first */
/**
 * META-ORCH-1104 Phase 0 — support deep-link routing regression.
 *
 * Asserts the new `business.support_*` routing case:
 *   - mingla-business://support/{ticketId} parses to /support/{ticketId}
 *   - business.support_message / business.support_new_ticket resolve to
 *     /support/{ticketId} via data.ticketId (notify-support payload).
 *
 * # Fails-on-revert
 * Revert the support case in `businessNotificationRouting.ts` → the support
 * deep link falls through to null and the type falls to ACCOUNT_FALLBACK, so
 * the assertions below go RED.
 *
 * New sibling file (the META-ORCH-1074 test is append-only/immutable).
 */
import { describe, expect, test } from "@jest/globals";

jest.mock("../../store/currentBrandStore", () => ({
  useCurrentBrandStore: { getState: () => ({ currentBrandId: "brand-123" }) },
}));
jest.mock("../supabase", () => ({
  supabase: { from: jest.fn(() => ({ update: () => ({ eq: () => ({ then: (cb: () => void) => cb() }) }) })) },
}));
jest.mock("../mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

import {
  parseBusinessDeepLink,
  resolveBusinessNavTarget,
  processBusinessNotification,
  type BusinessPushData,
} from "../businessNotificationRouting";

describe("META-ORCH-1104 support deep-link routing", () => {
  test("parseBusinessDeepLink maps support/{id} to /support/{id}", () => {
    expect(parseBusinessDeepLink("mingla-business://support/abc-123")).toBe(
      "/support/abc-123",
    );
  });

  test("parseBusinessDeepLink returns null for bare support (no ticket id)", () => {
    expect(parseBusinessDeepLink("mingla-business://support")).toBeNull();
  });

  test("business.support_message resolves to the thread via data.ticketId", () => {
    const data: BusinessPushData = {
      type: "business.support_message",
      ticketId: "00000000-0000-4000-8000-000000000009",
    };
    expect(resolveBusinessNavTarget(data)).toBe("/support/00000000-0000-4000-8000-000000000009");
  });

  test("#4382 status-change and Product pushes open the request thread", () => {
    for (const type of ["business.support_status_changed", "business.support_product_update"]) {
      expect(resolveBusinessNavTarget({ type, ticket_id: "00000000-0000-4000-8000-000000000005" } as BusinessPushData)).toBe("/support/00000000-0000-4000-8000-000000000005");
    }
  });

  test("business.support_new_ticket resolves to the thread via relatedId fallback", () => {
    const data: BusinessPushData = {
      type: "business.support_new_ticket",
      relatedId: "00000000-0000-4000-8000-000000000007",
    };
    // #4734: a new request is for staff, so it opens in staff view.
    expect(resolveBusinessNavTarget(data)).toBe("/support/00000000-0000-4000-8000-000000000007?mode=staff");
  });

  test("explicit deepLink wins when present", () => {
    const data: BusinessPushData = {
      type: "business.support_message",
      deepLink: "mingla-business://support/00000000-0000-4000-8000-000000000005",
      ticketId: "ignored",
    };
    expect(resolveBusinessNavTarget(data)).toBe("/support/00000000-0000-4000-8000-000000000005");
  });
});

describe("#4734 a support push opens the thread in the view its type is for (SC-11, SC-12)", () => {
  const STAFF = ["business.support_new_ticket", "business.support_ticket_reply"];
  const HOST = ["business.support_message", "business.support_status_changed", "business.support_product_update"];

  test("staff-audience types open staff view, from the deep link and from the fallback", () => {
    for (const type of STAFF) {
      expect(resolveBusinessNavTarget({ type, deepLink: "mingla-business://support/00000000-0000-4000-8000-000000000001" })).toBe("/support/00000000-0000-4000-8000-000000000001?mode=staff");
      expect(resolveBusinessNavTarget({ type, ticket_id: "00000000-0000-4000-8000-000000000002" } as BusinessPushData)).toBe("/support/00000000-0000-4000-8000-000000000002?mode=staff");
    }
  });

  test("host-audience types open the host view, even when the person tapping is staff", () => {
    for (const type of HOST) {
      expect(resolveBusinessNavTarget({ type, deepLink: "mingla-business://support/00000000-0000-4000-8000-000000000001" })).toBe("/support/00000000-0000-4000-8000-000000000001");
      expect(resolveBusinessNavTarget({ type, ticketId: "00000000-0000-4000-8000-000000000003" })).toBe("/support/00000000-0000-4000-8000-000000000003");
    }
  });

  test("a host reply to staff without its deep link still reaches the thread (it used to open Account)", () => {
    expect(resolveBusinessNavTarget({ type: "business.support_ticket_reply", ticketId: "00000000-0000-4000-8000-000000000004" })).toBe("/support/00000000-0000-4000-8000-000000000004?mode=staff");
    expect(resolveBusinessNavTarget({ type: "business.support_ticket_reply" })).toBe("/team?tab=support");
  });

  test("the plain deep link, with no type, stays the host view", () => {
    expect(parseBusinessDeepLink("mingla-business://support/00000000-0000-4000-8000-000000000005")).toBe("/support/00000000-0000-4000-8000-000000000005");
    expect(resolveBusinessNavTarget({ deepLink: "mingla-business://support/00000000-0000-4000-8000-000000000005" })).toBe("/support/00000000-0000-4000-8000-000000000005");
  });
});

describe("#4734 SC-13 the staff target survives the stash and the launch hold", () => {
  const data: BusinessPushData = { type: "business.support_new_ticket", deepLink: "mingla-business://support/00000000-0000-4000-8000-000000000008" };
  const deps = (over: Partial<Parameters<typeof processBusinessNotification>[1]>) => ({
    router: { push: jest.fn() },
    isAuthenticated: true,
    stashDeferred: jest.fn(),
    navigationStartupSettled: true,
    holdLaunchTarget: jest.fn(),
    ...over,
  });

  test("signed out: the stashed target keeps ?mode=staff for the replay after sign-in", () => {
    const d = deps({ isAuthenticated: false });
    processBusinessNotification(data, d);
    expect(d.stashDeferred).toHaveBeenCalledWith("/support/00000000-0000-4000-8000-000000000008?mode=staff");
    expect(d.router.push).not.toHaveBeenCalled();
  });

  test("cold start: the held launch target keeps ?mode=staff", () => {
    const d = deps({ navigationStartupSettled: false });
    processBusinessNotification(data, d);
    expect(d.holdLaunchTarget).toHaveBeenCalledWith("/support/00000000-0000-4000-8000-000000000008?mode=staff");
  });

  test("background and foreground: the push opens the staff thread", () => {
    const d = deps({});
    processBusinessNotification(data, d);
    expect(d.router.push).toHaveBeenCalledWith("/support/00000000-0000-4000-8000-000000000008?mode=staff");
  });

  test("a host-facing push keeps the plain thread path through the same three routes", () => {
    const host: BusinessPushData = { type: "business.support_message", deepLink: "mingla-business://support/00000000-0000-4000-8000-000000000008" };
    const a = deps({ isAuthenticated: false });
    processBusinessNotification(host, a);
    expect(a.stashDeferred).toHaveBeenCalledWith("/support/00000000-0000-4000-8000-000000000008");
    const b = deps({});
    processBusinessNotification(host, b);
    expect(b.router.push).toHaveBeenCalledWith("/support/00000000-0000-4000-8000-000000000008");
  });
});

describe("#4734 the hand-off push opens the thread in staff view for the new owner", () => {
  // issue_4734_hand_support_ticket queues business.support_ticket_reply with
  // these keys; the push data carries ids only (ticket_id, message_id).
  const T = "00000000-0000-4000-8000-0000000000a7";
  test("from a push tap", () => {
    expect(resolveBusinessNavTarget({
      type: "business.support_ticket_reply",
      category_key: "business.support_ticket_reply",
      deepLink: `mingla-business://support/${T}`,
      notificationId: "n-1",
      ticket_id: T,
      message_id: "00000000-0000-4000-8000-0000000000b7",
    } as BusinessPushData)).toBe(`/support/${T}?mode=staff`);
  });
  test("from the notifications list row (type + deep link + row data)", () => {
    expect(resolveBusinessNavTarget({
      type: "business.support_ticket_reply",
      deepLink: `mingla-business://support/${T}`,
      ticket_id: T,
      handed_off: true,
    } as BusinessPushData)).toBe(`/support/${T}?mode=staff`);
  });
});
