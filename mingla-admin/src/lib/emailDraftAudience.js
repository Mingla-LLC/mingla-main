// Issue #3720, #4959 §8.10 — what a restored Admin email draft may pre-select.
//
// A restored draft never pre-selects Everyone, a segment or a Leads audience: the composer opens with nothing
// chosen ("Choose audience"), so every wide send needs a fresh, explicit choice and a count review (the #3720 rule
// in a stricter form). A saved audience, play or list comes back ONLY by its id: the composer then looks it up
// among today's live audiences (archived or gone: nothing chosen, with a note) and counts it again. A count tick
// is never carried over. One chosen person and People's own filter are kept as they were.

export const EMAIL_DRAFT_KEY = "mingla_admin_email_draft_v2";
export const EMAIL_DRAFT_VERSION = 2;
export const LEGACY_EMAIL_DRAFT_KEYS = ["mingla_admin_email_draft_v1"];

export const OLD_BUILDER_NOTE = "This draft used the old audience builder. Pick an audience.";
export const ARCHIVED_NOTE = "This draft's audience was archived. Pick another.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILTER_KEY = /^[a-z_]{1,40}$/;

function cleanChips(chips) {
  if (!Array.isArray(chips)) return [];
  return chips
    .filter((c) => c && typeof c === "object" && FILTER_KEY.test(String(c.key || "")) && String(c.value ?? "").trim())
    .slice(0, 5)
    .map((c) => ({ key: String(c.key), value: String(c.value).trim().slice(0, 200) }));
}

/**
 * Decide what a restored draft may pre-select.
 * @param {unknown} saved  the stored audience ({ audienceMode, base, chips, selectedRecipient, people } or older shapes)
 * @returns {{ selection: null | { type: string, id?: string, recipient?: object, filter?: object }, chips: Array<{key: string, value: string}>, note: string | null }}
 */
export function restoreDraftAudience(saved) {
  const none = { selection: null, chips: [], note: null };
  if (!saved || typeof saved !== "object") return none;
  if (saved.audienceMode === "audience") {
    const base = saved.base && typeof saved.base === "object" ? saved.base : {};
    if ((base.kind === "saved" || base.kind === "list") && UUID.test(String(base.id || ""))) {
      // By id only: the revision and any count are read fresh.
      return { selection: { type: base.kind, id: String(base.id).toLowerCase() }, chips: cleanChips(saved.chips), note: null };
    }
    return none;
  }
  if (saved.audienceMode === "person" && (saved.selectedRecipient?.profile_id || saved.selectedRecipient?.email)) {
    return { selection: { type: "person", recipient: saved.selectedRecipient }, chips: [], note: null };
  }
  if (saved.audienceMode === "people" && saved.people && typeof saved.people === "object" && Object.keys(saved.people).length) {
    return { selection: { type: "people", filter: { ...saved.people } }, chips: [], note: null };
  }
  if (saved.audienceMode === "segment") return { ...none, note: OLD_BUILDER_NOTE };
  return none;
}

/**
 * The stored base, matched against today's live audiences and lists: its current revision and name, or nothing
 * chosen with the archived note.
 */
export function resolveRestoredSelection(selection, data) {
  if (!selection || (selection.type !== "saved" && selection.type !== "list")) return { selection, note: null };
  if (selection.revision) return { selection, note: null };
  const pool = selection.type === "list" ? data?.lists : data?.audiences;
  const hit = (Array.isArray(pool) ? pool : []).find((item) => item.id === selection.id && !item.archived_at);
  if (!hit) return { selection: null, note: ARCHIVED_NOTE };
  return { selection: { type: selection.type, id: hit.id, revision: hit.revision, name: hit.name, kind: hit.kind || "list" }, note: null };
}
