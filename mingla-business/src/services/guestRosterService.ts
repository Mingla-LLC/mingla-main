import { supabase } from "./supabase";
import type {
  GuestRosterFilter,
  GuestRosterActionPreview,
  GuestRosterPage,
  GuestRosterSort,
} from "../types/guestRoster";
import { newUuid } from "../lib/secureId";

export interface GuestRosterListInput {
  eventId: string;
  filter: GuestRosterFilter;
  search: string;
  sort: GuestRosterSort;
  /**
   * issue #3281 — one day of a multi-day event (event_dates.id), or null for
   * every day. Sent inside p_filter as "<filter>|day=<id>", the form
   * biz_guest_roster_list (20290113003281) reads; the day is then part of the
   * cursor's query hash, so a cursor never crosses days.
   */
  dayId?: string | null;
  cursor?: Record<string, unknown> | null;
  limit?: number;
}

/** issue #3281 — the p_filter value for a status filter plus an optional day. */
export const guestRosterFilterParam = (filter: GuestRosterFilter, dayId?: string | null): string =>
  typeof dayId === "string" && dayId.length > 0 ? `${filter}|day=${dayId}` : filter;

export interface GuestRosterAccess {
  enabled: boolean;
  phase: "dark" | "internal_read" | "cohort_read" | "single_actions" | "bulk_actions" | "ga";
}

export class GuestRosterError extends Error {
  public readonly code: string;

  public constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "GuestRosterError";
    this.code = code;
  }
}

export function createGuestRosterRequestId(): string {
  return newUuid();
}

const asObject = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GuestRosterError("guest_roster_invalid_response");
  }
  return value as Record<string, unknown>;
};

export async function fetchGuestRoster(input: GuestRosterListInput): Promise<GuestRosterPage> {
  const { data, error } = await supabase.rpc("biz_guest_roster_list", {
    p_event_id: input.eventId,
    p_filter: guestRosterFilterParam(input.filter, input.dayId),
    p_search: input.search.trim().length > 0 ? input.search.trim() : null,
    p_sort: input.sort,
    p_cursor: input.cursor ?? null,
    p_limit: input.limit ?? 100,
  });
  if (error !== null) {
    const code = typeof error.message === "string" && error.message.length > 0
      ? error.message : "guest_roster_load_failed";
    throw new GuestRosterError(code, error.message);
  }
  // issue #3281 item 7 — each row's bookedStarts come from the roster itself,
  // so search, sort and paging see them; there is no second read.
  return asObject(data) as unknown as GuestRosterPage;
}


export async function fetchGuestRosterAccess(eventId: string): Promise<GuestRosterAccess> {
  const { data, error } = await supabase.rpc("biz_guest_roster_access", {
    p_event_id: eventId,
  });
  if (error !== null) throw new GuestRosterError(error.message, error.message);
  return asObject(data) as unknown as GuestRosterAccess;
}

export async function requestGuestRosterExport(input: {
  eventId: string;
  filter: GuestRosterFilter;
  search: string;
  sort: GuestRosterSort;
  /** issue #3281 — the day chip the host is on; the file follows it. */
  dayId?: string | null;
  clientRequestId: string;
}): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("brand-people-export", {
    body: {
      scope: "offering_guest_roster",
      eventId: input.eventId,
      filter: guestRosterFilterParam(input.filter, input.dayId),
      search: input.search.trim().length > 0 ? input.search.trim() : null,
      sort: input.sort,
      filterSnapshot: {},
      clientRequestId: input.clientRequestId,
    },
  });
  if (error !== null) throw new GuestRosterError(error.message, error.message);
  return asObject(data);
}

export async function getGuestRosterExport(jobId: string): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("brand-people-export", {
    body: { operation: "status", jobId },
  });
  if (error !== null) throw new GuestRosterError("guest_roster_export_status_failed", error.message);
  return asObject(data);
}

export async function previewGuestRosterAction(input: {
  eventId: string;
  action: "reminder" | "retry_delivery";
  rosterKeys: string[];
  channels: Array<"email" | "sms" | "push">;
}): Promise<GuestRosterActionPreview> {
  const { data, error } = await supabase.functions.invoke("guest-roster-actions", {
    body: { operation: "preview", ...input },
  });
  if (error !== null) throw new GuestRosterError("guest_roster_action_preview_failed", error.message);
  const value = asObject(data);
  if (value.ok !== true) throw new GuestRosterError(String(value.code ?? "guest_roster_action_preview_failed"));
  return value as unknown as GuestRosterActionPreview;
}

export async function executeGuestRosterAction(input: {
  previewId: string;
  clientRequestId: string;
}): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("guest-roster-actions", {
    body: { operation: "execute", ...input },
  });
  if (error !== null) throw new GuestRosterError("guest_roster_action_execute_failed", error.message);
  const value = asObject(data);
  if (value.ok !== true) throw new GuestRosterError(String(value.code ?? "guest_roster_action_execute_failed"));
  return value;
}

export async function setGuestRosterRsvpApproval(input: {
  eventId: string;
  rosterKey: string;
  decision: "approve" | "deny";
  clientRequestId: string;
}): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc("business_set_rsvp_guest_status", {
    p_event_id: input.eventId,
    p_decision: input.decision,
    p_scope: "selected",
    p_roster_keys: [input.rosterKey],
    p_expected_watermark: null,
    p_client_request_id: input.clientRequestId,
  });
  // issue #3047 — `error.code` is the PostgREST code (PGRST202 for the 404 this
  // RPC returns in production today); `error.message` is prose. Passing the
  // MESSAGE as the code made GuestRosterError.code unmatchable, so every caller
  // fell through to one blanket sentence. Carry the real code, keep the message.
  if (error !== null) {
    throw new GuestRosterError(
      error.code ?? "rsvp_guest_status_failed",
      error.message,
    );
  }
  return asObject(data);
}

// ── #4931 G1 / D6: by-hand check-in from the guest list, and undo ───────────

export type RosterCheckInResult =
  | "success"
  | "duplicate"
  | "not_yet_open"
  | "event_ended"
  | "revoked"
  | "not_eligible"
  | "scan_needed";

export interface RosterCheckInOutcome {
  result: RosterCheckInResult;
  /** The id the Undo toast sends back (success only). */
  checkInId: string | null;
  admitted: number;
}

const CHECK_IN_RESULTS: readonly RosterCheckInResult[] = [
  "success", "duplicate", "not_yet_open", "event_ended", "revoked", "not_eligible", "scan_needed",
];

/** Checks in everyone on one guest-list row who can come in now. Throws on a refused or failed call. */
export async function checkInRosterRow(eventId: string, rosterKey: string): Promise<RosterCheckInOutcome> {
  const { data, error } = await supabase.rpc("issue_4931_roster_check_in", {
    p_event_id: eventId,
    p_roster_key: rosterKey,
  });
  if (error) throw new Error(error.message || "check_in_failed");
  const row = (data ?? {}) as { result?: unknown; checkInId?: unknown; admitted?: unknown };
  const result = CHECK_IN_RESULTS.find((r) => r === row.result);
  if (result === undefined) throw new Error("check_in_failed");
  return {
    result,
    checkInId: typeof row.checkInId === "string" ? row.checkInId : null,
    admitted: typeof row.admitted === "number" ? row.admitted : 0,
  };
}

/** Undoes one by-hand check-in (event manager and up, within 10 minutes). Throws on failure. */
export async function undoRosterCheckIn(checkInId: string): Promise<void> {
  const { error } = await supabase.rpc("issue_4931_undo_roster_check_in", { p_check_in_id: checkInId });
  if (error) throw new Error(error.message || "undo_failed");
}

/** Plain words for a check-in that let nobody in. */
export function rosterCheckInRefusalCopy(result: Exclude<RosterCheckInResult, "success">): string {
  switch (result) {
    case "duplicate":
      return "Already checked in.";
    case "not_yet_open":
      return "Check-in isn't open yet for this event.";
    case "event_ended":
      return "This event has ended.";
    case "revoked":
      return "This event was cancelled.";
    case "not_eligible":
      return "Nobody on this booking can be checked in.";
    case "scan_needed":
      return "This pass is for set days. Scan it at the door.";
    default: {
      const never: never = result;
      return never;
    }
  }
}
