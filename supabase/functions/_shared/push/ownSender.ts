// #4931: the door to Mingla's own push sender. Plain fetch, so no supabase-js types cross into the
// many functions that send a push.
import type { OneSignalAppType } from "../push-utils.ts";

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
