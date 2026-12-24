// Issue #5023: City report on Platform health.
// Run: node --test src/__tests__/issue_5023_city_report_admin.implementor.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { cityReportErrorWords, cityRows, cityStatus, dollars, errorWords, spendLine } from "../lib/cityReportAdmin.js";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const overview = { visible: true, scanning: true, cap_microusd: 10_000_000, spent_microusd: 1_034_000, can_scan: true, can_check_dates: true, cities: [] };
const city = (over) => ({ id: "1", name: "Lagos", state: "active", scan: { state: "done" }, ...over });

test("the money line says what is held back", () => {
  assert.equal(dollars(14_000), "$0.01");
  assert.equal(spendLine(overview), "$1.03 of $10.00 this month");
  assert.match(spendLine({ ...overview, can_check_dates: false }), /Monday scans carry on/);
  assert.match(spendLine({ ...overview, can_scan: false }), /wait until the 1st/);
  assert.match(spendLine({ ...overview, can_scan: false, scanning: false }), /Scanning is off/);
});

test("a city says what is wrong, and only a failed one can be tried again", () => {
  assert.deepEqual([cityStatus(city({}), overview).label, cityStatus(city({}), overview).canRetry], ["Up to date", false]);
  const failed = cityStatus(city({ scan: { state: "failed", error: "search_failed:serper_403" } }), overview);
  assert.deepEqual([failed.label, failed.detail, failed.canRetry], ["Scan failed", "Search credits may have run out", true]);
  assert.equal(cityStatus(city({ scan: { state: "queued" } }), { ...overview, can_scan: false }).label, "On hold");
  assert.equal(cityStatus(city({ state: "paused" }), overview).label, "Resting");
  assert.equal(errorWords("ai_stopped:max_tokens"), "The AI didn't finish");
});

test("problems come first", () => {
  const rows = cityRows({ ...overview, cities: [city({ id: "1" }), city({ id: "2", name: "Abuja" }), city({ id: "3", name: "Paris", scan: { state: "failed", error: "x" } })] });
  assert.deepEqual(rows.map((r) => r.name), ["Paris", "Abuja", "Lagos"]);
});

test("a refusal is never shown as an empty panel", () => {
  assert.match(cityReportErrorWords({ code: "42501" }), /Only Mingla admins/);
  assert.match(cityReportErrorWords({ code: "PGRST202" }), /database update/);
});

test("the panel is on Platform health and calls only what the migration defines", () => {
  assert.match(read("../pages/PlatformHealthPage.jsx"), /<CityReportPanel \/>/);
  const migration = read("../../../supabase/migrations/20290319055023_issue_5023_city_report.sql");
  for (const [, name] of read("../services/cityReportAdminService.js").matchAll(/call\("([a-z_]+)"/g)) assert.match(migration, new RegExp(`CREATE FUNCTION public\\.${name}\\(`));
});
