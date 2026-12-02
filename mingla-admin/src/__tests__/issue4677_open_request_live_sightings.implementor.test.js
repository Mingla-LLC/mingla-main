// #4677 P3: an open app-error request follows the live error signal: the header
// count and the From-the-app box update without a reload.
// FAILS-ON-REVERT: dropping seen_count from the card re-read key or the live
// count override reds these.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(SRC, "components/ops/SupportPanel.jsx"), "utf8");

describe("#4677 open request follows live error sightings", () => {
  it("re-reads the card when the live list's seen_count moves", () => {
    assert.match(src, /const liveKey = `[^`]*listRow\?\.seen_count \?\? ""\}`;/);
  });
  it("the header count takes the live list count when it is higher", () => {
    assert.match(src, /merged\.seen_count = Math\.max\(Number\(listRow\.seen_count\) \|\| 0, Number\(card\?\.ticket\?\.app_error\?\.seen_count\) \|\| 0\)/);
  });
  it("the From the app box reads the live count", () => {
    assert.match(src, /seenWords\(appErrorShown\.seen_count\)/);
    assert.equal(/seenWords\(appError\.seen_count\)/.test(src), false);
  });
});
