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
  /** The key is shared, by the messages of one chat or an invitation's email and push: what waits is always the newest one. */
  newest?: boolean;
}

// MINGLA-INVARIANT: I-4931-QUEUED-IS-QUEUED | issue #4931 | True means this very message is in the queue. A newer message of the same chat takes the place of the one that waits, even while a run is sending that one: the run only finishes a row it still holds.
/** Puts the message in the queue, once per key. False when it could not be put there. */
export async function sendLater(client: InboxClient, later: LaterMessage): Promise<boolean> {
  const own = later.key || `once:${crypto.randomUUID()}`;
  const key = `quiet_hours:${own}`;
  // Nothing is saved in the bell yet, so the next try saves it.
  const keyName = "category_key" in later.message ? "idempotency_key" : "idempotencyKey";
  const payload = { legacy: { ...scrubbed(later.message) as Record<string, unknown>, [keyName]: own, quietHoursRetry: false } };
  try {
    const { error } = await client.from("notification_outbox").insert({
      category_key: "legacy_quiet_hours_push",
      user_id: later.userId,
      brand_id: later.brandId || null,
      contact: later.contact ?? null,
      payload,
      idempotency_key: key,
      status: "pending",
    }) as unknown as { error: unknown };
    if (!error) return true;
    if ((error as { code?: unknown }).code !== "23505") return false;
    // It is there already. One that is finished gets another go: its own key keeps that to one alert.
    const now = new Date().toISOString();
    const again = { payload, status: "pending", attempts: 0, next_attempt_at: null, processed_at: null, last_error: null, created_at: now };
    // deno-lint-ignore no-explicit-any
    const mine = (client as any).from("notification_outbox").update(again).eq("idempotency_key", key);
    const { data, error: failed } = await (later.newest ? mine : mine.in("status", ["done", "failed"])).select("id");
    // Nothing to change: the same message waits already, or is on its way.
    return !failed && (!later.newest || data?.length > 0);
  } catch {
    return false;
  }
}
