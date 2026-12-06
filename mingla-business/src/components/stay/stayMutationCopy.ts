/**
 * What the Room / Place editor says when a save is refused.
 *
 * #4718 — moved out of `StayInventoryManager.tsx` so it can be proved, and
 * made honest: it used to end in "Check your connection and try again." for
 * every code it did not know, including the server's own 500 and a description
 * the database refused as too long. A host told to check a working connection
 * retries, fails again and gives up, and before #4718 that lost every field.
 * Now only a real transport failure mentions the connection.
 */
import { STAY_TEXT_LIMITS } from "./stayOfferingDraft";

/** The server's refusal codes are snake_case, optionally `:field`. */
const SERVER_CODE = /^[a-z0-9_]+(:[a-z_]+)?$/;

const FIELD_LABELS: Readonly<Record<string, string>> = {
  name: `The name is too long. Keep it to ${STAY_TEXT_LIMITS.name} characters.`,
  description: `The description is too long. Keep it to ${STAY_TEXT_LIMITS.description.toLocaleString("en-US")} characters.`,
  summary: "The summary is too long. Shorten it and save again.",
  unit_name: `A room name is too long. Keep each to ${STAY_TEXT_LIMITS.unitName} characters.`,
  fee_label: `The fee name is too long. Keep it to ${STAY_TEXT_LIMITS.feeLabel} characters.`,
  policy: "Add a cancellation policy before saving.",
  quantity: "Use a number between 1 and 10,000 for how many you have.",
  capacity: "Use a number between 1 and 100,000 for capacity.",
  max_guests: "Use a number between 1 and 1,000 for guests per booking.",
};

/** Said only where the editor really keeps a draft (#4718). */
const KEPT_ON_DEVICE = "What you typed is kept on this device.";

export function stayMutationCopy(
  error: unknown,
  options: {
    /**
     * The Room / Place editor keeps what the host typed (#4718); no other
     * Stay screen does, so only that save may promise it.
     */
    keptOnDevice?: boolean;
  } = {},
): string {
  const kept = options.keptOnDevice === true;
  const code = error instanceof Error ? error.message : "";
  if (code.includes("stay_value_out_of_range")) {
    const field = code.split(":")[1] ?? "";
    return (
      FIELD_LABELS[field] ??
      "One of these values is outside what a Room or Place allows. Check the numbers and text, then save again."
    );
  }
  if (code.includes("stay_text_unsupported_characters")) {
    return "Some of the text has a character Mingla can’t save, often from copying out of another app. Retype any odd symbols, then save again.";
  }
  if (code.includes("stay_version_conflict")) {
    return "This Stay changed elsewhere. Reload before trying again.";
  }
  // #4691 — switching between "Any one will do" and "Each one is named", or
  // lowering the count, is refused while guests are booked into the old shape.
  if (code.includes("stay_inventory_has_bookings")) {
    return "This has upcoming bookings, so it can't switch between named and unnamed yet. Try again once those stays are over.";
  }
  if (code.includes("stay_room_count_below_bookings")) {
    return "More of these are already booked on some nights than the new count. Keep the count at least as high as those bookings.";
  }
  // #4691 room lifecycle — a save that renames or drops rooms reaches the same
  // refusals as the per-room actions.
  if (code.includes("stay_room_booked")) {
    return "A guest is booked into a room you removed. Keep that room until the stay ends, or set it out of service.";
  }
  if (code.includes("stay_room_last_room")) {
    return "A room type needs at least one room. Keep one, or remove the room type instead.";
  }
  if (code.includes("stay_room_name_taken")) {
    return "Two rooms of this type have the same name. Give each room its own name.";
  }
  if (
    code.includes("paid_currency_not_ready") ||
    code.includes("stay_currency_required")
  ) {
    return "Connect a bank or choose the brand’s draft currency first.";
  }
  if (code.includes("currency_mismatch")) {
    return "The price must use this brand’s currency.";
  }
  if (code.includes("forbidden")) {
    return "Your staff permission does not allow this change.";
  }
  if (code.includes("stay_publish_incomplete")) {
    // #4420 round 3: the server also refuses a room or place while the Stay
    // itself is not published, which no readiness row lists. Say what to do.
    return "Publish the Stay first. After that, this needs a cover photo, a price, a policy, a description and open availability.";
  }
  if (code.includes("stay_unit_quantity_exceeded")) {
    return "There are more room names than rooms. Raise how many you have, or remove a name.";
  }
  if (code.includes("stay_named_unit_not_allowed")) {
    return "Rooms can only be named one by one when each one is named. Switch to “Each one is named” or clear the names.";
  }
  if (code.includes("stay_units_require_archive")) {
    return "These rooms are still named one by one. Remove the named rooms first, then switch to “Any one will do”.";
  }
  if (code.includes("stay_invalid_bulk_request")) {
    return "Add between 1 and 500 names to create several at once.";
  }
  if (code.includes("request_too_large")) {
    return "This is too much to save at once. Shorten the longest text, then save again.";
  }
  if (code.includes("stay_venue_not_approved")) {
    return "This venue is still being reviewed. You can add Rooms and Places once it is approved.";
  }
  if (code.includes("stay_authoring_disabled")) {
    return "Adding Rooms and Places is switched off for this venue right now. Contact Mingla support.";
  }
  if (
    code.includes("stay_media_set_changed") ||
    code.includes("stay_media_object_invalid") ||
    code.includes("stay_media_not_found")
  ) {
    return "A photo changed while you were editing. Reload, then add the photos again.";
  }
  if (code.includes("stay_idempotency_conflict")) {
    return "This was already sent with different details. Reload before trying again.";
  }
  if (code.includes("stay_live_cover_required")) {
    return "A live Room or Place needs its cover photo. Add another photo and make it the cover, or pause it, before removing this one.";
  }
  if (code.includes("stay_settings_required")) {
    return "Set up the Stay first, then add Rooms and Places.";
  }
  if (code.includes("stay_date_outside_horizon")) {
    return "That date is further ahead than this Stay takes bookings. Pick a nearer date, or book further ahead in Stay settings.";
  }
  if (code.includes("stay_date_range_too_large")) {
    return "That is too many dates at once. Save a shorter range.";
  }
  if (code.includes("stay_dst_gap") || code.includes("stay_dst_fold")) {
    return "The clocks change at that time on that date, so it doesn’t exist or happens twice. Pick another time.";
  }
  if (code.includes("stay_money_set_changed")) {
    return "Prices or fees changed while you were editing. Reload, then check them before saving.";
  }
  if (code.includes("currency_reconciliation_required")) {
    return "The brand’s currency changed. Set prices in the new currency, then save again.";
  }
  if (code.includes("fx_snapshot_stale") || code.includes("fx_unavailable")) {
    return "Exchange rates couldn’t be checked just now. Try again in a moment.";
  }
  if (code.includes("mingla_tos_not_accepted")) {
    return "Accept the Organiser Terms, then try again.";
  }
  if (code.includes("_not_found")) {
    return "This was removed or changed elsewhere. Reload, then try again.";
  }
  if (code.includes("stay_invalid_")) {
    return "Part of this change isn’t valid any more. Reload, then try again.";
  }
  if (code.includes("unauthorized")) {
    return kept
      ? `You were signed out. Sign in again to save. ${KEPT_ON_DEVICE}`
      : "You were signed out. Sign in again, then try again.";
  }
  if (code !== "" && SERVER_CODE.test(code)) {
    // The server answered and refused, or failed on its side. The host's
    // connection is fine, so never send them to check it.
    return kept
      ? `That change didn’t save on our side. ${KEPT_ON_DEVICE} Try again in a moment.`
      : "That change didn’t save on our side. Try again in a moment.";
  }
  return kept
    ? `That change didn’t save because Mingla couldn’t be reached. Check your connection and try again. ${KEPT_ON_DEVICE}`
    : "That change didn’t save because Mingla couldn’t be reached. Check your connection and try again.";
}
