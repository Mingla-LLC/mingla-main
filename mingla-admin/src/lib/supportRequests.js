// Issue #4677 — Support lives in Work. A request is one object: a Work card
// of kind "ticket" with its linked host conversation(s). The Support toggle in
// the Work header opens a side panel of requests (issue_4677_requests); a
// request opens in the same panel with its thread, inline reply (support-send)
// and Close, which offers an editable "tell the host" reply and never sends
// one by itself.
//
// Pure module: no React, no Supabase. The panel, the Work page and the node
// tests read it.

import { cleanSide, linkSide } from "./panelStack.js";

/** The panel's filters, in order. Open is the default. */
export const REQUEST_FILTERS = Object.freeze([
  Object.freeze({ value: "open", label: "Open" }),
  Object.freeze({ value: "us", label: "Waiting on us" }),
  Object.freeze({ value: "mine", label: "Mine" }),
  Object.freeze({ value: "app", label: "From the app" }),
  Object.freeze({ value: "closed", label: "Closed" }),
]);
const FILTER_VALUES = REQUEST_FILTERS.map((f) => f.value);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The panel state an address asks for: { open, filter, requestId }.
 *   ?support=open        the list, Open filter
 *   ?support=app         the list, From the app
 *   ?support=1           the list, Open (old shorthand)
 *   ?support=open&req=ID that request
 * Anything else: closed, so a stale address never opens a blank panel.
 */
export function supportPanelFromParams(params) {
  const raw = typeof params?.get === "function" ? params.get("support") : null;
  if (!raw) return { open: false, filter: "open", requestId: null };
  const filter = FILTER_VALUES.includes(raw) ? raw : "open";
  const req = params.get("req");
  return { open: true, filter, requestId: req && UUID_RE.test(req) ? req.toLowerCase() : null };
}

/** The label of a filter chip, with its count when the server gave one. */
export function filterChipLabel(filter, counts) {
  const base = REQUEST_FILTERS.find((f) => f.value === filter)?.label || "Open";
  const n = counts && Number.isFinite(Number(counts[filter])) ? Number(counts[filter]) : null;
  return filter !== "closed" && n !== null && filter === "open" ? `${base} ${n}` : base;
}

/**
 * #4677 walkthrough: one status vocabulary. A request is "Waiting on us"
 * (its card in a To do column), "Waiting on host" (In progress, for a
 * request that reaches a host), "In progress" (In progress, a request with
 * no host: internal or from the app) or "Closed" (Done). The server keeps
 * the card's column and the conversation's status in step both ways.
 */
export function waitingLabel(row) {
  if (row?.waiting === "closed" || row?.status === "done") return "Closed";
  if (row?.waiting === "host") return "Waiting on host";
  if (row?.status === "doing") return "In progress";
  return "Waiting on us";
}

/**
 * The request's Status picker: value (the card's group) and options, each
 * with the group it moves the card to. Closed is a choice, not a move: it
 * opens the close flow (with the optional tell-the-host reply).
 */
export function requestStatusOptions(row) {
  const host = reachesHost(row);
  return [
    { value: "todo", label: "Waiting on us" },
    { value: "doing", label: host ? "Waiting on host" : "In progress" },
    { value: "done", label: "Closed" },
  ];
}

/** The Status picker's value for a card: todo, doing or done (the retired person status reads as todo). */
export function requestStatusValue(card) {
  const s = card?.status;
  return s === "doing" || s === "done" ? s : "todo";
}

/**
 * The board column a Status choice moves the card to: the first live column
 * of that group, by position (the board's own default). null when the board
 * has none (never a guess).
 */
export function columnForStatus(columns, value) {
  const list = (Array.isArray(columns) ? columns : []).filter((c) => c && c.grp === value && !c.archived_at);
  list.sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
  return list[0] || null;
}

/**
 * The origin cue, only where it adds to the status: from the app (with its
 * count), Mingla wrote to the host, or internal only. A host's own request
 * has none: "Waiting on us" already says it (#4677 walkthrough).
 */
export function sourceTag(row) {
  if (row?.source === "app") {
    const n = Number(row.seen_count) || 0;
    return { kind: "app", text: n > 0 ? `From the app · seen ${n} ${n === 1 ? "time" : "times"}` : "From the app" };
  }
  if (row?.source === "host") return null;
  if (row?.source === "staff") return { kind: "staff", text: "We wrote to the host" };
  return { kind: "internal", text: "Internal only" };
}

/** "Other open requests from Harmattan Club". */
export function otherRequestsLabel(brandName) {
  const name = String(brandName || "").trim();
  return `Other open requests from ${name || "this brand"}`;
}

/**
 * #4677: a row with no Work card yet. The server lists an open conversation
 * or app error it could not give an owner (no request owner on the team) so
 * nothing is hidden; it gets its card, owned by the request owners, as soon
 * as one is back (the next host message or report).
 */
export function isUnowned(row) {
  return row?.unowned === true || !row?.card_id;
}

/** The React key of a list row (an unowned row has no card id). */
export function requestRowKey(row) {
  if (row?.card_id) return row.card_id;
  return row?.support_ticket_id ? `conversation:${row.support_ticket_id}` : `app:${row?.title || ""}:${row?.created_at || ""}`;
}

/** Why an unowned row has no card, in plain words. */
export const UNOWNED_WORDS = "No owner yet. It gets a Work card as soon as a request owner is on the team.";

/** Who the row is about: "Bisi Martins · Harmattan Club", the brand, or the title. */
export function requestWho(row) {
  const parts = [row?.host_name, row?.brand_name].filter((x) => typeof x === "string" && x.trim());
  if (parts.length) return parts.join(" · ");
  if (row?.source === "internal") return "Internal";
  // #4677 polish: an app error with no host or brand is the app's own, not its title said twice.
  if (row?.source === "app") return "Host app";
  return row?.title || "Request";
}

/** Does the row's label (requestWho) say who, so the title leads the last line instead of being repeated? */
export function titleLeadsLine(row) {
  return !!(row?.host_name || row?.brand_name) || row?.source === "app";
}

/**
 * #4677 retest P4: the bold title before a row's last line, with one full
 * stop: "Refund is late. " but "My export is empty. " (never "empty.. ").
 */
export function titleLead(title) {
  const t = String(title ?? "").trim();
  if (!t) return "";
  // Any terminal punctuation (":" too) stands as it is; only a bare word gets a stop.
  return /[.!?…:;,]$/.test(t) ? `${t} ` : `${t}. `;
}

/**
 * The last line under a row: "You: …", "Note: …", or the host's words.
 * #4677 round 2: never a system line ("Reopened automatically"); the server
 * already sends the latest person's message, this keeps an older answer out.
 */
export function lastLine(row) {
  const m = row?.last_message;
  if (!m || m.kind === "system" || typeof m.text !== "string" || !m.text.trim()) return "";
  const text = m.text.replace(/\s+/g, " ").trim();
  if (m.kind === "note") return `Note: ${text}`;
  if (m.kind === "team") return `${teamSenderLabel(m)}: ${text}`;
  return text;
}

/**
 * #4677 polish: who a team line is from. "You" only for the signed-in
 * viewer's own message; a teammate's reads by first name ("Taofeek"), and
 * "A teammate" when the server has no name.
 */
export function teamSenderLabel(message) {
  if (message?.mine === true) return "You";
  const first = firstName(message?.sender_name);
  return first && !first.includes("@") ? first : "A teammate";
}

/**
 * #4677 polish: a thread opens at the newest message, and a new one follows
 * only while the reader is near the end or wrote it; otherwise it stays put.
 * Same rule as the Host app's thread (threadScrollAction).
 */
export function threadScrollAction({ previousCount, count, nearBottom, newestIsMine }) {
  if (previousCount === null || previousCount === undefined) return count > 0 ? "jump" : "none";
  if (count <= previousCount) return "none";
  return nearBottom || newestIsMine ? "scroll" : "stay";
}

/** True when a scroll box is within `slack` px of its end. */
export function isNearBottom({ scrollTop, clientHeight, scrollHeight }, slack = 80) {
  return scrollHeight - (scrollTop + clientHeight) <= slack;
}

/** A short age: "now", "12m", "6h", "2d". */
export function ageWords(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const mins = Math.max(0, Math.floor((now - t) / 60000));
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** The first word of a name, for "Reply to Bisi". */
export function firstName(name) {
  const first = String(name || "").trim().split(/\s+/)[0];
  return first || "";
}

/** Does this request reach a host (so Close may offer to tell them)? */
export function reachesHost(row) {
  return (row?.source === "host" || row?.source === "staff") && !!row?.support_ticket_id;
}

/** The editable reply Close offers. Never sent unless the person presses Send and close. */
export function closeReplyDraft(row) {
  const name = firstName(row?.host_name);
  return `Hi${name ? ` ${name}` : ""}, this is sorted now. Thanks for telling us.`;
}

/** The proof line a close from the panel carries (ops_work_close needs one). */
export function closeProof(told) {
  return [{ kind: "text", text: told ? "Closed from Support in Work; the host was told." : "Closed from Support in Work; nobody outside the team was told." }];
}

/** What the server's close answer means for the person. */
export function closeAnswerWords(answer, told) {
  const done = answer?.card?.status === "done";
  if (!done) return told ? "Sent. The watcher confirms the close." : "Sent to the watcher to confirm the close.";
  return told ? "Closed and sent." : "Closed.";
}

/** The panel's open count for the Support toggle (never negative, never NaN). */
export function openCount(answer) {
  const n = Number(answer?.counts?.open);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** New request: the kinds, in order. */
export const REQUEST_KINDS = Object.freeze([
  Object.freeze({ value: "host", title: "Message a host", body: "Starts a conversation they see in the Host app" }),
  Object.freeze({ value: "internal", title: "Internal only", body: "Team work. No host sees it" }),
]);

/** Problems in the Message a host form, by field (empty when it can be sent). */
export function hostRequestProblems(form) {
  const out = {};
  if (!form?.host && !form?.brand) out.host = "Pick the host, or the brand whose team should read it.";
  const title = String(form?.title || "").trim();
  if (title.length < 3 || title.length > 160) out.title = "Say what the request is in 3 to 160 characters.";
  const message = String(form?.message || "").trim();
  if (!message) out.message = "Write the message to the host.";
  else if (message.length > 8000) out.message = "Keep the message to 8,000 characters.";
  if (!Array.isArray(form?.owners) || form.owners.length === 0) out.owners = "Pick an owner.";
  if (!Array.isArray(form?.watchers) || form.watchers.length === 0) out.watchers = "Pick a watcher who is not the owner.";
  return out;
}

/** The Message a host payload issue_4677_request_create takes. */
export function hostRequestPayload(form) {
  return {
    title: String(form.title || "").replace(/[\r\n]+/g, " ").trim(),
    message: String(form.message || "").trim(),
    ...(form.host ? { user_id: form.host.id } : {}),
    ...(form.brand ? { brand_id: form.brand.id } : {}),
    owners: [...(form.owners || [])],
    watchers: [...(form.watchers || [])],
    ...(form.productArea && String(form.productArea).trim() ? { product_area: String(form.productArea).trim() } : {}),
  };
}

/**
 * #4677: what a request links to, each opening as the next panel: the
 * card's own links that have a panel (host, creator, brand, event, post,
 * another work card) and the request's brand when the card does not name it;
 * plus the brand's other requests in the list. Work-board links need the
 * Work board (canBoard); other requests are always there.
 */
const LINK_PREFIX = Object.freeze({ host: "Host", creator: "Creator", brand: "Brand", event: "Event", expected: "Promised event", content: "Post", card: "Work card" });

export function requestLinks({ cardId, card, row, rows = [], canBoard = true }) {
  const items = [];
  const seen = new Set();
  const add = (side, label, prefix) => {
    if (!side) return;
    const key = `${side.kind}:${side.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ side, label: label || side.kind, prefix });
  };
  if (canBoard) {
    for (const l of card?.links || []) {
      if (!l || l.exists === false) continue;
      const side = linkSide(l);
      if (side && !(side.kind === "card" && side.id === String(cardId).toLowerCase())) add(side, l.label, LINK_PREFIX[side.kind] || "");
    }
    if (row?.brand_id) add(cleanSide({ kind: "brand", id: row.brand_id }), row.brand_name || "Brand", "Brand");
  }
  const others = row?.brand_id
    ? (Array.isArray(rows) ? rows : []).filter((r) => r && r.card_id && r.card_id !== cardId && r.brand_id === row.brand_id && r.status !== "done").slice(0, 5)
    : [];
  return { items, others };
}

// #4677 retest P2-1/P2-2: the people on a request, and who owns new ones.
function namesAnd(names) {
  const n = (Array.isArray(names) ? names : []).map((x) => String(x || "").trim()).filter(Boolean);
  return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

/** The toast after the owners changed: "Taofeek owns this now" / "Seth and Taofeek own this". */
export function ownersSavedWords(names) {
  const n = (Array.isArray(names) ? names : []).filter(Boolean);
  if (n.length === 0) return "Owners saved";
  return n.length === 1 ? `${n[0]} owns this now` : `${namesAnd(n)} own this`;
}

/** The toast after the watchers changed: "Kunle watches this now" / "Kunle and Ray watch this" / "Nobody watches this now". */
export function watchersSavedWords(names) {
  const n = (Array.isArray(names) ? names : []).filter(Boolean);
  if (n.length === 0) return "Nobody watches this now";
  return n.length === 1 ? `${n[0]} watches this now` : `${namesAnd(n)} watch this`;
}

/**
 * The Support panel's warning when fewer than two people would own a new
 * request (answer.default_owners: the listed owners active on the team now).
 * null when two or more do, or when the server did not say.
 */
export function defaultOwnersWarning(answer) {
  const list = Array.isArray(answer?.default_owners) ? answer.default_owners : null;
  if (!list || list.length >= 2) return null;
  const fix = answer?.can_set_default_owners ? "Add someone in Default owners." : "Ask an admin to add someone in Default owners.";
  if (list.length === 0) return `Nobody is set to own new requests, so they wait with no owner. ${fix}`;
  return `Only ${firstName(list[0]?.name) || list[0]?.email || "one person"} is set to own new requests. ${fix}`;
}

/** The toast after Default owners changed: "Seth owns new requests now" / "Seth and Taofeek own new requests now". */
export function defaultOwnersSavedWords(names) {
  const n = (Array.isArray(names) ? names : []).filter(Boolean);
  if (n.length === 0) return "Default owners saved";
  return n.length === 1 ? `${n[0]} owns new requests now` : `${namesAnd(n)} own new requests now`;
}

// ─── #4677 app error requests: sightings and search ───

/** The cleaned search text; "" when too short or too long to send (the server wants 2 to 80 characters). */
export function requestSearchQuery(text) {
  const q = String(text ?? "").replace(/\s+/g, " ").trim();
  return q.length >= 2 && q.length <= 80 ? q : "";
}

/** Does the text look like a host-facing reference (e.g. SDTHRC)? Letters and digits, 4 to 64. */
export function looksLikeReference(text) {
  return /^[A-Za-z0-9_-]{4,64}$/.test(String(text ?? "").trim());
}

/**
 * The search result to open by itself: the one request whose sighting
 * reference is exactly what was typed (any case). Anything else (several
 * results, a name, the start of a reference) is shown as a list to pick
 * from. null when there is none.
 */
export function exactReferenceResult(answer, text) {
  const q = String(text ?? "").trim().toUpperCase();
  const rows = Array.isArray(answer?.rows) ? answer.rows : [];
  if (!q) return null;
  const hits = rows.filter((r) => r && r.match === "reference" && String(r.matched || "").toUpperCase() === q && r.card_id);
  return hits.length === 1 ? hits[0] : null;
}

/** "Reference SDTHRC", "Host: Ada Host", "Brand: Harmattan Club": why a result matched. */
export function searchMatchWords(row) {
  const what = String(row?.matched || "").trim();
  if (row?.match === "reference") return what ? `Reference ${what}` : "Reference";
  if (row?.match === "host") return what ? `Host: ${what}` : "Host";
  if (row?.match === "brand") return what ? `Brand: ${what}` : "Brand";
  return "";
}

/** "No request matches “SDTHRC”." */
export function noSearchResultWords(text) {
  return `No request matches “${String(text ?? "").trim()}”.`;
}

/** "iOS", "Android", "Web", or "" for an unknown platform. */
export function platformWords(platform) {
  return { ios: "iOS", android: "Android", web: "Web" }[String(platform || "").toLowerCase()] || "";
}

/** "version 1.3.2 on Web", "Web", "version 1.3.2", or "". */
export function versionWords(row) {
  const v = String(row?.app_version || "").trim();
  const p = platformWords(row?.platform);
  if (v && p) return `version ${v} on ${p}`;
  return v ? `version ${v}` : p;
}

/** "Ada Host · Harmattan Club", "A host", "Kunle (team)". */
export function sightingWho(row) {
  const name = String(row?.person_name || "").trim() || (row?.person_kind === "team" ? "A teammate" : "A host");
  const who = row?.person_kind === "team" ? `${name} (team)` : name;
  const brand = String(row?.brand_name || "").trim();
  return brand ? `${who} · ${brand}` : who;
}

/**
 * One sighting's lines, as the request shows them: who (and brand), the
 * reference the host was shown, the cause in plain words, where (route),
 * version and platform. Staff only: the server returns sightings to Support
 * staff alone.
 */
export function sightingLines(row) {
  return {
    who: sightingWho(row),
    reference: String(row?.reference || "").trim(),
    cause: String(row?.cause || "").trim() || "An error with no plain name yet",
    where: String(row?.route || "").trim(),
    version: versionWords(row),
  };
}

/** "Seen 3 times", "Seen once". */
export function seenWords(n) {
  const k = Math.max(0, Math.floor(Number(n) || 0));
  return k === 1 ? "Seen once" : `Seen ${k} times`;
}

/** The code list inside a request, newest first: "Permission refused by the database (pg_42501) · 2". */
export function appErrorCodeLines(appError) {
  const list = Array.isArray(appError?.codes) ? appError.codes : [];
  return list.filter((c) => c && c.code).map((c) => ({
    code: String(c.code),
    label: String(c.code_label || "").trim() || "An error with no plain name yet",
    count: Math.max(0, Math.floor(Number(c.seen_count) || 0)),
  }));
}
