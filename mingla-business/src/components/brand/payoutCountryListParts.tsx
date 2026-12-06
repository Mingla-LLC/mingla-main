/**
 * #4736 — how screens show the bank-country list (phone build): the list
 * itself, rendered straight through. The web build
 * (`payoutCountryListParts.web.tsx`) loads it on demand in its own chunk.
 * Both builds export the same names (i-1378 parity).
 */
export { PayoutCountryList as LazyPayoutCountryList } from "./PayoutCountryList";
export type { PayoutCountryListProps } from "./PayoutCountryList";
