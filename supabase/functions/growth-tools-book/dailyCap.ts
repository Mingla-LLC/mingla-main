// #4743 — the scheduler's daily cap: booked call minutes per scheduler day.
//
// The database owns the count (book_call_leads plus short-lived holds, see
// 20290101134743_issue_4743_demo_cap_and_pickup.sql). This module only asks:
// - booking_day_minutes: each day's booked minutes, for the slot list;
// - booking_cap_hold: hold one call's minutes before the Google event exists,
//   or hear that the day is full;
// - booking_cap_release: drop the hold when the booking ends before its
//   Google event exists (once the event exists, the booking row carries the
//   hold id and the database deletes the hold with the row).
//
// The cap is a soft team limit, so every failure here FAILS OPEN: a database
// or network error never blocks a booking or hides the slot list (Google
// free/busy still prevents a double booking). Only an explicit
// `{ok:false, reason:"daily_cap_reached"}` refuses. Every fetch is awaited
// inside try/catch, so a stub or runtime that throws synchronously is caught.

export interface CapConfig {
  supabaseUrl?: string;
  serviceKey?: string;
}

/** Booked minutes by scheduler day, "YYYY-MM-DD" (zero-padded) → minutes. */
export type BookedByDay = Record<string, number>;

/** The "YYYY-MM-DD" key of the scheduler day that `ms` falls on in `tz`. */
export function capDayKey(ms: number, tz: string): string {
  const parts: Record<string, string> = {};
  for (
    const part of new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms))
  ) parts[part.type] = part.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Same key from wall-clock parts (month 1–12). */
export function capDayKeyOf(y: number, mo: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${
    String(d).padStart(2, "0")
  }`;
}

/** Booked minutes for `key`; anything that is not a non-negative number is 0. */
export function bookedMinutesOn(
  booked: BookedByDay | null | undefined,
  key: string,
): number {
  const v = booked?.[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Would one more call of `slotMinutes` pass the cap on this day? */
export function dayIsFull(
  booked: BookedByDay | null | undefined,
  key: string,
  slotMinutes: number,
  capMinutes: number | null | undefined,
): boolean {
  if (typeof capMinutes !== "number") return false;
  return bookedMinutesOn(booked, key) + slotMinutes > capMinutes;
}

function rpcHeaders(key: string): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

async function rpc(
  name: string,
  args: Record<string, unknown>,
  config: CapConfig,
  timeoutMs = 8_000,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const base = (config.supabaseUrl ?? "").replace(/\/+$/, "");
  if (!base || !config.serviceKey) return { ok: false, status: 0, data: null };
  try {
    const res = await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: rpcHeaders(config.serviceKey),
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, status: res.status, data: null };
    }
    return { ok: true, status: res.status, data: await res.json() };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

const MAX_RANGE_MS = 92 * 24 * 60 * 60 * 1000;
/** The slot list waits at most this long for the day count, then shows every slot. */
export const DAY_READ_TIMEOUT_MS = 2_500;

/**
 * Each scheduler day's booked minutes between `fromMs` and `toMs` (the
 * database widens the range to whole days). null when it cannot be read: the
 * caller shows every slot and the booking step still enforces the cap.
 *
 * #4820: booking_day_minutes refuses a range over 93 days, so a longer window
 * is read in back-to-back pieces of at most 92 days, in parallel, each with
 * the same timeout. Pieces overlap by a day at their edges (the database
 * widens each one), so the pieces are merged by taking the LARGER value per
 * day: that is the complete count, and adding them would count calls twice.
 * If any piece fails, the whole read is null (fail open, as before).
 */
export async function fetchBookedByDay(
  schedulerKey: string,
  fromMs: number,
  toMs: number,
  config: CapConfig,
): Promise<BookedByDay | null> {
  if (!config.supabaseUrl || !config.serviceKey) return null;
  const pieces: Array<[number, number]> = [];
  for (let start = fromMs; start < toMs; start += MAX_RANGE_MS) {
    pieces.push([start, Math.min(toMs, start + MAX_RANGE_MS)]);
  }
  if (pieces.length === 0) pieces.push([fromMs, fromMs + 1]);
  const answers = await Promise.all(pieces.map(([from, to]) =>
    rpc(
      "booking_day_minutes",
      {
        p_scheduler_key: schedulerKey,
        p_from: new Date(from).toISOString(),
        p_to: new Date(to).toISOString(),
      },
      config,
      DAY_READ_TIMEOUT_MS,
    )
  ));
  const merged: BookedByDay = {};
  for (const { ok, data } of answers) {
    if (!ok || !data || typeof data !== "object" || Array.isArray(data)) {
      console.error(
        "[growth-tools-book] DAILY CAP READ FAILED for scheduler",
        schedulerKey,
      );
      return null;
    }
    for (const [day, minutes] of Object.entries(data as BookedByDay)) {
      const v = bookedMinutesOn({ [day]: minutes }, day);
      merged[day] = Math.max(merged[day] ?? 0, v);
    }
  }
  return merged;
}

/**
 * - "held": the hold is saved; the booking row carries its id.
 * - "full": an explicit refusal.
 * - "unknown": no clear answer (timeout, network error, 5xx, an unexpected
 *   body), so the hold may have been saved. The booking goes ahead and the
 *   hold is released after its row is written.
 * - "unchecked": certainly no hold (no credentials, or 404: the function does
 *   not exist yet).
 */
export type HoldResult = "held" | "full" | "unknown" | "unchecked";

/**
 * Holds one call's minutes on its day. Every answer but "full" books (fail
 * open).
 */
export async function holdDayCapacity(
  schedulerKey: string,
  startMs: number,
  holdId: string,
  config: CapConfig,
): Promise<HoldResult> {
  if (!config.supabaseUrl || !config.serviceKey) return "unchecked";
  const { ok, status, data } = await rpc("booking_cap_hold", {
    p_scheduler_key: schedulerKey,
    p_call_at: new Date(startMs).toISOString(),
    p_hold_id: holdId,
  }, config);
  const answer = data && typeof data === "object" && !Array.isArray(data)
    ? data as { ok?: unknown; reason?: unknown }
    : null;
  if (ok && answer?.ok === false && answer.reason === "daily_cap_reached") {
    return "full";
  }
  if (ok && answer?.ok === true) return "held";
  console.error(
    "[growth-tools-book] DAILY CAP CHECK FAILED for scheduler",
    schedulerKey,
  );
  return status === 404 ? "unchecked" : "unknown";
}

/**
 * Drops a hold when the booking ends before its Google event exists. Best
 * effort: an unreleased hold keeps counting for up to 10 minutes, which can
 * refuse a booker on a nearly full day, so a failure is logged loudly.
 */
export async function releaseDayCapacity(
  holdId: string,
  config: CapConfig,
): Promise<void> {
  if (!config.supabaseUrl || !config.serviceKey) return;
  const { ok, status } = await rpc(
    "booking_cap_release",
    { p_hold_id: holdId },
    config,
  );
  if (!ok && status !== 404) {
    console.error(
      "[growth-tools-book] DAILY CAP RELEASE FAILED for hold",
      holdId,
      "(it counts toward its day for up to 10 minutes)",
    );
  }
}
