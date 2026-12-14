// Issue #4847 M48 — two WhatsApp lines (Mingla US, Mingla Nigeria): the pure rules the inbox, a chat, the New
// message sheet and Automations › Health share. No React, no Supabase: node --test runs these.

/** The line tag colours (globals.css --a-line-*-ink / -bg; blue US, green NG, readable in light and dark). */
export function lineTagStyle(key) {
  const k = key === "ng" ? "ng" : key === "us" ? "us" : null;
  if (!k) return { color: "var(--a-text2)", background: "var(--a-well)" };
  return { color: `var(--a-line-${k}-ink)`, background: `var(--a-line-${k}-bg)` };
}

/** The line segment's choices: All, then each line by its short label with its unread chats. */
export function lineSegments(lines) {
  const list = Array.isArray(lines) ? lines : [];
  return [{ key: "all", label: "All", unread: 0 }, ...list.map((l) => ({ key: l.key, label: l.short_label || l.key.toUpperCase(), title: l.label, unread: Number(l.unread || 0) }))];
}

/** The inbox filters for the server: Mine is the scope; Needs reply and Needs linking are the one filter. */
export function inboxQuery({ line = "all", mine = false, needsReply = false, unlinked = false } = {}) {
  return {
    scope: mine ? "mine" : "everyone",
    filter: needsReply ? "needs_reply" : unlinked ? "unlinked" : "all",
    line: line && line !== "all" ? line : null,
  };
}

const FILTER_DEFAULTS = { line: "all", mine: false, needsReply: false, unlinked: false };
const filterKey = (email) => `mingla.admin.whatsapp.filters.${String(email || "anyone").toLowerCase()}`;

/** The filter row a person last used (remembered per person on this browser). Never throws. */
export function loadInboxFilters(email, storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(filterKey(email));
    if (!raw) return { ...FILTER_DEFAULTS };
    const v = JSON.parse(raw);
    return {
      line: typeof v.line === "string" && /^(all|[a-z]{2,12})$/.test(v.line) ? v.line : "all",
      mine: v.mine === true,
      needsReply: v.needsReply === true,
      unlinked: v.unlinked === true && v.needsReply !== true,
    };
  } catch {
    return { ...FILTER_DEFAULTS };
  }
}

export function saveInboxFilters(email, filters, storage = globalThis.localStorage) {
  try {
    storage?.setItem(filterKey(email), JSON.stringify({ ...FILTER_DEFAULTS, ...filters }));
    return true;
  } catch {
    return false;
  }
}

/** E.164 from what a person typed: +, then 6 to 16 digits (a leading 00 is +). Null otherwise. */
export function typedNumber(raw) {
  const s = String(raw || "").trim();
  if (!/^(\+|00)?[\d\s().-]+$/.test(s)) return null;
  const digits = s.replace(/^00/, "").replace(/[^\d]/g, "");
  if (!/^\+|^00/.test(s)) return null; // a national number has no country: ask for the code
  return digits.length >= 6 && digits.length <= 16 ? `+${digits}` : null;
}

/**
 * A line can send once it is connected: online, or importing its history (the server sends then too). Mingla Nigeria
 * is not_connected until its number is linked. A line with no status (an older payload) counts as connected.
 */
export const SENDING_STATUSES = ["online", "history_importing"];
export function lineConnected(line = {}) {
  return !line?.status || SENDING_STATUSES.includes(line.status);
}

/**
 * Send from: the line the host last talked on (a chat already there), else +234 numbers on Mingla Nigeria and
 * everyone else on Mingla US, else the first connected line. Only lines the person may send from AND that are
 * connected count; null when there is none.
 *   lines    [{key, can_send, status}]
 *   existing [{line_key, last_at}] the chats this number already has
 */
export function defaultSendLine(number, lines, existing = []) {
  const sendable = (Array.isArray(lines) ? lines : []).filter((l) => l.can_send !== false && lineConnected(l)).map((l) => l.key);
  if (!sendable.length) return null;
  const chats = (Array.isArray(existing) ? existing : [])
    .filter((c) => sendable.includes(c.line_key))
    .sort((a, b) => String(b.last_at || "").localeCompare(String(a.last_at || "")));
  if (chats.length) return chats[0].line_key;
  const want = /^\+234/.test(String(number || "")) ? "ng" : "us";
  return sendable.includes(want) ? want : sendable[0];
}

/**
 * What the composer shows for a chat: the send box, or one line saying why not. Order: the whole of WhatsApp
 * disconnected, the line switched off, the line not connected, not a sender, STOP, Do not contact.
 */
export function composerBlock({ line = {}, thread = {}, card = null, disconnected = false } = {}) {
  const label = line.label || "WhatsApp";
  if (disconnected) return "Replies are off while WhatsApp is disconnected.";
  if (line.inbox_live === false) return line.key === "us" || !line.key ? "WhatsApp moves into Admin on launch day." : `Replies from ${label} are switched off.`;
  if (line.status && !["online", "history_importing"].includes(line.status)) {
    return line.status === "disconnected" ? `${label} is disconnected.` : `${label} isn't connected yet.`;
  }
  if (thread.can_send === false) return `Only the line's senders can send from ${label}.`;
  if (thread.opted_out) return "They wrote STOP. Do not contact them on WhatsApp.";
  if (card?.contact_rule === "do_not_contact") return "This card says Do not contact.";
  return "";
}

/** Outside the 24-hour window: templates, and on a line kept on a phone, the phone itself. */
export function windowClosedWords(line = {}, noTemplate = false) {
  const base = noTemplate
    ? "Outside the 24-hour window only an approved template can go. No approved Twilio template yet."
    : "Outside the 24-hour window only an approved template can go.";
  return line.mode === "coexistence" ? `${base.replace(/\.$/, "")}, or reply from the ${line.label || "line's"} phone.` : base;
}

/** The small words under one of our messages: "Kunle · from phone", "Seth · from Admin". */
export function sentFromWords(m) {
  if (!m || m.direction !== "outbound") return "";
  const fromPhone = m.source === "phone" || (m.source === "history");
  if (m.source === "import") return "";
  const where = fromPhone ? "from phone" : "from Admin";
  return m.sent_by ? `${m.sent_by} · ${where}` : where;
}

/** The divider over imported messages: history from the phone, or the old WhatsApp Web export. */
export function importedDividerWords(messages) {
  return (Array.isArray(messages) ? messages : []).some((m) => m.source === "history")
    ? "Imported from the phone (history)"
    : "Imported from the phone export";
}

/** Health: a line's status in words. */
export function lineStatusWords(line = {}) {
  switch (line.status) {
    case "online": return "Online";
    case "connecting": return "Connecting";
    case "history_importing": return `History importing${line.history_progress != null ? ` ${line.history_progress}%` : ""}`;
    case "disconnected": return "Disconnected";
    default: return "Not connected";
  }
}

export function lineStatusTone(line = {}) {
  return line.status === "online" ? "live" : line.status === "disconnected" ? "due" : "plain";
}

/** Health: "+1 716 · Twilio · replies on" (the number's country code only). */
export function lineSubtitle(line = {}) {
  const cc = String(line.e164 || "").match(/^\+(1|234|44)/)?.[0] || (line.key === "ng" ? "+234" : line.key === "us" ? "+1" : "");
  const provider = line.provider === "twilio" ? "Twilio" : "Meta direct";
  const mode = line.mode === "coexistence" ? "phone + Admin" : line.inbox_live ? "replies on" : "replies off";
  return [cc, provider, mode].filter(Boolean).join(" · ");
}

/** The open-a-chat address a card or an alert uses: Messages › WhatsApp with the New message sheet. */
export function newMessageHash(number, recordId = null) {
  const q = new URLSearchParams({ tab: "whatsapp", new: String(number || "") });
  if (recordId) q.set("record", recordId);
  return `#/messages?${q.toString()}`;
}

/** What Messages › WhatsApp was asked to open (?wa=<chat> from an alert, ?new=<number>&record=<card>). */
export function waLinkFromHash(hash) {
  const i = String(hash || "").indexOf("?");
  let q;
  try { q = new URLSearchParams(i >= 0 ? hash.slice(i + 1) : ""); } catch { return {}; }
  return { thread: q.get("wa") || null, number: q.get("new") || null, record: q.get("record") || null };
}
