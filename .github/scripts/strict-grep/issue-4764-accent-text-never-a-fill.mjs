#!/usr/bin/env node
// MINGLA-INVARIANT: I-4764-ACCENT-TEXT-NEVER-A-FILL | issue #4764 | color.accentText is a text colour and never a box's background; a tinted box uses color.accentTint.
/**
 * issue #4764 — accentText is the light orange for TEXT. As a box's background
 * it left the light text on it unreadable (the order refund card and RSVP's
 * "Connect your bank"). Comments are stripped before matching.
 *
 * DOES NOT CATCH: accentText reaching backgroundColor through a variable.
 *
 * `--self-test` drives the pure core with fixtures.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const APP_ROOT = path.join(REPO, "mingla-business");

const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const fillsWithAccentText = (src) =>
  /backgroundColor\s*:\s*color\.accentText\b/.test(stripComments(src));

if (process.argv.includes("--self-test")) {
  const cases = [
    ["a box filled with accentText fails", "box: { backgroundColor: color.accentText }", true],
    ["a line break does not hide it", "backgroundColor:\n  color.accentText,", true],
    ["accentTint passes", "box: { backgroundColor: color.accentTint }", false],
    ["accentText as a text colour passes", "label: { color: color.accentText }", false],
    ["a comment does not count", "// backgroundColor: color.accentText\nconst a = 1;", false],
  ];
  const failed = cases.filter(([, src, expected]) => fillsWithAccentText(src) !== expected);
  if (failed.length > 0) {
    console.error(`SELF-TEST FAIL\n${failed.map(([name]) => `  - ${name}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`OK issue-4764-accent-text-never-a-fill self-test: ${cases.length} cases`);
  process.exit(0);
}

const listTsx = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "__tests__" || e.name === "node_modules") return [];
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listTsx(full) : e.name.endsWith(".tsx") ? [full] : [];
  });
const files = ["src", "app"].flatMap((d) => listTsx(path.join(APP_ROOT, d)));
if (files.length === 0) {
  console.error("issue-4764-accent-text-never-a-fill: no .tsx files found. Refusing to pass without reading any.");
  process.exit(2);
}
const bad = files.filter((f) => fillsWithAccentText(fs.readFileSync(f, "utf8")));
if (bad.length > 0) {
  console.error("color.accentText is for text; as a background it hides the text on it. Use color.accentTint:");
  for (const f of bad) console.error(`  - ${path.relative(REPO, f)}`);
  process.exit(1);
}
console.log(`OK issue-4764-accent-text-never-a-fill: ${files.length} files`);
