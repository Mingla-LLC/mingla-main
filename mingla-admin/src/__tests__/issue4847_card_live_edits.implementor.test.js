// Issue #4847 — the host card edits made live with Seth on 12 Dec, pinned in source (CI has no browser).
//
//   L-1  the Calls box is gone (calls live in the Log above it)
//   L-2  Call, WhatsApp and Email are icons in the card header (tel:, wa.me in a new tab, the card email sheet)
//   L-3  Next step follows the stage: call, demo, get them live, check in; none when lost
//   L-4  Tasks and plans: one section, the plan under the add-task line
//   L-5  Contacts, then Brands / Offerings / Venues / Library tabs, sit at the top of the card under the header
//   L-6  the review box on a Work card shows only in review or after a send back
//
// Run: node --test src/__tests__/issue4847_card_live_edits.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PANEL = read("components/crm/RecordPanel.jsx");
const OVERVIEW = read("components/work/HostOverview.jsx");

describe("#4847 host card live edits (12 Dec)", () => {
  it("L-1 no Calls box on the card", () => {
    assert.doesNotMatch(PANEL, /CallsSection/);
    assert.doesNotMatch(PANEL, /data-record-section="calls"/);
  });

  it("L-2 Call, WhatsApp and Email are header icons", () => {
    assert.match(PANEL, /<HeaderContactIcons record=\{record\}/);
    assert.match(OVERVIEW, /export function HeaderContactIcons/);
    assert.match(OVERVIEW, /href=\{`tel:\$\{digits\}`\} data-contact-icon="call"/);
    // [TEST-MOD #4847 M48] WhatsApp opens Admin's New message (Send from: Mingla US or Mingla Nigeria), not wa.me.
    assert.match(OVERVIEW, /href=\{newMessageHash\(digits, record\.id\)\} data-contact-icon="whatsapp"/);
    assert.match(OVERVIEW, /data-contact-icon="email"[^>]*onClick=\{\(\) => setMail\(email\)\}/);
  });

  it("L-3 Next step follows the stage", () => {
    const body = OVERVIEW.slice(OVERVIEW.indexOf("function nextStepMode"), OVERVIEW.indexOf("const NEXT_STEP"));
    const nextStepMode = new Function(`${body}; return nextStepMode;`)();
    assert.equal(nextStepMode("lost"), "none");
    assert.equal(nextStepMode("meeting"), "demo");
    assert.equal(nextStepMode("onboarded"), "onboard");
    assert.equal(nextStepMode("live"), "live");
    assert.equal(nextStepMode("demo_held"), "followup");
    assert.equal(nextStepMode("setup"), "setup");
    for (const st of ["prospect", "contacted", "replied"]) assert.equal(nextStepMode(st), "call");
    for (const k of ["call", "demo", "followup", "setup", "onboard", "live"]) assert.match(OVERVIEW, new RegExp(`\\n  ${k}: \\{ title: "`));
    assert.match(OVERVIEW, /const mode = nextStepMode\(record\.stage\)/);
  });

  it("L-4 Tasks and plans is one section", () => {
    assert.match(read("components/crm/HostToDoSection.jsx"), /\{plan \? "Tasks and plans" : "Tasks"\}/);
  });

  it("L-5 Contacts and the Brands tabs come before the Overview", () => {
    const contacts = PANEL.indexOf("<HostContacts record={record}");
    const brands = PANEL.indexOf("<HostBrandsOfferings record={record}");
    const overview = PANEL.indexOf("<HostOverview record={record}");
    assert.ok(contacts > 0 && contacts < brands && brands < overview, "Contacts, then Brands, then Overview");
    assert.match(read("components/crm/HostBrandsOfferings.jsx"), /Library/);
  });

  it("L-6 the review box shows only in review or after a send back", () => {
    assert.match(read("components/ops/WorkDetail.jsx"), /!card\.archived && !closed && \(card\.review \|\| card\.sent_back\) && \(/);
  });
});
