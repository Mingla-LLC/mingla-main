// #4892 — the monthly NANPA area-code check and the generator.
//
// Run: node --test .github/scripts/nanpa/__tests__/issue-4892-nanpa-check.test.mjs
//
// FAILS ON REVERT: break the quoted-field CSV parse (overlay lists hold
// commas), stop reporting a retired code or a changed zone, or let the
// generator drift from the checked-in nanpAreaCodes.ts rules.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  REPO_ROOT,
  diffCodes,
  inServiceFromCsv,
  parseCsv,
  readFixture,
  reportMarkdown,
} from "../check-nanpa-area-codes.mjs";
import { generate } from "../generate-nanp-area-codes.mjs";

const HEADER = "NPA_ID,type_of_code,ASSIGNABLE,EXPLANATION,RESERVED,ASSIGNED,ASSIGNMENT_DT,USE,LOCATION,COUNTRY,IN_SERVICE,IN_SERVICE_DT,STATUS,PLANNING_LETTERS,NOTES,OVERLAY,OVERLAY_COMPLEX,PARENT_NPA_ID,SERVICE,TIME_ZONE,AREA_SERVED,MAP";
const row = (code, location, country, tz, overlay = "", inService = "Y", use = "G") =>
  [code, "", "", "", "", "Yes", "", use, location, country, inService, "", "", "", "", overlay ? "Yes" : "No",
    overlay.includes(",") ? `"${overlay}"` : overlay, "", "", tz, "", ""].join(",");
const CSV = [
  "File Date,12/14/2026",
  HEADER,
  row("206", "WA", "US", "P", "206/564"),
  row("360", "WA", "US", "P", "360/564"),
  row("564", "WA", "US", "P", "206/564, 360/564 "),
  row("812", "IN", "US", "EC", "812/930"),
  row("930", "IN", "US", "E", "812/930"),
  row("602", "AZ", "US", "M"),
  row("787", "PR", "US", "A", "787/939"),
  row("939", "PR", "US", "A", "787/939"),
  row("306", "SASKATCHEWAN", "CANADA", "C"),
  row("807", "ONTARIO", "CANADA", "E"),
  row("876", "JAMAICA", "JAMAICA", "E"),
  row("456", "", "", "", "", "N"),
  row("588", "NANP AREA", "US", "E", "", "Y", "N"),
  "",
].join("\n");

test("parses quoted fields that hold commas", () => {
  const rows = parseCsv('a,"b, c",d\n"e ""q""",f,\n');
  assert.deepEqual(rows, [["a", "b, c", "d"], ['e "q"', "f", ""]]);
});

test("keeps only in-service geographic US and Canadian codes, with overlay partners", () => {
  const live = inServiceFromCsv(CSV);
  assert.equal(live.fileDate, "2026-12-14");
  assert.deepEqual(live.codes.map((c) => c.code), ["206", "306", "360", "564", "602", "787", "807", "812", "930", "939"]);
  const byCode = Object.fromEntries(live.codes.map((c) => [c.code, c]));
  assert.deepEqual(byCode["564"].overlays, ["206", "360"]);
  assert.deepEqual(byCode["930"].overlays, ["812"]);
  assert.equal(byCode["306"].country, "CA");
  assert.equal(byCode["787"].country, "US");
});

test("reports new, retired and changed codes; nothing when they match", () => {
  const live = inServiceFromCsv(CSV).codes;
  assert.equal(diffCodes(live, live).same, true);
  const fixture = live.filter((c) => c.code !== "602").concat([{ code: "999", country: "US", location: "XX", tz: "E", overlays: [] }])
    .map((c) => (c.code === "206" ? { ...c, tz: "M" } : c));
  const diff = diffCodes(fixture, live);
  assert.equal(diff.same, false);
  assert.deepEqual(diff.added.map((c) => c.code), ["602"]);
  assert.deepEqual(diff.removed.map((c) => c.code), ["999"]);
  assert.deepEqual(diff.changed.map((c) => [c.code, c.fields]), [["206", ["tz"]]]);
  const report = reportMarkdown({ file: "nanpa_in_service_2026-12-14.json", fileDate: "2026-12-14" }, { fileDate: "2027-01-14" }, diff);
  assert.match(report, /New in service \(1\):\*\*\n- 602 \(US, AZ, time zone M\)/);
  assert.match(report, /No longer in service \(1\):\*\*\n- 999/);
  assert.match(report, /- 206: tz: "M" → "P"/);
  assert.match(report, /generate-nanp-area-codes\.mjs/);
});

test("the generator applies the zone rules", () => {
  const { ts, count } = generate(CSV);
  assert.equal(count, 10);
  assert.match(ts, /code: "930", country: "US", zones: \[ET, CT\]/);
  assert.match(ts, /code: "564", country: "US", zones: \[PT\]/);
  assert.match(ts, /code: "602", country: "US", zones: \[AZ\]/);
  assert.match(ts, /code: "306", country: "CA", zones: \[REG\]/);
  assert.match(ts, /code: "807", country: "CA", zones: \[TOR, WPG\]/);
  assert.match(ts, /code: "787", country: "PR", zones: \[PRT\]/);
});

test("the checked-in fixture is the newest one and the table was generated from it", () => {
  const fixture = readFixture();
  const src = fs.readFileSync(path.join(REPO_ROOT, "supabase/functions/_shared/nanpAreaCodes.ts"), "utf8");
  assert.match(src, new RegExp(`NANPA_SNAPSHOT_DATE = "${fixture.fileDate}"`));
  const codes = [...src.matchAll(/code: "(\d{3})"/g)].map((m) => m[1]);
  assert.deepEqual(codes, fixture.codes.map((c) => c.code));
});
