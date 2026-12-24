// #4273 — where Mingla may send a marketing text, per country. When is not a question here: a text
// goes at any hour (#4931), except to Nigeria at night (ngSmsEmbargo.ts).
//
// One table for every country e164Country can map (the 35 payout countries:
// 34 Stripe + NG). Each row says:
//   - zones:  the IANA zones a number in that country can be in.
//             "nanp_area_code" (US, CA) resolves the zone from the area code.
//   - sender/registrationRequired/replyable: the Twilio sender facts that
//             decide whether "Reply STOP" can work (replyable) or the message
//             must carry an opt-out link instead.
//
// A guard test fails if e164Country maps a country this table lacks, and the
// price/switch check refuses any country that cannot be texted.
//
// Sender facts: Twilio's per-country SMS guidelines
// (https://www.twilio.com/en-us/guidelines/<iso2>/sms), read 2026-11-08.
// Twilio console (2026-11-08): the "Mingla Marketing" Messaging Service holds
// one alphanumeric sender "Mingla" and no number; the toll-free number lives
// in the transactional service. So:
//   - toll_free:    US, CA — the transactional service (two-way: STOP works).
//   - termii:       NG — Termii, unchanged.
//   - alphanumeric: the marketing service, whose SID lives in
//                   public.sms_marketing_sender_config. One-way, so the text
//                   carries an opt-out link. Without that SID the country is
//                   NOT textable — never sent from the toll-free number instead.
//   - needs_number: no alphanumeric sender works; not textable until a local
//                   number is added to the marketing service.
// registrationRequired: "Mingla" must be pre-registered with Twilio before the
// country's switch goes on (unregistered traffic is blocked or marked spam).
//
// #4273 (country switches) — each country's marketing switch, its live sender
// and its registration state live in public.sms_country_switches, toggled from
// Mingla Admin. The seed there mirrors `sender` and `registrationRequired`
// below (a parity test reads the migration). The one marketing route rule is
// smsMarketingRouteFromSwitches in smsCountrySwitches.ts.

import { nanpZonesFor } from "./nanpAreaCodes.ts";

export type SmsSender =
  | "toll_free"
  | "alphanumeric"
  | "needs_number"
  | "termii";

export interface SmsCountryProfile {
  zones: readonly string[] | "nanp_area_code";
  sender: SmsSender;
  /** The alpha sender must be registered with Twilio before the switch goes on. */
  registrationRequired: boolean;
  /** A "STOP" reply reaches Mingla (two-way sender). False → opt-out link. */
  replyable: boolean;
  /** Twilio guideline note for the operator (never shown to hosts). */
  note?: string;
}

const eu = (
  zones: readonly string[],
  extra: Partial<SmsCountryProfile> = {},
): SmsCountryProfile => ({
  zones,
  sender: "alphanumeric",
  registrationRequired: false,
  replyable: false,
  ...extra,
});
const REG = { registrationRequired: true } as const;

/**
 * #4273 — the transactional "Mingla Verification" Messaging Service SID.
 * Never a marketing sender: the switches parser drops it as the marketing
 * SID and the SMS adapter refuses a marketing send that carries it.
 */
export const TRANSACTIONAL_SERVICE_SID = "MG1942fbb549187fcf77c0e860405abf58";

export const SMS_COUNTRIES: Readonly<Record<string, SmsCountryProfile>> = {
  US: {
    zones: "nanp_area_code",
    sender: "toll_free",
    registrationRequired: false,
    replyable: true,
  },
  CA: {
    zones: "nanp_area_code",
    sender: "toll_free",
    registrationRequired: false,
    replyable: true,
  },
  NG: {
    zones: ["Africa/Lagos"],
    sender: "termii",
    registrationRequired: false,
    replyable: true,
  },
  GB: eu(["Europe/London"], {
    note: "generic IDs blocked; protected brand IDs need MEF registration",
  }),
  FR: eu(["Europe/Paris"]),
  DE: eu(["Europe/Berlin"]),
  NL: eu(["Europe/Amsterdam"], {
    note: "guideline table ambiguous; confirm alpha support",
  }),
  IE: eu(["Europe/Dublin"], {
    ...REG,
    note: "about 2 weeks; unregistered shows 'Likely Scam'",
  }),
  ES: eu(["Europe/Madrid", "Atlantic/Canary"], {
    ...REG,
    note: "up to 4 weeks; no dynamic alpha",
  }),
  AT: eu(["Europe/Vienna"], {
    ...REG,
    note: "up to 4 weeks; proof of entitlement; no dynamic alpha",
  }),
  CZ: eu(["Europe/Prague"], {
    ...REG,
    note: "3 weeks; unregistered blocked on T-Mobile and O2",
  }),
  RO: eu(["Europe/Bucharest"], {
    ...REG,
    note: "4 weeks; Telekom Romania needs it, others overwrite",
  }),
  BG: eu(["Europe/Sofia"], {
    ...REG,
    note: "4 weeks; unregistered overwritten (Vivacom)",
  }),
  FI: eu(["Europe/Helsinki"], {
    ...REG,
    note: "up to 3 weeks; unregistered marked spam from 2026-11-02",
  }),
  // No alphanumeric sender: stays off until a local number is added.
  BE: eu(["Europe/Brussels"], {
    sender: "needs_number",
    note: "dynamic alpha not supported",
  }),
  HU: eu(["Europe/Budapest"], {
    sender: "needs_number",
    note: "operators overwrite alpha with a numeric sender",
  }),
  CH: eu(["Europe/Zurich"]),
  CY: eu(["Asia/Nicosia"]),
  DK: eu(["Europe/Copenhagen"]),
  EE: eu(["Europe/Tallinn"], { note: "guideline table ambiguous; confirm" }),
  GR: eu(["Europe/Athens"], { note: "generic IDs get blocked" }),
  HR: eu(["Europe/Zagreb"], { note: "A1 may overwrite with a generic alpha" }),
  IS: eu(["Atlantic/Reykjavik"], { note: "URLs may be filtered" }),
  IT: eu(["Europe/Rome"]),
  LI: eu(["Europe/Vaduz"]),
  LT: eu(["Europe/Vilnius"]),
  LU: eu(["Europe/Luxembourg"]),
  LV: eu(["Europe/Riga"]),
  MT: eu(["Europe/Malta"]),
  NO: eu(["Europe/Oslo"]),
  PL: eu(["Europe/Warsaw"], { note: "generic IDs filtered by operators" }),
  // Portugal: the Azores run an hour behind Lisbon.
  PT: eu(["Europe/Lisbon", "Atlantic/Azores"]),
  SE: eu(["Europe/Stockholm"], { note: "guideline table ambiguous; confirm" }),
  SI: eu(["Europe/Ljubljana"]),
  SK: eu(["Europe/Bratislava"]),
};

export function smsCountryProfile(
  countryCode: string | null | undefined,
): SmsCountryProfile | null {
  if (typeof countryCode !== "string") return null;
  return SMS_COUNTRIES[countryCode.toUpperCase()] ?? null;
}

/**
 * #4273 / #4892 — Canadian area codes → zone(s), derived from the one NANPA
 * source (nanpAreaCodes.ts). A code spanning zones lists each one (807:
 * Thunder Bay Eastern, Kenora Central; 867: the three territories; British
 * Columbia: Pacific and, in the north-east, Mountain).
 */
export const CA_AREACODE_TZ: Readonly<Record<string, readonly string[]>> =
  nanpZonesFor("CA");

// META-ORCH-1161 / #4892 — US NANP area code → IANA zone(s), derived from
// NANPA (every in-service code in the 50 states and DC; PR, VI, GU, MP and AS
// resolve to their own country and are never texted as US). A code spanning
// zones lists each one; Arizona is America/Phoenix (no DST).
export const US_AREACODE_TZ: Readonly<Record<string, readonly string[]>> =
  nanpZonesFor("US");

/**
 * #4273 — the zones a recipient's number can be in, or null when Mingla
 * cannot establish its local time (an unmapped country, or a US/CA number
 * whose area code is not in the table). Never a reason to hold or fail a text.
 */
export function smsLocalZones(
  phone: string,
  countryCode: string | null,
): readonly string[] | null {
  const profile = smsCountryProfile(countryCode);
  if (profile === null) return null;
  if (profile.zones !== "nanp_area_code") return profile.zones;
  const digits = phone.replace(/[^0-9]/g, "");
  const national = digits.startsWith("1") ? digits.slice(1) : digits;
  const areaCode = national.slice(0, 3);
  if ((countryCode ?? "").toUpperCase() === "CA") {
    return CA_AREACODE_TZ[areaCode] ?? null;
  }
  const us = US_AREACODE_TZ[areaCode];
  return us === undefined ? null : us;
}
