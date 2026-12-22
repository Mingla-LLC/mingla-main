// Issue #4959 — the Email composer's audience row in plain words. Pure module: no React, no Supabase; a node test
// runs it.
//
// The server owns who matches (admin_audience_resolve through admin-send-email). This file names chips and
// reasons, builds the request and the stored definition, lays out the picker and decides when the review needs
// the count tick. It never decides who matches.

import {
  ACTIVITY_LABELS,
  EXPLORER_STAGES,
  EXPLORER_STAGE_LABELS,
  FILTER_LABELS,
  HOST_STEPS,
  HOST_STEP_LABELS,
  PEOPLE_FILTER_KEYS,
  TRACK_LABELS,
  cleanFilter,
  optionLabel,
  peopleAudience,
} from "./peopleFilter.js";

/** The five audience-only keys (mirror of admin_audience_filter_check; a test pins it). */
export const AUDIENCE_ONLY_KEYS = Object.freeze(["signed_up", "stopped_at", "upcoming_ticket", "language", "beta"]);
export const AUDIENCE_FILTER_KEYS = Object.freeze([...PEOPLE_FILTER_KEYS, ...AUDIENCE_ONLY_KEYS]);

/** Up to 5 filters added in the composer. */
export const MAX_ADDED_FILTERS = 5;
/** Everyone, or more than this many people, needs the count ticked in review (Seth decision 2). */
export const COUNT_TICK_THRESHOLD = 1000;

/** Sign-up steps people stop at (the keys the Explorer app records). */
export const STEP_KEY_LABELS = Object.freeze({
  welcome: "Welcome step",
  language: "Language step",
  details: "Details step",
  gender_identity: "Gender step",
  phone: "Phone step",
  otp: "Code step",
  intents: "Intents step",
  value_prop: "Intro step",
  location: "Location step",
  categories: "Categories step",
  travel_time: "Travel time step",
  celebration: "Celebration step",
  friends_and_pairing: "Friends step",
  none: "Step not recorded",
});

const YES_NO = Object.freeze({ yes: "Yes", no: "No" });
const own = (map, value) => (typeof value === "string" && Object.hasOwn(map, value) ? map[value] : null);

export const AUDIENCE_FIELD_LABELS = Object.freeze({
  ...FILTER_LABELS,
  explorer_stage: "Explorer stage",
  host_next_step: "Next step",
  signed_up: "Signed up",
  stopped_at: "Stopped at",
  upcoming_ticket: "Upcoming ticket",
  language: "Language",
  beta: "Beta tester",
});

/** The plain words for one value (a multi-value chip: each value's words, joined). */
export function audienceValueLabel(key, value, names = {}) {
  if (Array.isArray(value)) return value.map((v) => audienceValueLabel(key, v, names)).join(", ");
  const text = value === null || value === undefined ? "" : String(value);
  switch (key) {
    case "signed_up":
    case "upcoming_ticket":
    case "beta":
      return own(YES_NO, text) || text;
    case "stopped_at":
      return own(STEP_KEY_LABELS, text) || text;
    case "language":
      return names.language?.[text] || text;
    case "brand_id":
      return names.brand_id?.[text] || "A brand";
    case "track":
      return own(TRACK_LABELS, text) || text;
    default:
      return optionLabel(key, text, names[key]?.[text]);
  }
}

/**
 * A chip: { key, field, value }. `as` = "rule" (Field Value), "goal" (Not Value: the goal leaves them out) or
 * "done" (Done when Value, in the play sheet).
 */
export function chipFor(key, value, { as = "rule", names = {} } = {}) {
  const valueLabel = audienceValueLabel(key, value, names);
  if (as === "goal") return { key, field: "Not", value: key === "signed_up" && value === "yes" ? "Signed up" : valueLabel };
  if (as === "done") return { key, field: "Done when", value: key === "signed_up" && value === "yes" ? "Signed up" : valueLabel };
  return { key, field: AUDIENCE_FIELD_LABELS[key] || key, value: valueLabel };
}

/** A filter object's keys that narrow (no empty, "all" or unknown keys). */
export function cleanAudienceFilter(filter) {
  // The People keys clean exactly as People does (cleanFilter): a multi-value key keeps its array, the shape
  // admin_people_filter_check accepts, so a view saved from People opens and saves unchanged here. The five
  // audience-only keys take one value.
  const out = { ...cleanFilter(filter) };
  if (!filter || typeof filter !== "object") return out;
  for (const key of AUDIENCE_ONLY_KEYS) {
    const raw = Array.isArray(filter[key]) ? filter[key][0] : filter[key];
    if (raw === null || raw === undefined) continue;
    const value = String(raw).trim();
    if (!value || value === "all") continue;
    out[key] = value;
  }
  return out;
}

/** The read-only chips of a saved audience or play: its rules, its lists, its goal. */
export function definitionChips(item, { listNames = {}, names = {} } = {}) {
  if (!item) return [];
  const chips = [];
  const def = item.definition || {};
  for (const rule of Array.isArray(def.rules) ? def.rules : []) {
    for (const [key, value] of Object.entries(cleanAudienceFilter(rule))) chips.push(chipFor(key, value, { names }));
  }
  for (const id of Array.isArray(def.lists) ? def.lists : []) chips.push({ key: `list:${id}`, field: "List", value: listNames[id] || "A list" });
  for (const id of Array.isArray(def.exclude_lists) ? def.exclude_lists : []) chips.push({ key: `not_list:${id}`, field: "Not in list", value: listNames[id] || "A list" });
  for (const [key, value] of Object.entries(cleanAudienceFilter(item.goal))) chips.push(chipFor(key, value, { as: "goal", names }));
  return chips;
}

/** Chips added in the composer: [{ key, value }] → one rule each (the server ANDs them). */
export function addedRules(chips) {
  return (Array.isArray(chips) ? chips : []).slice(0, MAX_ADDED_FILTERS)
    .map((chip) => cleanAudienceFilter({ [chip.key]: chip.value }))
    .filter((rule) => Object.keys(rule).length > 0);
}

/**
 * The audience admin-send-email receives for the composer's choice.
 *   saved / list → { mode: "audience", base: { kind, id, revision }, rules }
 *   everyone     → { mode: "everyone" }  (its count equals today's)
 *   person       → { mode: "person", profileId | email }
 *   people       → { mode: "people", people }  (People's "Email these N people": counts equal People)
 */
export function audienceRequest(selection, chips = []) {
  if (!selection) return null;
  if (selection.type === "saved" || selection.type === "list") {
    return {
      mode: "audience",
      base: { kind: selection.type, id: selection.id, revision: Number(selection.revision) || 0 },
      rules: addedRules(chips),
    };
  }
  if (selection.type === "everyone") return { mode: "everyone" };
  if (selection.type === "person") {
    const r = selection.recipient || {};
    if (r.profile_id) return { mode: "person", profileId: r.profile_id };
    if (r.email) return { mode: "person", email: r.email };
    return null;
  }
  if (selection.type === "people") return peopleAudience(selection.filter || {});
  return null;
}

/** Does the review need "I checked the count"? Everyone always; anything over 1,000. */
export function needsCountTick(selection, willReceive) {
  return selection?.type === "everyone" || Number(willReceive) > COUNT_TICK_THRESHOLD;
}

const n = (value) => Number(value) || 0;

/** Everyone left out, by reason, in the order and words of the (why) popover. Zeros are hidden. */
export function leftOutReasons(estimate) {
  if (!estimate) return [];
  return [
    { key: "goal_reached", label: "Reached the goal", count: n(estimate.goal_reached) },
    { key: "no_contact", label: "No valid email", count: n(estimate.no_contact) },
    { key: "duplicate", label: "Duplicate email", count: n(estimate.duplicate) },
    { key: "opted_out", label: "Unsubscribed", count: n(estimate.opted_out) },
    // #4959: Do not contact or Warm intro only cards, past permanent bounces and spam complaints.
    { key: "blocked", label: "Do not contact or bounced", count: n(estimate.blocked) },
    { key: "no_consent", label: "Didn't agree to marketing", count: n(estimate.no_consent) },
    { key: "internal", label: "Staff and test", count: n(estimate.internal) },
  ].filter((reason) => reason.count > 0);
}

/** List rows that are never sent (shown under the reasons for lists). */
export function listRowLines(estimate) {
  if (!estimate) return [];
  return [
    { key: "not_in_people", label: "Not in People", count: n(estimate.not_in_people) },
    { key: "invalid_rows", label: "Invalid rows", count: n(estimate.invalid_rows) },
  ].filter((line) => line.count > 0);
}

/** How many the estimate leaves out (everyone matched who will not receive it). */
export function leftOutTotal(estimate) {
  if (!estimate) return 0;
  return Math.max(n(estimate.matched) - n(estimate.will_receive), 0);
}

/**
 * The summary on the right of the row, by state:
 *   none     "Pick who gets this email."
 *   loading  skeleton
 *   error    "Couldn't count" + Try again
 *   zero     "0 will receive · nobody matches" (+ Remove "<last added field>")
 *   working  "461 will receive · 54 left out (why)"
 */
export function summaryState({ selection, estimate, loading, error, chips = [] }) {
  if (!selection) return { kind: "none", text: "Pick who gets this email." };
  if (loading) return { kind: "loading" };
  if (error) return { kind: "error", text: "Couldn't count" };
  if (!estimate) return { kind: "loading" };
  const willReceive = n(estimate.will_receive);
  if (willReceive === 0) {
    const last = chips.length ? chips[chips.length - 1] : null;
    return {
      kind: "zero",
      text: "nobody matches",
      removeLabel: last ? `Remove “${AUDIENCE_FIELD_LABELS[last.key] || last.key}”` : null,
    };
  }
  return { kind: "working", willReceive, leftOut: leftOutTotal(estimate) };
}

/** The number a picker item shows: matched − reached the goal, null while unknown. */
export function pickerCount(counts, id) {
  const c = counts?.[id];
  if (!c || typeof c !== "object") return null;
  return Math.max(n(c.matched) - n(c.goal_reached), 0);
}

/**
 * The picker, top to bottom: each play group (heading "Plays · <group>"), Saved audiences, Lists, then Everyone.
 * A group with no plays (after the search) is hidden.
 */
export function pickerSections(data, query = "") {
  const q = String(query || "").trim().toLowerCase();
  const match = (name) => !q || String(name || "").toLowerCase().includes(q);
  const groups = Array.isArray(data?.groups) ? [...data.groups] : [];
  groups.sort((a, b) => (n(a.position) - n(b.position)) || String(a.name).localeCompare(String(b.name)));
  const audiences = Array.isArray(data?.audiences) ? data.audiences.filter((a) => !a.archived_at) : [];
  const lists = Array.isArray(data?.lists) ? data.lists.filter((l) => !l.archived_at) : [];
  const sections = [];
  for (const group of groups) {
    const items = audiences.filter((a) => a.kind === "play" && a.group_id === group.id && match(a.name))
      .map((a) => ({ id: a.id, type: "saved", kind: "play", name: a.name, builtIn: Boolean(a.built_in), item: a }));
    if (items.length) sections.push({ key: `group:${group.id}`, title: `Plays · ${group.name}`, items });
  }
  const saved = audiences.filter((a) => a.kind === "audience" && match(a.name))
    .map((a) => ({ id: a.id, type: "saved", kind: "audience", name: a.name, builtIn: false, item: a }));
  if (saved.length) sections.push({ key: "saved", title: "Saved audiences", items: saved });
  const listItems = lists.filter((l) => match(l.name)).map((l) => ({ id: l.id, type: "list", kind: "list", name: l.name, builtIn: false, item: l }));
  if (listItems.length) sections.push({ key: "lists", title: "Lists", items: listItems });
  if (match("Everyone")) sections.push({ key: "everyone", title: "", items: [{ id: "everyone", type: "everyone", kind: "everyone", name: "Everyone", builtIn: false }] });
  return sections;
}

/** The archived plays, audiences and lists (admins), for the Archived view. */
export function archivedItems(data) {
  const audiences = (Array.isArray(data?.audiences) ? data.audiences : []).filter((a) => a.archived_at)
    .map((a) => ({ id: a.id, type: "saved", kind: a.kind, name: a.name, item: a }));
  const lists = (Array.isArray(data?.lists) ? data.lists : []).filter((l) => l.archived_at)
    .map((l) => ({ id: l.id, type: "list", kind: "list", name: l.name, item: l }));
  return [...audiences, ...lists].sort((a, b) => a.name.localeCompare(b.name));
}

/** The stored definition a play or saved audience sheet sends (spec 5.3). All chips together are one rule. */
export function definitionFromSheet({ chips = [], lists = [], excludeLists = [] }) {
  const rule = cleanAudienceFilter(Object.fromEntries((Array.isArray(chips) ? chips : []).map((c) => [c.key, c.value])));
  return {
    v: 1,
    lists: [...new Set(lists)],
    exclude_lists: [...new Set(excludeLists)],
    rules: Object.keys(rule).length ? [rule] : [],
  };
}

/** The sheet's editable chips from a stored definition (every rule's keys, flattened). */
export function sheetChipsFrom(item) {
  const out = [];
  for (const rule of Array.isArray(item?.definition?.rules) ? item.definition.rules : []) {
    for (const [key, value] of Object.entries(cleanAudienceFilter(rule))) {
      const at = out.findIndex((c) => c.key === key);
      if (at >= 0) out[at] = { key, value };
      else out.push({ key, value });
    }
  }
  return out;
}

/** Save is allowed with a name and at least one rule or list. */
export function canSaveSheet({ name, chips = [], lists = [] }) {
  return String(name || "").trim().length > 0 && (chips.length > 0 || lists.length > 0);
}

/** The words for an audience error from the database or admin-send-email. */
export function audienceErrorMessage(error) {
  const text = `${error?.code || ""} ${error?.message || ""} ${error?.error || ""}`;
  if (/name_taken/.test(text)) return "A play with this name already exists.";
  if (/stale_revision/.test(text)) return "Someone changed this play after you opened it.";
  if (/list_in_use:\s*(.*)/.test(text)) return `This list is used by ${text.match(/list_in_use:\s*([^\n]*)/)[1].trim()}. Archive or change those first.`;
  if (/list_archived/.test(text)) return "Can't restore: it uses an archived list.";
  if (/audience_empty/.test(text)) return "Add at least one filter or list.";
  if (/list_too_large/.test(text)) return "That's too many rows. Keep it to 5,000 pasted lines or 10,000 CSV rows.";
  if (/list_empty/.test(text)) return "There are no rows to check.";
  if (/not_authorized|42501/.test(text)) return "Only admins can change plays and lists.";
  if (/audience_not_found/.test(text)) return "This audience was archived. Pick another.";
  if (/from_not_allowed|sender_no_longer_allowed/.test(text)) return "That sender isn't available to you. Pick another From.";
  return error?.message || "Something went wrong. Try again.";
}

/** A relative time inside a sentence: "changed this play just now", never "Just now". */
export function whenWords(relative) {
  const text = String(relative || "");
  return text === "Just now" ? "just now" : text;
}

/** The stale-revision detail (who changed it, when) a save error carries, or null. */
export function staleDetail(error) {
  try {
    const detail = typeof error?.details === "string" ? JSON.parse(error.details) : error?.details;
    return detail && typeof detail === "object" ? detail : null;
  } catch {
    return null;
  }
}

// ── "+ Add filter" ──────────────────────────────────────────────────────────
// Each field with its values. `facet` fields take their values (and counts) from admin_people_facets; the others
// have a fixed set of values (the five audience keys show values without counts, spec 8.2).
const fixed = (map, keys = Object.keys(map)) => keys.map((value) => ({ value, label: map[value] }));

export const ADD_FILTER_FIELDS = Object.freeze([
  { key: "track", label: "Track", values: fixed(TRACK_LABELS) },
  { key: "signed_up", label: "Signed up", values: fixed(YES_NO) },
  { key: "stopped_at", label: "Stopped sign-up at", values: fixed(STEP_KEY_LABELS) },
  { key: "explorer_stage", label: "Explorer stage", facet: true, values: fixed(EXPLORER_STAGE_LABELS, EXPLORER_STAGES) },
  { key: "host_next_step", label: "Host next step", facet: true, values: fixed(HOST_STEP_LABELS, HOST_STEPS) },
  { key: "upcoming_ticket", label: "Upcoming ticket", values: fixed(YES_NO) },
  { key: "country", label: "Country", facet: true },
  { key: "city", label: "City", facet: true },
  { key: "brand_id", label: "Brand bought from", facet: true },
  { key: "source", label: "Source", facet: true },
  { key: "activity_status", label: "Activity", facet: true, values: fixed(ACTIVITY_LABELS) },
  { key: "joined_window", label: "Joined", values: [{ value: "7d", label: "Last 7 days" }, { value: "30d", label: "Last 30 days" }, { value: "90d", label: "Last 90 days" }] },
  { key: "bank_connected", label: "Bank connected", facet: true, values: fixed(YES_NO) },
  { key: "payout_country", label: "Payout country", facet: true },
  { key: "emails_ok", label: "Emails ok", facet: true, values: fixed(YES_NO) },
  { key: "language", label: "Language", languages: true },
  { key: "beta", label: "Beta tester", values: fixed(YES_NO) },
]);

/**
 * The menu's groups: each field with its values (facet counts when there are facets; fixed values otherwise).
 * A facet field with no facets and no fixed values is left out. `query` matches the field or the value.
 */
export function addFilterGroups({ facets = null, languages = [], query = "", usedKeys = [] } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const used = new Set(usedKeys);
  const out = [];
  for (const field of ADD_FILTER_FIELDS) {
    if (used.has(field.key)) continue;
    let values;
    const options = facets && Array.isArray(facets[field.key]) ? facets[field.key] : null;
    if (field.facet && options) {
      values = options.filter((o) => Number(o.count) > 0 && o.value !== null && o.value !== "")
        .map((o) => ({ value: String(o.value), label: audienceValueLabel(field.key, o.value, { [field.key]: { [o.value]: o.label } }), count: Number(o.count) }));
    } else if (field.languages) {
      values = (Array.isArray(languages) ? languages : []).map((l) => ({ value: String(l.value), label: l.label || l.value }));
    } else {
      values = field.values || [];
    }
    const fieldHit = !q || field.label.toLowerCase().includes(q);
    const shown = fieldHit ? values : values.filter((v) => String(v.label).toLowerCase().includes(q));
    if (shown.length) out.push({ key: field.key, label: field.label, values: shown });
  }
  return out;
}
