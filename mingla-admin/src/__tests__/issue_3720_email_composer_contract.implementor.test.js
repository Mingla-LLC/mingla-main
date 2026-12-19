import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), "utf8");
// #4452 §5.7: the body editor moved to EmailBodyEditor (shared with the forms automation step); the contract spans both.
const COMPOSER = read("src/components/email/EmailComposer.jsx") + read("src/components/email/EmailBodyEditor.jsx");
const PAGE = read("src/pages/EmailPage.jsx");

describe("#3720 exact Admin email composer contract", () => {
  it("is the default Email surface inside the existing page and has exactly two primary panels", () => {
    assert.match(PAGE, /<EmailComposer/);
    assert.doesNotMatch(PAGE, /VITE_ADMIN_EMAIL_COMPOSER/);
    assert.doesNotMatch(PAGE, /<LegacyComposeSubView/);
    // [TEST-MOD-APPROVED #4959] Admin texts spec §5.1 sets the two columns to minmax(0,1.7fr) | minmax(320px,0.8fr)
    // so the composer and preview fit one viewport at 1440 and 1512 wide; still exactly two primary panels.
    assert.match(COMPOSER, /xl:grid-cols-\[minmax\(0,1\.7fr\)_minmax\(320px,0\.8fr\)\]/);
    assert.match(COMPOSER, /<section/);
    assert.match(COMPOSER, /<aside/);
  });

  // [TEST-MOD-APPROVED #4959] The fourteen dropdowns became one Audience row (spec §8.2): the picker, chips,
  // "+ Add filter" and a one-line count. Everyone is never one click away from a filter.
  it("has one Audience row with a picker, added filters and a count summary", () => {
    const row = read("src/components/email/AudienceRow.jsx");
    const model = read("src/lib/audienceModel.js");
    assert.match(COMPOSER, /<AudienceRow/);
    assert.match(row, /\+ Add filter/);
    assert.match(row, /will receive/);
    assert.match(row, /\(why\)/);
    for (const label of ["Country", "Language", "Beta tester", "Joined", "Signed up", "Stopped sign-up at", "Upcoming ticket"]) {
      assert.match(model, new RegExp(`label: "${label}"`));
    }
    assert.doesNotMatch(COMPOSER, /Clear all and send to everyone/);
  });

  it("locks identities, personalizes subject/body, and supports safe rich media", () => {
    // [TEST-MOD-APPROVED #4959] From is a choice the server builds (§8.6); Mingla is the default and the fallback.
    assert.match(COMPOSER, /<FromSelect/);
    assert.match(read("src/components/email/FromSelect.jsx"), /ADMIN_EMAIL_SENDER\.address/);
    assert.match(read("src/components/email/FromSelect.jsx"), /Replies go to \$\{selected\.reply_to\}/);
    for (const token of ["first_name", "display_name", "username", "country", "language", "joined_date"]) {
      assert.match(COMPOSER, new RegExp(token));
    }
    assert.match(COMPOSER, /Add hyperlink/);
    assert.match(COMPOSER, /mailto:/);
    assert.match(COMPOSER, /search_recipients/);
    assert.match(COMPOSER, /admin-email-assets/);
    assert.match(COMPOSER, /image\/gif/);
    assert.match(COMPOSER, /Add divider/);
    // [TEST-MOD-APPROVED #4959] retest item 5: the toolbar no longer scrolls sideways (it hid Divider and Blog post in
    // a narrow "Both" column); below 620px the insert tools fold into a More menu, so every tool stays reachable.
    assert.match(COMPOSER, /@\[620px\]\/emailtools:hidden" data-email-more-tools/);
  });

  it("uses the canonical centered Mingla email wordmark in the local preview", () => {
    assert.match(COMPOSER, /mingla-wordmark-email\.png/);
    assert.match(COMPOSER, /alt="Mingla"/);
    assert.match(COMPOSER, /items-center justify-center/);
    assert.match(COMPOSER, /h-8 w-\[90px\] object-contain/);
    assert.doesNotMatch(COMPOSER, />mingla<span/);
  });

  it("has send-now and timezone-aware scheduling without a client count cap", () => {
    assert.match(COMPOSER, /Send now/);
    // [TEST-MOD-APPROVED #4522] #4523 replaced the typed datetime-local input with the shared calendar's date-and-time picker, so the scheduler is now <CalendarInput mode="datetime">.
    assert.match(COMPOSER, /<CalendarInput mode="datetime"/);
    assert.match(COMPOSER, /resolvedOptions\(\)\.timeZone/);
    assert.equal(COMPOSER.includes("DAILY_EMAIL_LIMIT"), false);
    assert.equal(COMPOSER.includes("limitReached"), false);
  });
});
