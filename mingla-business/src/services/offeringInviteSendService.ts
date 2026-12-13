/**
 * #4764 — invite people to a published offering through guest-roster-actions
 * (invite_preview -> execute), remove an invite, and read the invite text
 * allowance / send progress RPCs. No parallel rail: the server attaches these
 * to the existing offering invite send group.
 */
import { supabase } from "./supabase";

export type InviteChannel = "email" | "push" | "sms";

export type InvitePreview = {
  ok: true;
  previewId: string;
  expiresInSeconds: number;
  selectedCount: number;
  eligibleCount: number;
  reachableCount: number;
  suppressedCount: number;
  skippedCount: number;
  skipReasonCounts: Record<string, number>;
  perChannelReachable: { email: number; sms: number; push: number };
  smsSegments: number;
  estimatedCostMinor: number;
  currency: string;
};

export type InviteTextAllowance = {
  cap: number;
  used: number;
  remaining: number;
  resetsAt: string | null;
  limitSource: string | null;
};

export type ChannelProgress = { total: number; queued: number; sent: number; failed: number; skipped: number };
export type InviteSendProgress = {
  state: "sending" | "done" | "not_found";
  groupStatus: string | null;
  selectedCount: number;
  channels: Partial<Record<InviteChannel, ChannelProgress>>;
};

export class InviteSendError extends Error {
  public readonly code: string;
  public readonly cap?: number;
  public readonly used?: number;

  public constructor(code: string, extra?: { cap?: number; used?: number; message?: string }) {
    super(extra?.message ?? code);
    this.name = "InviteSendError";
    this.code = code;
    this.cap = extra?.cap;
    this.used = extra?.used;
  }
}

export const INVITE_TEXT_LIMIT_CODE = "invite_text_monthly_limit_exceeded";
export const MAX_INVITE_PEOPLE_PER_PREVIEW = 500;

const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Reads a refusal body from either `data` or the FunctionsHttpError context (409/403 bodies). */
async function refusalFrom(error: unknown, fallback: string): Promise<InviteSendError> {
  const context = asRecord(asRecord(error)?.context);
  if (context && typeof context.json === "function") {
    try {
      const res = context as unknown as { clone?: () => { json: () => Promise<unknown> }; json: () => Promise<unknown> };
      const body = asRecord(await (res.clone?.() ?? res).json());
      if (body && typeof body.code === "string") {
        return new InviteSendError(body.code, { cap: num(body.cap), used: num(body.used) });
      }
    } catch {
      // fall through
    }
  }
  return new InviteSendError(fallback);
}

async function invoke(body: Record<string, unknown>, fallback: string): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("guest-roster-actions", { body });
  if (error) throw await refusalFrom(error, fallback);
  const value = asRecord(data);
  if (!value) throw new InviteSendError(fallback);
  if (value.ok !== true) {
    throw new InviteSendError(typeof value.code === "string" ? value.code : fallback, {
      cap: num(value.cap),
      used: num(value.used),
    });
  }
  return value;
}

export async function previewInvitePeople(input: {
  eventId: string;
  brandPersonIds: string[];
  channels: InviteChannel[];
}): Promise<InvitePreview> {
  const ids = Array.from(new Set(input.brandPersonIds));
  const channels = Array.from(new Set(input.channels));
  if (ids.length < 1 || ids.length > MAX_INVITE_PEOPLE_PER_PREVIEW) throw new InviteSendError("invite_people_invalid");
  if (channels.length < 1) throw new InviteSendError("invite_channels_invalid");
  const value = await invoke(
    { operation: "invite_preview", eventId: input.eventId, brandPersonIds: ids, channels },
    "preview_failed",
  );
  return value as unknown as InvitePreview;
}

export async function executeInvitePeople(input: { previewId: string; clientRequestId: string }): Promise<Record<string, unknown>> {
  return invoke({ operation: "execute", previewId: input.previewId, clientRequestId: input.clientRequestId }, "execute_failed");
}

export async function removeInvite(input: { eventId: string; rosterKey: string; clientRequestId: string }): Promise<void> {
  await invoke({ operation: "invite_remove", ...input }, "invite_remove_failed");
}

export async function fetchInviteTextAllowance(brandId: string): Promise<InviteTextAllowance> {
  const { data, error } = await supabase.rpc("biz_offering_invite_text_allowance_v1", { p_brand_id: brandId });
  if (error) throw new InviteSendError(error.message || "invite_text_allowance_failed");
  const v = asRecord(data) ?? {};
  const cap = num(v.cap) ?? 0;
  const used = num(v.used) ?? 0;
  return {
    cap,
    used,
    remaining: Math.max(0, num(v.remaining) ?? cap - used),
    resetsAt: typeof v.resetsAt === "string" ? v.resetsAt : null,
    limitSource: typeof v.limitSource === "string" ? v.limitSource : null,
  };
}

export async function fetchInviteSendProgress(eventId: string, clientRequestId: string): Promise<InviteSendProgress> {
  const { data, error } = await supabase.rpc("biz_offering_invite_send_progress_v1", {
    p_event_id: eventId,
    p_client_request_id: clientRequestId,
  });
  if (error) throw new InviteSendError(error.message || "invite_send_progress_failed");
  const v = asRecord(data) ?? {};
  const state = v.state === "done" || v.state === "not_found" ? v.state : "sending";
  return {
    state,
    groupStatus: typeof v.groupStatus === "string" ? v.groupStatus : null,
    selectedCount: num(v.selectedCount) ?? 0,
    channels: (asRecord(v.channels) ?? {}) as InviteSendProgress["channels"],
  };
}
