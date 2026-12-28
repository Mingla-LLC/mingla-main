// #4931: what the senders need to know about the new host moments (all switched off; the switches
// and the rows live in 20290317134931_issue_4931_host_moments.sql).
import { hostMomentsKinds } from "./push/kinds/hostMoments.ts";

export function isHostMoment(category: string): boolean {
  return Object.hasOwn(hostMomentsKinds, category);
}

/** Only ids leave Mingla in the push data; the title and body go once, as the push itself. */
export const HOST_MOMENT_SAFE_KEYS = [
  "brandId", "eventId", "eventKind", "venueId", "bookingId", "orderId", "saleId", "disputeId", "inviteId",
];

/** The brand a host moment belongs to, so the Host inbox files it under that brand. */
export function hostMomentBrand(category: string, payload: Record<string, unknown>): { brand_id?: string } {
  return isHostMoment(category) && typeof payload.brandId === "string" ? { brand_id: payload.brandId } : {};
}

type Rpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

/** Any problem answers null, and the caller carries on exactly as it does today. */
async function ask(client: unknown, name: string, args: Record<string, unknown>): Promise<unknown> {
  const c = client as { rpc?: Rpc } | null;
  if (typeof c?.rpc !== "function") return null;
  try {
    const { data, error } = await c.rpc(name, args);
    if (!error) return data;
    console.warn(`[host-moments] ${name} unavailable: ${error.message}`);
  } catch (err) {
    console.warn(`[host-moments] ${name} unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
  return null;
}

/** An alert for owners and finance managers that leaves admins out. */
export function skipsAdmins(roles: readonly string[]): boolean {
  return roles.includes("brand_owner") && roles.includes("finance_manager") && !roles.includes("brand_admin");
}

/** Adds the brand's admins to a money alert that skips them, while that switch is on. */
export async function withMoneyAdmins(
  client: unknown, brandId: string, roles: readonly string[], userIds: string[],
): Promise<string[]> {
  if (!skipsAdmins(roles)) return userIds;
  const admins = await ask(client, "host_moment_money_admins_v1", { p_brand_id: brandId });
  return Array.isArray(admins) && admins.length > 0
    ? Array.from(new Set([...userIds, ...admins.map(String)]))
    : userIds;
}

/** True when this member was told about the stuck refund in Host, so Explorer stays quiet. */
export async function toldRefundStuck(
  client: unknown, input: { refundId: string; state: string; attentionGeneration: number }, userId: string,
): Promise<boolean> {
  if (input.state !== "needs_attention" && input.state !== "failed_terminal") return false;
  return await ask(client, "host_moment_refund_stuck_v1", {
    p_refund_id: input.refundId,
    p_user_id: userId,
    p_state: input.state,
    p_generation: input.attentionGeneration,
  }) === true;
}

/** The moments that depend on the clock, on the existing five-minute reminder run. Never throws. */
export async function runHostMoments(client: unknown): Promise<void> {
  const answer = await ask(client, "host_moments_tick_v1", {});
  const failed = (answer as { failed?: unknown } | null)?.failed;
  if (Array.isArray(failed) && failed.length > 0) {
    console.error(`[host-moments] these parts failed: ${failed.join(", ")}`);
  }
}

/** True when the notify-support that is live leaves replies on money tickets to the database. An older one answers 400. */
async function leavesMoneyReplies(url: string, key: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/functions/v1/notify-support`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ event: "money_tickets" }),
      signal: AbortSignal.timeout(10_000),
    });
    const said = await res.json().catch(() => null) as { money_tickets?: unknown } | null;
    return res.ok && said?.money_tickets === "database";
  } catch {
    return false;
  }
}

/**
 * Each payment dispute's one support ticket and Work card, on the minutely queue run: not part of any
 * payment. What fails is kept and tried again by the database. Never throws.
 */
export async function runDisputeTickets(client: unknown, url: string, key: string): Promise<void> {
  let answer = await ask(client, "dispute_ticket_sweep_v1", {});
  if ((answer as { waiting?: unknown } | null)?.waiting === true) {
    if (!(await leavesMoneyReplies(url, key))) {
      console.warn("[dispute-tickets] waiting: the notify-support that is live would tell the whole team about them");
      return;
    }
    answer = await ask(client, "dispute_ticket_sweep_v1", { p_replies_ready: true });
  }
  const failed = (answer as { failed?: unknown } | null)?.failed;
  if (Array.isArray(failed) && failed.length > 0) {
    console.error(`[dispute-tickets] not complete, will try again: ${failed.join(", ")}`);
  }
}
