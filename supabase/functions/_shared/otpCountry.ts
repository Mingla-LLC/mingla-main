// #4569 — the ISO-2 country a SIGN-IN CODE goes to, from its E.164 number.
//
// send-otp refuses a code to any country not enabled in
// public.otp_send_countries, and counts codes per country for the spike brake.
// Both need the destination country to be RIGHT: a number that belongs to a
// country we do not send to must never pass as one we do. The 19 Dec pumping
// attack went to Senegal and Togo; the next one could use a Caribbean number
// that shares the US +1 code.
//
// Builds on _shared/e164Country.ts (normalisation, the Canadian area codes and
// the non-US NANP area codes already maintained for marketing texts) rather
// than adding a fourth copy. The marketing resolver itself is not reused: its
// map is the marketing country set, and it treats every unlisted +1 area code
// (toll-free, premium 900, service codes) as US.
//
// RULES:
//   - Unknown calling code → null (the caller refuses). Never a guess.
//   - +1 must be a well-formed NANP number (area and exchange start 2–9, ten
//     digits). Canada by area code; every Caribbean / Atlantic member and US
//     territory to ITS OWN country; non-geographic codes (toll-free, premium,
//     personal, N11, Canadian non-geographic) → null; everything else US.
//   - Shared calling codes resolve to the sub-territory: +44 → GG/JE/IM by
//     range, +358 18 → AX, +47 79 → SJ, +39 06698 and +379 → VA.
//
// EXTENSION POINT: enabling a new country is a row in otp_send_countries AND
// (if its calling code is not below) one entry in CALLING_CODES.

import {
  CANADIAN_AREA_CODES,
  NANP_OTHER_AREA_CODES,
  normalizeE164,
} from "./e164Country.ts";

const CALLING_CODES: ReadonlyArray<readonly [string, string]> = [
  ["234", "NG"],
  ["298", "FO"],
  ["350", "GI"],
  ["351", "PT"],
  ["352", "LU"],
  ["353", "IE"],
  ["354", "IS"],
  ["356", "MT"],
  ["357", "CY"],
  ["358", "FI"], // AX split below
  ["359", "BG"],
  ["370", "LT"],
  ["371", "LV"],
  ["372", "EE"],
  ["378", "SM"],
  ["379", "VA"],
  ["385", "HR"],
  ["386", "SI"],
  ["420", "CZ"],
  ["421", "SK"],
  ["423", "LI"],
  ["30", "GR"],
  ["31", "NL"],
  ["32", "BE"],
  ["33", "FR"],
  ["34", "ES"],
  ["36", "HU"],
  ["39", "IT"], // VA split below
  ["40", "RO"],
  ["41", "CH"],
  ["43", "AT"],
  ["44", "GB"], // GG / JE / IM split below
  ["45", "DK"],
  ["46", "SE"],
  ["47", "NO"], // SJ split below
  ["48", "PL"],
  ["49", "DE"],
];

// Longest prefix first, so a three-digit code is never shadowed.
const BY_LENGTH = [...CALLING_CODES].sort((a, b) => b[0].length - a[0].length);

/** National-number prefixes of the Crown Dependencies inside +44. */
const UK_CROWN_DEPENDENCIES: ReadonlyArray<readonly [string, string]> = [
  // Guernsey: landline 1481; mobiles 7781, 7839, 79111, 79117.
  ["1481", "GG"],
  ["7781", "GG"],
  ["7839", "GG"],
  ["79111", "GG"],
  ["79117", "GG"],
  // Jersey: landline 1534; mobiles 7509, 77003, 77007, 77008, 7797, 7829, 7937.
  ["1534", "JE"],
  ["7509", "JE"],
  ["77003", "JE"],
  ["77007", "JE"],
  ["77008", "JE"],
  ["7797", "JE"],
  ["7829", "JE"],
  ["7937", "JE"],
  // Isle of Man: landline 1624; mobiles 74576, 7524, 7624, 7924.
  ["1624", "IM"],
  ["74576", "IM"],
  ["7524", "IM"],
  ["7624", "IM"],
  ["7924", "IM"],
];

const CANADA = new Set(CANADIAN_AREA_CODES);
const NANP_OTHER = new Map(NANP_OTHER_AREA_CODES);

/**
 * NANP area codes that are not a place: N11 service codes, 456 (inbound
 * international), 5XX personal communications, Canadian non-geographic 6XX,
 * 700 / 710, toll-free 8XX (shared by every NANP country) and premium 900.
 */
export function isNonGeographicNanpAreaCode(area: string): boolean {
  if (/^[2-9]11$/.test(area)) return true;
  if (/^5(00|2[1-9]|3[0-3]|44|66|77|88)$/.test(area)) return true;
  if (/^6(00|22|33|44|55|77|88)$/.test(area)) return true;
  if (/^8(00|33|44|55|66|77|8[0-9])$/.test(area)) return true;
  return area === "456" || area === "700" || area === "710" || area === "900";
}

const NANP_RE = /^\+1([2-9]\d{2})[2-9]\d{6}$/;
const MIN_E164_DIGITS = 7;

function nanpCountry(e164: string): string | null {
  const match = NANP_RE.exec(e164);
  if (match === null) return null;
  const area = match[1];
  if (CANADA.has(area)) return "CA";
  const other = NANP_OTHER.get(area);
  if (other !== undefined) return other;
  if (isNonGeographicNanpAreaCode(area)) return null;
  return "US";
}

/** ISO-2 of the country a sign-in code to this number goes to, or null. */
export function otpDestinationCountry(
  raw: string | null | undefined,
): string | null {
  const e164 = normalizeE164(raw);
  if (e164 === null) return null;
  const digits = e164.slice(1);
  if (digits.length < MIN_E164_DIGITS) return null;
  if (digits.startsWith("1")) return nanpCountry(e164);
  for (const [code, iso2] of BY_LENGTH) {
    if (!digits.startsWith(code)) continue;
    const national = digits.slice(code.length);
    if (iso2 === "GB") {
      for (const [prefix, dependency] of UK_CROWN_DEPENDENCIES) {
        if (national.startsWith(prefix)) return dependency;
      }
      return "GB";
    }
    if (iso2 === "FI") return national.startsWith("18") ? "AX" : "FI";
    if (iso2 === "NO") return national.startsWith("79") ? "SJ" : "NO";
    if (iso2 === "IT") return national.startsWith("06698") ? "VA" : "IT";
    return iso2;
  }
  return null;
}
