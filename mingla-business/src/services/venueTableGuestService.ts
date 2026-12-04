/**
 * #4490 P5-3 — the guest's tables and waitlist reads/writes (anon; buying and
 * joining never need an account, and nothing here calls useAuth).
 *
 *  - `pg_venue_available_tables`: the table map for a time, read through the
 *    shared owner in @mingla/brand-rendering/venueFloor/guestTables (#3729:
 *    Explorer reads the same rows the same way);
 *  - edge `venue-waitlist`: join (returns the private token once), get, leave.
 * The spaces' room shapes come with the public page read (`planShape`), so
 * there is no second page read here (#3729 SC-9).
 */
import type { GuestTableOption } from "@mingla/brand-rendering/venueFloor/guestTables";
import { fetchGuestTables as fetchGuestTablesWith, type GuestTablesInput } from "@mingla/brand-rendering/venueFloor/guestTableRead";

import { supabase } from "./supabase";

/** The table map for a time, with this app's Supabase client. */
export function fetchGuestTables(input: GuestTablesInput): Promise<GuestTableOption[]> {
  return fetchGuestTablesWith(supabase, input);
}

const n = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

// ---------------------------------------------------------------- waitlist

export type GuestWaitlistStatus = "waiting" | "notified" | "seated" | "left" | "expired" | "lost";

export interface GuestWaitlistEntry {
  waitlistId: string;
  status: GuestWaitlistStatus;
  position: number | null;
  partySize: number;
  desiredDate: string | null;
  desiredFrom: string | null;
  desiredTo: string | null;
  quotedWaitMinutes: number | null;
  notifiedAt: string | null;
  offeredSlotAt: string | null;
  expiresAt: string | null;
  guestName: string | null;
  createdAt: string | null;
  venue: { id: string; name: string; slug: string | null; brandSlug: string | null; brandName: string | null; timezone: string | null };
  /** #4490 Explorer W1: the app claim link as the server sent it (parsed by the page). */
  claim: unknown;
}

export class GuestWaitlistError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "GuestWaitlistError";
    this.code = code;
  }
}

const WL_STATUSES: readonly GuestWaitlistStatus[] = ["waiting", "notified", "seated", "left", "expired", "lost"];
const s = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export function mapGuestWaitlistEntry(raw: unknown): GuestWaitlistEntry | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = s(r.waitlistId);
  if (id === null) return null;
  const v = r.venue !== null && typeof r.venue === "object" ? (r.venue as Record<string, unknown>) : {};
  return {
    claim: r.claim ?? null,
    waitlistId: id,
    status: WL_STATUSES.find((x) => x === r.status) ?? "waiting",
    position: n(r.position),
    partySize: n(r.partySize) ?? 1,
    desiredDate: s(r.desiredDate),
    desiredFrom: s(r.desiredFrom),
    desiredTo: s(r.desiredTo),
    quotedWaitMinutes: n(r.quotedWaitMinutes),
    notifiedAt: s(r.notifiedAt),
    offeredSlotAt: s(r.offeredSlotAt),
    expiresAt: s(r.expiresAt),
    guestName: s(r.guestName),
    createdAt: s(r.createdAt),
    venue: {
      id: s(v.id) ?? "",
      name: s(v.name) ?? "the venue",
      slug: s(v.slug),
      brandSlug: s(v.brandSlug),
      brandName: s(v.brandName),
      timezone: s(v.timezone),
    },
  };
}

async function invokeWaitlist(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("venue-waitlist", { body });
  if (error) {
    const response = (error as { context?: unknown }).context as Response | undefined;
    if (response && typeof response.json === "function") {
      const parsed = (await response.json().catch(() => ({}))) as { code?: unknown };
      throw new GuestWaitlistError(typeof parsed.code === "string" ? parsed.code : "waitlist_request_failed");
    }
    throw new GuestWaitlistError("waitlist_request_failed");
  }
  if (data === null || typeof data !== "object" || (data as { kind?: unknown }).kind !== "success") {
    throw new GuestWaitlistError("waitlist_request_failed");
  }
  const payload = (data as { data?: unknown }).data;
  return payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
}

export async function joinGuestWaitlist(input: {
  venueId: string;
  partySize: number;
  date: string;
  from: string | null;
  to: string | null;
  guest: { name: string; email: string | null; phone: string | null; phoneCountryIso: string | null };
}): Promise<{ entry: GuestWaitlistEntry; token: string | null; visitPath: string | null }> {
  const data = await invokeWaitlist({
    action: "join",
    venueId: input.venueId,
    partySize: input.partySize,
    date: input.date,
    ...(input.from !== null && input.to !== null ? { from: input.from, to: input.to } : {}),
    guest: {
      name: input.guest.name,
      ...(input.guest.email !== null ? { email: input.guest.email } : {}),
      ...(input.guest.phone !== null ? { phone: input.guest.phone, phoneCountryIso: input.guest.phoneCountryIso } : {}),
    },
  });
  const entry = mapGuestWaitlistEntry(data);
  if (entry === null) throw new GuestWaitlistError("waitlist_request_failed");
  return { entry, token: s(data.token), visitPath: s(data.visitPath) };
}

export async function getGuestWaitlist(input: { waitlistId: string; token: string | null }): Promise<GuestWaitlistEntry> {
  const entry = mapGuestWaitlistEntry(
    await invokeWaitlist({ action: "get", waitlistId: input.waitlistId, ...(input.token !== null ? { token: input.token } : {}) }),
  );
  if (entry === null) throw new GuestWaitlistError("waitlist_not_found");
  return entry;
}

export async function leaveGuestWaitlist(input: { waitlistId: string; token: string | null }): Promise<GuestWaitlistEntry> {
  const entry = mapGuestWaitlistEntry(
    await invokeWaitlist({ action: "leave", waitlistId: input.waitlistId, ...(input.token !== null ? { token: input.token } : {}) }),
  );
  if (entry === null) throw new GuestWaitlistError("waitlist_not_found");
  return entry;
}
