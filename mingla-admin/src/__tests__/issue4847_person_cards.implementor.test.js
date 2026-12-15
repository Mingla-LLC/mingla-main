// Issue #4847 M29 — a host card is a person, pinned in source and in the pure model (CI has no browser).
//
//   P-1  the card header: the title is the person (the business when nobody is named yet), the muted business line
//        under it, and the dashed "Add the person" chip with its small popover (saves through crm_record_set_person)
//   P-2  one place to edit the person: the hosts contacts editor has no second "Who you talk to" field
//   P-3  lists show "Person · Business" with a "no contact yet" mark: Pipeline rows, board cards, Next up, Review,
//        Duplicates, the duplicate pill and the card picker
//   P-4  the move sheets say the person gate in its own words
//   P-5  Work › Review: the batch "Host cards are people now" with Confirm, Confirm a page, and Fix (a name, "It's
//        <old title>", or Contact not known yet)
//   P-6  + New on Hosts: their name, their business, and "Contact not known yet"; the same name at another business
//        is not a duplicate
//   P-7  services call the M29 RPCs
//
// Run: node --test src/__tests__/issue4847_person_cards.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADD_PERSON_WORDS, NO_CONTACT_WORDS, UNKNOWN_WORDS, cardNameParts, peopleBatchButton, peopleRowWords, personBusinessLine,
  personChange, personDuplicates, personGateWords, personUnknown, proofIntro,
} from "../lib/personCardModel.js";
import { nameKey } from "../lib/crmModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PANEL = read("components/crm/RecordPanel.jsx");
const LINE = read("components/crm/PersonLine.jsx");
const NAME = read("components/crm/PersonName.jsx");
const PIPE = read("components/work/PipelineView.jsx");
const CARD = read("components/crm/RecordCard.jsx");
const NEXT = read("components/work/NextUp.jsx");
const DUPS = read("components/work/DuplicatesView.jsx");
const FLAG = read("components/crm/DuplicateFlag.jsx");
const PICK = read("components/messages/CardPicker.jsx");
const REVIEW = read("pages/WorkReviewPage.jsx");
const BATCH = read("components/work/PeopleReviewBatch.jsx");
const OVERVIEW = read("components/work/HostOverview.jsx");
const ADD = read("components/crm/AddRecordForm.jsx");
const SERVICE = read("services/crmService.js");

const femi = { id: "1", name: "Femi Adeyemi", business: "Lantern Rooftop Lounge", person_known: true };
const cold = { id: "2", name: "Harmattan Night Market", business: null, person_known: false };

describe("#4847 M29 host cards are people", () => {
  it("P-1 the header: person title, business line, Add the person", () => {
    assert.deepEqual(cardNameParts(femi), { title: "Femi Adeyemi", business: "Lantern Rooftop Lounge", unknown: false });
    assert.deepEqual(cardNameParts(cold), { title: "Harmattan Night Market", business: "", unknown: true });
    assert.equal(cardNameParts({ name: "Lantern Room", business: "lantern room", person_known: false }).business, "", "a business line that is the title is not repeated");
    assert.equal(personUnknown(cold), true);
    assert.equal(personUnknown({ name: "x" }), false, "a creator or an older answer is never 'not known yet'");
    assert.equal(ADD_PERSON_WORDS, "Add the person");
    assert.equal(UNKNOWN_WORDS, "Contact not known yet");
    assert.match(PANEL, /import \{ PersonLine \} from "\.\/PersonLine";/);
    assert.match(PANEL, /\{isHosts && <PersonLine record=\{\{ \.\.\.record, pipeline \}\}/);
    assert.match(PANEL, /placeholder=\{isHosts \? \(record\.person_known === false \? "Business name" : "Their name"\) : undefined\}/);
    assert.match(LINE, /export function AddPersonChip\(/);
    assert.match(LINE, /dataAttr="add-person"/);
    assert.match(LINE, /border-dashed/, "the chip is dashed");
    assert.match(LINE, /await setPerson\(recordId, changes\)/);
    assert.match(LINE, /data-mark-unknown=""[\s\S]*?Contact not known yet/);
    assert.match(LINE, /The linked brand or place shows instead while it is linked\./);
    assert.deepEqual(personChange("  Femi   Adeyemi "), { changes: { person: "Femi Adeyemi" } });
    assert.equal(personChange("   "), null);
    assert.match(personChange("x".repeat(161)).error, /160 characters/);
  });

  it("P-2 one place to edit the person: no second Who you talk to field on a host", () => {
    assert.doesNotMatch(PANEL, /placeholder="Who you talk to \(name and role\)"/);
    assert.match(PANEL, /there is no second "Who you talk to" field/);
  });

  it("P-3 lists show Person · Business with a no contact yet mark", () => {
    assert.equal(personBusinessLine(femi), "Femi Adeyemi · Lantern Rooftop Lounge");
    assert.equal(personBusinessLine(cold), "Harmattan Night Market");
    assert.equal(NO_CONTACT_WORDS, "no contact yet");
    assert.match(NAME, /data-business-line=""/);
    assert.match(NAME, /data-no-contact=""[\s\S]*?border-dashed[\s\S]*?\{NO_CONTACT_WORDS\}/);
    for (const [src, where] of [[PIPE, "Pipeline rows"], [CARD, "board cards"], [NEXT, "Next up"], [DUPS, "Duplicates"], [FLAG, "the duplicate pill"], [PICK, "the card picker"], [REVIEW, "Review rows"], [BATCH, "the people batch"]]) {
      assert.match(src, /<PersonName row=\{/, `${where} use PersonName`);
    }
    assert.match(PIPE, /aria-label=\{`Open \$\{personBusinessLine\(row\)\}`\}/);
  });

  it("P-4 the person gate speaks for itself in the move sheets", () => {
    assert.equal(personGateWords("Reaching out"), "Add the person you’re talking to before moving past Reaching out.");
    assert.equal(proofIntro("Lantern", { proof_missing: "person", contacted_label: "Reaching out" }), "Add the person you’re talking to before moving past Reaching out.");
    assert.equal(proofIntro("Lantern", { proof_missing: "first_touch", to_label: "Reaching out", proof_words: "a first touch" }),
      "Lantern can move to Reaching out once it has a first touch. Log it on the card, then move it.");
    assert.match(PIPE, /proofIntro\(move\.row\.name, \{ \.\.\.preview, contacted_label:/);
    assert.equal((OVERVIEW.match(/proofIntro\(/g) || []).length, 2, "both HostOverview sheets use it");
  });

  it("P-5 Work › Review: Host cards are people now", () => {
    assert.equal(peopleBatchButton({ label: "Host cards are people now", total: 10, done: 3 }), "Host cards are people now · 3 of 10");
    assert.equal(peopleRowWords({ kind: "renamed", old_name: "Lantern Rooftop Lounge" }), "Was “Lantern Rooftop Lounge”");
    assert.match(peopleRowWords({ kind: "unclear", contact_was: "info@x.test" }), /^No person found in “info@x\.test”/);
    assert.match(REVIEW, /<PeopleBatchButton tick=\{tick\} onPick=\{\(\) => go\(\{ batch: PEOPLE_BATCH/);
    assert.match(REVIEW, /query\.get\("batch"\) === PEOPLE_BATCH\s*\? <PeopleReviewBatch/);
    assert.match(BATCH, /data-people-confirm=\{r\.record_id\}[\s\S]*?>Confirm<\/button>/);
    assert.match(BATCH, />Confirm \{open\.length\} on this page<\/button>/);
    assert.match(BATCH, /data-people-fix-open=\{r\.record_id\}[\s\S]*?>Fix…<\/button>/);
    assert.match(BATCH, /data-people-use-title=""[\s\S]*?It’s \{row\.old_name\}/);
    assert.match(BATCH, /data-people-unknown=""[\s\S]*?Contact not known yet/);
    assert.match(BATCH, /q\?\.can_confirm/, "only a person sees Confirm and Fix");
  });

  it("P-6 + New on Hosts: their name, their business, contact not known yet", () => {
    assert.match(ADD, /label=\{isHosts \? \(values\.unknown \? "Business name" : "Their name"\) : "Name"\}/);
    assert.match(ADD, /if \(values\.unknown\) fields\.person_known = false;/);
    assert.match(ADD, /fields\.contact = name;/);
    assert.match(ADD, /data-add-unknown=""/);
    const found = { exact: { id: "a", name: "Femi", business_name: "Lantern Rooftop" }, similar: [] };
    assert.equal(personDuplicates(found, { name: "Femi", business: "Harmattan Club" }, nameKey).exact, null, "another business: a look-alike, not the same card");
    assert.equal(personDuplicates(found, { name: "Femi", business: "Harmattan Club" }, nameKey).similar[0].id, "a");
    assert.equal(personDuplicates(found, { name: "Femi", business: "lantern  rooftop" }, nameKey).exact.id, "a", "same person, same business");
    const coldFound = { exact: { id: "b", name: "Lantern Room", business_name: "Lantern Room" }, similar: [] };
    assert.equal(personDuplicates(coldFound, { name: "Lantern Room", unknown: true }, nameKey).exact.id, "b");
  });

  it("P-7 services call the M29 RPCs", () => {
    assert.match(SERVICE, /supabase\.rpc\("crm_record_set_person", \{ p_id: recordId, p_changes: changes \}\)/);
    assert.match(SERVICE, /supabase\.rpc\("crm_person_review_queue", \{ p_show: show, p_offset: offset, p_limit: limit \}\)/);
    assert.match(SERVICE, /supabase\.rpc\("crm_person_review_confirm", \{ p_records: recordIds \}\)/);
    assert.match(SERVICE, /supabase\.rpc\("crm_person_review_fix", \{ p_record: recordId, p_person: person \|\| null \}\)/);
  });
});
