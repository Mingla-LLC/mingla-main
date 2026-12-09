// #4820 — Outreach › Booking: the scheduler settings, teammates and the
// "can read" calendar check. Every function returns the server's data or
// throws a SchedulerSettingsError carrying the server's code and, for a
// refused value, the field it names (22023, DETAIL). Owners and admins only:
// every RPC checks scheduler_settings_can_edit again, and the calendar check
// runs inside growth-tools-book with the caller's own sign-in.
import { supabase } from "../lib/supabase";

export class SchedulerSettingsError extends Error {
  constructor(code, message, field = null) {
    super(message);
    this.name = "SchedulerSettingsError";
    this.code = code;
    this.field = field;
  }
}

async function rpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const field = error.code === "22023" && typeof error.details === "string" && error.details ? error.details : null;
    throw new SchedulerSettingsError(error.code || "server", error.message || "Something on the server failed.", field);
  }
  return data;
}

/** { schedulers: [card], eligible_teammates: [{ email, name }] } */
export const getSchedulerSettings = () => rpc("admin_scheduler_settings_get");

/** Saves the changed keys; returns the scheduler card. PT409 = someone else saved first (#4134: never 40001). */
export const saveSchedulerSettings = (key, settings, expectedUpdatedAt) =>
  rpc("admin_scheduler_settings_save", { p_key: key, p_settings: settings, p_expected_updated_at: expectedUpdatedAt });

/** Adds a teammate and the calendar read for them; returns the scheduler card. */
export const addSchedulerTeammate = (key, teammateEmail, calendarId) =>
  rpc("admin_scheduler_teammate_add", { p_key: key, p_teammate_email: teammateEmail, p_calendar_id: calendarId });

/** Removes a teammate; returns the scheduler card. */
export const removeSchedulerTeammate = (key, teammateEmail) =>
  rpc("admin_scheduler_teammate_remove", { p_key: key, p_teammate_email: teammateEmail });

/**
 * Asks Google, through growth-tools-book, whether Mingla can read each
 * calendar: [{ index, readable, reason }]. Saved teammates on that scheduler
 * have their status recorded too.
 */
export async function probeCalendars(key, calendarIds) {
  const { data, error } = await supabase.functions.invoke("growth-tools-book", {
    body: { action: "probe_calendars", scheduler_key: key, calendar_ids: calendarIds },
  });
  if (error) {
    let payload = null;
    try { payload = await error.context?.json?.(); } catch { payload = null; }
    throw new SchedulerSettingsError(payload?.error || "probe_failed", "Google didn’t answer.");
  }
  if (!data || !Array.isArray(data.results)) throw new SchedulerSettingsError("probe_failed", "Google didn’t answer.");
  return data.results;
}
