// Issue #4383 — the Push composer's "Opens" choices and its wording.
//
// The one source of truth for where a push may open is
// supabase/functions/_shared/adminPushDestinations.ts; this file restates its
// app, value and label columns for the Admin screen, and
// supabase/functions/_shared/__tests__/issue_4383_admin_push.implementor.test.ts
// asserts the two (and the migration's SQL) agree. Never add a row here alone.
//
// Pure module: no React, no Supabase, so the plain node tests run it.

export const EXPLORER_DESTINATIONS = Object.freeze([
  Object.freeze({ value: "explore", label: "Explore" }),
  Object.freeze({ value: "discover", label: "Discover" }),
  Object.freeze({ value: "likes", label: "Likes" }),
  Object.freeze({ value: "tickets", label: "Their tickets" }),
  Object.freeze({ value: "profile", label: "Profile" }),
]);

export const HOST_DESTINATIONS = Object.freeze([
  Object.freeze({ value: "home", label: "Home" }),
  Object.freeze({ value: "create_event", label: "Create an event" }),
  Object.freeze({ value: "payments", label: "Payments" }),
  Object.freeze({ value: "website", label: "Website" }),
  Object.freeze({ value: "discounts", label: "Discounts" }),
  Object.freeze({ value: "followers", label: "Followers" }),
  Object.freeze({ value: "community", label: "Help & Support" }),
]);

export const DEFAULT_EXPLORER_DESTINATION = "explore";
export const DEFAULT_HOST_DESTINATION = "community";

export const PUSH_AUDIENCES = Object.freeze([
  Object.freeze({ value: "hosts", label: "Hosts", app: "Host app" }),
  Object.freeze({ value: "explorers", label: "Explorers", app: "Explorer app" }),
  Object.freeze({ value: "both", label: "Hosts and explorers", app: "Explorer app and Host app" }),
  // #5073: explorers who are creators or active Mingla Locals. The server decides who that is.
  Object.freeze({ value: "creators", label: "Creators and Locals", app: "Explorer app" }),
]);

export const PUSH_TITLE_MAX = 65;
export const PUSH_BODY_MAX = 1000;
export const PUSH_TODO_MAX = 500;
export const PUSH_BUTTON_MAX = 24;

export function audienceLabel(value) {
  return PUSH_AUDIENCES.find((a) => a.value === value)?.label || "Unknown audience";
}

export function audienceApps(value) {
  return PUSH_AUDIENCES.find((a) => a.value === value)?.app || "";
}

export function sendsToHosts(audience) {
  return audience === "hosts" || audience === "both";
}

export function sendsToExplorers(audience) {
  return audience === "explorers" || audience === "both" || audience === "creators";
}

export function explorerDestinationLabel(value) {
  return EXPLORER_DESTINATIONS.find((d) => d.value === value)?.label || null;
}

export function hostDestinationLabel(value) {
  return HOST_DESTINATIONS.find((d) => d.value === value)?.label || null;
}

/** "Explorer app: Discover · Host app: Home" for the review modal and lists. */
export function opensLabel(push) {
  const parts = [];
  if (sendsToExplorers(push?.audience)) parts.push(`${explorerDestinationLabel(push.explorer_target) || "Explore"} in the Explorer app`);
  if (sendsToHosts(push?.audience)) parts.push(`${hostDestinationLabel(push.host_target) || "Help & Support"} in the Host app`);
  return parts.join(" and ");
}

/**
 * Who a push reaches, from the live counts, and how long it takes at the
 * server's pace (admin_push_schedule_v1 pace_per_minute). Both send one to
 * each app, so a host with both apps counts twice in `rows`, never in
 * `people`. A count that isn't here yet is null, never 0, and never another
 * audience's: a server from before #5073 has no creators count.
 */
export function pushReach(audience, counts, pace = null) {
  const known = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  const hosts = known(counts?.hosts);
  const explorers = known(counts?.explorers);
  const people = known(counts?.[audience]);
  const rows = audience !== "both" ? people : hosts === null || explorers === null ? null : hosts + explorers;
  const perMinute = known(pace);
  return { people, rows, minutes: rows === null || !perMinute ? null : Math.max(1, Math.ceil(rows / perMinute)) };
}
