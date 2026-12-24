// Issue #4677 — live support in Work (Seth's walkthrough additions 1-6):
// what retiring the Support desk lost, back in the Support panel.
//   * realtime: the request list follows support_tickets changes and app
//     error reports (ops_app_error_signals), an open
//     request's thread follows its conversation (new messages, attachments),
//     with the panel's polling kept as the fallback; every subscription is
//     removed when its panel closes;
//   * presence on the conversation channel: "Ray is viewing" for the other
//     staff in the panel (no locking);
//   * before sending, a warning when another staff reply arrived since the
//     thread was loaded ("Kunle replied 1 min ago. Send anyway?");
//   * the words for Take it, takeover and who has a request.
//
// Pure module apart from the client it is handed: no React, no import of the
// app's Supabase client, so the node tests drive it with a fake client.

/** The old desk's queue channel name (one per tab). */
export const REQUEST_LIST_CHANNEL = "feed:admin-support-queue";

/** One private room per conversation, shared by every staff tab (presence); only support staff may join (#4943 B14). */
export function conversationChannelName(conversationId) {
  return `support-room:${conversationId}`;
}

/**
 * The live row an app error report touches (one per app screen: its request
 * and seen count, no user data; RLS lets only Support staff and Work board
 * users receive it). #4677: app error requests reach the list and the board
 * as fast as host conversations.
 */
export const APP_ERROR_SIGNAL_TABLE = "ops_app_error_signals";

/**
 * Follow every support conversation change (a new host message moves
 * last_message_at, a claim moves assigned_staff_id, a status moves) and
 * every app error report (a request opened, reopened or seen again, through
 * APP_ERROR_SIGNAL_TABLE): calls onChange, at most once per `waitMs` (a
 * burst is one refetch). Returns the cleanup that removes the channel and
 * drops a pending call.
 */
export function subscribeRequestList(client, onChange, { waitMs = 800 } = {}) {
  if (!client || typeof client.channel !== "function" || typeof onChange !== "function") return () => {};
  let timer = null;
  let live = true;
  const fire = () => {
    if (!live || timer) return;
    timer = setTimeout(() => { timer = null; if (live) onChange(); }, waitMs);
  };
  const channel = client
    .channel(REQUEST_LIST_CHANNEL, { config: { private: true } })
    .on("postgres_changes", { event: "*", schema: "public", table: "support_tickets" }, fire)
    .on("postgres_changes", { event: "*", schema: "public", table: APP_ERROR_SIGNAL_TABLE }, fire)
    .subscribe();
  return () => {
    live = false;
    if (timer) { clearTimeout(timer); timer = null; }
    void client.removeChannel(channel);
  };
}

/**
 * The names of the other staff on a channel's presence state, in order, one
 * per person (a person in two tabs counts once). `state` is
 * channel.presenceState(): { [key]: [{ name, user_id, ... }, ...] }.
 */
export function viewersFromPresence(state, myKey) {
  const out = [];
  const seen = new Set();
  for (const [key, metas] of Object.entries(state && typeof state === "object" ? state : {})) {
    if (!key || key === myKey || seen.has(key)) continue;
    seen.add(key);
    const meta = Array.isArray(metas) ? metas.find((m) => m && typeof m.name === "string" && m.name.trim()) : null;
    out.push(firstWord(meta?.name) || "A teammate");
  }
  return out;
}

/** "Ray is viewing", "Ray and Kunle are viewing", "Ray, Kunle and 2 more are viewing"; "" when nobody else is. */
export function viewingWords(names) {
  const list = (Array.isArray(names) ? names : []).filter((n) => typeof n === "string" && n.trim());
  if (list.length === 0) return "";
  if (list.length === 1) return `${list[0]} is viewing`;
  if (list.length === 2) return `${list[0]} and ${list[1]} are viewing`;
  return `${list[0]}, ${list[1]} and ${list.length - 2} more are viewing`;
}

/**
 * Follow one conversation: new messages and attachment changes call
 * onChange; presence (keyed by the viewer's user id, carrying their name)
 * calls onViewers with the other viewers' names. Returns the cleanup that
 * stops tracking and removes the channel.
 */
export function subscribeConversation(client, { conversationId, ticketId, me = null, name = "", onChange, onViewers } = {}) {
  if (!client || typeof client.channel !== "function" || !conversationId) return () => {};
  let live = true;
  const changed = () => { if (live) onChange?.(); };
  const channel = client.channel(conversationChannelName(conversationId), { config: { private: true, ...(me ? { presence: { key: me } } : {}) } });
  channel.on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` }, changed);
  if (ticketId) channel.on("postgres_changes", { event: "*", schema: "public", table: "support_attachments", filter: `ticket_id=eq.${ticketId}` }, changed);
  if (me) {
    channel.on("presence", { event: "sync" }, () => {
      if (live) onViewers?.(viewersFromPresence(typeof channel.presenceState === "function" ? channel.presenceState() : {}, me));
    });
  }
  channel.subscribe((status) => {
    if (live && me && status === "SUBSCRIBED" && typeof channel.track === "function") {
      void Promise.resolve(channel.track({ user_id: me, name: firstWord(name) || "A teammate", at: new Date().toISOString() })).catch(() => {});
    }
  });
  return () => {
    live = false;
    if (me && typeof channel.untrack === "function") void Promise.resolve(channel.untrack()).catch(() => {});
    void client.removeChannel(channel);
  };
}

function firstWord(name) {
  return String(name || "").trim().split(/\s+/)[0] || "";
}

/** The newest message's time in a thread (ISO), the baseline for the send warning. */
export function latestMessageAt(messages) {
  let best = null;
  for (const m of Array.isArray(messages) ? messages : []) {
    const t = Date.parse(m?.created_at || "");
    if (Number.isFinite(t) && (best === null || t > best)) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
}

/**
 * The newest reply another staff member sent the host after `since` (the
 * thread as it was loaded), or null. A staff reply is a message Mingla sent
 * (sender_role_snapshot "Mingla Support"), not a team note, not a system line,
 * not mine.
 */
export function newerStaffReply(messages, { since, myUserId } = {}) {
  const from = Date.parse(since || "");
  let best = null;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || m.is_internal || m.message_type === "system" || !m.sender_id || m.deleted_at) continue;
    if (m.sender_id === myUserId || m.sender_role_snapshot !== "Mingla Support") continue;
    const t = Date.parse(m.created_at || "");
    if (!Number.isFinite(t) || (Number.isFinite(from) && t <= from)) continue;
    if (!best || t > Date.parse(best.created_at)) best = m;
  }
  return best;
}

/** "just now", "1 min ago", "5 min ago", "2 h ago". */
export function agoWords(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "just now";
  const mins = Math.floor(Math.max(0, now - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} h ago`;
}

/** "Kunle replied 1 min ago. Send anyway?" */
export function newerReplyWords(message, now = Date.now()) {
  const who = firstWord(message?.sender_display_name_snapshot) || "A teammate";
  return `${who} replied ${agoWords(message?.created_at, now)}. Send anyway?`;
}

/** Who has a request, for the list and the request header. */
export function assigneeWords(row) {
  if (!row || row.status === "done") return "";
  if (row.assignee?.me) return "You have this";
  if (row.assignee) return `${firstWord(row.assignee.name) || "A teammate"} has this`;
  return row.unclaimed ? "Unclaimed" : "";
}

/** "Kunle has this. Take over?" */
export function takeOverWords(name) {
  return `${firstWord(name) || "Someone else"} has this. Take over?`;
}

/** The Unclaimed count from the panel's answer (never negative, never NaN). */
export function unclaimedCount(answer) {
  const n = Number(answer?.counts?.unclaimed);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** May this person press Take it / Take over on the row? */
export function claimAction(row) {
  if (!row || !row.claimable || row.status === "done" || !row.support_ticket_id) return null;
  if (row.assignee?.me) return null;
  return row.assignee ? "take_over" : "take";
}

/** The toast after a claim. */
export function claimedWords(result, hostFirst = "") {
  if (result?.status === "took_over" && result?.took_over_from_name) {
    return `You took this over from ${firstWord(result.took_over_from_name)}`;
  }
  return hostFirst ? `You have this. ${hostFirst} sees you joined.` : "You have this now";
}
