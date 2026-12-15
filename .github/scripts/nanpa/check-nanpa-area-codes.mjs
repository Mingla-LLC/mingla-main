#!/usr/bin/env node
// #4892 — the monthly NANPA area-code check.
//
// Compares the vendored fixture that the guard test reads
// (supabase/functions/_shared/__tests__/fixtures/nanpa_in_service_<date>.json)
// with NANPA's published NPA list. When they differ (a new area code went into
// service, one was retired, a time zone or overlay changed), it writes a
// markdown report and sets `changed=true`, so the workflow opens or updates ONE
// GitHub issue. Someone then regenerates nanpAreaCodes.ts and the fixture.
//
// It is NOT a pull-request or merge check (AGENTS.md: no merge blocker may
// depend on an external database) and it needs no Supabase secret. CI never
// fetches NANPA; only this scheduled job does.
//
// Usage:
//   node .github/scripts/nanpa/check-nanpa-area-codes.mjs [--csv <file>] [--report <file>]
// --csv reads a saved copy instead of fetching (for a local run).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const NANPA_CSV_URL = "https://reports.nanpa.com/public/npa_report.csv";
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "../../..");
export const FIXTURE_DIR = path.join(REPO_ROOT, "supabase/functions/_shared/__tests__/fixtures");

/** RFC 4180 CSV → rows of fields (quoted fields may hold commas and quotes). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function isoDate(nanpaDate) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((nanpaDate ?? "").trim());
  if (match === null) return null;
  return `${match[3]}-${match[1].padStart(2, "0")}-${match[2].padStart(2, "0")}`;
}

/**
 * NANPA's CSV → the fixture shape: in-service geographic codes in the US
 * (territories included) and Canada, with their time-zone letters and the
 * in-service codes they share an overlay with. Mirrors the generator that
 * wrote the checked-in fixture.
 */
export function inServiceFromCsv(text) {
  const rows = parseCsv(text).filter((row) => row.some((cell) => cell.trim() !== ""));
  if (rows.length < 3 || rows[0][0] !== "File Date") throw new Error("nanpa_csv_unexpected_header");
  const fileDate = isoDate(rows[0][1]);
  const header = rows[1].map((cell) => cell.trim());
  const col = (name) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`nanpa_csv_missing_column:${name}`);
    return index;
  };
  const [ID, USE, COUNTRY, IN_SERVICE, LOCATION, TZ, OVERLAYS] = [
    "NPA_ID", "USE", "COUNTRY", "IN_SERVICE", "LOCATION", "TIME_ZONE", "OVERLAY_COMPLEX",
  ].map(col);
  const inService = new Map();
  for (const row of rows.slice(2)) {
    if (row[IN_SERVICE] !== "Y" || row[USE] !== "G") continue;
    inService.set(row[ID].trim(), row);
  }
  const codes = [];
  for (const [code, row] of [...inService.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const country = row[COUNTRY].trim();
    if (country !== "US" && country !== "CANADA") continue;
    const overlays = new Set();
    for (const part of row[OVERLAYS].split(",")) {
      const members = part.split("/").map((member) => member.trim()).filter(Boolean);
      if (!members.includes(code)) continue;
      for (const member of members) {
        if (member !== code && inService.has(member)) overlays.add(member);
      }
    }
    codes.push({
      code,
      country: country === "CANADA" ? "CA" : "US",
      location: row[LOCATION],
      tz: row[TZ],
      overlays: [...overlays].sort(),
    });
  }
  return { fileDate, codes };
}

/** The newest vendored fixture (by its date). */
export function readFixture(dir = FIXTURE_DIR) {
  const files = fs.readdirSync(dir).filter((name) => /^nanpa_in_service_\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
  if (files.length === 0) throw new Error("nanpa_fixture_missing");
  const file = files[files.length - 1];
  return { file, ...JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) };
}

/** What differs between the vendored fixture and NANPA's live list. */
export function diffCodes(fixtureCodes, liveCodes) {
  const before = new Map(fixtureCodes.map((row) => [row.code, row]));
  const after = new Map(liveCodes.map((row) => [row.code, row]));
  const added = liveCodes.filter((row) => !before.has(row.code));
  const removed = fixtureCodes.filter((row) => !after.has(row.code));
  const changed = [];
  for (const row of liveCodes) {
    const old = before.get(row.code);
    if (old === undefined) continue;
    const fields = ["country", "location", "tz"].filter((key) => old[key] !== row[key]);
    if (JSON.stringify(old.overlays ?? []) !== JSON.stringify(row.overlays ?? [])) fields.push("overlays");
    if (fields.length > 0) changed.push({ code: row.code, fields, before: old, after: row });
  }
  return { added, removed, changed, same: added.length + removed.length + changed.length === 0 };
}

const fmt = (row) => `${row.code} (${row.country}, ${row.location}, time zone ${row.tz || "none"})`;

export function reportMarkdown(fixture, live, diff) {
  const lines = [
    `NANPA's area-code list (file date ${live.fileDate ?? "unknown"}) no longer matches the copy Mingla checks against (\`${fixture.file}\`, file date ${fixture.fileDate}).`,
    "",
    "Marketing texts use this list to hold a text to the guest's local 8 AM to 9 PM. A code missing from it is sent at once with no quiet-hours hold; a wrong zone can text outside the window.",
    "",
  ];
  if (diff.added.length > 0) {
    lines.push(`**New in service (${diff.added.length}):**`, ...diff.added.map((row) => `- ${fmt(row)}`), "");
  }
  if (diff.removed.length > 0) {
    lines.push(`**No longer in service (${diff.removed.length}):**`, ...diff.removed.map((row) => `- ${fmt(row)}`), "");
  }
  if (diff.changed.length > 0) {
    lines.push(`**Changed (${diff.changed.length}):**`);
    for (const change of diff.changed) {
      const parts = change.fields.map((field) =>
        `${field}: ${JSON.stringify(change.before[field] ?? null)} → ${JSON.stringify(change.after[field] ?? null)}`
      );
      lines.push(`- ${change.code}: ${parts.join("; ")}`);
    }
    lines.push("");
  }
  lines.push(
    "**What to do:** download the CSV and run `node .github/scripts/nanpa/generate-nanp-area-codes.mjs --csv <file>` (it rewrites `supabase/functions/_shared/nanpAreaCodes.ts` and writes a new fixture), delete the older fixture, keep `e164Country.ts`'s Canadian and territory lists in step, and run `deno test --allow-read supabase/functions/_shared/__tests__/issue_4892_nanp_area_codes.test.ts`. A code missing from a list is safe meanwhile: its texts go out at once, only without the quiet-hours hold.",
  );
  return lines.join("\n");
}

async function fetchCsv() {
  const response = await fetch(NANPA_CSV_URL, { headers: { "User-Agent": "nanpa-area-code-check" } });
  if (!response.ok) throw new Error(`nanpa_fetch_failed:${response.status}`);
  return new TextDecoder("latin1").decode(await response.arrayBuffer());
}

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function main(argv) {
  const arg = (flag) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const csvPath = arg("--csv");
  const reportPath = arg("--report") ?? "nanpa-area-code-report.md";
  const text = csvPath === undefined ? await fetchCsv() : fs.readFileSync(csvPath, "latin1");
  const live = inServiceFromCsv(text);
  // A list this short is a broken download, not NANPA retiring the continent.
  if (live.codes.length < 400) throw new Error(`nanpa_list_too_short:${live.codes.length}`);
  const fixture = readFixture();
  const diff = diffCodes(fixture.codes, live.codes);
  if (diff.same) {
    console.log(`NANPA list (file date ${live.fileDate}) matches ${fixture.file}: ${live.codes.length} codes.`);
    setOutput("changed", "false");
    return;
  }
  fs.writeFileSync(reportPath, reportMarkdown(fixture, live, diff));
  console.log(
    `NANPA list differs from ${fixture.file}: ${diff.added.length} new, ${diff.removed.length} gone, ${diff.changed.length} changed.`,
  );
  setOutput("changed", "true");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
