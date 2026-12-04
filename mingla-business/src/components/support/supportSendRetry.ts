/**
 * #4734: support Retry is safe because the server keeps a request key.
 *
 * - Every try of one outbox item sends the same key (`requestKey`). If an
 *   earlier try already posted, support-send returns that message
 *   (`replayed`) and posts nothing; a different sender's same key is their own.
 * - Staff sends ask support-send to check who has the chat (`holderCheck`):
 *   if a teammate took it, nothing is posted (`held_by_other`) and the bubble
 *   offers Take over or Discard. A host send is never refused for this.
 * - Photos already uploaded by an earlier try are reused, not uploaded again.
 * - The screen's cached holder still stops a staff send at once (no network)
 *   when a teammate visibly has the chat.
 */
import type { HostChatDelivery } from "../hostChat/HostChatBubble";
import type { SupportPickedImage } from "./supportRequestModel";
import { staffThreadReadOnly } from "./staffInboxClaim";

/** What a sent-but-not-yet-delivered support message carries. */
export interface SupportOutboxPayload {
  content: string;
  images: SupportPickedImage[];
  note: boolean;
}

/** The thread as the screen last read it. */
export interface SupportThreadView {
  ticketId: string | null;
  holderId: string | null;
}

export interface SupportDeliverDeps {
  staffMode: boolean;
  /** The thread as the screen last read it (no network) and who is sending. */
  current: () => { seen: SupportThreadView; userId: string | null };
  upload: (ticketId: string, image: SupportPickedImage, note: boolean) => Promise<string>;
  /**
   * Posts the message with its request key (the same on every try); resolves
   * with the message's id (the first one when the key was used before), or
   * null when the server does not say.
   */
  send: (ticketId: string, content: string, attachmentIds: string[], note: boolean, requestKey: string) => Promise<string | null>;
  /** Runs after a send went through. */
  sent: () => Promise<void>;
  /** A send failed; resolves true when it surely did not post (the try is forgotten). */
  failed: (err: unknown) => Promise<boolean>;
}

/** Sends one outbox item; `key` is its requestKey, shared by every try of that message. */
export type SupportDeliver = (payload: SupportOutboxPayload, key: string) => Promise<string | null>;

/**
 * The support `deliver`. It keeps each item's uploaded photos (by outbox key)
 * between tries, so make it once per screen.
 */
export function createSupportDeliver(deps: SupportDeliverDeps): SupportDeliver {
  const uploaded = new Map<string, string[]>();
  return async (payload, key) => {
    const { seen, userId } = deps.current();
    const ticketId = seen.ticketId;
    if (ticketId === null) throw new Error("no_ticket");
    if (deps.staffMode && staffThreadReadOnly(seen.holderId, userId)) throw new Error("held_by_teammate");
    const attachmentIds = uploaded.get(key) ?? [];
    uploaded.set(key, attachmentIds);
    try {
      for (let index = attachmentIds.length; index < payload.images.length; index += 1) {
        attachmentIds.push(await deps.upload(ticketId, payload.images[index], payload.note));
      }
      const messageId = await deps.send(ticketId, payload.content, attachmentIds, payload.note, key);
      uploaded.delete(key);
      await deps.sent();
      return messageId;
    } catch (err) {
      if (await deps.failed(err)) uploaded.delete(key);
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
