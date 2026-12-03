/**
 * #4734 rework 2 (P2-4). support-send takes no request key, so the server
 * cannot drop a duplicate. The client makes Retry safe as far as it can, by
 * identity rather than by look-alike words:
 *
 * - When a send starts, the try records the ids of the messages this screen
 *   already holds for the thread (the pre-send snapshot).
 * - A Retry after a try that reached the network reads the thread again and
 *   counts the message as delivered ONLY when it finds my own message with the
 *   same words, the same kind (note or reply) and the same number of photos
 *   whose id was NOT in that snapshot and is not already claimed by another
 *   outbox item (a match from an earlier Retry, or a message this screen
 *   delivered normally). Otherwise it sends.
 * - A try that failed before the message send was called (a photo upload, no
 *   ticket, a teammate holds the chat) is known not sent: Retry skips the
 *   match and sends.
 * - A failed re-read fails closed: nothing is sent and nothing is dropped; the
 *   bubble stays "Not sent." with Retry.
 *
 * Remaining gap, stated honestly: the snapshot is the screen's cached read of
 * the thread. If I post the same words from another device or tab after that
 * read and before this send starts, and this send's reply is then lost, a
 * Retry can take that other message for this one. The real fix is a stored
 * request key on support-send (a server change, held for Seth on #4734).
 */
import type { HostChatDelivery } from "../hostChat/HostChatBubble";
import type { SupportThreadMessage } from "../../services/supportService";
import type { SupportPickedImage } from "./supportRequestModel";
import { staffThreadReadOnly } from "./staffInboxClaim";

export interface SentMessageQuery {
  content: string;
  note: boolean;
  userId: string;
  /** How many photos the unsent message carries (0 when left out). */
  attachments?: number;
  /**
   * Ids the thread held when the first try started. Left out, nothing can be
   * told apart from an older message, so nothing matches and Retry sends.
   */
  before?: ReadonlySet<string>;
  /** Ids already claimed by another outbox item. */
  taken: ReadonlySet<string>;
}

/** The message an earlier try already posted, or null when none did. */
export function findAlreadySentMessage(
  messages: readonly SupportThreadMessage[],
  query: SentMessageQuery,
): SupportThreadMessage | null {
  const before = query.before;
  if (before === undefined) return null;
  const words = query.content.trim();
  for (const message of messages) {
    if (before.has(message.id) || query.taken.has(message.id)) continue;
    if (message.message_type === "system" || message.sender_id !== query.userId) continue;
    if (message.is_internal !== query.note || message.content.trim() !== words) continue;
    if (message.attachments.length === (query.attachments ?? 0)) return message;
  }
  return null;
}

/** What a sent-but-not-yet-delivered support message carries. */
export interface SupportOutboxPayload {
  content: string;
  images: SupportPickedImage[];
  note: boolean;
}

/** The thread as one read of it shows it. */
export interface SupportThreadView {
  ticketId: string | null;
  holderId: string | null;
  messages: readonly SupportThreadMessage[];
}

export interface SupportDeliverDeps {
  staffMode: boolean;
  /** The thread as the screen last read it (no network) and who is sending. */
  current: () => { seen: SupportThreadView; userId: string | null };
  /** Reads the thread from the server again; rejects when it cannot. */
  reread: () => Promise<SupportThreadView>;
  upload: (ticketId: string, image: SupportPickedImage, note: boolean) => Promise<string>;
  /** Posts the message; resolves with the new message's id (null when the server does not say). */
  send: (ticketId: string, content: string, attachmentIds: string[], note: boolean) => Promise<string | null>;
  /** Runs after a send went through. */
  sent: () => Promise<void>;
  /** A send failed; resolves true when it surely did not post (the try is forgotten). */
  failed: (err: unknown) => Promise<boolean>;
}

interface SupportTry {
  before: Set<string>;
  attachmentIds: string[];
  /** The message send was called: it may have reached the server. */
  posted: boolean;
}

/** Sends one outbox item; `key` is its requestKey, shared by every try of that message. */
export type SupportDeliver = (payload: SupportOutboxPayload, key: string) => Promise<string | null>;

/**
 * The support `deliver`. It keeps each try (by outbox key) and the claimed ids
 * between calls, so make it once per screen.
 */
export function createSupportDeliver(deps: SupportDeliverDeps): SupportDeliver {
  const tries = new Map<string, SupportTry>();
  const claimed = new Set<string>();
  return async (payload, key) => {
    const { seen, userId } = deps.current();
    let view = seen;
    const earlier = tries.get(key);
    if (earlier) {
      // Every Retry reads the thread again, so the holder check never uses a stale cache.
      // A read that fails throws here: nothing is sent and the bubble stays "Not sent".
      if (earlier.posted && userId === null) throw new Error("identity_unknown");
      view = await deps.reread();
      if (earlier.posted && userId !== null) {
        // The first try may have reached the server with its reply lost.
        const arrived = findAlreadySentMessage(view.messages, {
          content: payload.content,
          note: payload.note,
          userId,
          attachments: payload.images.length,
          before: earlier.before,
          taken: claimed,
        });
        if (arrived !== null) {
          claimed.add(arrived.id);
          tries.delete(key);
          return arrived.id;
        }
      }
    }
    const ticketId = view.ticketId;
    if (ticketId === null) throw new Error("no_ticket");
    if (deps.staffMode && staffThreadReadOnly(view.holderId, userId)) throw new Error("held_by_teammate");
    const attempt = earlier ?? { before: new Set(view.messages.map((message) => message.id)), attachmentIds: [], posted: false };
    tries.set(key, attempt);
    try {
      // Photos already uploaded by an earlier try are reused, not uploaded again.
      for (let index = attempt.attachmentIds.length; index < payload.images.length; index += 1) {
        attempt.attachmentIds.push(await deps.upload(ticketId, payload.images[index], payload.note));
      }
      attempt.posted = true;
      const messageId = await deps.send(ticketId, payload.content, attempt.attachmentIds, payload.note);
      if (messageId !== null) claimed.add(messageId);
      tries.delete(key);
      await deps.sent();
      return messageId;
    } catch (err) {
      if (await deps.failed(err)) tries.delete(key);
      throw err;
    }
  };
}

/**
 * The failed bubble's choices. A teammate holds the chat (D13): the unsent
 * message is never posted into it silently, so Take over (asks first) or
 * Discard. Otherwise Retry.
 */
export function failedSupportDelivery(
  held: boolean,
  words: { notSent: string; notSentHeld: string; retry: string; takeOver: string; discard: string },
  act: { retry: () => void; takeOver: () => void; discard: () => void },
): HostChatDelivery {
  return held
    ? { state: "failed", label: words.notSentHeld, retryLabel: words.takeOver, onRetry: act.takeOver, secondaryLabel: words.discard, onSecondary: act.discard }
    : { state: "failed", label: words.notSent, retryLabel: words.retry, onRetry: act.retry };
}
