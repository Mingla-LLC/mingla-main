// #4931: a message that could not be saved now waits in the queue and is sent again from there, as it
// was. The minute drain hands it back to notify-dispatch with queued_at, which is never queued twice.
import type { InboxClient } from "./inboxRow.ts";
import { scrubbed } from "./privateLinks.ts";

export interface LaterMessage {
  userId: string;
  brandId?: unknown;
  /** The number or address the same message also goes to. Kept in its own column, not in the message. */
  contact?: string | null;
  /** The key the caller gave it. Null: every call is a message of its own. */
  key: string | null;
  /** What notify-dispatch was asked, or would be asked, to send. */
  message: Record<string, unknown>;
}

/** Puts the message in the queue, once per key. False when it could not be put there. */
export async function sendLater(client: InboxClient, later: LaterMessage): Promise<boolean> {
  const own = later.key || `once:${crypto.randomUUID()}`;
  const key = `quiet_hours:${own}`;
  const keyName = "category_key" in later.message ? "idempotency_key" : "idempotencyKey";
  try {
    const { error } = await client.from("notification_outbox").insert({
      category_key: "legacy_quiet_hours_push",
      user_id: later.userId,
      brand_id: later.brandId || null,
      contact: later.contact ?? null,
      // Nothing is saved in the bell yet, so the next try saves it.
      payload: { legacy: { ...scrubbed(later.message) as Record<string, unknown>, [keyName]: own, quietHoursRetry: false } },
      idempotency_key: key,
      status: "pending",
    }) as unknown as { error: unknown };
    if (!error) return true;
    if ((error as { code?: unknown }).code !== "23505") return false;
    // It is there already. One the queue had given up on gets another go.
    const again = await client.from("notification_outbox").update?.({ status: "pending", attempts: 0, next_attempt_at: null, processed_at: null })
      .eq("idempotency_key", key).eq("status", "failed");
    return !!again && !again.error;
  } catch {
    return false;
  }
}
