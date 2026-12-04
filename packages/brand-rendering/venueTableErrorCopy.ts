/** #3729 — every table refusal the guest can meet, in plain words. Import-free on purpose: the web bar loads it on intent, Explorer reads it through guestTables.ts. */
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
