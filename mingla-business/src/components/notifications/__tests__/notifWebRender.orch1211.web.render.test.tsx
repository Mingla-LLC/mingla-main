/**
 * ORCH-1211 [business notifications inbox crashes on mobile web] — WEB render
 * proof (implementor happy-path regression test).
 *
 * THE BUG (Seth, business web on mobile): tapping the bell → `/notifications`
 * crashed the WHOLE page into the global "Something broke." fallback. Root cause
 * (forensics via live Chromium): `BusinessNotificationsScreen.tsx:145` called the
 * `react-native-reanimated` builder `LinearTransition.duration(...)` at MODULE TOP
 * LEVEL. `LinearTransition` is `undefined` on web at module-eval, so reading
 * `.duration` threw "Cannot read properties of undefined (reading 'duration')" the
 * instant the route imported the screen — before any render guard — bubbling to
 * the global ErrorBoundary. The fix guards the builder call to native:
 *   const EXPAND_TRANSITION = isWeb ? undefined : LinearTransition.duration(...);
 *
 * WHY THIS RENDER IS A TRUE FAILS-ON-REVERT PROOF: jest's node resolver normally
 * mis-resolves reanimated to a build where LinearTransition IS defined (spec §7),
 * which would NOT reproduce the crash. So this config pins reanimated to the
 * PROVEN web condition via `jest.orch1211.reanimated-web-stub.cjs`
 * (`LinearTransition === undefined`), and aliases `react-native → react-native-web`
 * so `Platform.OS === "web"`. Then:
 *   - FIXED file: the `isWeb ? undefined : …` guard short-circuits → the undefined
 *     builder is never touched → the screen IMPORTS + renders the inbox states.
 *   - REVERTED file (line 145 unguarded): `LinearTransition.duration(...)` reads
 *     `.duration` on `undefined` at import → THROWS → these tests FAIL (the import
 *     itself throws, so even rendering the empty state fails).
 *
 * FAILS-ON-REVERT (verified by TRUE LINE-DELETION of the fix, NOT a comment-out):
 *   revert line 145 to `const EXPAND_TRANSITION = LinearTransition.duration(...)`
 *   → the module import throws → all three tests below fail.
 *
 * Run:
 *   cd mingla-business && npx jest \
 *     --config jest.orch1211.notifweb.render.cjs --runInBand
 */

import React from "react";
import ReactDOMServer from "react-dom/server";

// ── The list's only data source is its `inbox` prop (#4931) ──────────────────
type RowState = "populated" | "empty" | "error" | "loading";

const populatedRow = {
  id: "n1",
  user_id: "u1",
  brand_id: "b1",
  type: "stripe.payout.paid",
  title: "Payout sent to your bank",
  body: "Your weekly payout of $420.00 is on the way, and lands in two working days.",
  short_line: "$420.00 is on the way",
  picture_url: null,
  stack: null,
  deep_link: null,
  read_at: null,
  deleted_at: null,
  created_at: new Date().toISOString(),
  data: null,
};

// Icon pulls in react-native-svg, whose native `src/` build needs `__DEV__` +
// TurboModule registry (absent under the node web render). It is NOT the element
// under assertion (the inbox state TEXT is) — stub it to a no-op.
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Spinner", () => ({ Spinner: () => null })); // Button's, same reason

// The inbox hook's module reaches services/supabase → expo modules, which need
// native modules absent here. The screen takes only types and pure rules from it.
jest.mock("../../../hooks/useHostInbox", () => ({}));
jest.mock("../../../hooks/useBusinessNotifications", () => ({}));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: { track: () => undefined } }));
jest.mock("../../../store/currentBrandStore", () => ({ useCurrentBrandStore: { getState: () => ({ currentBrandId: "b1" }) } }));
jest.mock("expo-router", () => ({}));

import type { HostInbox } from "../../../hooks/useHostInbox";
import { BusinessNotificationsScreen } from "../BusinessNotificationsScreen";

const nothing = () => Promise.resolve();
const removal = { count: 0, settled: Promise.resolve({ ok: true, count: 0 }), undo: () => Promise.resolve(true) };

function renderHtml(state: RowState): string {
  const inbox = {
    query: { isLoading: state === "loading", isError: state === "error" },
    rows: state === "populated" ? [populatedRow] : [],
    news: [],
    newsReady: true,
    waiting: { known: true, open: new Set(), done: new Set() },
    waitingReady: true,
    recheck: () => undefined,
    team: [],
    teammate: false,
    unreadCount: state === "populated" ? 1 : 0,
    hasMore: false,
    loadMore: nothing,
    refresh: nothing,
    markRead: nothing,
    markAllRead: nothing,
    remove: () => removal,
    clearRead: () => removal,
    removeStack: () => removal,
    findUpdate: () => Promise.resolve("missing"),
  } as unknown as HostInbox;
  return ReactDOMServer.renderToStaticMarkup(
    <BusinessNotificationsScreen
      inbox={inbox}
      brandId="b1"
      brandName="Lantern Room"
      offline={false}
      onBack={() => undefined}
      onGo={nothing}
      onOpenTeam={() => undefined}
      onOpenSettings={() => undefined}
    />,
  );
}

describe("ORCH-1211 — /notifications renders on WEB without the reanimated module-eval crash", () => {
  it("T-1: populated inbox renders the row title (no throw, no 'Something broke')", () => {
    const html = renderHtml("populated");
    expect(html).toContain("Payout sent to your bank");
    expect(html).toContain("$420.00 is on the way");
    // #4931: web has a real remove button, never a swipe.
    expect(html).toContain("Remove Payout sent to your bank");
    // While it is not shown it takes no taps: a finger on the row's edge must not remove the row.
    const removeTag = html.split("<").find((tag) => tag.includes('data-testid="notification-remove-n1"'));
    expect(removeTag).toMatch(/r-pointerEvents-|pointer-events:\s*none/);
    expect(html).not.toContain("Something broke");
  });

  it("T-2: empty inbox renders the caught-up empty state (no throw)", () => {
    const html = renderHtml("empty");
    expect(html).toContain("You&#x27;re all caught up");
    expect(html).not.toContain("Something broke");
  });

  it("T-6: error path renders the error state + Try again (no throw)", () => {
    const html = renderHtml("error");
    expect(html).toContain("Couldn&#x27;t load your notifications");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Something broke");
  });
});
