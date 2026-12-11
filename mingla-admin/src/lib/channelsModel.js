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
  if (typeof h?.detail === "string") return h.detail;
  if (typeof h?.reason === "string" && h.reason) return h.reason;
  return "";
}
