/**
 * #4764 C6 — every event with active invites, as "Invited to {event}" picker
 * rows: biz_marketing_event_invitee_audiences_v1 (event_manager and up).
 *
 * Its own module (not marketingAudienceService, which the eager web bundle
 * carries) because only the Blast composer's audience picker reads it.
 */
import type { EventInviteeAudience } from "../../features/marketing/inviteesAudience";
import { supabase } from "../supabase";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assertUuid = (value: string, label: string): void => {
  if (!UUID_RE.test(value)) throw new Error(`${label}: expected UUID, got ${JSON.stringify(value)}`);
};

const toCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

export async function listEventInviteeAudiences(input: {
  actor_id: string;
  brand_id: string;
}): Promise<EventInviteeAudience[]> {
  assertUuid(input.actor_id, "listEventInviteeAudiences.actor_id");
  assertUuid(input.brand_id, "listEventInviteeAudiences.brand_id");
  const { data, error } = await supabase.rpc("biz_marketing_event_invitee_audiences_v1", {
    p_actor_id: input.actor_id,
    p_brand_id: input.brand_id,
  });
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("EVENT_INVITEE_AUDIENCES_INVALID_RESPONSE");
  return (data as Array<Record<string, unknown>>).map((row) => ({
    eventId: String(row.eventId),
    title: typeof row.title === "string" ? row.title : null,
    inviteeCount: toCount(row.inviteeCount),
  }));
}
