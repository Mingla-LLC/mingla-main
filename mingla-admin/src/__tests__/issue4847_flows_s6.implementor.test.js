// Issue #4847 S6 — Admin side of moving everything onto Flows.
//
//   S-1  the Flows switch row: off, who can switch it and that it needs Seth's go; nothing in Admin can turn it on
//   M-1  a moved form: its About you shows the form's own fields (read only), its pre-move form version cannot be
//        restored into the flow, and the list says visitors see the form until it is switched over
//   L-1  a form left as a form says why, in words
//   K-1  About you keys read both shapes (the builder's keys and the website's objects); a toggle keeps the shape
//   F-1  FormsPage.jsx is gone; #/forms addresses still redirect to Flows; tool forms keep their badge in the list;
//        the Google conversions card moved to Flows (admins)
//
// Run: node --test src/__tests__/issue4847_flows_s6.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detailKeys, movedFormFields, notMovedWords, switchWords } from "../lib/flowsModel.js";
import { redirectHash } from "../lib/adminRoutes.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (d.name === "__tests__" ? [] : walk(path.join(dir, d.name))) : [path.join(dir, d.name)]));

describe("#4847 S6 the Flows switch", () => {
  it("S-1 says off, who can switch it, and that it needs Seth's go", () => {
    const w = switchWords({ on: false, who: "Only Seth turns Flows on, after his walkthrough. An engineer then flips it with his go; nothing in Admin can.", moved: 12, made: 3, left: [{ key: "x" }] });
    assert.equal(w.title, "Flows switch: off");
    assert.match(w.body, /exactly as before/);
    assert.match(w.who, /Only Seth/);
    assert.equal(w.moved, "12 forms moved here, 3 new flows made, 1 left as forms.");
    assert.equal(switchWords(null), null);
    const page = read("pages/FlowsPage.jsx");
    assert.match(page, /data-flows-switch=\{read\.data\.switch\.on \? "on" : "off"\}/);
  });
  it("S-1 no code path in Admin writes the switch", () => {
    for (const f of walk(ROOT)) {
      if (!/\.(jsx?|tsx?)$/.test(f)) continue;
      const src = fs.readFileSync(f, "utf8");
      assert.doesNotMatch(src, /flows_runtime_on/, path.relative(ROOT, f));
      assert.doesNotMatch(src, /use_flow\s*:/, path.relative(ROOT, f));
    }
  });
});

describe("#4847 S6 moved forms", () => {
  const step = { id: "about_you", type: "details", form_fields: [{ key: "name", type: "name", label: "Your name", required: true }, { key: "what", type: "single", label: "What do you host?", required: false, options: ["A"] }] };
  it("M-1 About you shows the form's own fields, read only", () => {
    assert.equal(movedFormFields(step).length, 2);
    assert.equal(movedFormFields({ type: "details", fields: ["email"] }), null);
    const ed = read("components/flows/StepEditors.jsx");
    assert.match(ed, /data-moved-form-fields=""/);
    assert.match(ed, /It asks the same fields, in the same order and words, so nothing changes for visitors\./);
  });
  it("M-1 a pre-move form version is not restorable into the flow; the list says visitors see the form", () => {
    assert.match(read("components/flows/FlowTabs.jsx"), /v\.is_flow === false \? <span[^>]*data-form-version=""/);
    assert.match(read("pages/FlowsPage.jsx"), /f\.kind === "flow" && f\.moved && !f\.use_flow && <div[^>]*data-shown-as-form="">Visitors see the form until it is switched over/);
  });
  it("L-1 a form left as a form says why", () => {
    assert.equal(notMovedWords(["grades_inside_the_form", "email_not_required"]), "Not moved: it grades inside the form, its email is optional. It runs as today.");
    assert.equal(notMovedWords(["flow_check:calendar_missing"]), "Not moved: a flow check failed. It runs as today.");
    assert.equal(notMovedWords([]), null);
  });
  it("K-1 About you keys in both shapes; a toggle keeps the website's objects", () => {
    assert.deepEqual(detailKeys(["name", "email"]), ["name", "email"]);
    assert.deepEqual(detailKeys([{ key: "whatsapp", required: true }, { key: "email" }, null, 7]), ["whatsapp", "email"]);
    assert.match(read("components/flows/StepEditors.jsx"), /objects \? next\.map\(\(k\) => \(step\.fields \|\| \[\]\)\.find\(\(f\) => f && f\.key === k\) \|\| \{ key: k, required: true \}\) : next/);
  });
});

describe("#4847 S6 Forms is gone", () => {
  it("F-1 FormsPage.jsx is deleted and nothing imports it", () => {
    assert.equal(fs.existsSync(path.join(ROOT, "pages/FormsPage.jsx")), false);
    for (const f of walk(ROOT)) if (/\.(jsx?|tsx?)$/.test(f)) assert.doesNotMatch(fs.readFileSync(f, "utf8"), /pages\/FormsPage|from "\.\/FormsPage"/, f);
  });
  it("F-1 the old #/forms addresses still land in Flows", () => {
    assert.match(redirectHash("#/forms") || "", /^#\/flows/);
    assert.match(redirectHash("#/forms?tab=unfinished") || "", /^#\/flows.*responses/);
  });
  it("F-1 tool forms keep their badge; the Google conversions card is on Flows for admins", () => {
    const page = read("pages/FlowsPage.jsx");
    assert.match(page, /isToolForm\(f\) \? <span[^>]*data-tool-form-badge=""/);
    assert.match(page, /\{read\.data\?\.is_admin && <GoogleConversionsCard \/>\}/);
  });
});
