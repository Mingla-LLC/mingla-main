/**
 * #3387 — one platform-free owner for actionable guest reservation refusals.
 * Unmapped errors retain each caller's existing fallback and payment behavior.
 */
export const DEPOSIT_UNCONFIGURED_COPY =
  "This venue asks for a deposit for a party this size but hasn't finished setting it up. Choose a smaller party or contact the venue.";

/**
 * #3645 — the deposit (after any discount) is above zero but below the
 * smallest card payment the provider takes, so it can't be paid online.
 * The guest can't change the amount here, so the copy points to the venue.
 */
export const BELOW_PROVIDER_MINIMUM_COPY =
  "This deposit is too small to pay by card. Contact the venue to reserve. Nothing has been charged.";

export function guestReservationFailureCopy(errorCode: string): string | null {
  // #3729 — table refusals have one owner (the same words on web and Explorer).
  const tableCopy = tableGuestErrorCopy(errorCode);
  if (tableCopy !== null) return tableCopy;
  if (errorCode === "deposit_amount_unconfigured") {
    return DEPOSIT_UNCONFIGURED_COPY;
  }
  if (errorCode === "amount_too_large") {
    return "This table's deposit is above what one payment can take. Ask the venue.";
  }
  if (errorCode === "reservation_below_provider_minimum") {
    return BELOW_PROVIDER_MINIMUM_COPY;
  }
  return null;
}

/** Plain words for every table refusal the guest can meet (null: not a table code). */
export function tableGuestErrorCopy(code: string): string | null {
  switch (code) {
    case "table_taken":
      return "Someone just took that table. Pick another, or choose Any table.";
    case "table_not_pickable":
      return "The venue chooses that table. Pick another, or choose Any table.";
    case "table_pick_unavailable":
      return "Picking a table isn't open right now. Choose Any table instead.";
    case "table_not_fit":
      return "That table doesn't fit your party. Pick a bigger table.";
    case "table_not_found":
      return "That table isn't available any more. Pick another.";
    case "table_pick_required":
      return "Your group needs a few tables together at this time. Choose Pick my table and pick them on the floor.";
    case "table_ids_invalid":
    case "space_id_invalid":
      return "That choice isn't valid any more. Pick again.";
    case "large_party_not_needed":
      return "A table fits your party, so you can book it straight away.";
    case "tables_request_failed":
      return "We couldn't load the tables. Try again.";
    default:
      return null;
  }
}
