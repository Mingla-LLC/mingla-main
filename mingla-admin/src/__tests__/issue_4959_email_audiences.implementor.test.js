// Issue #4959 — the Email audience builder in Mingla Admin (spec §7, §8, §14 T-U1 to T-U3).
//
//   T-U1  audienceListParse: BOM, quoted commas, CRLF, ";" files, duplicates keep the first, phones without "+"
//         are invalid, the 2 MB / 10,000-row caps, .xlsx refused, a NUL byte refused, not UTF-8 refused.
//   T-U2  audienceModel: the count tick (Everyone and over 1,000 only), the summary for each state, chip words,
//         the request the server receives, the picker order.
//   T-U3  drafts: an archived base opens with nothing chosen, an old segment draft too, the tick is never restored.
//
// Run: node --test src/__tests__/issue_4959_email_audiences.implementor.test.js
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CSV_MAX_BYTES,
  CSV_MAX_ROWS,
  autoMapColumns,
  checkRows,
  csvRows,
  listParseMessage,
  normalizePhone,
  parseCsv,
  parsePaste,
  pasteLineToRow,
  readCsvFile,
} from "../lib/audienceListParse.js";
import {
  AUDIENCE_ONLY_KEYS,
  addFilterGroups,
  addedRules,
  audienceErrorMessage,
  audienceRequest,
  canSaveSheet,
  chipFor,
  definitionChips,
  definitionFromSheet,
  leftOutReasons,
  listRowLines,
  needsCountTick,
  pickerCount,
  pickerSections,
  sheetChipsFrom,
  summaryState,
} from "../lib/audienceModel.js";
import { ARCHIVED_NOTE, OLD_BUILDER_NOTE, resolveRestoredSelection, restoreDraftAudience } from "../lib/emailDraftAudience.js";
import { composerStateFromDraft, draftPayload } from "../lib/emailDrafts.js";
import { audienceRevisionLine, campaignAudienceLabel, duplicateDraft, funnelRows } from "../components/email/campaigns/campaignModel.js";
import { whenWords } from "../lib/audienceModel.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(SRC, "..", "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const bytes = (text) => new TextEncoder().encode(text);
const AUD = "49590000-0000-4000-b000-000000000001";
const LIST = "49590000-0000-4000-d000-000000000001";

describe("#4959 T-U1 reading a paste or a CSV", () => {
  it("a paste: one value per line, emails and phones told apart, at most 5,000 lines", () => {
    assert.deepEqual(parsePaste("Ada@Example.org\n\n+234 803 000 0000\nnot-an-email\n  ").rows, [
      { email: "Ada@Example.org" }, { phone: "+234 803 000 0000" }, { email: "not-an-email" },
    ]);
    assert.equal(parsePaste(Array.from({ length: 5001 }, (_, i) => `p${i}@x.org`).join("\n")).error, "too_many_lines");
    assert.equal(parsePaste(Array.from({ length: 5000 }, (_, i) => `p${i}@x.org`).join("\n")).error, null);
    assert.deepEqual(pasteLineToRow("(0803) 000-0000"), { phone: "(0803) 000-0000" });
  });

  it("phones need a + and no country is guessed; duplicates keep the first row", () => {
    assert.equal(normalizePhone("+234 (803) 000-0000"), "+2348030000000");
    assert.equal(normalizePhone("08030000000"), null);
    assert.equal(normalizePhone("+0123456789"), null);
    const checked = checkRows([{ email: "A@x.org" }, { email: "a@x.org " }, { phone: "+2348030000000" }, { phone: "+234 803 000 0000" }, { email: "bad" }, { phone: "0803" }]);
    assert.deepEqual(checked.statuses, ["valid", "duplicate", "valid", "duplicate", "invalid", "invalid"]);
    assert.deepEqual([checked.valid, checked.duplicate, checked.invalid], [2, 2, 2]);
  });

  it("a CSV: BOM removed, quoted commas and \"\" escapes, CRLF, and a ';' file when the header has no comma", () => {
    const read1 = readCsvFile({ name: "guests.CSV", size: 60, bytes: bytes("﻿Email,Name\r\n\"ada@x.org\",\"Okafor, Ada \"\"A\"\"\"\r\n\r\nbo@x.org,Bo\r\n") });
    assert.equal(read1.error, null);
    const parsed = parseCsv(read1.text);
    assert.deepEqual(parsed.header, ["Email", "Name"]);
    assert.deepEqual(parsed.rows, [["ada@x.org", "Okafor, Ada \"A\""], ["bo@x.org", "Bo"]]);
    const semi = parseCsv("e-mail;mobile\nada@x.org;+2348030000000\n");
    assert.equal(semi.delimiter, ";");
    assert.deepEqual(semi.rows, [["ada@x.org", "+2348030000000"]]);
    assert.equal(parseCsv("email,a;b\nx@y.org,1;2\n").delimiter, ",", "a header with a comma is a comma file");
  });

  it("columns map by header; Email is required; the first-name column is optional", () => {
    assert.deepEqual(autoMapColumns(["E-mail", "First Name", "Phone Number", "table_no", "email"]), ["email", "first_name", "phone", "skip", "skip"]);
    assert.deepEqual(autoMapColumns(["name", "mobile"]), ["first_name", "phone"]);
    const parsed = parseCsv("name,mobile\nAda,+2348030000000\n");
    assert.equal(csvRows(parsed, autoMapColumns(parsed.header)).error, "no_email_column");
    assert.match(listParseMessage("no_email_column"), /^No email column found\. Email is required\./);
    const ok = parseCsv("email,first_name,phone,table_no\nada@x.org,Ada,+2348030000000,12\nbo@x.org,,,\n");
    assert.deepEqual(csvRows(ok, autoMapColumns(ok.header)).rows, [
      { email: "ada@x.org", phone: "+2348030000000", first_name: "Ada" },
      { email: "bo@x.org" },
    ]);
    assert.equal(csvRows(parseCsv("email\n"), ["email"]).error, "no_rows");
    assert.equal(listParseMessage("no_rows"), "This file has no rows.");
  });

  it("caps: 2 MB and 10,000 rows; .xlsx, a NUL byte and non-UTF-8 are refused before anything is sent", () => {
    assert.equal(readCsvFile({ name: "guests.xlsx", size: 10, bytes: bytes("email\n") }).error, "not_csv");
    assert.equal(listParseMessage("not_csv", "guests.xlsx"), "guests.xlsx isn't a CSV. Save it as .csv and try again.");
    assert.equal(readCsvFile({ name: "g.csv", size: 4, bytes: new Uint8Array([80, 75, 0, 4]) }).error, "not_csv", "a zip saved as .csv");
    assert.equal(readCsvFile({ name: "g.csv", size: 3, bytes: new Uint8Array([0x65, 0xff, 0x0a]) }).error, "not_utf8");
    assert.equal(listParseMessage("not_utf8"), "This file isn't UTF-8. Save it as CSV UTF-8 and try again.");
    assert.equal(readCsvFile({ name: "g.csv", size: CSV_MAX_BYTES + 1, bytes: bytes("email\n") }).error, "too_big");
    const many = { header: ["email"], rows: Array.from({ length: CSV_MAX_ROWS + 1 }, (_, i) => [`p${i}@x.org`]) };
    assert.equal(csvRows(many, ["email"]).error, "too_many_rows");
    assert.equal(csvRows({ header: ["email"], rows: many.rows.slice(0, CSV_MAX_ROWS) }, ["email"]).error, null);
  });

  it("formula-like cells are kept as text (never HTML: React escapes them)", () => {
    const parsed = parseCsv("email,first_name\n=HYPERLINK(\"x\")@x.org,=cmd\n");
    assert.deepEqual(csvRows(parsed, ["email", "first_name"]).rows, [{ email: "=HYPERLINK(\"x\")@x.org", first_name: "=cmd" }]);
    assert.doesNotMatch(read("components/email/ListSheet.jsx"), /dangerouslySetInnerHTML/);
  });
});

describe("#4959 T-U2 the audience row", () => {
  it("the count tick: Everyone always, over 1,000 only (1,000 exactly needs none)", () => {
    assert.equal(needsCountTick({ type: "everyone" }, 12), true);
    assert.equal(needsCountTick({ type: "saved" }, 1001), true);
    assert.equal(needsCountTick({ type: "saved" }, 1000), false);
    assert.equal(needsCountTick({ type: "list" }, 3), false);
    assert.equal(needsCountTick(null, 1500), true, "a Leads send over 1,000 too");
  });

  it("the summary words for each state", () => {
    assert.deepEqual(summaryState({ selection: null }), { kind: "none", text: "Pick who gets this email." });
    assert.equal(summaryState({ selection: { type: "saved" }, loading: true }).kind, "loading");
    assert.deepEqual(summaryState({ selection: { type: "saved" }, error: true }), { kind: "error", text: "Couldn't count" });
    assert.deepEqual(
      summaryState({ selection: { type: "saved" }, estimate: { matched: 4, will_receive: 0 }, chips: [{ key: "country", value: "NG" }] }),
      { kind: "zero", text: "nobody matches", removeLabel: "Remove “Country”" },
    );
    assert.equal(summaryState({ selection: { type: "saved" }, estimate: { will_receive: 0 }, chips: [] }).removeLabel, null);
    assert.deepEqual(summaryState({ selection: { type: "saved" }, estimate: { matched: 515, will_receive: 461 } }), { kind: "working", willReceive: 461, leftOut: 54 });
  });

  it("the (why) reasons in their order and words, zeros hidden, list rows apart", () => {
    const estimate = { matched: 30, will_receive: 10, goal_reached: 2, no_contact: 1, duplicate: 0, opted_out: 3, no_consent: 8, internal: 6, not_in_people: 9, invalid_rows: 3 };
    assert.deepEqual(leftOutReasons(estimate).map((r) => `${r.label}: ${r.count}`), [
      "Reached the goal: 2", "No valid email: 1", "Unsubscribed: 3", "Didn't agree to marketing: 8", "Staff and test: 6",
    ]);
    assert.deepEqual(listRowLines(estimate).map((l) => `${l.label}: ${l.count}`), ["Not in People: 9", "Invalid rows: 3"]);
    const row = read("components/email/AudienceRow.jsx");
    assert.match(row, /These are rules Mingla always applies\. They are not filters\./);
  });

  it("chips read Field Value; a goal reads Not …, in the play sheet Done when …", () => {
    assert.deepEqual(chipFor("track", "signing_up"), { key: "track", field: "Track", value: "Signing up" });
    assert.deepEqual(chipFor("stopped_at", "otp"), { key: "stopped_at", field: "Stopped at", value: "Code step" });
    assert.deepEqual(chipFor("signed_up", "yes", { as: "goal" }), { key: "signed_up", field: "Not", value: "Signed up" });
    assert.deepEqual(chipFor("signed_up", "yes", { as: "done" }), { key: "signed_up", field: "Done when", value: "Signed up" });
    const item = { definition: { rules: [{ track: "no_account_buyers", upcoming_ticket: "yes" }], lists: [LIST], exclude_lists: [] }, goal: { signed_up: "yes" } };
    assert.deepEqual(definitionChips(item, { listNames: { [LIST]: "Code never arrived" } }).map((c) => `${c.field} ${c.value}`), [
      "Track No account: ticket buyer", "Upcoming ticket Yes", "List Code never arrived", "Not Signed up",
    ]);
  });

  it("the request: a saved audience or list at its revision plus one rule per added chip (5 at most)", () => {
    const chips = Array.from({ length: 6 }, (_, i) => ({ key: i % 2 ? "country" : "language", value: i % 2 ? "NG" : "en" }));
    assert.deepEqual(audienceRequest({ type: "saved", id: AUD, revision: 3 }, chips.slice(0, 2)), {
      mode: "audience", base: { kind: "saved", id: AUD, revision: 3 }, rules: [{ language: "en" }, { country: "NG" }],
    });
    assert.equal(addedRules(chips).length, 5);
    assert.deepEqual(audienceRequest({ type: "everyone" }, chips), { mode: "everyone" }, "Everyone stays everyone (its count equals today's)");
    assert.deepEqual(audienceRequest({ type: "people", filter: { track: "hosts", city: "" } }), { mode: "people", people: { track: "hosts" } });
    assert.equal(audienceRequest(null), null);
  });

  it("the picker: play groups in order, saved audiences, lists, then Everyone; empty groups hidden; search", () => {
    const data = {
      groups: [{ id: "g2", name: "Hosts", position: 20 }, { id: "g1", name: "Explorers", position: 10 }, { id: "g9", name: "Empty", position: 90 }],
      audiences: [
        { id: "a1", kind: "play", group_id: "g2", name: "Hosts with no brand", built_in: true },
        { id: "a2", kind: "play", group_id: "g1", name: "Stuck in sign-up", built_in: true },
        { id: "a3", kind: "audience", name: "Sign-up reminder, December" },
        { id: "a4", kind: "audience", name: "Old", archived_at: "2026-12-01" },
      ],
      lists: [{ id: "l1", name: "Code never arrived", revision: 2 }],
    };
    assert.deepEqual(pickerSections(data).map((s) => [s.title, s.items.map((i) => i.name)]), [
      ["Plays · Explorers", ["Stuck in sign-up"]],
      ["Plays · Hosts", ["Hosts with no brand"]],
      ["Saved audiences", ["Sign-up reminder, December"]],
      ["Lists", ["Code never arrived"]],
      ["", ["Everyone"]],
    ]);
    assert.deepEqual(pickerSections(data, "stuck").map((s) => s.title), ["Plays · Explorers"]);
    assert.deepEqual(pickerSections(data, "zzz"), []);
    assert.equal(pickerCount({ a1: { matched: 172, goal_reached: 14 } }, "a1"), 158);
    assert.equal(pickerCount({}, "a1"), null);
  });

  it("+ Add filter offers the five audience keys without counts and People keys with facet counts", () => {
    const groups = addFilterGroups({ facets: { country: [{ value: "NG", label: "NG", count: 1288 }, { value: "GB", label: "GB", count: 0 }] }, languages: [{ value: "en", label: "English" }] });
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
    for (const key of AUDIENCE_ONLY_KEYS) assert.ok(byKey[key], key);
    assert.deepEqual(byKey.country.values, [{ value: "NG", label: "NG", count: 1288 }]);
    assert.equal(byKey.upcoming_ticket.values[0].count, undefined);
    assert.ok(!addFilterGroups({ usedKeys: ["track"] }).some((g) => g.key === "track"), "a used key is not offered twice");
    assert.deepEqual(addFilterGroups({ query: "code" }).map((g) => [g.key, g.values.map((v) => v.label)]), [["stopped_at", ["Code step"]]]);
  });

  it("the audience-only keys mirror the migration's admin_audience_filter_check", () => {
    const sql = fs.readFileSync(path.join(REPO, "supabase/migrations/20290302004959_issue_4959_email_audiences.sql"), "utf8");
    const list = sql.match(/WHERE key IN \(([^)]*)\) LOOP/);
    assert.ok(list);
    assert.deepEqual([...list[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort(), [...AUDIENCE_ONLY_KEYS].sort());
  });

  it("the sheet: all chips are one rule; lists and goal kept apart; save needs a name and a rule or list", () => {
    assert.deepEqual(definitionFromSheet({ chips: [{ key: "track", value: "signing_up" }, { key: "stopped_at", value: "otp" }], lists: [LIST, LIST] }), {
      v: 1, lists: [LIST], exclude_lists: [], rules: [{ track: "signing_up", stopped_at: "otp" }],
    });
    assert.deepEqual(definitionFromSheet({}), { v: 1, lists: [], exclude_lists: [], rules: [] });
    assert.deepEqual(sheetChipsFrom({ definition: { rules: [{ track: "hosts", host_next_step: "connect_bank" }] } }), [
      { key: "track", value: "hosts" }, { key: "host_next_step", value: "connect_bank" },
    ]);
    assert.equal(canSaveSheet({ name: " ", chips: [{}] }), false);
    assert.equal(canSaveSheet({ name: "X", chips: [], lists: [] }), false);
    assert.equal(canSaveSheet({ name: "X", chips: [], lists: [LIST] }), true);
  });

  it("errors in plain words", () => {
    assert.equal(audienceErrorMessage({ message: "name_taken" }), "A play with this name already exists.");
    assert.equal(audienceErrorMessage({ message: "audience_definition_invalid:list_archived" }), "Can't restore: it uses an archived list.");
    assert.equal(audienceErrorMessage({ message: "list_in_use: Sign-up reminder" }), "This list is used by Sign-up reminder. Archive or change those first.");
    assert.equal(audienceErrorMessage({ message: "from_not_allowed" }), "That sender isn't available to you. Pick another From.");
  });

  it("every button label in the new screens fits on one line (whitespace-nowrap or a fixed short label)", () => {
    for (const file of ["AudienceRow.jsx", "AudiencePicker.jsx", "FromSelect.jsx", "PlaySheet.jsx", "ListSheet.jsx"]) {
      const source = read(`components/email/${file}`);
      for (const m of source.matchAll(/<button\b[^>]*className="([^"]*)"/g)) {
        assert.match(m[1], /whitespace-nowrap|grid|absolute|flex w-full/, `${file}: ${m[1].slice(0, 80)}`);
      }
    }
  });
});

describe("#4959 T-U3 drafts", () => {
  it("an archived base opens with nothing chosen; an old segment draft too; the tick is never restored", () => {
    const state = composerStateFromDraft({ audience: { audienceMode: "audience", base: { kind: "list", id: LIST }, chips: [], from_key: "creators", countTicked: true } });
    assert.deepEqual(state.selection, { type: "list", id: LIST });
    assert.equal(state.fromKey, "creators");
    assert.equal("countTicked" in state, false);
    assert.deepEqual(resolveRestoredSelection(state.selection, { audiences: [], lists: [] }), { selection: null, note: ARCHIVED_NOTE });
    assert.deepEqual(restoreDraftAudience({ audienceMode: "segment", filters: { userType: "host" } }), { selection: null, chips: [], note: OLD_BUILDER_NOTE });
  });

  it("a draft stores the base by id, the added chips and the From; never Everyone", () => {
    const payload = draftPayload({ subject: "s", documentValue: [], selection: { type: "saved", id: AUD, revision: 4, name: "X" }, chips: [{ key: "country", value: "NG" }], fromKey: "own", status: "draft" });
    assert.deepEqual(payload.audience, { audienceMode: "audience", base: { kind: "saved", id: AUD }, chips: [{ key: "country", value: "NG" }], from_key: "own" });
    assert.deepEqual(draftPayload({ selection: { type: "everyone" } }).audience, { audienceMode: "none", from_key: null });
  });
});

describe("#4959 the Emails list, the detail page and Duplicate as new", () => {
  const stored = { mode: "audience", base: { kind: "saved", id: AUD, revision: 3 }, rules: [{ country: "NG" }, { language: "en" }], name: "Code never arrived (Dec)" };

  it("the list and the detail page name the audience (today's name on the detail page, archived said so)", () => {
    assert.equal(campaignAudienceLabel({ recipient_type: "bulk", audience: stored }), "Code never arrived (Dec)");
    assert.equal(campaignAudienceLabel({ recipient_type: "bulk", audience: stored, audience_label: { name: "Code never arrived", revision: 3, archived: true } }), "Code never arrived (archived)");
    assert.equal(campaignAudienceLabel({ recipient_type: "bulk", audience: { mode: "audience" } }), "Saved audience");
    assert.equal(campaignAudienceLabel({ recipient_type: "bulk", audience: { mode: "people", people: { track: "hosts" } } }), "People filter");
    assert.equal(campaignAudienceLabel({ recipient_type: "bulk", audience: { mode: "everyone" } }), "Everyone");
  });

  it("the detail page draws Audience: <name> (revision N)", () => {
    assert.equal(audienceRevisionLine({ audience_label: { kind: "saved", name: "Code never arrived (Dec)", revision: 3, archived: false } }), "Audience: Code never arrived (Dec) (revision 3)");
    assert.equal(audienceRevisionLine({ audience_label: { kind: "list", name: "Lagos guests", revision: 2, archived: true } }), "Audience: Lagos guests (revision 2) (archived)");
    assert.equal(audienceRevisionLine({ audience_label: null }), null);
    const page = read("components/email/campaigns/EmailDetailPage.jsx");
    assert.match(page, /const revisionLine = audienceRevisionLine\(c\);/);
    assert.match(page, /\["Audience", revisionLine/);
  });

  it("Duplicate as new keeps the audience, its added filters and the From; archived opens with nothing chosen", () => {
    const draft = duplicateDraft({ campaign: { id: "c1", subject: "S", document: [], audience: stored, from_key: "creators" } });
    assert.deepEqual(draft.audience, { audienceMode: "audience", base: { kind: "saved", id: AUD }, chips: [{ key: "country", value: "NG" }, { key: "language", value: "en" }], from_key: "creators" });
    const state = composerStateFromDraft(draft);
    assert.deepEqual(state.selection, { type: "saved", id: AUD });
    assert.equal(state.fromKey, "creators");
    assert.deepEqual(state.chips, [{ key: "country", value: "NG" }, { key: "language", value: "en" }]);
    assert.deepEqual(resolveRestoredSelection(state.selection, { audiences: [{ id: AUD, kind: "play", name: "X", revision: 5 }], lists: [] }).selection,
      { type: "saved", id: AUD, revision: 5, name: "X", kind: "play" });
    assert.deepEqual(resolveRestoredSelection(state.selection, { audiences: [{ id: AUD, revision: 5, archived_at: "2026-12-19" }], lists: [] }), { selection: null, note: ARCHIVED_NOTE });
    assert.equal(ARCHIVED_NOTE.includes("\n"), false, "a one-line notice");
    const list = duplicateDraft({ campaign: { id: "c2", audience: { mode: "audience", base: { kind: "list", id: LIST, revision: 2 }, rules: [] } } });
    assert.deepEqual(composerStateFromDraft(list).selection, { type: "list", id: LIST });
  });
});

describe("#4959 tester fixes", () => {
  it("P1: the picker (380 px) and the filter menu (300 px) have their own width, inside the screen, full width under 640 px", () => {
    const picker = read("components/email/AudiencePicker.jsx");
    const menu = read("components/email/AddFilterMenu.jsx");
    assert.match(picker, /aria-label="Choose audience"\s+className="[^"]*\bw-\[380px\] max-w-\[calc\(100vw-2rem\)\][^"]*max-\[640px\]:w-auto/);
    assert.match(menu, /aria-label="Add filter"\s+className="[^"]*\bw-\[300px\] max-w-\[calc\(100vw-2rem\)\][^"]*max-\[640px\]:w-auto/);
    for (const source of [picker, menu]) assert.doesNotMatch(source.match(/role="dialog"[\s\S]*?className="([^"]*)"/)[1], /\bw-full\b/, "never the trigger's width");
  });

  it("P2: the (why) popover wraps on its own width, shows its numbers, and is full width under 640 px", () => {
    const row = read("components/email/AudienceRow.jsx");
    const popover = row.match(/aria-label="Who is left out" className="([^"]*)"/)[1];
    assert.match(popover, /whitespace-normal/);
    assert.match(popover, /w-\[320px\]/);
    assert.match(popover, /max-\[640px\]:left-0 max-\[640px\]:right-0 max-\[640px\]:w-auto/);
    assert.match(row, /<b className="shrink-0 tabular-nums">\{fmt\(r\.count\)\}<\/b>/);
    assert.match(row, /<span className="relative max-\[640px\]:static">/);
  });

  it("P2: the detail funnel has Reached the goal, and matched less every reason equals sent", () => {
    const counts = { matched: 20, internal: 1, no_consent: 2, unsubscribed: 3, no_contact: 1, duplicate: 1, goal_reached: 4, to_send: 8, accepted: 8, failed: 0, pending: 0 };
    const rows = funnelRows({ campaign: { state: "sent" }, counts });
    const goal = rows.find((r) => r.label === "Reached the goal");
    assert.deepEqual(goal, { label: "Reached the goal", value: "4", kind: "minus" });
    const total = rows.findIndex((r) => r.kind === "total");
    const minus = rows.slice(1, total).reduce((sum, r) => sum + Number(r.value.replace(/,/g, "")), 0);
    assert.equal(Number(rows[0].value) - minus, Number(rows[total].value));
    assert.equal(funnelRows({ campaign: { state: "sent" }, counts: { ...counts, goal_reached: 0 } }).some((r) => r.label === "Reached the goal"), false, "older emails unchanged");
  });

  it("P3: one number everywhere in the picker (matched less the goal), counts reloaded after a list is saved", () => {
    const composer = read("components/email/EmailComposer.jsx");
    assert.match(composer, /setEveryoneCount\(Number\(result\?\.matched \?\? 0\)\)/);
    assert.doesNotMatch(composer, /buttonCount = [^\n]*will_receive/);
    assert.match(composer, /List saved: [\s\S]{0,1000}await loadAudiences\(\);\s*loadCounts\(\);/);
  });

  it("P3: the preview follows the chosen From", () => {
    const composer = read("components/email/EmailComposer.jsx");
    assert.match(composer, /action: "preview", subject, document: documentValue, fromKey/);
    assert.match(composer, /<LocalEmailPreview subject=\{subject\} documentValue=\{documentValue\} sender=\{fromOption\} \/>/);
    assert.match(composer, /sender\?\.from_email \|\| ADMIN_EMAIL_SENDER\.address/);
    const fn = fs.readFileSync(path.join(REPO, "supabase/functions/admin-send-email/index.ts"), "utf8");
    assert.match(fn, /renderCampaignEmail\(subject, resolvedBlog\.document, sample, undefined, previewSender\)/);
  });

  it("P3: Upload CSV can go back to choose another file", () => {
    const sheet = read("components/email/ListSheet.jsx");
    assert.equal((sheet.match(/onClick=\{chooseAnother\}/g) || []).length, 2, "after the map and after the check");
    assert.match(sheet, /function chooseAnother\(\) \{[\s\S]*?setParsed\(null\);[\s\S]*?setChecked\(null\);/);
  });

  it("P3: toasts are cleared on sign-out", () => {
    const toast = read("context/ToastContext.jsx");
    assert.match(toast, /onSignOut\(\(\) => \{[\s\S]*?setToasts\(\[\]\);/);
  });

  it("P4: a relative time inside a sentence is lower case", () => {
    assert.equal(whenWords("Just now"), "just now");
    assert.equal(whenWords("5m ago"), "5m ago");
    assert.match(read("components/email/EmailComposer.jsx"), /whenWords\(formatRelativeTime\(/);
    assert.match(read("components/email/PlaySheet.jsx"), /whenWords\(formatRelativeTime\(/);
  });
});

// ── #4959 (Seth, 21 Dec): a list reaches everyone on it ──────────────────────────────────────────────────────────
//   T-U4  the CSV carries first name, last name, business name and phone; the upload review's lines, card words and
//         button; the sheet's rule words, its Who / pipeline / owner fields and batch adding; the composer's list
//         review (no marketing-agreement line, a Do not contact or bounced line, Finish adding); Lead, no app.
const listParse = await import("../lib/audienceListParse.js");
const emailAudience = await import("../lib/emailAudience.js");

describe("#4959 T-U4 a list reaches everyone on it", () => {
  it("the CSV carries first name, last name, business name and phone", () => {
    const parsed = listParse.parseCsv("Email,First name,Surname,Company,WhatsApp\nada@x.org,Ada,Obi,Obi Events,+2348030000000\nbo@x.org,,,,\n");
    const mapping = listParse.autoMapColumns(parsed.header);
    assert.deepEqual(mapping, ["email", "first_name", "last_name", "business", "phone"]);
    assert.deepEqual(listParse.csvRows(parsed, mapping).rows, [
      { email: "ada@x.org", phone: "+2348030000000", first_name: "Ada", last_name: "Obi", business: "Obi Events" },
      { email: "bo@x.org" },
    ]);
    assert.deepEqual(listParse.COLUMN_USES.map((u) => u.label), ["Email", "First name", "Last name", "Business name", "Phone", "Don't use"]);
  });

  it("the review: who gets the email, who is new, who is left out and why (every line, zeros too)", () => {
    const review = {
      rows_total: 1211, gets_email: 1180, already_in_people: 38, already_card_noted: 30, new_people: 1142, people_added: 1173,
      left_out: { unsubscribed: 4, contact_rule: 2, bounced: 6, invalid: 0, duplicate: 0, phone_only: 0, staff_test: 19 },
      cards: { made: 1150, noted: 40, over_cap: 0, cap: 2000 },
    };
    const lines = listParse.reviewLines(review);
    assert.equal(lines.receive, 1180);
    assert.deepEqual(lines.gets.map((l) => `${l.label}: ${l.count}`), ["Already in People (30 cards get a note): 38", "New, added to People: 1142"]);
    // Found in the browser (#4959): 2 already in People, only 1 with a card. The line never claims more notes than
    // there are cards, and it never claims a card for everyone.
    const found = listParse.reviewLines({ already_in_people: 2, already_card_noted: 1, new_people: 18, cards: { made: 18, noted: 1 } });
    assert.equal(found.gets[0].label, "Already in People (1 card gets a note)");
    assert.equal(found.gets[0].count, 2);
    assert.equal(listParse.reviewLines({ already_in_people: 3, already_card_noted: 0 }).gets[0].label, "Already in People");
    assert.equal(listParse.reviewCardWords({ cards: { made: 18, noted: 1 } }, "Hosts"), "18 new cards in Hosts · 1 existing card gets a note.");
    assert.deepEqual(lines.out.map((l) => `${l.label}: ${l.count}`), [
      "Unsubscribed or suppressed: 4", "Do not contact or Warm intro only: 2", "Bounced for good or marked spam before: 6",
      "Invalid address: 0", "Duplicate rows in the file: 0", "Phone only, no email: 0", "Staff and test: 19",
    ]);
    assert.equal(listParse.reviewCardWords(review, "Hosts"), "1,150 new cards in Hosts · 40 existing cards get a note.");
    assert.equal(listParse.reviewCardWords({ cards: { made: 2000, over_cap: 5 } }, "Hosts"),
      "2,000 new cards in Hosts. 5 more people are added without a card: one upload makes at most 2,000 new cards.");
    assert.equal(listParse.reviewButtonWords(review, "host", "Hosts"), "Add 1,173 hosts to Hosts and continue to send");
    assert.equal(listParse.reviewButtonWords({ people_added: 1 }, "creator", "Creators"), "Add 1 creator to Creators and continue to send");
    assert.equal(listParse.reviewButtonWords({ people_added: 0 }, "host", "Hosts"), "Save the list and continue to send");
    assert.deepEqual(listParse.LIST_WHO.map((w) => `${w.label}>${w.pipeline}`), ["Host>hosts", "Creator>creators", "Local>hosts", "Explorer>hosts"]);
    assert.equal(listParse.addingWords(400, 1173), "Adding people and cards: 400 of 1,173");
  });

  it("the sheet: the list rule, Who (Host by default), pipeline, card owner, the review and adding in batches", () => {
    const sheet = read("components/email/ListSheet.jsx");
    assert.match(sheet, /Everyone on this list gets the email, except people who unsubscribed, are marked Do not contact or Warm intro only, bounced or marked it as spam before, or are staff or test\./);
    assert.doesNotMatch(sheet, /agreed to it/, "no marketing-agreement rule on a list");
    assert.match(sheet, /useState\("host"\)/);
    assert.match(sheet, /useState\("hosts"\)/);
    for (const words of ["Who are these people?", "Which pipeline gets their cards?", "Card owner", "Will receive this email", "Gets the email", "Left out, and why"]) {
      assert.ok(sheet.includes(words), words);
    }
    assert.match(sheet, /dryRun: true, leadLabel: label, pipeline: pipe/);
    assert.match(sheet, /addListPeople\(\{ id: list\.id, revision: list\.revision/);
    assert.match(sheet, /Press the button again to carry on\./, "an interrupted add can carry on, never silent");
    const service = read("services/audienceService.js");
    assert.match(service, /p_lead_label: leadLabel,\s*p_pipeline: pipeline/);
    assert.match(service, /admin_audience_list_add_people/);
    assert.match(service, /if \(!Number\(last\?\.done\)\) throw new Error/, "a batch that adds nothing never spins");
    assert.match(service, /admin_audience_list_finish/, "People is refreshed once the list is added, so the send counts the new people");
  });

  it("the composer: no marketing-agreement line on a list, a Do not contact or bounced line, Finish adding", () => {
    const composer = read("components/email/EmailComposer.jsx");
    assert.match(composer, /selection\?\.type !== "list" && <div><p className="text-xs text-\[var\(--color-text-tertiary\)\]">Didn't agree to marketing/);
    assert.match(composer, /Do not contact or bounced<\/p>[\s\S]{0,120}estimate\?\.blocked/);
    assert.match(composer, /Finish adding/);
    assert.deepEqual(leftOutReasons({ opted_out: 1, blocked: 3, no_consent: 0 }).map((r) => `${r.label}: ${r.count}`),
      ["Unsubscribed: 1", "Do not contact or bounced: 3"]);
    assert.ok(emailAudience.APP_STATUS_OPTIONS.some((o) => o.value === "lead_no_app" && o.label === "Lead, no app"));
    assert.deepEqual(emailAudience.exclusionReasons({ blocked: 2 }).map((r) => `${r.count} ${r.label}`), ["2 do not contact or bounced"]);
  });
});
