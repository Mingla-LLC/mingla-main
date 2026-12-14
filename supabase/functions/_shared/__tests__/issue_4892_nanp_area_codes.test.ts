// #4892 — the US/CA area-code → zone source is complete, correct and guarded.
//
// Run: deno test --allow-read supabase/functions/_shared/__tests__/issue_4892_nanp_area_codes.test.ts
//
// MINGLA-INVARIANT: I-4892-EVERY-IN-SERVICE-NANP-CODE-HAS-A-ZONE | issue #4892 | Every in-service US and Canadian geographic area code in the vendored NANPA fixture resolves to zones that cover NANPA's time zones (overlays included); a duplicate code fails the build.
//
// The fixture (fixtures/nanpa_in_service_2026-12-14.json) is NANPA's own list,
// vendored: CI never fetches NANPA. The monthly "NANPA area-code check"
// workflow compares it with the live list and opens an issue when they differ.
//
// FAILS ON REVERT: drop any code from nanpAreaCodes.ts, give 564 or 984 its
// old zone, list a code twice, or turn the table back into repeated add()
// calls that let the later entry win.

import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";

import {
  NANP_AREA_CODE_INDEX,
  NANP_AREA_CODES,
  NANPA_SNAPSHOT_DATE,
  indexNanpAreaCodes,
} from "../nanpAreaCodes.ts";
import { CA_AREACODE_TZ, US_AREACODE_TZ, smsLocalZones } from "../smsCountries.ts";
import { CANADIAN_AREA_CODES, NANP_OTHER_AREA_CODES, smsMarketingCountry } from "../e164Country.ts";

interface FixtureCode {
  code: string;
  country: "US" | "CA";
  location: string;
  tz: string;
  overlays: string[];
}
interface Fixture {
  fileDate: string;
  codes: FixtureCode[];
}

const FIXTURE: Fixture = JSON.parse(
  await Deno.readTextFile(
    new URL(`./fixtures/nanpa_in_service_${NANPA_SNAPSHOT_DATE}.json`, import.meta.url),
  ),
);
const BY_CODE = new Map(FIXTURE.codes.map((row) => [row.code, row]));

/** NANPA's TIME_ZONE value → the time-zone letters it names. */
function nanpaLetters(tz: string): string[] {
  const special: Record<string, string[]> = {
    "(UTC-10)": ["HI"],
    "(UTC+10)": ["UTC+10"],
    "UTC-11": ["UTC-11"],
    AK: ["AK"],
    "PT/MT only for W Wendover": ["P", "M"],
  };
  if (special[tz] !== undefined) return special[tz];
  assert(/^[ECMPAN]+$/.test(tz), `unknown NANPA TIME_ZONE value ${JSON.stringify(tz)}`);
  return [...tz];
}

/** Which NANPA letters an IANA zone stands for. */
const ZONE_LETTERS: Record<string, readonly string[]> = {
  "America/St_Johns": ["N"],
  "America/Halifax": ["A"],
  "America/Puerto_Rico": ["A"],
  "America/St_Thomas": ["A"],
  "America/New_York": ["E"],
  "America/Toronto": ["E"],
  "America/Chicago": ["C"],
  "America/Winnipeg": ["C"],
  "America/Regina": ["C"],
  "America/Denver": ["M"],
  "America/Edmonton": ["M"],
  "America/Phoenix": ["M"],
  // Yukon keeps UTC-7 all year (Mountain standard, Pacific daylight).
  "America/Whitehorse": ["P", "M"],
  "America/Los_Angeles": ["P"],
  "America/Vancouver": ["P"],
  "America/Anchorage": ["AK"],
  "Pacific/Honolulu": ["HI"],
  "Pacific/Pago_Pago": ["UTC-11"],
  "Pacific/Guam": ["UTC+10"],
  "Pacific/Saipan": ["UTC+10"],
};

function lettersOf(zones: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const zone of zones) {
    const letters = ZONE_LETTERS[zone];
    assert(letters !== undefined, `zone ${zone} has no NANPA letter mapping`);
    for (const letter of letters) out.add(letter);
  }
  return out;
}

const e164 = (code: string): string => `+1${code}5550123`;

Deno.test("the fixture is NANPA's full in-service list: 378 US and 55 Canadian codes", () => {
  assertEquals(FIXTURE.fileDate, NANPA_SNAPSHOT_DATE);
  assertEquals(FIXTURE.codes.filter((row) => row.country === "US").length, 378);
  assertEquals(FIXTURE.codes.filter((row) => row.country === "CA").length, 55);
  assertEquals(BY_CODE.size, FIXTURE.codes.length, "the fixture lists a code twice");
});

Deno.test("no in-service code is missing from the table", () => {
  const missing = FIXTURE.codes.filter((row) => !NANP_AREA_CODE_INDEX.has(row.code))
    .map((row) => row.code);
  assertEquals(missing, []);
});

// Codes kept in the table although NANPA does not list them as in service.
// Empty today; anything added here needs a reason beside it.
const NOT_IN_SERVICE_ALLOWLIST: ReadonlySet<string> = new Set();

Deno.test("every table entry is an in-service NANPA code (or explicitly allowlisted)", () => {
  const extra = NANP_AREA_CODES.filter((row) =>
    !BY_CODE.has(row.code) && !NOT_IN_SERVICE_ALLOWLIST.has(row.code)
  ).map((row) => row.code);
  assertEquals(extra, []);
});

Deno.test("each code is in the right country (CA, US, or its own territory)", () => {
  const territory: Record<string, string> = {
    PR: "PR",
    VI: "VI",
    GU: "GU",
    CNMI: "MP",
    AS: "AS",
  };
  for (const row of FIXTURE.codes) {
    const entry = NANP_AREA_CODE_INDEX.get(row.code);
    assert(entry !== undefined, row.code);
    const expected = row.country === "CA" ? "CA" : territory[row.location] ?? "US";
    assertEquals(entry.country, expected, row.code);
  }
});

Deno.test("a code's zones cover every NANPA time zone it spans", () => {
  const short: string[] = [];
  for (const row of FIXTURE.codes) {
    const entry = NANP_AREA_CODE_INDEX.get(row.code);
    assert(entry !== undefined, row.code);
    const have = lettersOf(entry.zones);
    for (const letter of nanpaLetters(row.tz)) {
      if (!have.has(letter)) short.push(`${row.code}:${letter}`);
    }
  }
  assertEquals(short, []);
});

Deno.test("an overlay carries the zones of every code it overlays (930 → 812's Eastern and Central)", () => {
  const short: string[] = [];
  for (const row of FIXTURE.codes) {
    const entry = NANP_AREA_CODE_INDEX.get(row.code);
    assert(entry !== undefined, row.code);
    const have = lettersOf(entry.zones);
    for (const partner of row.overlays) {
      const other = BY_CODE.get(partner);
      if (other === undefined || other.country !== row.country) continue;
      for (const letter of nanpaLetters(other.tz)) {
        if (!have.has(letter)) short.push(`${row.code}<-${partner}:${letter}`);
      }
    }
  }
  assertEquals(short, []);
});

Deno.test("a duplicate code is refused, never silently overwritten", () => {
  assertThrows(
    () =>
      indexNanpAreaCodes([
        { code: "984", country: "US", zones: ["America/New_York"] },
        { code: "984", country: "US", zones: ["America/Denver"] },
      ]),
    Error,
    "nanp_area_code_duplicate:984",
  );
  assertEquals(NANP_AREA_CODE_INDEX.size, NANP_AREA_CODES.length);
  // The source itself lists each code once.
  const src = Deno.readTextFileSync(new URL("../nanpAreaCodes.ts", import.meta.url));
  const codes = [...src.matchAll(/code: "(\d{3})"/g)].map((m) => m[1]);
  assertEquals(codes.length, new Set(codes).size, "nanpAreaCodes.ts lists a code twice");
  assert(!/const add\s*=/.test(src), "no add() builder: a later add() silently wins");
});

Deno.test("every US and Canadian code resolves to a local time (smsLocalZones)", () => {
  const unresolved: string[] = [];
  for (const entry of NANP_AREA_CODES) {
    if (entry.country !== "US" && entry.country !== "CA") continue;
    const country = smsMarketingCountry(e164(entry.code));
    assertEquals(country, entry.country, `${entry.code} routes to ${country}`);
    const zones = smsLocalZones(e164(entry.code), country);
    if (zones === null || zones.length === 0) unresolved.push(entry.code);
    else assertEquals([...zones], [...entry.zones], entry.code);
  }
  assertEquals(unresolved, []);
  assertEquals(Object.keys(US_AREACODE_TZ).length, 372); // 378 minus PR (2), VI, GU, MP, AS
  assertEquals(Object.keys(CA_AREACODE_TZ).length, 55);
});

Deno.test("the codes in the investigation resolve, with the corrected zones", () => {
  const zones = (code: string) => smsLocalZones(e164(code), smsMarketingCountry(e164(code)));
  // Missing before #4892.
  for (const code of ["336", "252", "854", "865", "206", "702", "801", "313", "503", "908", "973"]) {
    assert(zones(code) !== null, `${code} must resolve`);
  }
  assertEquals(zones("423"), ["America/New_York", "America/Chicago"]);
  assertEquals(zones("206"), ["America/Los_Angeles"]);
  assertEquals(zones("702"), ["America/Los_Angeles"]);
  assertEquals(zones("801"), ["America/Denver"]);
  // Wrong before #4892.
  assertEquals(zones("564"), ["America/Los_Angeles"]);
  assertEquals(zones("984"), ["America/New_York"]);
  assertEquals(zones("380"), ["America/New_York"]);
  assertEquals(zones("464"), ["America/Chicago"]);
  assertEquals(zones("557"), ["America/Chicago"]);
  assertEquals(zones("930"), ["America/New_York", "America/Chicago"]);
  // Two zones, both kept.
  assertEquals(zones("850"), ["America/New_York", "America/Chicago"]);
  assertEquals(zones("915"), ["America/Chicago", "America/Denver"]);
  // Arizona keeps its no-DST zone.
  assertEquals(zones("602"), ["America/Phoenix"]);
});

Deno.test("e164Country's Canadian and territory lists agree with the table", () => {
  const ca = NANP_AREA_CODES.filter((row) => row.country === "CA").map((row) => row.code).sort();
  assertEquals([...CANADIAN_AREA_CODES].sort(), ca);
  const territories = NANP_AREA_CODES.filter((row) => row.country !== "US" && row.country !== "CA")
    .map((row) => `${row.code}:${row.country}`).sort();
  const other = new Map(NANP_OTHER_AREA_CODES);
  assertEquals(
    territories.filter((pair) => other.get(pair.slice(0, 3)) !== pair.slice(4)),
    [],
    "a US territory code must resolve to its own country in e164Country",
  );
  // No US state code is routed away from the US.
  const misrouted = NANP_AREA_CODES.filter((row) => row.country === "US" && other.has(row.code))
    .map((row) => row.code);
  assertEquals(misrouted, []);
});
