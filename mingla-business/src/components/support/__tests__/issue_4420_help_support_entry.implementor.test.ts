// MINGLA-INVARIANT: I-4420-HELP-ENTRY-NO-DEAD-LINK | issue #4420 | Every Help & Support address, legacy ones included, and every old Community notification link opens Support or the notifications list (an announcement on its own message); every "Get help" entry lands on Support with "A person" selected.
/* eslint-disable import/first */
/**
 *
 * #4420 — where Help & Support opens (spec part 2, 4.1, 4.7, 4.8).
 *
 * FAILS-ON-REVERT: deleting the legacy `tab=community` / `tab=guides` mapping
 * in helpSupportRoute.ts fails block 2; restoring the old `?tab=community`
 * targets in businessNotificationRouting.ts fails block 4; pointing a "Get
 * help" constant back at the bare route fails block 5.
 */
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../../../store/currentBrandStore", () => ({
  useCurrentBrandStore: { getState: () => ({ currentBrandId: null }) },
}));

import {
  defaultSupportMode,
  entryNeedsConversationState,
  notificationsLinkFor,
  resolveHelpSupportEntry,
  type HelpSupportRouteParams,
} from "../helpSupportRoute";
import { isOpenSupportStatus } from "../supportStatus";
import {
  HELP_AND_SUPPORT_ROUTE,
  HELP_SUPPORT_NEW_CONVERSATION_ROUTE,
  HELP_SUPPORT_PERSON_ROUTE,
  NOTIFICATIONS_NEWS_ROUTE,
  NOTIFICATIONS_ROUTE,
  notificationsUpdateRoute,
} from "../../../constants/supportHostFacing";
import {
  parseBusinessDeepLink,
  resolveBusinessNavTarget,
} from "../../../services/businessNotificationRouting";

const ANN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

/** Where an address ends up: a notifications address, or Support's own opening. */
function resolve(params: HelpSupportRouteParams, open = false) {
  return notificationsLinkFor(params) ?? resolveHelpSupportEntry({ params, hasOpenConversation: open });
}

/** Parse "/account/support?…" back into params, as expo-router would. */
function paramsOf(route: string): HelpSupportRouteParams {
  const [pathname, query = ""] = route.split("?");
  expect(pathname).toBe(HELP_AND_SUPPORT_ROUTE);
  return Object.fromEntries(new URLSearchParams(query).entries());
}

describe("#4420 Help & Support entry", () => {
  test("1. the current addresses", () => {
    expect(resolve({ announcementId: ANN })).toBe(notificationsUpdateRoute(ANN));
    expect(resolve({ tab: "announcements", announcementId: ANN })).toBe(notificationsUpdateRoute(ANN));
    expect(resolve({ tab: "announcements" })).toBe(NOTIFICATIONS_NEWS_ROUTE);
    expect(resolve({ tab: "support", mode: "person" })).toEqual({ mode: "person", startNew: false });
    expect(resolve({ tab: "support", mode: "ari" })).toEqual({ mode: "ari", startNew: false });
    expect(resolve({ new: "1" })).toEqual({ mode: "person", startNew: true });
    expect(resolve({ mode: "person" })).toEqual({ mode: "person", startNew: false });
    expect(resolve({ mode: "ari" }, true)).toEqual({ mode: "ari", startNew: false });
  });

  test("2. legacy addresses land somewhere useful", () => {
    // Payments, release detail and old builds send tab=support alone: a person.
    expect(resolve({ tab: "support" })).toEqual({ mode: "person", startNew: false });
    // Community (any section or post) is the notifications list.
    expect(resolve({ tab: "community" })).toBe(NOTIFICATIONS_ROUTE);
    expect(resolve({ tab: "community", section: "roadmap" }, true)).toBe(NOTIFICATIONS_ROUTE);
    expect(resolve({ tab: "community", communityPost: ANN })).toBe(NOTIFICATIONS_ROUTE);
    // The old Community link with an announcement id still opens that message.
    expect(resolve({ tab: "community", announcementId: ANN })).toBe(notificationsUpdateRoute(ANN));
    // Guides left the app; Ari answers how-to questions now.
    expect(resolve({ tab: "guides" }, true)).toEqual({ mode: "ari", startNew: false });
  });

  test("3. no address: a person if a conversation is open, else Ari", () => {
    expect(resolve({}, true)).toEqual({ mode: "person", startNew: false });
    expect(resolve({}, false)).toEqual({ mode: "ari", startNew: false });
    expect(defaultSupportMode(true)).toBe("person");
    expect(["new", "open", "pending"].every(isOpenSupportStatus)).toBe(true);
    expect(["resolved", "closed", "", null, undefined].some(isOpenSupportStatus)).toBe(false);
  });

  test("3b. junk opens Support or the list, never nowhere, and never carries the junk along", () => {
    const junk: [HelpSupportRouteParams, unknown][] = [
      [{ tab: "roadmap" }, { mode: "ari", startNew: false }],
      [{ tab: "" }, { mode: "ari", startNew: false }],
      [{ tab: ["guides", "community"] }, { mode: "ari", startNew: false }],
      [{ announcementId: "not-a-uuid" }, { mode: "ari", startNew: false }],
      [{ announcementId: `${ANN}'; drop` }, { mode: "ari", startNew: false }],
      [{ tab: "announcements", announcementId: "not-a-uuid" }, NOTIFICATIONS_NEWS_ROUTE],
      [{ mode: "robot" }, { mode: "ari", startNew: false }],
      [{ new: "true" }, { mode: "ari", startNew: false }],
      [{ tab: ["community"], announcementId: [ANN, "x"] }, notificationsUpdateRoute(ANN)],
      [{ tab: "support", mode: "robot" }, { mode: "person", startNew: false }],
    ];
    for (const [params, expected] of junk) expect([params, resolve(params)]).toEqual([params, expected]);
  });

  test("3c. the screen waits for the conversation list only when the answer depends on it", () => {
    expect(entryNeedsConversationState({})).toBe(true);
    expect(entryNeedsConversationState({ tab: "community" })).toBe(true);
    expect(entryNeedsConversationState({ announcementId: ANN })).toBe(true);
    expect(entryNeedsConversationState({ tab: "support" })).toBe(false);
    expect(entryNeedsConversationState({ tab: "guides" })).toBe(false);
    expect(entryNeedsConversationState({ new: "1" })).toBe(false);
  });

  test("4. old Community notification links open the notifications list (#4931)", () => {
    const cases: [string, string][] = [
      ["mingla-business://community", HELP_AND_SUPPORT_ROUTE],
      ["mingla-business://community/roadmap", NOTIFICATIONS_ROUTE],
      [`mingla-business://community/announcement/${ANN}`, notificationsUpdateRoute(ANN)],
      ["mingla-business://community/announcement/nope", NOTIFICATIONS_NEWS_ROUTE],
      [`mingla-business://community/post/${ANN}`, NOTIFICATIONS_ROUTE],
      [`mingla-business://community/idea/${ANN}`, NOTIFICATIONS_ROUTE],
      [`mingla-business://community/question/${ANN}`, NOTIFICATIONS_ROUTE],
    ];
    for (const [link, expected] of cases) expect([link, parseBusinessDeepLink(link)]).toEqual([link, expected]);
    expect(resolveBusinessNavTarget({ type: "business.community_announcement", announcementId: ANN })).toBe(notificationsUpdateRoute(ANN));
    expect(resolveBusinessNavTarget({ type: "business.community_announcement", announcement_id: "x" })).toBe(NOTIFICATIONS_NEWS_ROUTE);
    // An old Community push kept its bare link; Admin's "Help & Support" destination uses the same one.
    for (const kind of ["roadmap_updated", "new_reply", "answer"]) {
      const type = `business.community_${kind}`;
      expect(resolveBusinessNavTarget({ type })).toBe(NOTIFICATIONS_ROUTE);
      expect(resolveBusinessNavTarget({ type, deepLink: "mingla-business://community" })).toBe(NOTIFICATIONS_ROUTE);
    }
    expect(resolveBusinessNavTarget({ type: "business.mingla_update", deepLink: "mingla-business://community" })).toBe(HELP_AND_SUPPORT_ROUTE);
    // Support pushes are unchanged: they open the conversation.
    expect(parseBusinessDeepLink(`mingla-business://support/${ANN}`)).toBe(`/support/${ANN}`);
  });

  test("5. every 'Get help' entry lands on Support with A person (4.7)", () => {
    expect(resolve(paramsOf(HELP_SUPPORT_PERSON_ROUTE))).toEqual({ mode: "person", startNew: false });
    expect(resolve(paramsOf(HELP_SUPPORT_NEW_CONVERSATION_ROUTE))).toEqual({ mode: "person", startNew: true });
  });
});
