// Issue #4383 — where an Admin push may open (spec §4.6). THE one source of
// truth for the Push screen's "Opens" choices.
//
// A push may only open a screen a person can see in the app today, named on
// the Admin screen by its on-screen name. Each row is proven by executing it
// through the app's real router (app-mobile parseDeepLink/executeDeepLink and
// mingla-business resolveBusinessNavTarget); see the #4383 destination tests.
//
// NOT offered, on purpose:
//   mingla://connections          the internal id of the Chats tab: there is no
//                                 Connections screen, and Chats is no place for a
//                                 broadcast
//   mingla-business://home        no parser case: the tap would fall back by type
//   mingla://saved               needs an entity
//
// Restated (and tested to agree) in:
//   supabase/migrations/20290321034931_issue_4931_pushes.sql
//     (the CHECK constraints and issue_4383_push_deep_link)
//   mingla-admin/src/lib/pushDestinations.js (labels for the composer)
//
// Pure module: no imports, so Deno, the app tests and the drain all load it.

export type AdminPushApp = "explorer" | "host";

export interface AdminPushDestination {
  app: AdminPushApp;
  /** The value stored in admin_push_campaigns.explorer_target / host_target. */
  value: string;
  /** What the Admin screen calls it (the app's own on-screen name). */
  label: string;
  /** The deep link the push carries. `<brand>` is the host's own brand, filled in for each host. */
  deepLink: string;
  /** True for each app's default choice. */
  isDefault: boolean;
}

export const ADMIN_PUSH_DESTINATIONS: readonly AdminPushDestination[] = Object.freeze([
  Object.freeze({ app: "explorer", value: "explore", label: "Explore", deepLink: "mingla://home", isDefault: true }),
  Object.freeze({ app: "explorer", value: "discover", label: "Discover", deepLink: "mingla://discover", isDefault: false }),
  Object.freeze({ app: "explorer", value: "likes", label: "Likes", deepLink: "mingla://likes", isDefault: false }),
  Object.freeze({ app: "explorer", value: "tickets", label: "Their tickets", deepLink: "mingla://likes?tab=calendar", isDefault: false }),
  Object.freeze({ app: "explorer", value: "profile", label: "Profile", deepLink: "mingla://profile", isDefault: false }),
  Object.freeze({ app: "host", value: "home", label: "Home", deepLink: "mingla-business://(tabs)/home", isDefault: false }),
  Object.freeze({ app: "host", value: "create_event", label: "Create an event", deepLink: "mingla-business://event/create", isDefault: false }),
  Object.freeze({ app: "host", value: "payments", label: "Payments", deepLink: "mingla-business://brand/<brand>/payments", isDefault: false }),
  Object.freeze({ app: "host", value: "website", label: "Website", deepLink: "mingla-business://brand/<brand>/website", isDefault: false }),
  Object.freeze({ app: "host", value: "discounts", label: "Discounts", deepLink: "mingla-business://brand/<brand>/discounts", isDefault: false }),
  Object.freeze({ app: "host", value: "followers", label: "Followers", deepLink: "mingla-business://(tabs)/marketing/people", isDefault: false }),
  Object.freeze({ app: "host", value: "community", label: "Help & Support", deepLink: "mingla-business://community", isDefault: true }),
] as AdminPushDestination[]);

/** The push category each app's rows are sent as (the prefix picks the OneSignal app). */
export const ADMIN_PUSH_CATEGORY: Readonly<Record<AdminPushApp, string>> = Object.freeze({
  explorer: "mingla_updates",
  host: "business.mingla_update",
});

export const ADMIN_PUSH_CATEGORIES: ReadonlySet<string> = new Set(Object.values(ADMIN_PUSH_CATEGORY));

/** #4931: an alert the team builds from its own starts and conditions, one kind per app. */
export const CUSTOM_ALERT_CATEGORY: Readonly<Record<AdminPushApp, string>> = Object.freeze({
  explorer: "custom_alert",
  host: "business.custom_alert",
});
export const CUSTOM_ALERT_CATEGORIES: ReadonlySet<string> = new Set(Object.values(CUSTOM_ALERT_CATEGORY));

const BRAND = "<brand>";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True when this link is that destination, with one real brand id where it says `<brand>`. */
function opens(row: AdminPushDestination, deepLink: string): boolean {
  if (!row.deepLink.includes(BRAND)) return row.deepLink === deepLink;
  const [before, after] = row.deepLink.split(BRAND);
  return deepLink.startsWith(before) && deepLink.endsWith(after) &&
    UUID.test(deepLink.slice(before.length, deepLink.length - after.length));
}

/** The first part of a long message, cut at a word, for the lock screen. The list holds all of it. */
export function lockScreenText(body: string, max = 178): string {
  const text = body.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const words = cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : text.slice(0, max);
  return words.replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** The button in the email, when the team gave the push one. */
export function adminPushEmailCta(
  category: string,
  payload: Record<string, unknown>,
  deepLink: string | null | undefined,
): { label: string; url: string; note: string } | undefined {
  const label = typeof payload.button === "string" ? payload.button.trim() : "";
  const url = category === ADMIN_PUSH_CATEGORY.host ? adminPushWebUrl(deepLink) : null;
  if (!label || !url) return undefined;
  return { label, url, note: "The button opens Mingla Host." };
}

/** The same place on the Host website, for the button in the email. */
function adminPushWebUrl(deepLink: string | null | undefined): string | null {
  const row = ADMIN_PUSH_DESTINATIONS.find((one) => one.app === "host" && typeof deepLink === "string" && opens(one, deepLink));
  if (!row) return null;
  return `https://host.usemingla.com/${
    row.value === "community" ? "account/support" : deepLink!.replace("mingla-business://", "").replace("(tabs)/", "")
  }`;
}

/** Is this deep link one this category may carry? Anything else is refused, never rewritten. */
export function adminPushDeepLinkValid(category: string, deepLink: string | null | undefined): boolean {
  const app = (Object.keys(ADMIN_PUSH_CATEGORY) as AdminPushApp[]).find((key) => ADMIN_PUSH_CATEGORY[key] === category);
  if (!app || typeof deepLink !== "string") return false;
  return ADMIN_PUSH_DESTINATIONS.some((row) => row.app === app && opens(row, deepLink));
}

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** The two pages of its own a custom alert can open: the event it is about, and the host. */
const CUSTOM_ALERT_PAGES: Readonly<Record<AdminPushApp, RegExp>> = Object.freeze({
  explorer: new RegExp(`^mingla://(?:event/${ID}|b/[^/?#\\s]+)$`),
  host: new RegExp(`^mingla-business://(?:event|experience|trip|rsvp|brand)/${ID}$`),
});

/** A custom alert opens one of its own pages or a place in the table above, in its own app. */
export function customAlertDeepLinkValid(category: string, deepLink: string | null | undefined): boolean {
  const app = (Object.keys(CUSTOM_ALERT_CATEGORY) as AdminPushApp[]).find((key) => CUSTOM_ALERT_CATEGORY[key] === category);
  if (!app || typeof deepLink !== "string") return false;
  return CUSTOM_ALERT_PAGES[app].test(deepLink) ||
    ADMIN_PUSH_DESTINATIONS.some((row) => row.app === app && opens(row, deepLink));
}

/** The deep link for a stored value, or null when the pair is not in the table. */
export function adminPushDeepLink(app: AdminPushApp, value: string): string | null {
  return ADMIN_PUSH_DESTINATIONS.find((row) => row.app === app && row.value === value)?.deepLink ?? null;
}
