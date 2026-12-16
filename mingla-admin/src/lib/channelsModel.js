// Issue #4847 P6 — words for the channel screens (WhatsApp, email, calls). Pure, so the tests read them.

/** S39.5: "Free reply window: 18 h left", or closed. `short` for the chat row. */
export function windowWords(seconds, short = false) {
  const s = Number(seconds) || 0;
  if (s <= 0) return short ? "window closed" : "Reply window closed: templates only";
  const h = Math.floor(s / 3600);
  const left = h >= 1 ? `${h} h left` : `${Math.max(1, Math.floor(s / 60))} min left`;
  return short ? `window ${left}` : `Free reply window: ${left}`;
}

/** S31.22: Sending (clock), Sent ✓, Delivered ✓✓, Read (✓✓ in a filled pill), Not sent. */
export function sendStateWords(status) {
  switch (status) {
    case "sent": return { mark: "✓", label: "Sent", pill: false };
    case "delivered": return { mark: "✓✓", label: "Delivered", pill: false };
    case "read": return { mark: "✓✓", label: "Read", pill: true };
    case "failed": return { mark: "!", label: "Not sent", pill: false };
    default: return { mark: "🕓", label: "Sending", pill: false };
  }
}

export function whenShort(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const same = d.toDateString() === now.toDateString();
  return same ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** S29.7: a call row's one line: direction, length, answered or missed, who. */
export function callLine(call) {
  if (!call) return "";
  const mins = Number(call.duration_seconds) || 0;
  const len = mins >= 60 ? `${Math.floor(mins / 60)} min ${mins % 60} s` : `${mins} s`;
  const dir = call.direction === "inbound" ? "Inbound" : "Outbound";
  const how = call.provider === "whatsapp" ? "WhatsApp call" : "call";
  return `${dir} ${how} · ${call.answered ? len : "not answered"}${call.who ? ` · ${call.who}` : ""}`;
}

/** #4847 M50: the name a new card from a Needs linking call gets: PressOne's saved name, else the number. */
export function newCardNameForCall(call) {
  const saved = String(call?.saved_name || "").trim();
  return saved || `Call ${call?.number || "from an unknown number"}`;
}

/** #4847 M50: every unlinked call with this number (so one new card takes them all). */
export function sameNumberCalls(calls, number) {
  if (!number) return [];
  return (Array.isArray(calls) ? calls : []).filter((c) => c && c.number === number && !c.record_id);
}

export const OUTCOME_WORDS = Object.freeze({
  demo_booked: "Demo booked", spoke_follow_up: "Spoke, follow up", call_back: "Call back",
  no_answer: "No answer", not_interested: "Not interested", wrong_number: "Wrong number",
});

/** Recording words for a call row (S29.2, S29.3). */
export function recordingWords(status) {
  return { stored: "Recording kept", pending: "Recording on its way", failed: "Recording failed", expired: "Recording expired at PressOne", none: "" }[status] ?? "";
}

/** The words under a History row: its own text, or the reason for an edit; never a raw object
 *  (an edit's detail is its audit metadata, an object, which crashed the card: #4847 P6). */
export function historyDetail(h) {
  if (typeof h?.detail === "string") return withoutRawIds(h.detail);
  if (typeof h?.reason === "string" && h.reason) return withoutRawIds(h.reason);
  return "";
}

const RAW_REF = /\b(?:wa|wamid|msg|email|call):[0-9a-z._-]{8,}\b|\bwamid\.[A-Za-z0-9=_-]{8,}|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** #4847 P9 (Seth 11 Dec): no raw ids anywhere on the card ("Message: wa:<uuid>"). */
export function withoutRawIds(text) {
  return String(text || "").replace(RAW_REF, "").replace(/\s{2,}/g, " ").replace(/\s+([.,;:])/g, "$1").trim();
}

const CHANNEL = { whatsapp: "WhatsApp", email: "Email", phone: "Call", sms: "Text", instagram: "Instagram", in_person: "In person" };

/** #4847 P9: a History row's headline in words: "WhatsApp · they replied", "Email · we wrote". */
export function historyWhat(h) {
  if (h?.kind === "touch" && !h.call && !h.call_outcome && h.channel) {
    const ch = CHANNEL[h.channel] || String(h.channel).replace(/_/g, " ");
    if (h.channel === "phone" || h.channel === "in_person") return h.direction === "inbound" ? `${ch} · they called` : h.direction === "outbound" ? `${ch} · we called` : ch;
    if (h.direction === "inbound") return `${ch} · they replied`;
    if (h.direction === "outbound") return `${ch} · we wrote`;
    return ch;
  }
  const what = withoutRawIds(h?.what || "");
  // An edit's action in words ("file add" → "File added").
  const EDITS = { "file add": "File added", "file archive": "File removed", "link add": "Link added" };
  if (h?.kind === "change" && EDITS[what]) return EDITS[what];
  return what ? what.charAt(0).toUpperCase() + what.slice(1) : "";
}
