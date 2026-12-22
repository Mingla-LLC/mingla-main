// Issue #4226 Phase 2 — the ONE People filter, in plain words. Pure module:
// no React, no Supabase; a node test runs it.
//
// The server owns every rule (admin_people_filter / admin_people_facets /
// admin_people_filter_counts, migration 20281118024226). People and Email both
// send the SAME filter object, so a play's count on Email equals the People
// count. This file names the keys and values, builds the tabs, the Activation
// plays and the hand-off links, and never decides who matches.

/** Every filter key (mirror of admin_people_filter_check; a test pins it). */
export const PEOPLE_FILTER_KEYS = Object.freeze([
  "track",
  "who",
  "via",
  "upload",
  "card",
  "explorer_stage",
  "host_next_step",
  "stopped_step",
  "source",
  "activity_status",
  "country",
  "city",
  "payout_country",
  "bank_connected",
  "joined_window",
  "joined_from",
  "joined_to",
  "brand_id",
  "emails_ok",
  "search",
]);

/**
 * #4847: keys that take several values (an array of strings; one value may also be a plain string). Every other key
 * takes one value. Mirror of admin_people_filter_check's multi list.
 */
export const MULTI_KEYS = Object.freeze([
  "who", "explorer_stage", "host_next_step", "stopped_step", "source", "activity_status", "country", "city",
  "via", "upload", "card", "emails_ok",
]);
const MULTI = new Set(MULTI_KEYS);

/** #4847 "Who": a person counts under every value that fits ("Both apps" is also an Explorer and a Host). */
export const WHO_VALUES = Object.freeze(["explorer", "host", "both", "signing_up", "lead", "buyer", "contact", "internal"]);
export const WHO_LABELS = Object.freeze({
  explorer: "Explorer",
  host: "Host",
  both: "Both apps",
  signing_up: "Signing up",
  lead: "Lead, no app",
  buyer: "Ticket buyer",
  contact: "Host contact",
  internal: "Staff or test",
});

/** #4847 "Came in via": the earliest evidence of how someone reached Mingla. */
export const VIA_VALUES = Object.freeze(["upload", "form", "flow", "book_a_call", "tool", "beta", "ticket", "host_contact", "invite", "app"]);
export const VIA_LABELS = Object.freeze({
  upload: "Upload",
  form: "Website form",
  flow: "Flow",
  book_a_call: "Book a call",
  tool: "Free tool",
  beta: "Beta waitlist",
  ticket: "Ticket purchase",
  host_contact: "Added by a host",
  invite: "Invite",
  app: "App sign-up",
});

/** #4847: why a bulk email does or does not reach someone (the server's email_status). */
export const EMAIL_STATUS_LABELS = Object.freeze({
  ok: "Can email",
  no_email: "No email, phone only",
  internal: "Staff or test",
  unsubscribed: "Unsubscribed",
  do_not_contact: "Do not contact",
  warm_intro_only: "Warm intro only",
  bounced: "Bounced before",
  no_consent: "Didn't agree to marketing",
});

/**
 * "Came in via" in two lines, so nothing is cut off and the column stays short. An upload's label from the server is
 * "Upload · <list> · <uploader> · <date>": the first line is "Upload · <list> · <date>", the second "Uploaded by
 * <uploader>". Every other label is one line. All of the label's text is shown either way.
 */
const SHORT_DATE_RE = /^\d{1,2} [A-Z][a-z]{2}( \d{4})?$/;
export function viaLines(label) {
  const text = String(label || "").trim();
  if (!text) return { first: "", second: "" };
  const parts = text.split(" · ");
  if (parts[0] !== "Upload" || parts.length < 3) return { first: text, second: "" };
  const date = SHORT_DATE_RE.test(parts[parts.length - 1]) ? parts.pop() : null;
  const uploader = parts.length >= 3 ? parts.pop() : null;
  const first = [...parts, ...(date ? [date] : [])].join(" · ");
  return { first, second: uploader ? `Uploaded by ${uploader}` : "" };
}

export function emailStatusLabel(value) {
  return (typeof value === "string" && Object.hasOwn(EMAIL_STATUS_LABELS, value) && EMAIL_STATUS_LABELS[value]) || "";
}

export const TRACK_LABELS = Object.freeze({
  explorers: "Explorers (incl. Both)",
  hosts: "Hosts (incl. Both)",
  both: "Both apps only",
  signing_up: "Signing up",
  no_account: "No Mingla account yet",
  no_account_buyers: "No account: ticket buyer",
  no_account_contacts: "No account: host contact",
  internal: "Staff and test",
});

export const EXPLORER_STAGES = Object.freeze(["signing_up", "onboarded", "exploring", "connected", "going", "regular"]);
export const EXPLORER_STAGE_LABELS = Object.freeze({
  signing_up: "Signing up",
  onboarded: "Onboarded",
  exploring: "Exploring",
  connected: "Connected",
  going: "Going",
  regular: "Regular",
});

/** The Host checklist, in order (spec D1). */
export const HOST_CHECKLIST = Object.freeze([
  Object.freeze({ key: "host_account", label: "Host account" }),
  Object.freeze({ key: "brand_created", label: "Brand created" }),
  Object.freeze({ key: "payout_country", label: "Payout country set" }),
  Object.freeze({ key: "offering_drafted", label: "First offering drafted" }),
  Object.freeze({ key: "published", label: "Published" }),
  Object.freeze({ key: "bank_connected", label: "Bank connected" }),
  Object.freeze({ key: "first_sale", label: "First sale" }),
  Object.freeze({ key: "repeat_seller", label: "Repeat seller" }),
]);

export const HOST_STEPS = Object.freeze([
  "team_member", "create_brand", "set_payout_country", "draft_offering", "publish",
  "connect_bank", "first_sale", "repeat_sale", "repeat_seller",
]);
export const HOST_STEP_LABELS = Object.freeze({
  team_member: "Team member",
  create_brand: "Next: create a brand",
  set_payout_country: "Next: set payout country",
  draft_offering: "Next: draft an offering",
  publish: "Next: publish",
  connect_bank: "Next: connect bank",
  first_sale: "Next: first sale",
  repeat_sale: "Next: a second offering sells",
  repeat_seller: "Repeat seller",
});

export const SOURCE_LABELS = Object.freeze({
  friend_invite: "Friend invite",
  collab_invite: "Collab invite",
  ticket_link: "Ticket link",
  host_invite: "Host invite",
  referral_link: "Referral link",
  web_ticket_first: "Web ticket first",
  paid_ad: "Paid ad",
  app_store: "App store",
  website: "Website",
  organic: "Organic",
  host_contact: "Host contact",
  web_checkout: "Web checkout",
  beta_lead: "Beta waitlist",
  app_lead: "App waitlist",
  lead: "Lead",
  unknown: "Unknown",
});

export const CONFIDENCE_LABELS = Object.freeze({ known: "Known", inferred: "Inferred", unknown: "Not known" });

export const ACTIVITY_LABELS = Object.freeze({
  active: "Active",
  cooling: "Cooling",
  dormant: "Dormant",
  never: "Never active",
});

export const CITY_SOURCE_LABELS = Object.freeze({
  discovery_city: "discovery city",
  custom_location: "custom location",
  event_city: "event city",
  host_city: "host city",
  brand_city: "brand city",
});

export const COUNTRY_SOURCE_LABELS = Object.freeze({
  profile: "profile",
  phone: "from phone",
  host_contact: "from the host",
  payout_country: "payout country",
  event: "event country",
});

const YES_NO = Object.freeze({ yes: "Yes", no: "No" });
const JOINED = Object.freeze({ "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days" });

const own = (map, value) => (typeof value === "string" && Object.hasOwn(map, value) ? map[value] : null);

/** The plain words for one filter value. Unknown values show as they are. */
export function optionLabel(key, value, fallback) {
  const text = value === null || value === undefined ? "" : String(value);
  switch (key) {
    case "track": return own(TRACK_LABELS, text) || text;
    case "explorer_stage": return own(EXPLORER_STAGE_LABELS, text) || text;
    case "host_next_step": return own(HOST_STEP_LABELS, text) || text;
    case "source": return own(SOURCE_LABELS, text) || text;
    case "activity_status": return own(ACTIVITY_LABELS, text) || text;
    case "stopped_step": return text === "none" ? "Step not recorded" : `Stopped at step ${text}`;
    case "bank_connected": return own(YES_NO, text) || text;
    case "emails_ok": return own(YES_NO, text) || text;
    case "joined_window": return own(JOINED, text) || text;
    case "brand_id": return fallback || "A brand";
    case "who": return own(WHO_LABELS, text) || text;
    case "via": return own(VIA_LABELS, text) || text;
    case "upload": return fallback || "A list";
    case "card": return text === "none" ? "No card" : fallback || text;
    default: return fallback || text;
  }
}

export const FILTER_LABELS = Object.freeze({
  track: "Track",
  explorer_stage: "Explorer stage",
  host_next_step: "Host next step",
  stopped_step: "Where they stopped",
  source: "Source",
  activity_status: "Activity",
  country: "Country",
  city: "City",
  payout_country: "Payout country",
  bank_connected: "Bank connected",
  joined_window: "Joined",
  joined_from: "Joined from",
  joined_to: "Joined through",
  brand_id: "Added by or bought from",
  emails_ok: "Can be emailed",
  search: "Search",
  who: "Who",
  via: "Came in via",
  upload: "Upload",
  card: "Card stage",
});

/**
 * Only the keys that narrow: no empty, "all" or unknown keys. A multi-value key keeps an array (trimmed, no blanks,
 * no repeats, in order); a plain string stays a string. A single-value key given a list keeps its first value.
 * Never mutates.
 */
export function cleanFilter(filter) {
  const out = {};
  if (!filter || typeof filter !== "object") return out;
  for (const key of PEOPLE_FILTER_KEYS) {
    const raw = filter[key];
    if (raw === null || raw === undefined) continue;
    if (Array.isArray(raw)) {
      const values = [...new Set(raw.map((v) => (v === null || v === undefined ? "" : String(v).trim())).filter((v) => v && v !== "all"))];
      if (!values.length) continue;
      out[key] = MULTI.has(key) ? values : values[0];
      continue;
    }
    const value = String(raw).trim();
    if (!value || value === "all") continue;
    out[key] = value;
  }
  return out;
}

/** The values a filter key holds, always as a list. */
export function filterValues(filter, key) {
  const raw = cleanFilter(filter)[key];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? raw : [raw];
}

/** Removable chips for a filter (the track is shown, not removable by chip). */
export function filterChips(filter, brandNames = {}) {
  const clean = cleanFilter(filter);
  return Object.entries(clean).map(([key, value]) => ({
    key,
    removable: key !== "track",
    label: `${FILTER_LABELS[key] || key}: ${(Array.isArray(value) ? value : [value])
      .map((v) => optionLabel(key, v, key === "brand_id" ? brandNames[v] : undefined)).join(", ")}`,
  }));
}

/** A filter without one key (a chip's ×). */
export function withoutKey(filter, key) {
  const next = { ...cleanFilter(filter) };
  delete next[key];
  return next;
}

// ── People tabs ─────────────────────────────────────────────────────────────
// Each tab is a track plus the strip (a stage filter) and the filters it
// offers. Options always come from admin_people_facets: values that exist in
// the tab, with how many people each would give.
export const JOURNEY_TABS = Object.freeze([
  Object.freeze({
    id: "explorers", label: "Explorers", track: "explorers",
    note: "Includes people on both apps.",
    strip: "explorer_stage", stripTitle: "Explorer stage",
    stripOrder: ["onboarded", "exploring", "connected", "going", "regular"],
    filters: ["source", "activity_status", "country", "city", "joined_window"],
  }),
  Object.freeze({
    id: "hosts", label: "Hosts", track: "hosts",
    note: "Includes people on both apps.",
    strip: "host_next_step", stripTitle: "Hosts by next step",
    stripOrder: ["create_brand", "set_payout_country", "draft_offering", "publish", "connect_bank", "first_sale", "repeat_sale", "repeat_seller", "team_member"],
    filters: ["bank_connected", "payout_country", "activity_status", "city", "source", "joined_window"],
  }),
  Object.freeze({
    id: "both", label: "Both apps", track: "both",
    note: "People who use the Explorer app and host.",
    strip: "host_next_step", stripTitle: "Both apps by host next step",
    stripOrder: ["create_brand", "set_payout_country", "draft_offering", "publish", "connect_bank", "first_sale", "repeat_sale", "repeat_seller", "team_member"],
    filters: ["explorer_stage", "activity_status", "country", "source"],
  }),
  Object.freeze({
    id: "signing", label: "Signing up", track: "signing_up",
    note: "Made an account, never finished Explorer onboarding, not a host.",
    strip: "stopped_step", stripTitle: "Where they stopped",
    stripOrder: null,
    filters: ["country", "source", "activity_status", "joined_window"],
  }),
  Object.freeze({
    id: "noaccount", label: "No account yet", track: "no_account",
    note: "People we can reach who never made a Mingla account.",
    strip: "track", stripTitle: "People with no Mingla account",
    stripOrder: ["no_account_buyers", "no_account_contacts"],
    stripLabels: { no_account_buyers: "Bought a ticket", no_account_contacts: "Host contact, never bought" },
    filters: ["brand_id", "city", "country", "emails_ok"],
  }),
  Object.freeze({
    id: "staff", label: "Staff and test", track: "internal",
    note: "Never emailed in bulk; left out of every other tab and count.",
    strip: null, stripTitle: null, stripOrder: null,
    filters: ["source", "activity_status"],
  }),
]);

export const DEFAULT_JOURNEY_TAB = "explorers";

// Old addresses (#/people?tab=incomplete, ticket-buyers, host-contacts, internal).
const TAB_ALIASES = Object.freeze({
  incomplete: "signing",
  "ticket-buyers": "noaccount",
  "host-contacts": "noaccount",
  internal: "staff",
});

export function journeyTabFor(value) {
  const id = typeof value === "string" && Object.hasOwn(TAB_ALIASES, value) ? TAB_ALIASES[value] : value;
  return JOURNEY_TABS.find((tab) => tab.id === id) || JOURNEY_TABS.find((tab) => tab.id === DEFAULT_JOURNEY_TAB);
}

/**
 * The filter a tab sends: its track, the strip choice and the filters. The
 * "No account yet" strip narrows the track itself (buyers or contacts).
 */
export function tabFilter(tab, { strip = null, filters = {}, search = "" } = {}) {
  const base = { ...cleanFilter(filters) };
  delete base.track;
  const out = { track: tab.track, ...base };
  if (strip && tab.strip === "track") out.track = strip;
  else if (strip && tab.strip) out[tab.strip] = strip;
  if (search && search.trim()) out.search = search.trim();
  return cleanFilter(out);
}

/** Same filter (ignoring blanks, key order and the order of a key's values)? */
export function sameFilter(a, b) {
  const x = cleanFilter(a);
  const y = cleanFilter(b);
  const kx = Object.keys(x);
  const norm = (v) => (Array.isArray(v) ? [...v].sort().join("\u0000") : String(v));
  return kx.length === Object.keys(y).length && kx.every((k) => Object.hasOwn(y, k) && norm(x[k]) === norm(y[k]));
}

/** Strip buttons from facets, in the tab's order, zeros kept visible but inert. */
export function stripOptions(tab, facets, counts) {
  if (!tab.strip) return [];
  if (tab.strip === "track") {
    return tab.stripOrder.map((value) => ({
      value,
      label: tab.stripLabels?.[value] || optionLabel("track", value),
      count: Number(counts?.[value] ?? 0),
    }));
  }
  const options = Array.isArray(facets?.[tab.strip]) ? facets[tab.strip] : [];
  const byValue = new Map(options.map((o) => [String(o.value), Number(o.count) || 0]));
  const order = tab.stripOrder || [...byValue.keys()].sort((a, b) => (a === "none" ? 1 : b === "none" ? -1 : Number(a) - Number(b)));
  return order.map((value) => ({ value, label: optionLabel(tab.strip, value), count: byValue.get(value) || 0 }));
}

/** Select options for one filter: only values that exist, each with a count. */
export function facetOptions(key, facets) {
  const options = Array.isArray(facets?.[key]) ? facets[key] : [];
  return options
    .filter((o) => Number(o.count) > 0 && o.value !== null && o.value !== undefined && o.value !== "")
    .map((o) => ({
      value: String(o.value),
      label: `${optionLabel(key, o.value, o.label)} (${Number(o.count).toLocaleString()})`,
      count: Number(o.count),
    }));
}

// ── Labels on rows ──────────────────────────────────────────────────────────
export function stageLabel(row) {
  if (!row) return "";
  if (row.person_kind === "internal") return "Staff and test";
  if (row.person_kind === "no_account_buyer") return "Bought a ticket";
  if (row.person_kind === "no_account_contact") return "Host contact, never bought";
  if (row.person_kind === "lead_no_app") return "Lead, no app";
  if (row.explorer_stage === "signing_up") {
    return row.explorer_stopped_step === null || row.explorer_stopped_step === undefined
      ? "Step not recorded"
      : `Stopped at step ${row.explorer_stopped_step}`;
  }
  const parts = [];
  if (row.explorer_stage) parts.push(EXPLORER_STAGE_LABELS[row.explorer_stage] || row.explorer_stage);
  if (row.host_next_step) {
    if (row.host_next_step === "team_member") {
      const team = row.host_checklist?.team_brands?.[0]?.name;
      parts.push(team ? `Team member at ${team}` : "Team member");
    } else {
      parts.push(HOST_STEP_LABELS[row.host_next_step] || row.host_next_step);
    }
  }
  return parts.join(" · ");
}

export function sourceLabel(row) {
  return own(SOURCE_LABELS, row?.source) || "Unknown";
}

export function confidenceLabel(row) {
  const base = own(CONFIDENCE_LABELS, row?.source_confidence) || "Not known";
  return row?.source_detail ? `${base} · ${row.source_detail}` : base;
}

export function placeLabel(row) {
  const city = row?.city ? `${row.city}` : "No city yet";
  return row?.country ? `${city}, ${row.country}` : city;
}

export function placeSourceLabel(row) {
  const parts = [];
  parts.push(row?.city_source ? own(CITY_SOURCE_LABELS, row.city_source) || row.city_source : "no city saved");
  if (row?.country_source) parts.push(`country ${own(COUNTRY_SOURCE_LABELS, row.country_source) || row.country_source}`);
  return parts.join(" · ");
}

export function activityLabel(row) {
  return own(ACTIVITY_LABELS, row?.activity_status) || "";
}

export function goingLabel(row) {
  const n = (v) => Number(v) || 0;
  const parts = [];
  if (n(row?.ticket_count)) parts.push(`${n(row.ticket_count)} ${n(row.ticket_count) === 1 ? "ticket" : "tickets"}`);
  if (n(row?.rsvp_count)) parts.push(`${n(row.rsvp_count)} ${n(row.rsvp_count) === 1 ? "RSVP" : "RSVPs"}`);
  if (n(row?.experience_count)) parts.push(`${n(row.experience_count)} ${n(row.experience_count) === 1 ? "experience" : "experiences"}`);
  return parts.length ? parts.join(" · ") : "0 bookings";
}

export function hostSummaryLabel(row) {
  const brands = Number(row?.brand_count) || 0;
  const live = Number(row?.published_count) || 0;
  if (!brands) return row?.host_next_step === "team_member" ? "On a brand team" : "No brand yet";
  return `${brands} ${brands === 1 ? "brand" : "brands"} · ${live} published`;
}

// ── The person panel ────────────────────────────────────────────────────────
const TABS_BY_KIND = Object.freeze({
  explorer: ["journey", "going", "social", "activity", "support"],
  host: ["journey", "brands", "money", "activity", "support"],
  both: ["journey", "going", "brands", "money", "social", "activity", "support"],
  signing_up: ["journey", "activity", "support"],
  internal: ["journey", "activity", "support"],
  no_account_buyer: ["details"],
  no_account_contact: ["details"],
  lead_no_app: ["details"],
});
const PANEL_TAB_LABELS = Object.freeze({
  journey: "Journey", going: "Going", social: "Social", activity: "Activity",
  support: "Support", brands: "Brands", money: "Money", details: "Details",
});

/** The panel's tabs for a kind of person. Non-hosts never get Brands or Money. */
export function panelTabsFor(kind) {
  const ids = own(TABS_BY_KIND, kind) || TABS_BY_KIND.explorer;
  return ids.map((id) => ({ id, label: PANEL_TAB_LABELS[id] }));
}

export function isHostKind(kind) {
  return kind === "host" || kind === "both";
}

/** The checklist with the next step marked (first unticked item). */
export function hostChecklistView(checklist) {
  const items = Array.isArray(checklist?.items) ? checklist.items : [];
  const byKey = new Map(items.map((item) => [item.key, item]));
  let nextMarked = false;
  return HOST_CHECKLIST.map((step) => {
    const item = byKey.get(step.key) || {};
    const done = item.done === true;
    const next = !done && !nextMarked;
    if (next) nextMarked = true;
    return { key: step.key, label: step.label, done, next, at: item.at || null };
  });
}

/** The Explorer ladder: done up to the current stage. */
export function explorerLadder(stage) {
  const index = EXPLORER_STAGES.indexOf(stage);
  return EXPLORER_STAGES.map((key, i) => ({
    key,
    label: EXPLORER_STAGE_LABELS[key],
    done: index >= 0 && i <= index,
    current: i === index,
  }));
}

// ── Activation plays (spec D8 + D10) ────────────────────────────────────────
// #4959: the ten plays now live in the database (admin_audiences, seeded built-in by migration 20290302004959,
// editable by admins). This list stays only as the record the seed was copied from; a test keeps the two equal.
// Nothing in the app reads it.
export const ACTIVATION_PLAYS = Object.freeze([
  Object.freeze({ id: "stuck", group: "Explorers", name: "Stuck in sign-up", who: "Made an account but stopped during onboarding.", goal: "Onboarded",
    filter: Object.freeze({ track: "signing_up" }),
    message: "You're one step away: finish setting up and we'll show you what's on near you this weekend." }),
  Object.freeze({ id: "nosave", group: "Explorers", name: "Onboarded, never saved", who: "Finished onboarding, no saves or swipes since.", goal: "Exploring",
    filter: Object.freeze({ track: "explorers", explorer_stage: "onboarded" }),
    message: "Here are five things happening in your city this week. Save one to get a reminder." }),
  Object.freeze({ id: "dormant", group: "Explorers", name: "Going, now dormant", who: "Had a ticket, RSVP or booking, inactive for 30+ days.", goal: "Going again",
    filter: Object.freeze({ track: "explorers", explorer_stage: "going", activity_status: "dormant" }),
    message: "New events from hosts you've been to are live. Take a look." }),
  Object.freeze({ id: "nobrand", group: "Hosts", name: "Hosts with no brand", who: "Opened the Host app but never finished creating a brand.", goal: "Brand created",
    filter: Object.freeze({ track: "hosts", host_next_step: "create_brand" }),
    message: "Set up your brand in five minutes, and we'll help you publish your first event." }),
  Object.freeze({ id: "nooffer", group: "Hosts", name: "Brand, no offering", who: "Created a brand, never drafted an event or experience.", goal: "First draft",
    filter: Object.freeze({ track: "hosts", host_next_step: "draft_offering" }),
    message: "Your brand is ready. Here's a template to draft your first event." }),
  Object.freeze({ id: "draft", group: "Hosts", name: "Draft, not published", who: "Has a draft, nothing published yet.", goal: "Published",
    filter: Object.freeze({ track: "hosts", host_next_step: "publish" }),
    message: "Your draft is nearly there. Publish it and start selling today." }),
  Object.freeze({ id: "nobank", group: "Hosts", name: "Published, no bank", who: "Has a live offering but no bank connected, so can't be paid.", goal: "Bank connected",
    filter: Object.freeze({ track: "hosts", host_next_step: "connect_bank" }),
    message: "You have a live event. Connect your bank so ticket money reaches you after each sale." }),
  Object.freeze({ id: "nosale", group: "Hosts", name: "Bank connected, no sale", who: "Ready to be paid, no ticket sold yet.", goal: "First sale",
    filter: Object.freeze({ track: "hosts", host_next_step: "first_sale" }),
    message: "Three ways hosts like you got their first ten sales." }),
  Object.freeze({ id: "buyers", group: "No Mingla account yet", name: "Ticket buyers, no account", who: "Bought on the web, never made a Mingla account. Marketing consent only.", goal: "Get the Explorer app",
    filter: Object.freeze({ track: "no_account_buyers" }),
    message: "Your tickets live in the Mingla app, plus what's on next from the hosts you love." }),
  Object.freeze({ id: "contacts", group: "No Mingla account yet", name: "Host contacts, never bought", who: "Uploaded by a host, never bought a ticket, no Mingla account.", goal: "First ticket",
    filter: Object.freeze({ track: "no_account_contacts" }),
    message: "Here's what's coming up from hosts in your city. Grab a spot before it sells out." }),
]);

/** The audience admin-send-email receives for a People filter. */
export function peopleAudience(filter) {
  return { mode: "people", people: cleanFilter(filter) };
}

// ── Hand-off links (People ⇄ Email) ─────────────────────────────────────────
export function encodeFilter(filter) {
  return encodeURIComponent(JSON.stringify(cleanFilter(filter)));
}

/** A filter from an address value; anything unreadable is "no filter". */
export function decodeFilter(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = JSON.parse(value.startsWith("%7B") || value.startsWith("%7b") ? decodeURIComponent(value) : value);
    const clean = cleanFilter(parsed);
    return Object.keys(clean).length ? clean : null;
  } catch {
    return null;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Email these N people": the composer, with this filter preloaded. */
export function emailHrefFor(filter) {
  return `#/email?compose=1&people=${encodeFilter(filter)}`;
}

/** "Email this person": the composer's One person search, prefilled. */
export function recipientHrefFor(email) {
  return `#/email?compose=1&recipient=${encodeURIComponent(String(email || "").trim())}`;
}

/**
 * #4959: "Add … and continue to send" after an upload: the composer with THAT list as the audience (a list audience,
 * so list rules apply and its count equals the upload review's "will receive").
 */
export function emailListHrefFor(list) {
  const id = String(list?.id || "");
  if (!UUID_RE.test(id)) return "#/email?compose=1";
  const revision = Number(list?.revision);
  return `#/email?compose=1&list=${id}${Number.isInteger(revision) && revision > 0 ? `&revision=${revision}` : ""}`;
}

/** The list an Email address carries (#/email?list=<id>&revision=<n>): { id, revision } or null. */
export function listFromHash(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const at = raw.indexOf("?");
  if (at < 0) return null;
  const params = new URLSearchParams(raw.slice(at + 1));
  const id = (params.get("list") || "").trim().toLowerCase();
  if (!UUID_RE.test(id)) return null;
  const revision = Number(params.get("revision"));
  return { id, revision: Number.isInteger(revision) && revision > 0 ? revision : null };
}

/** The recipient an Email address carries (#/email?recipient=...). */
export function recipientFromHash(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const at = raw.indexOf("?");
  if (at < 0) return null;
  const value = (new URLSearchParams(raw.slice(at + 1)).get("recipient") || "").trim();
  return value.length >= 2 && value.length <= 320 ? value : null;
}

/** The People filter an Email address carries (#/email?people=...). */
export function peopleFilterFromHash(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const at = raw.indexOf("?");
  if (at < 0) return null;
  return decodeFilter(new URLSearchParams(raw.slice(at + 1)).get("people"));
}

/** "See these people in People": the filter (its track read as Who), and the view it equals, if any. */
export function peopleHrefFor(filter) {
  const clean = whoFromTrack(filter);
  const view = viewForFilter(clean);
  return peopleHash({ viewId: view?.id || null, filter: clean });
}

// ── #4847: People on one screen — views, the old track as Who, the address ──────
/** The built-in views (saved filters) in the row above the list. Counts come from admin_people_page. */
export const PEOPLE_VIEWS = Object.freeze([
  Object.freeze({ id: "everyone", label: "Everyone", filter: Object.freeze({}) }),
  Object.freeze({ id: "explorers", label: "Explorers", filter: Object.freeze({ who: ["explorer"] }) }),
  Object.freeze({ id: "hosts", label: "Hosts", filter: Object.freeze({ who: ["host"] }) }),
  Object.freeze({ id: "leads", label: "Leads, no app", filter: Object.freeze({ who: ["lead"] }) }),
  Object.freeze({ id: "uploaded", label: "Uploaded", filter: Object.freeze({ via: ["upload"] }) }),
  Object.freeze({ id: "signing", label: "Signing up", filter: Object.freeze({ who: ["signing_up"] }) }),
  Object.freeze({ id: "buyers", label: "Buyers and contacts", filter: Object.freeze({ who: ["buyer", "contact"] }) }),
]);

/** The old track says the same as these Who values (staff and test only on the internal track). */
const TRACK_AS_WHO = Object.freeze({
  explorers: ["explorer"],
  hosts: ["host"],
  both: ["both"],
  signing_up: ["signing_up"],
  no_account: ["buyer", "contact", "lead"],
  no_account_buyers: ["buyer"],
  no_account_contacts: ["contact"],
  internal: ["internal"],
});

/** A filter with its track (from an old link, Email or a play) written as Who. Same people, one chip. */
export function whoFromTrack(filter) {
  const clean = cleanFilter(filter);
  if (!clean.track || clean.who || !Object.hasOwn(TRACK_AS_WHO, clean.track)) return clean;
  const out = { ...clean, who: [...TRACK_AS_WHO[clean.track]] };
  delete out.track;
  return out;
}

/** The built-in view a filter equals (search ignored), or null. */
export function viewForFilter(filter) {
  const clean = cleanFilter(filter);
  delete clean.search;
  return PEOPLE_VIEWS.find((v) => sameFilter(v.filter, clean)) || null;
}

// Old tab addresses (#/people?tab=...) and what each now opens.
const OLD_TAB_FILTERS = Object.freeze({
  explorers: { who: ["explorer"] },
  hosts: { who: ["host"] },
  both: { who: ["both"] },
  signing: { who: ["signing_up"] },
  incomplete: { who: ["signing_up"] },
  noaccount: { who: ["buyer", "contact"] },
  "ticket-buyers": { who: ["buyer"] },
  "host-contacts": { who: ["contact"] },
  staff: { who: ["internal"] },
  internal: { who: ["internal"] },
});

/**
 * Read a People address: #/people?tab=<view or old tab>&f=<filter>&person=<key>. A filter in the address wins
 * (its track read as Who); else the view's (or the old tab's) filter. #/people?view=record&userId=<id> is the
 * full record.
 */
export function readPeopleHash(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const at = raw.indexOf("?");
  const params = new URLSearchParams(at >= 0 ? raw.slice(at + 1) : "");
  const userId = params.get("userId");
  const tab = params.get("tab");
  const fromAddress = decodeFilter(params.get("f"));
  const view = PEOPLE_VIEWS.find((v) => v.id === tab) || null;
  let filter;
  if (fromAddress) filter = whoFromTrack(fromAddress);
  else if (view) filter = cleanFilter(view.filter);
  else if (tab && Object.hasOwn(OLD_TAB_FILTERS, tab)) filter = cleanFilter(OLD_TAB_FILTERS[tab]);
  else filter = {};
  return {
    filter,
    personKey: params.get("person") || (userId && params.get("view") !== "record" ? `u:${userId}` : null),
    userId,
    view: params.get("view"),
  };
}

/** A People address for a filter (and an open person). The view id is kept when the filter is that view. */
export function peopleHash({ viewId = null, filter = {}, personKey = null } = {}) {
  const params = new URLSearchParams();
  const clean = cleanFilter(filter);
  const view = viewId ? PEOPLE_VIEWS.find((v) => v.id === viewId) : null;
  const isView = view && sameFilter(view.filter, clean);
  if (isView) params.set("tab", view.id);
  if (!isView && Object.keys(clean).length) params.set("f", JSON.stringify(clean));
  if (personKey) params.set("person", personKey);
  const q = params.toString();
  return q ? `#/people?${q}` : "#/people";
}

/** One chip value, toggled in or out of a multi-value key (or set / cleared for a single-value key). */
export function flipFilterValue(filter, key, value) {
  const clean = cleanFilter(filter);
  if (!MULTI.has(key)) {
    const next = { ...clean };
    if (next[key] === value) delete next[key];
    else next[key] = value;
    return next;
  }
  const current = filterValues(clean, key);
  const values = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  const next = { ...clean };
  if (values.length) next[key] = values;
  else delete next[key];
  return next;
}

/** The chip's text: "Who" when empty, "Who: Host" for one value, "Who: 2 chosen" for more. */
export function chipText(key, values, labelOf = (v) => optionLabel(key, v)) {
  const label = FILTER_LABELS[key] || key;
  if (!values.length) return label;
  return values.length === 1 ? `${label}: ${labelOf(values[0])}` : `${label}: ${values.length} chosen`;
}

// ── Saved groups (moved to the team, #4959 §5.7) ────────────────────────────
// Before #4959 a saved group lived in one browser (localStorage). The composer offers a full admin a one-time
// "Move to team" that saves each as a shared audience and then forgets the key. This is the only reader left.
export const LEGACY_SAVED_GROUPS_KEY = "mingla_admin_people_groups_v1";

/** The groups this browser still holds: [{ name, filter }]. Broken or missing storage reads as none. */
export function readLegacySavedGroups(storage) {
  try {
    const raw = storage?.getItem(LEGACY_SAVED_GROUPS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((g) => g && typeof g.name === "string" && Object.keys(cleanFilter(g.filter)).length)
        .map((g) => ({ name: g.name.trim().slice(0, 80) || "Saved group", filter: cleanFilter(g.filter) }))
      : [];
  } catch {
    return [];
  }
}

/** Forget the browser's groups (only after every one was saved to the team). */
export function clearLegacySavedGroups(storage) {
  try {
    storage?.removeItem(LEGACY_SAVED_GROUPS_KEY);
  } catch {
    // Storage can be unavailable (private window); nothing to remove then.
  }
}

// ── #4847: People rows in words (the list and the Owner's CSV) ─────────────────
/** Who a row is, in the words of the Who filter. */
export function whoOfRow(row) {
  if (!row) return "";
  if (row.is_internal) return WHO_LABELS.internal;
  switch (row.app_status) {
    case "explorer": return WHO_LABELS.explorer;
    case "host": return WHO_LABELS.host;
    case "both": return WHO_LABELS.both;
    case "incomplete": return WHO_LABELS.signing_up;
    case "lead_no_app": return WHO_LABELS.lead;
    case "ticket_buyer_no_app": return WHO_LABELS.buyer;
    case "host_contact_no_app": return WHO_LABELS.contact;
    default: return "";
  }
}

/** The CSV the Owner downloads: the same columns the list shows. */
export const PEOPLE_CSV_COLUMNS = Object.freeze([
  { key: "name", label: "Person" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "who_label", label: "Who" },
  { key: "stage_label", label: "Stage" },
  { key: "via_label", label: "Came in via" },
  { key: "place_label", label: "Place" },
  { key: "card_label", label: "Card" },
  { key: "email_label", label: "Email status" },
  { key: "activity_label", label: "Activity" },
  { key: "joined_at", label: "Joined" },
  { key: "last_active_at", label: "Last active" },
  { key: "person_key", label: "Person key" },
]);

/** One row with the words the list shows, for the CSV. */
export function csvRow(row) {
  return {
    ...row,
    who_label: whoOfRow(row),
    stage_label: stageLabel(row),
    place_label: placeLabel(row),
    email_label: emailStatusLabel(row.email_status),
    activity_label: activityLabel(row) || (row.user_id ? "Never active" : ""),
  };
}

