/**
 * Business notification deep-link routing (META-ORCH-1074 Sub-B §4.B.4).
 *
 * Mirrors the consumer `app/index.tsx` processNotification + NAV_TARGETS
 * pattern, re-skinned to the business app's expo-router routes. Parses the
 * `mingla-business://…` `deep_link` Sub-A emits (and falls back to a
 * per-type NAV_TARGETS resolver) so every one of the 11 v1 types — plus the
 * existing `stripe.*` compliance types — lands on a real business screen.
 *
 * On tap: mark the `notifications` row read + `push_clicked` (fire-and-forget
 * UPDATE), Mixpanel-track, then navigate.
 *
 * Pure (`resolveBusinessNavTarget`) so the routing map is unit-testable
 * without a router/store; the impure `processBusinessNotification` wires the
 * side effects (DB write, analytics, navigation, deferred-link stash).
 *
 * The 11 deep_link shapes Sub-A emits:
 *   mingla-business://event/{eventId}     order_paid, event_sold_out,
 *                                         low_inventory, refund_processed
 *   mingla-business://payments            dispute_opened, dispute_action_needed,
 *                                         payout_paid, account_status_changed
 *   mingla-business://brand/{brandId}/listing   new_review, claim_decision
 *   mingla-business://brand/{brandId}/team      team_member_joined
 *
 * Issue #1791 (#1767 Phase 3) adds the venue head:
 *   mingla-business://venue/{venueId}/orders    venue_order_placed,
 *                                               venue_order_unacknowledged
 *
 * Issue #3386 adds the venue Settings sub:
 *   mingla-business://venue/{venueId}/settings  venue_details_change_decision
 *
 * #2829 W9r adds the Website sub:
 *   mingla-business://brand/{brandId}/website/{section}  site_admin_requested
 *
 * #4255 W5 adds Mingla team (staff only; the team screens show a host who is
 * not staff "This space is for the Mingla team"):
 *   mingla-business://team/{threadId}         business.team_message / team chat mentions
 *                                             -> /team?thread={threadId}
 *   mingla-business://team/mention/{id}       business.team_mention / team_decision /
 *                                             team_due (#4255 rework: the 09:00 notice)
 *                                             -> /team?tab=mentions&mention={id}
 */

import { useRouter } from "expo-router";

import { supabase } from "./supabase";
import { mixpanelService } from "./mixpanelService";
import { useCurrentBrandStore } from "../store/currentBrandStore";
import { routeForEventRow, type EventTypeForRouting } from "../utils/routeForEventRow";
import {
  HELP_AND_SUPPORT_ROUTE,
  NOTIFICATIONS_NEWS_ROUTE,
  NOTIFICATIONS_ROUTE,
  notificationsUpdateRoute,
} from "../constants/supportHostFacing";

/** An announcement by its id; one whose id is not a real one opens "From Mingla". */
const announcementTarget = (id: unknown): string =>
  UUID_RE.test(String(id)) ? notificationsUpdateRoute(String(id)) : NOTIFICATIONS_NEWS_ROUTE;

export interface BusinessPushData {
  type?: string;
  /** notify-dispatch attaches the row id + deepLink + entity ids. */
  notificationId?: string;
  deepLink?: string;
  brandId?: string;
  eventId?: string;
  relatedId?: string;
  [key: string]: unknown;
}

/** An expo-router push target (path string) — never a raw deep-link. */
export type BusinessNavTarget = string;

/**
 * #4734 SC-11/SC-12: support pushes whose audience is the support STAFF (a new
 * request, a host's reply). They open the thread in staff view. Every other
 * support type goes to the host, who reads the thread as the requester, even
 * when the person tapping is staff (their own request). The server already
 * picks the audience by type, and the type is in every push and every
 * notifications row, so this needs no staff check on the route.
 *
 * Kept terse on purpose: this file is in the eager web bundle (#4734 gap 1).
 */
const STAFF_SUPPORT = /^business\.support_(new_ticket|ticket_reply)$/;
// #4734: the thread opens in the view the push TYPE names; a `mode` carried in
// the deep link itself is ignored, and an id that is not a UUID never becomes a
// path (the support home opens instead).
const supportThreadTarget = (ticketId: string | undefined, type: string): BusinessNavTarget => {
  const staff = STAFF_SUPPORT.test(type);
  return UUID_RE.test(ticketId as string)
    ? `/support/${ticketId}${staff ? "?mode=staff" : ""}`
    : staff ? "/team?tab=support" : "/messages";
};

/** Resolve the current brand id for id-less targets (e.g. `payments`). */
function currentBrandId(): string | null {
  try {
    return useCurrentBrandStore.getState().currentBrandId;
  } catch {
    return null;
  }
}

/** #3281 3e: "/orders/{id}" for a real order id, "/orders" for the list, else "". */
const orderPath = (sub: unknown, orderId: unknown): string =>
  sub !== "orders" ? "" : UUID_RE.test(String(orderId)) ? `/orders/${orderId}` : "/orders";

/** Fallback when payments has no brand context: the account tab. */
const ACCOUNT_FALLBACK = "/(tabs)/account";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * #2829 W9r — the Website sections a brand admin can be asked to act on
 * (`business.site_admin_requested`). Kept literal here: this module is on the
 * boot path, so it must not import the Website section's own modules.
 */
const WEBSITE_SECTIONS = new Set([
  "pages", "design", "destinations", "stories", "reviews", "past",
  "publish", "addresses", "plan", "settings",
]);
function websiteTarget(brandId: string, section: unknown): BusinessNavTarget {
  return typeof section === "string" && WEBSITE_SECTIONS.has(section)
    ? `/brand/${brandId}/website/${section}`
    : `/brand/${brandId}/website`;
}
/**
 * #4453 — "your website change is ready" (business.website_request_ready):
 * the Website workspace, open on that request. Only a well-formed ticket id
 * is carried into the address; anything else opens the workspace itself.
 */
function websiteRequestQuery(ticketId: unknown): string {
  let id = String(ticketId);
  try {
    id = decodeURIComponent(id);
  } catch {
    // A malformed value is not a ticket id: the check below drops it.
  }
  return UUID_RE.test(id) ? `?request=${id}` : "";
}
/** #4111 — the three team-side customer enquiry categories. */
const BRAND_ENQUIRY_PUSH_TYPES = new Set([
  "business.brand_enquiry_new",
  "business.brand_enquiry_message",
  "business.brand_enquiry_nudge",
]);

/**
 * #4238 W6c — an ad's own screen. The brand rides along so the detail screen
 * can switch to it (when the person is on that team) or say they are not.
 */
function adTarget(planId: string, brandId: unknown): BusinessNavTarget {
  const brand = typeof brandId === "string" && UUID_RE.test(brandId) ? `&brand=${brandId}` : "";
  return `/(tabs)/marketing/ads/${planId}?by=plan${brand}`;
}

const LISTING_KINDS = new Set(["event", "experience", "trip", "rsvp"]);

/** #4931 F-5: a listing's dashboard by its kind (no kind: the event screen). */
function listingTarget(eventId: string, kind: unknown): BusinessNavTarget {
  const eventType = typeof kind === "string" && LISTING_KINDS.has(kind)
    ? (kind as EventTypeForRouting)
    : "event";
  return routeForEventRow({ id: eventId, event_type: eventType, status: "live" });
}

/**
 * Parse a `mingla-business://…` deep link into an expo-router path.
 * Returns null when the URI is unrecognized (caller falls back to
 * NAV_TARGETS by type). Pure + synchronous.
 */
export function parseBusinessDeepLink(
  deepLink: string,
): BusinessNavTarget | null {
  const SCHEME = "mingla-business://";
  if (!deepLink.startsWith(SCHEME)) return null;
  const path = deepLink.slice(SCHEME.length).replace(/^\/+/, "");
  const [head, ...rest] = path.split("/");

  switch (head) {
    case "event": {
      const eventId = rest[0];
      // #4931 N2: event/{id}/guests (business.free_ticket_claimed) opens the guest list.
      if (eventId && rest[1] === "guests") {
        return UUID_RE.test(eventId) ? `/event/${eventId}/guests` : null;
      }
      // #3281 3e: event/{id}/orders/{orderId} (business.meeting_point_due) opens that order.
      return eventId ? `/event/${eventId}${orderPath(rest[1], rest[2])}` : null;
    }
    // #4931 F-5: a sale, sold-out, almost-gone or refund notice opens the
    // dashboard for the listing's kind; an RSVP notice opens its guests.
    case "experience":
    case "trip":
      return UUID_RE.test(rest[0] ?? "") ? `/${head}/${rest[0]}` : null;
    case "rsvp":
      if (!UUID_RE.test(rest[0] ?? "")) return null;
      return rest[1] === "guests" ? `/rsvp/${rest[0]}/guests` : `/rsvp/${rest[0]}`;
    case "payments": {
      const brandId = currentBrandId();
      return brandId ? `/brand/${brandId}/payments` : ACCOUNT_FALLBACK;
    }
    case "brand": {
      const brandId = rest[0];
      const [sub, query] = rest[1]?.split("?", 2) ?? [];
      if (!brandId) return null;
      if (sub === "team") return `/brand/${brandId}/team`;
      // #4238 W6b — mingla-business://brand/{id}/ads[/{planId}] (the nine
      // business.ad_* notices). A plan opens its ad (the detail screen finds
      // the plan's campaign); no plan, or a bad id, opens Promote.
      if (sub === "ads") {
        const planId = rest[2]?.split("?", 1)[0] ?? "";
        return UUID_RE.test(planId)
          ? adTarget(planId, brandId)
          : "/(tabs)/marketing/ads";
      }
      if (sub === "listing") return `/brand/${brandId}/listing`;
      // #2829 W9r — mingla-business://brand/{id}/website[/{section}]
      // (business.site_admin_requested). An unknown section opens Overview.
      // #4453 — mingla-business://brand/{id}/website?request={ticketId}
      // (business.website_request_ready) keeps its request.
      if (sub === "website") {
        // Only the workspace itself (no section) carries a request.
        const request = rest.length === 2 ? /(?:^|&)request=([^&]*)/.exec(query ?? "")?.[1] : undefined;
        return websiteTarget(brandId, rest[2]?.split("?", 1)[0]) + websiteRequestQuery(request);
      }
      if (sub === "discounts") {
        return `/brand/${brandId}/discounts${query ? `?${query}` : ""}`;
      }
      // ORCH-1082 Gap 15: the KYC-stall reminder + deadline warnings emit
      // `mingla-business://brand/{id}/payments/onboard` (stripe-kyc-stall-reminder
      // notifyBrand deepLink). Without this branch the `payments` sub fell through
      // to the bare brand hub, so "Finish Stripe verification" never reached the
      // onboarding screen. rest[2] === "onboard" → onboarding; bare → payments hub.
      if (sub === "payments") {
        return rest[2] === "onboard"
          ? `/brand/${brandId}/payments/onboard`
          : `/brand/${brandId}/payments`;
      }
      return `/brand/${brandId}`;
    }
    // ORCH-1082 Gap 17b: partner-detach notification deep-links to
    // `mingla-business://partner/earnings` (partner-stripe-detach). The old
    // `mingla-business://account/partner-earnings` had no parser head AND no
    // route file; this case maps the real `/partner/earnings` route.
    case "partner": {
      const sub = rest[0];
      return sub === "earnings" ? `/partner/earnings` : null;
    }
    // META-ORCH-1104: support push deep-links to mingla-business://support/{ticketId}
    // (notify-support). Lands on the shared support thread route /support/[ticketId].
    case "support": {
      const ticketId = rest[0];
      return ticketId ? `/support/${ticketId}` : null;
    }
    // #4255 W5 — a team chat, an Admin item on Mentions, or Mingla team.
    case "team":
      return rest[0] === "mention"
        ? `/team?tab=mentions${UUID_RE.test(rest[1] ?? "") ? `&mention=${rest[1]}` : ""}`
        : `/team${UUID_RE.test(rest[0] ?? "") ? `?thread=${rest[0]}` : ""}`;
    case "messages": {
      const conversationId = rest[0];
      return conversationId ? `/messages/${conversationId}` : "/messages";
    }
    // #4420/#4931 — Community left the Host app. An announcement opens in the
    // notifications list; roadmap, idea and question links open the list.
    // On its own it is "Help & Support", a place Admin can send a push to.
    case "community":
      return rest[0] === "announcement"
        ? announcementTarget(rest[1])
        : rest[0] ? NOTIFICATIONS_ROUTE : HELP_AND_SUPPORT_ROUTE;
    // Issue #1791 (#1767 Phase 3, SPEC #1788 P-54): the venue head. BEFORE this
    // case existed, `mingla-business://venue/{id}/orders` returned null and fell
    // through to the ACCOUNT TAB — so an order-arrived push would have dumped a
    // chef on the settings screen while a guest waited. `.../orders` selects the
    // Orders module via `?module=orders` (whitelisted in the venue route); a
    // bare `venue/{id}` lands on the venue page's default Overview.
    case "venue": {
      const venueId = rest[0];
      if (!venueId) return null;
      if (rest[1] === "orders") return `/venue/${venueId}?module=orders`;
      // Issue #3386: Mingla's answer to a venue details change request lands
      // on Settings, where the Venue details card shows the new details or the
      // reason it was not approved.
      if (rest[1] === "settings") return `/venue/${venueId}?module=settings`;
      // #4490 spec 08 O2: a Till card payment that ended unseen or landed late
      // opens the Till on its checks.
      if (rest[1] === "till") return `/venue/${venueId}/till?checks=1`;
      // #4931 F-8: a stay request, attention or booking opens the venue's
      // Requests, where the team handles stays.
      if (rest[1] === "requests") return `/venue/${venueId}?module=requests`;
      return `/venue/${venueId}`;
    }
    case "(tabs)": {
      // e.g. mingla-business://(tabs)/marketing
      return `/(tabs)/${rest.join("/")}`;
    }
    default:
      return null;
  }
}

/**
 * Per-type NAV_TARGETS fallback (Sub-B §4.B.4). Used when `deepLink` is
 * absent or unparseable — every one of the 11 types (and the stripe.* set)
 * still lands somewhere. Pure given `data` (for entity ids) + the current
 * brand id.
 */
export function resolveBusinessNavTarget(
  data: BusinessPushData,
): BusinessNavTarget {
  const type = data.type ?? "";

  // 0) #4111 — a customer-enquiry push opens that enquiry's thread directly.
  // Its deep link (mingla-business://messages/{conversationId}) also resolves
  // there through the Messages route; the enquiry id skips that lookup.
  if (BRAND_ENQUIRY_PUSH_TYPES.has(type)) {
    const enquiryId = data.enquiryId ?? data.enquiry_id;
    if (typeof enquiryId === "string" && UUID_RE.test(enquiryId)) {
      return `/messages/enquiry/${enquiryId}`;
    }
  }

  // 0b) issue #3827 — a push whose type says the event is an RSVP opens the
  // RSVP dashboard; an /event deep link would open the ticketed screen.
  if (type === "business.rsvp_contribution_received") {
    const rsvpId = data.eventId ?? data.event_id ?? data.relatedId;
    if (typeof rsvpId === "string" && UUID_RE.test(rsvpId)) return `/rsvp/${rsvpId}`;
  }

  // 1) Prefer the explicit deep link when present + parseable.
  if (typeof data.deepLink === "string" && data.deepLink.length > 0) {
    const parsed = parseBusinessDeepLink(data.deepLink);
    if (parsed) {
      // #4734: a staff-audience support push opens the thread in staff view.
      const support = /^\/support\/([^/?#]+)(?:[?#].*)?$/.exec(parsed);
      // #4931: the retired Community's own notices never meant Help & Support.
      if (parsed === HELP_AND_SUPPORT_ROUTE && type.startsWith("business.community_")) return NOTIFICATIONS_ROUTE;
      return support ? supportThreadTarget(support[1], type) : parsed;
    }
  }

  // 2) Type fallback.
  const eventId = (data.eventId ?? data.relatedId) as string | undefined;
  const brandId = (data.brandId ?? currentBrandId() ?? undefined) as
    string | undefined;
  const paymentsTarget = brandId
    ? `/brand/${brandId}/payments`
    : ACCOUNT_FALLBACK;

  // #4238 W6b — an ad notice without its deep link still opens Promote, or
  // the ad itself when the payload names the plan.
  if (type.startsWith("business.ad_")) {
    const planId = (data.planId ?? data.plan_id) as string | undefined;
    return typeof planId === "string" && UUID_RE.test(planId)
      ? adTarget(planId, data.brandId ?? data.brand_id)
      : "/(tabs)/marketing/ads";
  }

  if (type.startsWith("business.discount_")) {
    const discountId = (data.discountId ?? data.relatedId) as
      string | undefined;
    if (!brandId) return ACCOUNT_FALLBACK;
    return discountId
      ? `/brand/${brandId}/discounts?focus=${discountId}`
      : `/brand/${brandId}/discounts`;
  }

  switch (type) {
    case "business.installment_failed":
    case "business.installment_at_risk":
      return eventId ? `/trip/${eventId}/money` : paymentsTarget;

    case "business.door_tap_not_completed":
    case "business.door_tap_paid_unseen":
      return eventId ? `/event/${eventId}/door` : ACCOUNT_FALLBACK;

    // #4931 F-5: an order notice that names its listing's kind opens that
    // kind's dashboard (an older one without a kind opens the event screen,
    // which sends RSVPs on to theirs).
    case "business.order_paid":
    case "business.event_sold_out":
    case "business.low_inventory":
    case "business.refund_processed":
      return eventId ? listingTarget(eventId, data.eventKind ?? data.event_kind) : ACCOUNT_FALLBACK;

    case "business.cancel_refunds_released":
    case "business.new_review":
      return eventId ? `/event/${eventId}` : ACCOUNT_FALLBACK;

    // #4931 F-1 + N1: a guest's message opens the guest chat (a Guest chat id
    // under /messages redirects to the guest room).
    case "business.brand_guest_message": {
      const conversationId = data.conversationId ?? data.conversation_id;
      return typeof conversationId === "string" && UUID_RE.test(conversationId)
        ? `/messages/${conversationId}`
        : "/messages";
    }

    // #4931 N2: RSVP notices open the RSVP's guests.
    case "business.rsvp_new":
    case "business.rsvp_approval_requested":
    case "business.rsvp_cancelled": {
      const rsvpId = data.eventId ?? data.event_id;
      return typeof rsvpId === "string" && UUID_RE.test(rsvpId) ? `/rsvp/${rsvpId}/guests` : ACCOUNT_FALLBACK;
    }

    // #4931 N2: a free ticket opens the event's guests, or the experience or
    // trip dashboard.
    case "business.free_ticket_claimed": {
      const id = data.eventId ?? data.event_id;
      if (typeof id !== "string" || !UUID_RE.test(id)) return ACCOUNT_FALLBACK;
      const kind = data.eventKind ?? data.event_kind;
      return kind === "experience" || kind === "trip" ? listingTarget(id, kind) : `/event/${id}/guests`;
    }

    // #4931 F-8: stay notices open the venue's Requests.
    case "business.stay_request_received":
    case "business.stay_reconciliation_attention":
    case "business.stay_booking_confirmed": {
      const venueId = data.venueId ?? data.venue_id;
      return typeof venueId === "string" && UUID_RE.test(venueId)
        ? `/venue/${venueId}?module=requests`
        : ACCOUNT_FALLBACK;
    }

    // #3281 3e: the meeting point reminder opens the order (or the orders list).
    case "business.meeting_point_due": {
      const id = data.eventId ?? data.event_id;
      return typeof id === "string" && UUID_RE.test(id)
        ? `/event/${id}${orderPath("orders", data.orderId ?? data.order_id)}`
        : ACCOUNT_FALLBACK;
    }

    case "business.dispute_opened":
    case "business.dispute_action_needed":
    case "business.payout_paid":
    case "business.payout_late":
    case "business.payout_debt_withheld":
    case "business.payout_failed":
    case "business.payout_waiting_for_bank":
    case "business.payouts_paused":
    case "business.payouts_resumed":
    case "business.account_status_changed":
      return paymentsTarget;

    case "business.claim_decision":
      return brandId ? `/brand/${brandId}/listing` : ACCOUNT_FALLBACK;

    case "business.team_member_joined":
      return brandId ? `/brand/${brandId}/team` : ACCOUNT_FALLBACK;

    // #2829 W9r — a marketing manager asked a brand admin to publish, confirm a
    // review, change an address… A push without its deep link still opens the
    // Website section (at the asked-about section when the payload names it).
    case "business.site_admin_requested":
    case "business.site_plan_reminder":
      return brandId ? websiteTarget(brandId, data.section) : ACCOUNT_FALLBACK;

    // #4453 — the Mingla team finished a website change the owner asked for:
    // the Website workspace, on that request (payload: ticket_id, brand_id).
    case "business.website_request_ready": {
      const requestBrandId = String(data.brand_id ?? brandId);
      return UUID_RE.test(requestBrandId)
        ? websiteTarget(requestBrandId, undefined) + websiteRequestQuery(data.ticketId || data.ticket_id || data.relatedId)
        : ACCOUNT_FALLBACK;
    }

    case "business.community_announcement":
      return announcementTarget(data.announcementId ?? data.announcement_id);

    // #4420/#4931 — the roadmap, ideas and questions left the Host app: the list.
    case "business.community_roadmap_updated":
    case "business.community_new_reply":
    case "business.community_answer":
      return NOTIFICATIONS_ROUTE;

    // META-ORCH-1104: support reply / new-ticket → the support thread. The
    // ticket id rides data.ticketId (notify-support payload) or relatedId.
    case "business.support_message":
    case "business.support_new_ticket":
    // #4382: status changes and the Product "it's live" message open the thread too.
    case "business.support_status_changed":
    case "business.support_product_update":
    // #4734: a host's reply to staff has no other way to reach its thread
    // (it used to fall to Account without its deep link).
    case "business.support_ticket_reply": {
      // #4734 SC-15: no (or a malformed) ticket id: the support home (Support tab / Messages).
      return supportThreadTarget((data.ticketId ?? data.ticket_id ?? data.relatedId) as string | undefined, type);
    }
    case "business.brand_enquiry_new":
    case "business.brand_enquiry_message":
    case "business.brand_enquiry_nudge": {
      const conversationId = (data.conversationId ??
        data.conversation_id) as string | undefined;
      return typeof conversationId === "string" && UUID_RE.test(conversationId)
        ? `/messages/${conversationId}`
        : "/messages";
    }
    case "business.brand_group_message": {
      const conversationId = (data.conversationId ??
        data.conversation_id ??
        data.relatedId) as string | undefined;
      return conversationId ? `/messages/${conversationId}` : "/messages";
    }

    // Issue #1791 (SPEC #1788 P-54): the two venue-order types. Both carry a
    // `deepLink` today, so branch 1 above normally wins — this is the fallback
    // for a push that arrives without one (an older sender, a stripped
    // payload), and it must still land on the QUEUE. A staff member woken by
    // "nobody has picked this up" needs one tap to the ticket, not a hunt.
    case "business.venue_order_placed":
    case "business.venue_order_unacknowledged": {
      const venueId = (data.venueId ?? data.relatedId) as string | undefined;
      return venueId ? `/venue/${venueId}?module=orders` : ACCOUNT_FALLBACK;
    }

    // Issue #3386: a push without its deep link still reaches the venue's
    // Settings, never the account tab.
    // #4490 spec 08 §11 T5: "Ready · {destination}" opens the Till on its checks.
    case "business.venue_order_ready":
    case "business.venue_till_paid_late":
    case "business.venue_till_tap_paid_unseen":
    case "business.venue_till_tap_not_completed": {
      const venueId = data.venueId as string | undefined;
      return venueId ? `/venue/${venueId}/till?checks=1` : ACCOUNT_FALLBACK;
    }

    case "business.venue_details_change_decision": {
      const venueId = (data.venueId ?? data.relatedId) as string | undefined;
      return venueId ? `/venue/${venueId}?module=settings` : ACCOUNT_FALLBACK;
    }

    default:
      // stripe.* compliance types → payments; anything else → account.
      if (type.startsWith("stripe.")) return paymentsTarget;
      return ACCOUNT_FALLBACK;
  }
}

/**
 * Mark a notification row read + push_clicked (fire-and-forget). Reading goes
 * through the inbox function (#4931); no function records a click yet, so that
 * stamp is this app's one direct write, by `id` only.
 */
function markRowClicked(notificationId: string): void {
  void supabase.rpc("inbox_read_v1", { p_app: "host", p_ids: [notificationId], p_brand: null }).then(({ error }) => {
    if (error) console.warn("[businessNotificationRouting] mark read failed:", error.message);
  });
  // I-PROPOSED-I: chain `.select("id")` so the update returns affected rows and
  // we verify exactly one was touched (a 0-row result means RLS blocked it or
  // the id was stale — surfaced, never silently swallowed).
  void supabase
    .from("notifications")
    .update({ push_clicked: true, push_clicked_at: new Date().toISOString() })
    .eq("id", notificationId)
    .select("id")
    .then(({ data, error }) => {
      if (error) {
        console.warn(
          "[businessNotificationRouting] markRowClicked failed:",
          error.message,
        );
      } else if (!data || data.length === 0) {
        console.warn(
          "[businessNotificationRouting] markRowClicked: no row updated for",
          notificationId,
        );
      }
    });
}

type ExpoRouter = ReturnType<typeof useRouter>;

export interface ProcessBusinessNotificationDeps {
  /** expo-router instance from the registering component. */
  router: Pick<ExpoRouter, "push">;
  /** True once auth is ready + a user is signed in. */
  isAuthenticated: boolean;
  /** Stash for a tap that arrives before auth (replayed post-login). */
  stashDeferred: (target: BusinessNavTarget) => void;
  /**
   * #3720 — false while auth is still loading or the boot index → Home
   * redirect can still overwrite an immediate push. When false, the resolved
   * target is held via `holdLaunchTarget` for a single flush after startup.
   */
  navigationStartupSettled: boolean;
  /** Hold an authenticated target until startup navigation has settled. */
  holdLaunchTarget: (target: BusinessNavTarget) => void;
}

/**
 * Handle a tapped business push: mark read, track, navigate. When
 * unauthenticated, stash the resolved target for post-login replay (mirrors
 * consumer deferred-deeplink behavior). When authenticated but startup is not
 * settled, hold the target instead of pushing (cold-start Home race).
 */
export function processBusinessNotification(
  data: BusinessPushData,
  deps: ProcessBusinessNotificationDeps,
): void {
  const target = resolveBusinessNavTarget(data);

  if (!deps.isAuthenticated) {
    deps.stashDeferred(target);
    return;
  }

  if (
    typeof data.notificationId === "string" &&
    data.notificationId.length > 0
  ) {
    markRowClicked(data.notificationId);
  }

  try {
    mixpanelService.track("Business Push Notification Clicked", {
      notification_type: data.type ?? "unknown",
      notification_id: data.notificationId ?? "unknown",
    });
  } catch {
    // analytics best-effort
  }

  if (!deps.navigationStartupSettled) {
    deps.holdLaunchTarget(target);
    return;
  }

  deps.router.push(target as never);
}
