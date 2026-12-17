// #4928 S6 — Admin › Money › Checkout recovery. The server calls behind the page.
// Every call returns the server's data or throws an Error carrying its code; no
// failure becomes an empty answer here (the page shows "Couldn't load", never 0).
// Staff only: each function checks is_admin_user on the server again. Nothing
// here ever receives an email address or a phone number (I-4928-HOST-NO-CONTACT).
import { supabase } from "../lib/supabase";
import { periodStart } from "../lib/checkoutRecoveryModel";

async function call(name, params) {
  const { data, error } = await supabase.rpc(name, params);
  if (error) {
    const err = new Error(error.message || "The server did not answer.");
    err.code = error.code;
    throw err;
  }
  if (data === null || data === undefined) {
    const err = new Error("The server sent nothing back.");
    err.code = "empty";
    throw err;
  }
  return data;
}

/**
 * { from, to, flagOn, stats, rows, brands, countries } for the last `days` days,
 * optionally one host (brand id) and one country (ISO-2).
 */
export function fetchCheckoutRecoverySummary({ days = 7, brandId = "", country = "" } = {}, now = new Date()) {
  return call("admin_unfinished_checkouts_summary", {
    p_from: periodStart(days, now),
    p_to: null,
    p_brand_id: brandId || null,
    p_country: country || null,
  });
}

/** { event: { id, title, brandName }, rows: [...] }: one event's people, no contact. */
export function fetchCheckoutRecoveryPeople(eventId) {
  return call("admin_unfinished_checkouts_people", { p_event_id: eventId });
}

/** Turns checkout recovery on or off for all of Mingla; the server needs a reason and logs it. */
export function setCheckoutRecoveryEnabled(on, reason) {
  return call("admin_checkout_recovery_set_enabled", { p_on: Boolean(on), p_reason: reason });
}

/** Friendly words for the server's refusals. */
export function checkoutRecoveryErrorWords(error) {
  const msg = String(error?.message || "");
  const code = String(error?.code || "");
  if (/reason_required/.test(msg)) return "Add a reason first.";
  if (code === "42501" || /not_authorized|permission denied/.test(msg)) return "Only Mingla admins can open checkout recovery.";
  if (code === "22023" || /invalid_request/.test(msg)) return "Those filters don't work together. Pick another period, host or country.";
  if (code === "P0002" || /not_found/.test(msg)) return "That event is gone. Refresh the page.";
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return "You look offline. Check your connection and try again.";
  return msg || "Something went wrong. Try again.";
}
