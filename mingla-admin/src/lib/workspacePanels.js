// Issue #4847 S14 — the workspace: the view and every open panel in ONE row.
//
// Pure module: no React, no Supabase. The shell (components/ui/WorkspacePanels),
// its hook (hooks/useWorkspacePanels) and a plain node test read it.
//
// The address keeps every panel, in order, in one value on ANY page:
//
//   panels=<kind>:<id>[!c],<kind>:<id>,…
//
// `!c` marks a collapsed panel (its 44px spine). There is no limit (S14.5):
// a link or Back restores the exact row. A new panel opens straight after the
// one it was opened from, or at the end when opened from the view (S14.2); an
// item that is already open is not copied: it is focused and flashes.
//
// The old per-page addresses (`side=` and `third=`, #4255/#4677) are read once
// and turned into `panels=` (toPanelsFromLegacy), so old links still open.
//
// Whatever is in the address is untrusted: a value that is not plainly
// well-formed is dropped here and that panel simply does not open.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PANELS_PARAM = "panels";

/** What a workspace panel can show. */
export const WORKSPACE_KINDS = Object.freeze([
  "host", "creator", "card", "thread", "content", "event", "expected", "brand", "request", "offering",
  // #4847 S17: Messages as a panel (inbox), one conversation (chat); S12/S4: a Local, a booked call.
  "inbox", "chat", "local", "call",
  // #4847 B1: a host's library (id = the host card) and one library file (id = the file).
  "library", "file",
  // #4847 B2: Review and apply a host's setup answers (id = the host card).
  "setup",
  // #4847 M38: one email thread on a card (id = any email in it).
  "email-thread",
  // #4847 S4: Flows side panels. flowpanel ids are words (host-types, new-host-type, calendars, automations);
  // qset is a question set (id = its rubric); response is one Flows response; flowauto is one flow's automations (id = the flow).
  "flowpanel", "qset", "response", "flowauto", "callgrade",
  // #4847 M60: a Creator Programme member with no Creators card yet (id = the member's account).
  "program-creator",
]);

/** Kinds whose id is a word, not a uuid. */
const WORD_IDS = Object.freeze({ inbox: Object.freeze(["all"]), flowpanel: Object.freeze(["host-types", "new-host-type", "calendars"]) });

/** The words of a kind (the spine, Back, the panel bar). */
export const WORKSPACE_KIND_WORDS = Object.freeze({
  host: "Host", creator: "Creator", card: "Work card", thread: "Thread", content: "Post", event: "Event",
  expected: "Promised event", brand: "Brand", offering: "Offering", request: "Request", inbox: "Messages", chat: "Chat", local: "Local", call: "Call",
  library: "Library", file: "File", setup: "Setup review", "email-thread": "Email thread",
  flowpanel: "Flows panel", qset: "Question set", response: "Response", flowauto: "Automations", callgrade: "Grade on a call",
  "program-creator": "Creator",
});

/** #4847 M60: a response panel's id may name its source ("tool_leads:<uuid>"); a plain uuid is a flow response. */
const RESPONSE_SOURCES = Object.freeze(["form_submissions", "form_sessions", "tool_leads", "explorer_app_leads", "book_call_leads", "creator_profiles"]);

/** Panel width at 900px and up (S14.4). */
export const PANEL_PX = 440;
/** A collapsed panel's spine (S14.6). */
export const SPINE_PX = 44;
/** Below this width one panel at a time fills the screen (S14.4). */
export const ONE_PANEL_BELOW_PX = 900;
/** Below this width a panel is full screen with Back (S32.1). */
export const PHONE_BELOW_PX = 600;

function validId(kind, id) {
  if (typeof id !== "string" || !id) return false;
  if (Object.hasOwn(WORD_IDS, kind)) return WORD_IDS[kind].includes(id);
  if (kind === "response" && id.includes(":")) {
    const at = id.lastIndexOf(":");
    return RESPONSE_SOURCES.includes(id.slice(0, at)) && UUID.test(id.slice(at + 1));
  }
  return UUID.test(id);
}

/** A panel { kind, id, collapsed } or null when it is not well-formed. */
export function cleanPanel(panel) {
  if (!panel || typeof panel !== "object") return null;
  const kind = String(panel.kind || "");
  const raw = String(panel.id || "");
  const id = Object.hasOwn(WORD_IDS, kind) ? raw : raw.toLowerCase();
  if (!WORKSPACE_KINDS.includes(kind) || !validId(kind, id)) return null;
  return { kind, id, collapsed: !!panel.collapsed };
}

/** "host:<uuid>!c" -> { kind: "host", id, collapsed: true }; anything odd -> null. */
export function parsePanelValue(value) {
  if (typeof value !== "string" || value.length > 80) return null;
  let v = value.trim();
  let collapsed = false;
  if (v.endsWith("!c")) { collapsed = true; v = v.slice(0, -2); }
  const at = v.indexOf(":");
  if (at < 1) return null;
  return cleanPanel({ kind: v.slice(0, at), id: v.slice(at + 1), collapsed });
}

export function panelKey(panel) {
  return panel ? `${panel.kind}:${panel.id}` : "";
}

export function panelValue(panel) {
  const p = cleanPanel(panel);
  return p ? `${p.kind}:${p.id}${p.collapsed ? "!c" : ""}` : "";
}

/** Every panel named in a query string, in order, without copies. */
export function parsePanels(search) {
  let params;
  try {
    params = new URLSearchParams(typeof search === "string" ? search : "");
  } catch {
    return [];
  }
  const raw = params.get(PANELS_PARAM) || "";
  const seen = new Set();
  const out = [];
  for (const part of raw.split(",")) {
    const p = parsePanelValue(part);
    if (!p || seen.has(panelKey(p))) continue;
    seen.add(panelKey(p));
    out.push(p);
  }
  return out;
}

/** The same query string with these panels (none: the value is removed). */
export function withPanels(search, panels) {
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  const value = (Array.isArray(panels) ? panels : []).map(panelValue).filter(Boolean).join(",");
  if (value) params.set(PANELS_PARAM, value);
  else params.delete(PANELS_PARAM);
  return params.toString();
}

/**
 * Open `panel` from the view (`from` = -1) or from panel `from`. Returns
 * { panels, index, existed }: an item already open is not copied, it is
 * focused (and opened if it was collapsed); otherwise it goes straight after
 * its opener, or at the end from the view (S14.2).
 */
export function openPanel(panels, panel, from = -1) {
  const list = Array.isArray(panels) ? panels.map(cleanPanel).filter(Boolean) : [];
  const p = cleanPanel(panel);
  if (!p) return { panels: list, index: -1, existed: false };
  const at = list.findIndex((x) => panelKey(x) === panelKey(p));
  if (at >= 0) {
    const next = list.slice();
    next[at] = { ...next[at], collapsed: false };
    return { panels: next, index: at, existed: true };
  }
  const fresh = { ...p, collapsed: false };
  const insertAt = Number.isInteger(from) && from >= 0 && from < list.length ? from + 1 : list.length;
  const next = [...list.slice(0, insertAt), fresh, ...list.slice(insertAt)];
  return { panels: next, index: insertAt, existed: false };
}

/** Close one panel; the panels on either side close the gap (S0.8). */
export function closePanel(panels, index) {
  const list = Array.isArray(panels) ? panels.slice() : [];
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return list;
  list.splice(index, 1);
  return list;
}

/** Fold a panel to its spine, or open it again (S14.6). */
export function toggleCollapsed(panels, index) {
  const list = Array.isArray(panels) ? panels.slice() : [];
  if (!list[index]) return list;
  list[index] = { ...list[index], collapsed: !list[index].collapsed };
  return list;
}

/** The focus after closing `closed`: the panel that took its place, else the one before it, else none. */
export function focusAfterClose(count, closed) {
  if (count <= 0) return -1;
  return Math.min(Math.max(closed, 0), count - 1);
}

/** "2 of 4" (S14.3). */
export function positionWords(index, count) {
  return `${index + 1} of ${count}`;
}

/**
 * The legacy `side=` and `third=` values (#4255/#4677), read once into
 * panels. Returns the query string without them and with `panels`, or null
 * when there was nothing to convert.
 */
export function toPanelsFromLegacy(search) {
  let params;
  try {
    params = new URLSearchParams(typeof search === "string" ? search : "");
  } catch {
    return null;
  }
  const side = params.get("side");
  const third = params.get("third");
  if (!side && !third) return null;
  // A Support request stays where Work draws it (beside the Support list).
  if ((side && side.startsWith("request:")) || (third && third.startsWith("request:"))) return null;
  let list = parsePanels(search);
  for (const v of [side, third]) {
    const p = v ? parsePanelValue(v) : null;
    if (p) list = openPanel(list, p).panels;
  }
  params.delete("side");
  params.delete("third");
  return withPanels(params.toString(), list);
}

/**
 * The page part of a hash with its `panels` carried over from `fromHash`
 * (S14.9: switching views or pages keeps the panels open). The target's own
 * `panels`, if it names some, wins.
 */
export function carryPanels(toHash, fromHash) {
  const to = String(toHash || "");
  const qAt = to.indexOf("?");
  const base = qAt >= 0 ? to.slice(0, qAt) : to;
  const toSearch = qAt >= 0 ? to.slice(qAt + 1) : "";
  if (parsePanels(toSearch).length) return to;
  const from = String(fromHash || "");
  const fAt = from.indexOf("?");
  const fromPanels = parsePanels(fAt >= 0 ? from.slice(fAt + 1) : "");
  if (!fromPanels.length) return to;
  const next = withPanels(toSearch, fromPanels);
  return `${base}${next ? `?${next}` : ""}`;
}
