#!/usr/bin/env node
// #4892 — regenerate supabase/functions/_shared/nanpAreaCodes.ts and the
// vendored NANPA fixture from NANPA's NPA report.
//
// Usage (after the monthly check opens an issue):
//   curl -o /tmp/npa_report.csv https://reports.nanpa.com/public/npa_report.csv
//   node .github/scripts/nanpa/generate-nanp-area-codes.mjs --csv /tmp/npa_report.csv
//   deno test --allow-read supabase/functions/_shared/__tests__/issue_4892_nanp_area_codes.test.ts
// Then delete the older fixture, keep e164Country.ts's Canadian and territory
// lists in step (the guard test says which), and open a pull request.
//
// The rules (the guard test re-checks every one):
//   - zones come from NANPA's TIME_ZONE letters; Arizona's Mountain is
//     America/Phoenix, Saskatchewan's Central is America/Regina, the US
//     territories have their own zone;
//   - a code spanning zones lists every zone;
//   - an overlay carries the zones of every in-service code it overlays;
//   - 807 and 867 keep the stricter zones in OVERRIDES.

import fs from "node:fs";
import path from "node:path";

import { REPO_ROOT, parseCsv } from "./check-nanpa-area-codes.mjs";

const TERRITORY = { PR: "PR", VI: "VI", GU: "GU", CNMI: "MP", AS: "AS" };
const US_ZONE = {
  E: "America/New_York", C: "America/Chicago", M: "America/Denver",
  P: "America/Los_Angeles", AK: "America/Anchorage", HI: "Pacific/Honolulu",
};
const CA_ZONE = {
  E: "America/Toronto", C: "America/Winnipeg", M: "America/Edmonton",
  P: "America/Vancouver", A: "America/Halifax", N: "America/St_Johns",
};
const TERRITORY_ZONE = {
  PR: "America/Puerto_Rico", VI: "America/St_Thomas", GU: "Pacific/Guam",
  MP: "Pacific/Saipan", AS: "Pacific/Pago_Pago",
};
// Codes where Mingla is deliberately stricter than NANPA (kept from #4273).
const OVERRIDES = {
  "807": ["America/Toronto", "America/Winnipeg"],
  "867": ["America/Whitehorse", "America/Edmonton", "America/Winnipeg", "America/Toronto"],
};
const ORDER = [
  "America/St_Johns", "America/Halifax", "America/Puerto_Rico", "America/St_Thomas",
  "America/New_York", "America/Toronto", "America/Chicago", "America/Winnipeg",
  "America/Regina", "America/Denver", "America/Edmonton", "America/Phoenix",
  "America/Whitehorse", "America/Los_Angeles", "America/Vancouver", "America/Anchorage",
  "Pacific/Honolulu", "Pacific/Pago_Pago", "Pacific/Guam", "Pacific/Saipan",
];
const CONST = {
  "America/New_York": "ET", "America/Chicago": "CT", "America/Denver": "MT",
  "America/Phoenix": "AZ", "America/Los_Angeles": "PT", "America/Anchorage": "AKT",
  "Pacific/Honolulu": "HT", "America/Toronto": "TOR", "America/Winnipeg": "WPG",
  "America/Regina": "REG", "America/Edmonton": "EDM", "America/Vancouver": "VAN",
  "America/Halifax": "HFX", "America/St_Johns": "NST", "America/Whitehorse": "YT",
  "America/Puerto_Rico": "PRT", "America/St_Thomas": "VIT", "Pacific/Guam": "GUT",
  "Pacific/Saipan": "MPT", "Pacific/Pago_Pago": "SAM",
};

function letters(tz) {
  const special = {
    "(UTC-10)": ["HI"], "(UTC+10)": ["UTC+10"], "UTC-11": ["UTC-11"], AK: ["AK"],
    "PT/MT only for W Wendover": ["P", "M"],
  };
  if (special[tz] !== undefined) return special[tz];
  if (!/^[ECMPAN]+$/.test(tz)) throw new Error(`nanpa_unknown_time_zone:${tz}`);
  return [...tz];
}

export function generate(csvText) {
  const rows = parseCsv(csvText).filter((row) => row.some((cell) => cell.trim() !== ""));
  const [month, day, year] = rows[0][1].trim().split("/");
  const snapshot = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const header = rows[1];
  const records = rows.slice(2).map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""])));
  const ins = new Map(records.filter((r) => r.IN_SERVICE === "Y" && r.USE === "G").map((r) => [r.NPA_ID, r]));
  const countryOf = (r) =>
    r.COUNTRY === "CANADA" ? "CA" : r.COUNTRY === "US" ? (TERRITORY[r.LOCATION] ?? "US") : null;
  const zoneFor = (r, letter) => {
    const country = countryOf(r);
    if (TERRITORY_ZONE[country] !== undefined) return TERRITORY_ZONE[country];
    if (country === "CA") return letter === "C" && r.LOCATION === "SASKATCHEWAN" ? "America/Regina" : CA_ZONE[letter];
    if (letter === "M" && r.LOCATION === "AZ") return "America/Phoenix";
    return US_ZONE[letter];
  };
  const groups = new Map();
  for (const [code, r] of ins) {
    for (const part of r.OVERLAY_COMPLEX.split(",")) {
      const members = part.trim().split("/").map((m) => m.trim()).filter(Boolean);
      if (!members.includes(code)) continue;
      const set = groups.get(code) ?? new Set();
      for (const m of members) if (ins.has(m)) set.add(m);
      groups.set(code, set);
    }
  }
  const entries = [];
  for (const code of [...ins.keys()].sort()) {
    const r = ins.get(code);
    const country = countryOf(r);
    if (country === null) continue;
    let zones;
    if (OVERRIDES[code] !== undefined) {
      zones = new Set(OVERRIDES[code]);
    } else {
      zones = new Set();
      const members = [...new Set([...(groups.get(code) ?? [code]), code])].sort();
      for (const member of members) {
        const mr = ins.get(member);
        if (countryOf(mr) !== country) continue;
        for (const letter of letters(mr.TIME_ZONE)) zones.add(zoneFor(mr, letter));
      }
    }
    entries.push({ code, country, zones: [...zones].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)), tz: r.TIME_ZONE });
  }

  const used = [...new Set(entries.flatMap((e) => e.zones))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const ts = [
    HEADER(snapshot),
    ...used.map((zone) => `const ${CONST[zone]} = "${zone}";`),
    "",
    "export const NANP_AREA_CODES: readonly NanpAreaCode[] = [",
    ...entries.map((e) => `  { code: "${e.code}", country: "${e.country}", zones: [${e.zones.map((z) => CONST[z]).join(", ")}] },`),
    "];",
    FOOTER,
  ].join("\n");

  const list = (items) => `[${items.map((x) => JSON.stringify(x)).join(", ")}]`;
  const codeLines = entries.map((e) => {
    const overlays = [...(groups.get(e.code) ?? [])].filter((x) => x !== e.code).sort();
    return `  {"code": ${JSON.stringify(e.code)}, "country": ${JSON.stringify(e.country === "CA" ? "CA" : "US")}, ` +
      `"location": ${JSON.stringify(ins.get(e.code).LOCATION)}, "tz": ${JSON.stringify(e.tz)}, "overlays": ${list(overlays)}}`;
  });
  const fixture = [
    "{",
    ` "source": "https://reports.nanpa.com/public/npa_report.csv",`,
    ` "fileDate": "${snapshot}",`,
    ` "filter": "IN_SERVICE=Y, USE=G, COUNTRY in (US, CANADA); overlays = in-service codes sharing an OVERLAY_COMPLEX",`,
    ` "codes": [`,
    codeLines.join(",\n"),
    " ]",
    "}",
    "",
  ].join("\n");
  JSON.parse(fixture);
  return { snapshot, ts, fixture, count: entries.length };
}

const HEADER = (snapshot) => `// #4892 — every in-service NANP geographic area code Mingla can text, with
// the IANA zone(s) a number on it can be in. GENERATED from NANPA's NPA
// database (https://reports.nanpa.com/public/npa_report.csv, file date
// ${snapshot}): in-service, geographic codes in the US (with its territories)
// and Canada. Do not hand-edit a zone; refresh from NANPA instead.
//
// Rules the generator applies (the guard test re-checks every one):
//   - zones come from NANPA's TIME_ZONE letters (E C M P A N, AK, UTC-10…);
//     Arizona's Mountain is America/Phoenix (no DST), Saskatchewan's Central
//     is America/Regina;
//   - a code that spans zones lists EVERY zone, so the quiet-hours window is
//     held in the strictest one (never texted at 7 AM anywhere);
//   - an overlay carries the zones of every code it overlays (930 gets 812's
//     Eastern and Central);
//   - 807 and 867 keep the stricter zones the #4273 table had (Kenora runs on
//     Central; the three territories span Mountain to Eastern).
//
// The table is an array, not repeated add() calls, and the index below
// THROWS on a duplicate code: a duplicate can never silently overwrite a
// correct zone again (#4892: 380 and 984 were listed twice, the wrong zone won).
//
// Refresh: the monthly "NANPA area-code check" workflow compares the vendored
// fixture (__tests__/fixtures/nanpa_in_service_${snapshot}.json) with NANPA and
// opens one issue when they differ. CI never fetches NANPA.

export const NANPA_SNAPSHOT_DATE = "${snapshot}";

/** ISO-2 of the code's country: US, CA, or a US territory (PR VI GU MP AS). */
export type NanpCountry = "US" | "CA" | "PR" | "VI" | "GU" | "MP" | "AS";

export interface NanpAreaCode {
  code: string;
  country: NanpCountry;
  zones: readonly string[];
}
`;

const FOOTER = `
/**
 * #4892 — the code → entry index. Throws on a duplicate code, so a table that
 * lists one twice fails every importer (and the guard test) instead of letting
 * the later entry win.
 */
export function indexNanpAreaCodes(
  rows: readonly NanpAreaCode[],
): ReadonlyMap<string, NanpAreaCode> {
  const index = new Map<string, NanpAreaCode>();
  for (const row of rows) {
    if (index.has(row.code)) {
      throw new Error(\`nanp_area_code_duplicate:\${row.code}\`);
    }
    index.set(row.code, row);
  }
  return index;
}

export const NANP_AREA_CODE_INDEX: ReadonlyMap<string, NanpAreaCode> =
  indexNanpAreaCodes(NANP_AREA_CODES);

/** #4892 — area code → zones for one country (US or CA views). */
export function nanpZonesFor(
  country: NanpCountry,
): Readonly<Record<string, readonly string[]>> {
  const view: Record<string, readonly string[]> = {};
  for (const row of NANP_AREA_CODES) {
    if (row.country === country) view[row.code] = row.zones;
  }
  return view;
}
`;

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const index = process.argv.indexOf("--csv");
  if (index < 0) {
    console.error("usage: generate-nanp-area-codes.mjs --csv <npa_report.csv> [--out-dir <repo root>]");
    process.exit(2);
  }
  const outIndex = process.argv.indexOf("--out-dir");
  const root = outIndex >= 0 ? process.argv[outIndex + 1] : REPO_ROOT;
  const result = generate(fs.readFileSync(process.argv[index + 1], "latin1"));
  const shared = path.join(root, "supabase/functions/_shared");
  fs.mkdirSync(path.join(shared, "__tests__/fixtures"), { recursive: true });
  fs.writeFileSync(path.join(shared, "nanpAreaCodes.ts"), result.ts);
  fs.writeFileSync(path.join(shared, `__tests__/fixtures/nanpa_in_service_${result.snapshot}.json`), result.fixture);
  console.log(`wrote ${result.count} codes (file date ${result.snapshot})`);
}
