/**
 * #3720 — Host-facing support identity.
 *
 * Historical messages that predate real-person attribution use this neutral
 * fallback. New replies snapshot the authenticated staff member's display name
 * and render `Actual name · Mingla Support` in both the thread and push.
 */

export const SUPPORT_HOST_FACING_AGENT = "Mingla Support" as const;

/** Help Centre videos — "Browse all help videos" opens it in the browser. */
export const HELP_CENTRE_URL = "https://usemingla.com/help" as const;

/**
 * The Help & Support screen: Account → Settings → Help & Support. One route for
 * every "Get help" in the app (the Tap to Pay screens too, #4271).
 */
export const HELP_AND_SUPPORT_ROUTE = "/account/support" as const;

/**
 * #4420 — every "Get help" button: Help & Support on Support, with "A person"
 * selected (Payments, Door, Tap to Pay, Host Ads).
 */
export const HELP_SUPPORT_PERSON_ROUTE = "/account/support?tab=support&mode=person" as const;

/** #4734 D15 — Ask Ari, from Mingla Support in Messages. */
export const HELP_SUPPORT_ARI_ROUTE = "/account/support?tab=support&mode=ari" as const;

/** #4420 — a closed conversation's "Start a new request". */
export const HELP_SUPPORT_NEW_CONVERSATION_ROUTE =
  "/account/support?tab=support&mode=person&new=1" as const;

/** #4931 — updates from Mingla live in the notifications list; so do links to the retired Community. */
export const NOTIFICATIONS_ROUTE = "/notifications" as const;

/** #4931 — the list with "From Mingla" open. */
export const NOTIFICATIONS_NEWS_ROUTE = "/notifications?open=news" as const;

/** #4931 — an old announcement link: the list with that message open. */
export const notificationsUpdateRoute = (announcementId: string): string =>
  `/notifications?update=${encodeURIComponent(announcementId)}`;
