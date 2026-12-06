/**
 * experienceStopAddressChoices — issue #3281 3d. The Host's three address
 * choices (Stops step, admin label). Host-only; kept out of the guest page's
 * boot chunk. Words owned here; the setting type lives in experienceStopAddress.
 */
import type { StopAddressVisibility } from "./experienceStopAddress";

/** The Host's three choices: label, helper line, admin label. */
export interface StopAddressChoice {
  value: StopAddressVisibility;
  label: string;
  helper: string;
  adminLabel: string;
}

export const STOP_ADDRESS_CHOICES: readonly StopAddressChoice[] = [
  {
    value: "public",
    label: "Show address",
    helper: "Anyone can see the street and map pin.",
    adminLabel: "Show address",
  },
  {
    value: "after_booking",
    label: "Share after booking",
    helper: "Guests see the area until they book, then the street and map pin.",
    adminLabel: "After booking",
  },
  {
    value: "host_sends",
    label: "I'll send it",
    helper: "Guests see the area. You send each booking the meeting point from their order.",
    adminLabel: "Host sends it",
  },
];

export const stopAddressChoice = (
  value: StopAddressVisibility,
): StopAddressChoice =>
  STOP_ADDRESS_CHOICES.find((c) => c.value === value) ?? STOP_ADDRESS_CHOICES[1];
