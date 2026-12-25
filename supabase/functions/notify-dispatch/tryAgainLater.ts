// #4931: whoever sends these never asks twice (the app, a saved review, the ad sweeps), so when the
// alert's settings cannot be read the message waits in the queue instead of being lost.
import { HOST_AD_NOTICE_TYPES } from "../_shared/hostAdNotices.ts";
import { APP_SESSION_NOTICE_TYPES } from "./appCallerGate.ts";

const NOBODY_RETRIES: ReadonlySet<unknown> = new Set([
  ...APP_SESSION_NOTICE_TYPES,
  ...HOST_AD_NOTICE_TYPES,
  "business.new_review",
]);

interface QueueClient {
  from(table: string): { insert(row: Record<string, unknown>): PromiseLike<{ error: unknown }> };
}

/** Puts the message in the queue. False when it is not one of these, came from the queue, or could not be put there. */
export async function tryAgainLater(client: QueueClient, message: Record<string, unknown>): Promise<boolean> {
  const { userId, type, idempotencyKey, brandId, emailTo, queued_at } = message;
  if (!NOBODY_RETRIES.has(type) || !userId || !idempotencyKey || emailTo || queued_at) return false;
  try {
    const { error } = await client.from("notification_outbox").insert({
      category_key: "legacy_quiet_hours_push",
      user_id: userId,
      brand_id: brandId ?? null,
      // Nothing is saved in the bell yet, so the next try saves it.
      payload: { legacy: { ...message, quietHoursRetry: false } },
      idempotency_key: `quiet_hours:${idempotencyKey}`,
      status: "pending",
    });
    // 23505: it is waiting there already.
    return !error || (error as { code?: unknown }).code === "23505";
  } catch {
    return false;
  }
}
