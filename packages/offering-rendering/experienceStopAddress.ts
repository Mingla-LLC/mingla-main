/**
 * experienceStopAddress — issue #3281 3d + 3e (client side).
 *
 * The ONE client owner of a stop's address choice: who sees its street
 * (`experience_stops.address_visibility`), the guest's words for each choice,
 * and the booked view of the stops (`pg_my_experience_stops` and the
 * confirmation payload's `experienceStops`, which share one shape).
 *
 * Pure + dep-free (I-MOR-0827-PACKAGE-ISOLATION): no React, no app src. This
 * file is what the shared stop card needs, so it rides the public page's boot
 * chunk: keep it small. The Host's three choices live in
 * experienceStopAddressChoices.ts and the booked view (ticket, confirmation,
 * contact path) in experienceBookedStops.ts, each loaded only by its screens.
 *
 * The server's confirmation email owns the same "I'll send it" sentence
 * (supabase/functions/_shared/buyerConfirmationPayload.ts
 * EXPERIENCE_HOST_SENDS_MEETING_POINT); a Deno test pins the two equal.
 */

export type StopAddressVisibility = "public" | "after_booking" | "host_sends";

/** The default for every new stop, and the reading of an absent value. */
export const DEFAULT_STOP_ADDRESS_VISIBILITY: StopAddressVisibility = "after_booking";

/** Approved guest words (Seth, 2 Dec 2026). */
export const EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK = "Address shared after you book";
export const EXPERIENCE_HOST_SENDS_MEETING_POINT = "Your host will send the meeting point";

/** START HERE / THEN / END WITH from index + count (single owner). */
export function stopLabelForIndex(index: number, total: number): string {
  if (index === 0) return "START HERE";
  if (index === total - 1 && total > 1) return "END WITH";
  return "THEN";
}

/** Narrow an untrusted value; anything unknown is null (callers decide). */
export const parseStopAddressVisibility = (
  raw: unknown,
): StopAddressVisibility | null =>
  raw === "public" || raw === "after_booking" || raw === "host_sends" ? raw : null;

export interface StopGuestLinesInput {
  address: string | null;
  areaLine?: string | null;
  addressVisibility?: StopAddressVisibility | null;
}

export interface StopGuestLines {
  /** The street, only when the guest may see it. */
  street: string | null;
  /** "Lekki, NG" for a withheld stop; never invented (null when unknown). */
  area: string | null;
  /** The sentence under the area for a withheld stop. */
  notice: string | null;
  /** True only when the exact pin may be drawn. */
  exactPin: boolean;
}

const text = (value: string | null | undefined): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/**
 * The guest's pre-booking lines for one stop (spec §7 table).
 *
 * An old payload with no `addressVisibility` keeps today's rule: a street the
 * reader sent is shown; a null street reads as "Share after booking".
 */
export const experienceStopGuestLines = (
  stop: StopGuestLinesInput,
): StopGuestLines => {
  const street = text(stop.address);
  const area = text(stop.areaLine);
  const visibility =
    stop.addressVisibility ?? (street !== null ? "public" : DEFAULT_STOP_ADDRESS_VISIBILITY);
  if (visibility === "public") {
    return street !== null
      ? { street, area: null, notice: null, exactPin: true }
      : { street: null, area, notice: null, exactPin: false };
  }
  return {
    street: null,
    area,
    notice:
      visibility === "host_sends"
        ? EXPERIENCE_HOST_SENDS_MEETING_POINT
        : EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK,
    exactPin: false,
  };
};
