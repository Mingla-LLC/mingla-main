// Issue #4847 M40 (Seth 13 Dec): a template loads into the composer and stays editable, with a way back.
//   T-1  choosing Setup request keeps the person's draft aside and loads the pack's words around one locked block
//   T-2  editing is seen (words, subject, headline); spacing, ids and empty blocks are not edits
//   T-3  back to None brings the draft back; edited template words ask once first (and only once confirmed switch)
//   T-4  Reset to the template's words; the locked block always has room to type on both sides
//   T-5  what a send carries: nothing when unchanged, else subject, headline, before and after (rich text only)
//   T-6  source pins: the card sheet and Send setup request share the composer, the pane and the locked block
//
// Run: node --test src/__tests__/issue4847_email_templates.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  blankDraft, DISCARD_WORDS, draftHasWords, isEdited, liveOverrides, resetTemplate, setupOverrides, splitDraft,
  startTemplates, switchTemplate, templateDraft, withSides,
} from "../lib/emailTemplateModel.js";
import { CARD_EMAIL_TEMPLATES, reminderHelp } from "../lib/setupModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const WORDS = {
  subject: "Let's get {business} live",
  headline: "Let's get {business} live",
  before: [{ type: "rich_text", html: "<p>Hi {first_name},</p>" }],
  button: "Open your setup page",
  after: [{ type: "rich_text", html: "<p>{owner_first_name}, Mingla</p>" }],
};
const mine = () => ({ subject: "Quick hello", headline: "", doc: [{ id: "m1", type: "rich_text", html: "<p>My own words</p>" }] });
const typeInto = (draft, i, html) => ({ ...draft, doc: draft.doc.map((b, j) => (j === i ? { ...b, html } : b)) });

describe("#4847 M40 email templates", () => {
  it("T-1 Setup request loads the pack's words around the locked setup link block, the draft kept aside", () => {
    const r = switchTemplate(startTemplates(), mine(), "setup_request", WORDS);
    assert.equal(r.ask, false);
    assert.equal(r.state.template, "setup_request");
    assert.deepEqual(r.state.own, mine(), "the person's draft is kept aside");
    assert.equal(r.draft.subject, WORDS.subject);
    assert.equal(r.draft.headline, WORDS.headline);
    assert.deepEqual(r.draft.doc.map((b) => b.type), ["rich_text", "locked", "rich_text"]);
    assert.equal(r.draft.doc[1].label, "Setup link and checklist — added for you");
    assert.ok(r.draft.doc.every((b) => b.id), "every block has an id");
    assert.deepEqual(CARD_EMAIL_TEMPLATES.map((t) => [t.id, t.kind]), [["setup_request", "setup"]]);
  });

  it("T-2 edits are seen; spacing, ids and empty blocks are not", () => {
    const { state, draft } = switchTemplate(startTemplates(), mine(), "setup_request", WORDS);
    assert.equal(isEdited(draft, state.base), false);
    assert.equal(isEdited({ ...draft, doc: [...draft.doc, { id: "x", type: "rich_text", html: "<p><br></p>" }] }, state.base), false);
    assert.equal(isEdited(typeInto(draft, 0, "<p>Hi  {first_name},</p>"), state.base), false, "spacing only");
    assert.equal(isEdited(typeInto(draft, 0, "<p>Hello {first_name}!</p>"), state.base), true);
    assert.equal(isEdited({ ...draft, subject: "New" }, state.base), true);
    assert.equal(isEdited({ ...draft, headline: "New" }, state.base), true);
  });

  it("T-3 back to None restores the draft; edited template words ask once first", () => {
    const one = switchTemplate(startTemplates(), mine(), "setup_request", WORDS);
    const clean = switchTemplate(one.state, one.draft, "");
    assert.equal(clean.ask, false);
    assert.equal(clean.state.template, "");
    assert.equal(clean.draft.subject, "Quick hello");
    assert.equal(clean.draft.doc[0].html, "<p>My own words</p>");
    assert.notEqual(clean.draft.doc[0].id, "m1", "fresh ids so the editor redraws it");

    const edited = typeInto(one.draft, 0, "<p>Hello there</p>");
    const asked = switchTemplate(one.state, edited, "");
    assert.equal(asked.ask, true);
    assert.equal(asked.state, one.state, "nothing changes until they answer");
    assert.equal(asked.draft, edited);
    assert.equal(DISCARD_WORDS, "Discard your changes to the template?");
    const confirmed = switchTemplate(one.state, edited, "", null, { confirmed: true });
    assert.equal(confirmed.ask, false);
    assert.equal(confirmed.draft.doc[0].html, "<p>My own words</p>");

    // None first with nothing written: a blank draft comes back.
    const fromBlank = switchTemplate(startTemplates(), blankDraft(), "setup_request", WORDS);
    assert.equal(switchTemplate(fromBlank.state, fromBlank.draft, "").draft.subject, "");
    // Picking the same template again changes nothing.
    assert.equal(switchTemplate(one.state, edited, "setup_request").draft, edited);
  });

  it("T-4 reset puts the template's words back; the locked block keeps room on both sides", () => {
    const one = switchTemplate(startTemplates(), mine(), "setup_request", WORDS);
    const back = resetTemplate(one.state);
    assert.equal(isEdited(back, one.state.base), false);
    assert.equal(resetTemplate(startTemplates()), null);
    const lock = one.draft.doc[1];
    assert.deepEqual(withSides([lock]).map((b) => b.type), ["rich_text", "locked", "rich_text"]);
    assert.deepEqual(templateDraft({ ...WORDS, before: [], after: [] }).doc.map((b) => b.type), ["rich_text", "locked", "rich_text"]);
  });

  it("T-5 a send carries nothing when unchanged, else the four parts split at the link (rich text only)", () => {
    const one = switchTemplate(startTemplates(), mine(), "setup_request", WORDS);
    assert.deepEqual(setupOverrides(one.draft, one.state.base), {});
    const edited = { ...typeInto(one.draft, 2, "<p>Speak soon</p>"), subject: "  A quick one  " };
    assert.deepEqual(setupOverrides(edited, one.state.base), {
      subject: "A quick one",
      headline: WORDS.headline,
      before: [{ type: "rich_text", html: "<p>Hi {first_name},</p>" }],
      after: [{ type: "rich_text", html: "<p>Speak soon</p>" }],
    });
    assert.equal("subject" in liveOverrides({ ...edited, subject: "" }, one.state.base), false, "an empty subject waits");
    assert.deepEqual(splitDraft([{ type: "rich_text", html: "<p>a</p>" }, { type: "divider" }]), { before: [{ type: "rich_text", html: "<p>a</p>" }], after: [] });
    assert.equal(draftHasWords(withSides([one.draft.doc[1]])), false);
    assert.equal(draftHasWords(one.draft.doc), true);
    assert.equal(reminderHelp({ days: [3, 7] }), "The reminders on day 3 and day 7 use the pack's own reminder words.");
  });

  it("T-6 both sheets share the composer, the preview pane and the locked block", () => {
    const card = read("components/work/CardEmailSheet.jsx");
    const setup = read("components/setup/SendSetupSheet.jsx");
    const editor = read("components/email/EmailBodyEditor.jsx");
    assert.match(editor, /block\.type === "locked"/);
    assert.match(editor, /block\.type !== "locked" && value\.length > 1/, "the locked block has no remove button");
    assert.match(editor, /\{!noDivider && <button type="button" title="Add divider"/);
    for (const src of [card, setup]) {
      assert.match(src, /<EmailPreviewPane /);
      // [TEST-MOD #4847 M44] the token menu shows what each short code reads on this card (setup link included).
      assert.match(src, /tokens=\{menu\} fallbacks/);
      assert.match(src, /SETUP_LINK_DEF/);
      assert.match(src, /noDivider/);
      assert.match(src, /Reset to the template's words/);
      assert.match(src, /DISCARD_WORDS/);
      assert.match(src, /withSides\(/);
      assert.match(src, /reminderHelp\(/);
    }
    assert.match(card, /<option value=\{NO_TEMPLATE\}>None, write it yourself<\/option>/);
    assert.match(card, /previewSetupRequest\(\{ recordId, packId: setup\?\.pack\?\.id, from: address/);
    assert.match(card, /has no published version yet/);
    assert.match(setup, /size="xl"/);
    assert.match(setup, /lg:grid-cols-\[minmax\(0,1fr\)_minmax\(0,1\.05fr\)\]/);
    assert.match(setup, /words: byEmail \? setupOverrides\(current\(document\), base\.draft\) : null/);
    assert.ok(!/#[0-9a-fA-F]{6}\b/.test(card + setup + read("components/work/EmailPreviewPane.jsx")), "design tokens only");
  });
});
