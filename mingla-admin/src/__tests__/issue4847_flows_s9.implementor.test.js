// Issue #4847 S9 - About you's fields in ONE shape, from Admin to the page.
//
//   A-1  every field the builder offers is written as an object { key, required } whose key the server's public projection (M57)
//        keeps and the website page reads: whatsapp, email, name, business, city, social
//   A-2  a draft saved in the older shape (plain keys, "brand") reads the same here, and is written back in the one shape
//   A-3  the builder's checkboxes are exactly those keys, and the editor writes through toggleDetailField
//   A-4  the live preview, the new-step default and the step summary use the same keys
//   B-1  every shared button is one line (nowrap), and names in the lists truncate with their full name in a tooltip
//
// The page side of the contract is in mingla-marketing/lib/__tests__/issue-4847-flows-s9.implementor.test.mjs; the server side
// in supabase/migrations/__tests__/issue_4847_flows_field_shape.implementor.pg17.test.sql.
// Run: node --test src/__tests__/issue4847_flows_s9.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DETAILS_KEYS, blankStep, detailKeys, normalizeDetailFields, previewDefFromFlow, stepSummary, toggleDetailField } from "../lib/flowsModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const REPO = path.resolve(ROOT, "../..");
const m57 = fs.readFileSync(path.join(REPO, "supabase/migrations/20290208104847_issue_4847_m57_flows_field_shape.sql"), "utf8");
const serverKeys = [...m57.match(/WHERE r\.k IN \(([^)]*)\)/)[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
const siteModel = fs.readFileSync(path.join(REPO, "mingla-marketing/lib/flows/model.ts"), "utf8");
const siteKeys = [...siteModel.match(/export const DETAILS_KEYS[^=]*= \[([^\]]*)\]/)[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
const OFFERED = [...read("components/flows/StepEditors.jsx").match(/const FIELD_CHOICES = \[([\s\S]*?)\];/)[1].matchAll(/key: "([a-z]+)"/g)].map((m) => m[1]);

describe("#4847 S9 About you's fields, one shape", () => {
  it("A-1 each field the builder offers is written as { key, required } with a key the server keeps and the page reads", () => {
    assert.deepEqual([...OFFERED].sort(), [...DETAILS_KEYS].sort(), "the checkboxes are the shared keys");
    assert.deepEqual([...serverKeys].sort(), [...DETAILS_KEYS].sort(), "the server projection keeps exactly these keys");
    assert.deepEqual([...siteKeys].sort(), [...DETAILS_KEYS].sort(), "the website reads exactly these keys");
    for (const key of OFFERED) {
      const written = toggleDetailField([], key);
      assert.deepEqual(written.map((f) => f.key), [key], `${key} is written as itself`);
      assert.equal(typeof written[0].required, "boolean", `${key} carries required`);
      assert.ok(serverKeys.includes(written[0].key), `the server keeps ${key}`);
    }
    assert.ok(OFFERED.includes("city") && OFFERED.includes("business") && !OFFERED.includes("brand"), "city and business, never brand");
  });

  it("A-1b a toggle off removes only that field; the others keep their required and label", () => {
    const now = [{ key: "email", required: true, label: "Email for the receipt" }, { key: "city", required: true }, { key: "name", required: false }];
    assert.deepEqual(toggleDetailField(now, "city"), [{ key: "email", required: true, label: "Email for the receipt" }, { key: "name", required: false }]);
    assert.deepEqual(toggleDetailField(now, "social").map((f) => f.key), ["email", "city", "name", "social"]);
  });

  it("A-2 the older shape reads the same and is written back as objects", () => {
    const old = ["name", "whatsapp", "email", "city", "brand"];
    assert.deepEqual(detailKeys(old), ["name", "whatsapp", "email", "city", "business"]);
    assert.deepEqual(normalizeDetailFields(old), [
      { key: "name", required: true }, { key: "whatsapp", required: true }, { key: "email", required: true }, { key: "city", required: false }, { key: "business", required: false },
    ]);
    assert.deepEqual(toggleDetailField(old, "social").map((f) => f.key), ["name", "whatsapp", "email", "city", "business", "social"]);
    assert.ok(toggleDetailField(old, "social").every((f) => typeof f === "object"), "no plain key is left in the saved step");
    assert.deepEqual(normalizeDetailFields(["brand", { key: "business", required: true }, "phone", null, 7]), [{ key: "business", required: false }], "first wins, unknown dropped");
  });

  it("A-3 the editor writes through toggleDetailField and no longer holds its own shape", () => {
    const ed = read("components/flows/StepEditors.jsx");
    assert.match(ed, /onPatch\(\{ fields: toggleDetailField\(step\.fields, key\) \}\)/);
    assert.doesNotMatch(ed, /key: "brand"|"brand"/);
  });

  it("A-4 the new-step default, the preview and the summary use the same keys", () => {
    const step = blankStep({ steps: [] }, "details");
    assert.deepEqual(step.fields, [{ key: "name", required: true }, { key: "whatsapp", required: true }, { key: "email", required: true }]);
    const draft = { steps: [{ id: "about_you", type: "details", fields: [{ key: "email", required: true }, { key: "city", required: false }, "brand"] }] };
    const def = previewDefFromFlow(draft, "host");
    assert.deepEqual(def.fields.map((f) => f.key), ["email", "city", "business"]);
    assert.match(stepSummary(draft.steps[0]), /^3 fields/);
  });
});

describe("#4847 S9 every button is one line", () => {
  it("B-1 the shared Button, back links and popover triggers do not wrap", () => {
    assert.match(read("components/ui/Button.jsx"), /"inline-flex max-w-full items-center justify-center overflow-hidden whitespace-nowrap /);
    assert.match(read("components/ui/PageHeader.jsx"), /whitespace-nowrap/);
    assert.match(read("components/ui/WorkspacePanels.jsx"), /whitespace-nowrap/);
    assert.match(read("components/ops/Popover.jsx"), /className=\{`whitespace-nowrap /);
    assert.match(fs.readFileSync(path.join(REPO, "packages/calendar-web/src/calendar.css"), "utf8"), /\.mc-input__button > span \{[^}]*white-space: nowrap/);
  });
  it("B-2 names in the Flows list and the Responses table truncate and keep the full name as a tooltip", () => {
    const list = read("pages/FlowsPage.jsx");
    assert.equal((list.match(/title=\{[fr]\.name\}[^\n]*block max-w-\[26ch\] truncate/g) || []).length, 2);
    assert.match(read("components/flows/ResponsesTab.jsx"), /title=\{responseWho\(r\)\}[^\n]*block max-w-\[26ch\] truncate/);
  });
});
