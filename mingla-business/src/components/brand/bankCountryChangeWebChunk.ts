/**
 * #4736 — web only: the ONE chunk that holds every bank-country-change piece
 * (note, button, confirm sheet and their secure-setup copy), loaded on demand
 * by `bankCountryChangeParts.web.tsx`. Two chunks (pieces + sheet) would share
 * the secure-setup copy and hoist it, with the sheet, into `__common`. Phones
 * require the pieces and the sheet separately (`bankCountryChangeParts.tsx`).
 */
export * from "./bankCountryChangeImpl";
export { ChangeBankCountrySheet } from "./ChangeBankCountrySheet";
