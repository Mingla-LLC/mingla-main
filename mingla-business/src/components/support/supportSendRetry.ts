/**
 * #4734 rework 1 (P2-1). support-send takes no request key, so the server
 * cannot drop a duplicate. The client makes Retry safe as far as it can: before
 * a retried send goes out, the thread is read again and the earlier try is
 * looked for among the messages. A match means the first send did arrive (its
 * reply was lost); Retry then marks it delivered and sends nothing.
 *
 * True server idempotency (a stored request key on support-send) needs a server
 * change and is reported on the issue, not done here.
 */
import type { SupportThreadMessage } from "../../services/supportService";

/** The slack allowed between this phone's clock and the server's when matching. */
export const SENT_MATCH_SKEW_MS = 5 * 60 * 1000;

export interface SentMessageQuery {
  content: string;
  note: boolean;
  userId: string;
  /** When the first try started (this phone's clock, ms). */
  since: number;
  /** Ids already claimed by another unsent item with the same words. */
  taken: ReadonlySet<string>;
}

/** The message an earlier try already posted, or null when none did. */
export function findAlreadySentMessage(
  messages: readonly SupportThreadMessage[],
  query: SentMessageQuery,
): SupportThreadMessage | null {
  const words = query.content.trim();
  for (const message of messages) {
    if (message.message_type === "system" || query.taken.has(message.id)) continue;
    if (message.sender_id !== query.userId || message.is_internal !== query.note) continue;
    if (message.content.trim() !== words) continue;
    const at = Date.parse(message.created_at);
    if (Number.isFinite(at) && at >= query.since - SENT_MATCH_SKEW_MS) return message;
  }
  return null;
}
