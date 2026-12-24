// #4931: the door to Mingla's own push sender. Plain fetch, so no supabase-js types cross into the
// many functions that send a push.
import type { OneSignalAppType } from "../push-utils.ts";
import { pushKind } from "./pushKinds.ts";

export type PushRoute = "mingla" | "provider" | "unavailable";
export type QueueResult =
  /** phones is null when the person's phones are still being read; 0 means they have none. */
  | { ok: true; messageId: string; phones: number | null }
  | { ok: false };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown } | "missing" | null> {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) return "missing";
  // Both calls are safe to repeat: one only reads, the other is keyed by the push's own id.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${url}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(5000),
      });
      const body = await res.json().catch(() => null);
      if (res.ok) return { data: body };
      // The migration is not applied yet, so nobody can be on our sender.
      if (res.status === 404 && (body as { code?: unknown } | null)?.code === "PGRST202") return "missing";
      if (res.status < 500 && res.status !== 408 && res.status !== 429) break;
    } catch {
      // Try once more, then say so.
    }
  }
  console.error("[push] own sender unavailable", { call: name });
  return null;
}

/** Which one sender this person's pushes go through. Never guesses when it cannot find out. */
export async function pushRoute(app: OneSignalAppType, userId: string): Promise<PushRoute> {
  if (!UUID.test(userId)) return "provider";
  const answer = await rpc("push_route_v1", { p_app: app, p_user_id: userId });
  if (answer === "missing") return "provider";
  if (answer === null) return "unavailable";
  return answer.data === "mingla" ? "mingla" : "provider";
}

export async function queueOwnPush(
  app: OneSignalAppType,
  userId: string,
  message: Record<string, unknown>,
): Promise<QueueResult> {
  const answer = await rpc("push_enqueue_v1", { p_app: app, p_user_id: userId, p_message: message });
  if (answer === null || answer === "missing") return { ok: false };
  const d = answer.data as { route?: unknown; message_id?: unknown; phones?: unknown } | null;
  if (d?.route !== "mingla" || typeof d.message_id !== "string") return { ok: false };
  return { ok: true, messageId: d.message_id, phones: typeof d.phones === "number" ? d.phones : null };
}

/**
 * What a push of this kind may do during a person's quiet hours: go out now (without sound for a
 * chat), or null to do what the caller does today. Only our own sender can send without sound, so
 * everyone else keeps today's rule.
 */
export async function nightSend(
  kind: string,
  app: OneSignalAppType,
  userId: string,
): Promise<{ silent: boolean } | null> {
  const rule = pushKind(kind).night;
  if (rule === "wait" || (await pushRoute(app, userId)) !== "mingla") return null;
  return { silent: rule === "silent" };
}

/** A busy chat makes one sound, then updates quietly for this long. */
export const CHAT_SOUND_GAP_MS = 5 * 60 * 1000;

/** True when this chat's notification already made a sound for this person in the last 5 minutes. */
export async function chatSoundedRecently(
  app: OneSignalAppType,
  userId: string,
  collapse: string,
  now: number = Date.now(),
): Promise<boolean> {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) return false;
  const query = new URLSearchParams({
    select: "id",
    app: `eq.${app}`,
    user_id: `eq.${userId}`,
    "content->>collapse": `eq.${collapse}`,
    "content->>silent": "eq.false",
    created_at: `gte.${new Date(now - CHAT_SOUND_GAP_MS).toISOString()}`,
    limit: "1",
  });
  try {
    const res = await fetch(`${url}/rest/v1/push_messages?${query}`, {
      headers: { apikey: key, authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(3000),
    });
    const rows = await res.json().catch(() => null);
    return res.ok && Array.isArray(rows) && rows.length > 0;
  } catch {
    // An extra sound is better than a missed message.
    return false;
  }
}
