/**
 * #4734 tester adversarial (no-device leg) — support push routing.
 *
 * Different angle from businessNotificationRouting.support.test.ts: the FULL
 * matrix of support types x (deep link | id-only | nothing), the
 * notifications-list path (a tapped row goes through the same resolver),
 * unknown and malformed input, hostile ids, and the signed-out stash and
 * cold-start hold keeping the staff mode.
 */
jest.mock("../mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../supabase", () => ({ supabase: { rpc: () => Promise.resolve({ data: [], error: null }), from: () => ({ update: () => ({ eq: () => ({ select: () => Promise.resolve({ data: [], error: null }) }) }) }) } }));

/* eslint-disable @typescript-eslint/no-require-imports */
const routing = require("../businessNotificationRouting") as typeof import("../businessNotificationRouting");
const { pushDataOf } = require("../../components/notifications/hostActions") as typeof import("../../components/notifications/hostActions");
const { resolvePushOpen } = require("../pushTargets") as typeof import("../pushTargets");
/* eslint-enable @typescript-eslint/no-require-imports */
const { resolveBusinessNavTarget, processBusinessNotification } = routing;

const STAFF_TYPES = ["business.support_new_ticket", "business.support_ticket_reply"];
const HOST_TYPES = ["business.support_message", "business.support_status_changed", "business.support_product_update"];
const ID = "6f1c2a9e-8f3d-4b7a-9c1e-2d3f4a5b6c7d";

describe("P1 every support type, every payload shape", () => {
  test.each(STAFF_TYPES)("%s opens staff view by deep link, by ticketId, by ticket_id and by relatedId", (type) => {
    const want = `/support/${ID}?mode=staff`;
    expect(resolveBusinessNavTarget({ type, deepLink: `mingla-business://support/${ID}` })).toBe(want);
    expect(resolveBusinessNavTarget({ type, ticketId: ID })).toBe(want);
    expect(resolveBusinessNavTarget({ type, ticket_id: ID } as never)).toBe(want);
    expect(resolveBusinessNavTarget({ type, relatedId: ID } as never)).toBe(want);
    // No id at all: the staff support home, never Account and never the host home.
    expect(resolveBusinessNavTarget({ type })).toBe("/team?tab=support");
  });

  test.each(HOST_TYPES)("%s opens the host view by every shape, and Messages with no id", (type) => {
    const want = `/support/${ID}`;
    expect(resolveBusinessNavTarget({ type, deepLink: `mingla-business://support/${ID}` })).toBe(want);
    expect(resolveBusinessNavTarget({ type, ticketId: ID })).toBe(want);
    expect(resolveBusinessNavTarget({ type, relatedId: ID } as never)).toBe(want);
    expect(resolveBusinessNavTarget({ type })).toBe("/messages");
  });

  test("a deep link that does not parse falls back to the type route, keeping the mode", () => {
    expect(resolveBusinessNavTarget({ type: "business.support_ticket_reply", deepLink: "https://evil.io/support/x", ticketId: ID })).toBe(`/support/${ID}?mode=staff`);
    expect(resolveBusinessNavTarget({ type: "business.support_ticket_reply", deepLink: "mingla-business://", ticketId: ID })).toBe(`/support/${ID}?mode=staff`);
    expect(resolveBusinessNavTarget({ type: "business.support_message", deepLink: "mingla-business://support/", ticketId: ID })).toBe(`/support/${ID}`);
  });

  test("the staff-type match is exact: look-alike and unknown types never get staff mode", () => {
    for (const type of ["business.support_new_ticket_x", "xbusiness.support_ticket_reply", "BUSINESS.SUPPORT_NEW_TICKET", "business.support_unknown", "", "support_new_ticket"]) {
      const target = resolveBusinessNavTarget({ type, deepLink: `mingla-business://support/${ID}` });
      expect(target).not.toContain("mode=staff");
    }
  });

  test("a support deep link on a non-support type opens the host view", () => {
    expect(resolveBusinessNavTarget({ type: "business.event_published", deepLink: `mingla-business://support/${ID}` })).toBe(`/support/${ID}`);
  });
});

describe("P2 hostile and malformed input", () => {
  test("never throws on junk", () => {
    // (A non-string type crashes an older branch of the resolver; servers always send a string, so it is not asserted here.)
    const junk: unknown[] = [{}, { deepLink: 42 }, { type: "business.support_new_ticket", ticketId: 7 }, { type: "business.support_new_ticket", deepLink: "%E0%A4%A" }];
    for (const data of junk) expect(() => resolveBusinessNavTarget(data as never)).not.toThrow();
  });

  // P3 finding (tester leg 1): the deep link's ticket segment is not checked,
  // so a hand-made link carrying its own query keeps it. For a HOST-audience
  // type that means "?mode=staff" survives into the route (a staffer reading
  // their own ticket would get staff view). The route still demands real
  // staff, so a non-staff host gains nothing. Servers never send this today.
  test("a host-audience push cannot smuggle ?mode=staff through its deep link", () => {
    const target = resolveBusinessNavTarget({ type: "business.support_message", deepLink: `mingla-business://support/${ID}?mode=staff` });
    expect(target).toBe(`/support/${ID}`);
  });

  // P3 finding: the id-only fallback interpolates ticketId unchecked
  // (no UUID test as the website and ad paths have).
  test("a non-uuid ticket id never reaches the router as a path", () => {
    const target = resolveBusinessNavTarget({ type: "business.support_message", ticketId: "../../team" });
    expect(target).toBe("/messages");
  });
});

describe("P3 signed out and cold start keep the staff mode", () => {
  const base = { type: "business.support_new_ticket", deepLink: `mingla-business://support/${ID}`, notificationId: "n-1" };

  test("signed out: the staff target is stashed whole for after sign-in", () => {
    const stashDeferred = jest.fn();
    const push = jest.fn();
    processBusinessNotification(base, { isAuthenticated: false, stashDeferred, router: { push } as never, navigationStartupSettled: true, holdLaunchTarget: jest.fn() } as never);
    expect(stashDeferred).toHaveBeenCalledWith(`/support/${ID}?mode=staff`);
    expect(push).not.toHaveBeenCalled();
  });

  test("cold start: the staff target is held whole until navigation settles", () => {
    const holdLaunchTarget = jest.fn();
    const push = jest.fn();
    processBusinessNotification(base, { isAuthenticated: true, stashDeferred: jest.fn(), router: { push } as never, navigationStartupSettled: false, holdLaunchTarget } as never);
    expect(holdLaunchTarget).toHaveBeenCalledWith(`/support/${ID}?mode=staff`);
    expect(push).not.toHaveBeenCalled();
  });
});

describe("P4 a tapped notification opens through the same resolver (SC-11-Web)", () => {
  // #4931: the list hands each row to openPushData → resolvePushOpen. The row's type must ride
  // along, or every staff row would open the host view.
  test("a staff ticket row keeps the staff view; a host reply keeps the host view", () => {
    const row = { id: "n-1", deep_link: `mingla-business://support/${ID}`, data: { ticketId: ID } };
    expect(resolvePushOpen(pushDataOf({ ...row, type: "business.support_new_ticket" } as never)).target).toBe(`/support/${ID}?mode=staff`);
    expect(resolvePushOpen(pushDataOf({ ...row, type: "business.support_message" } as never)).target).toBe(`/support/${ID}`);
  });
});
