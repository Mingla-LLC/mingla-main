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
  max_guests: "Use a number between 1 and 1,000 for guests per booking.",
};

export function stayMutationCopy(error: unknown): string {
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
  if (code !== "" && SERVER_CODE.test(code)) {
    // The server answered and refused, or failed on its side. The host's
    // connection is fine; their work is kept on this device (#4718).
    return "That change didn’t save on our side. What you typed is kept on this device, so try again in a moment.";
  }
  return "That change didn’t save because Mingla couldn’t be reached. Check your connection and try again. What you typed is kept on this device.";
}
