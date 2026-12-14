// #4847 P3 (M6, design v21 S23.8, S23.9, S23.11, S23.17): the builder model for
// card automations. The flow model is bundled from its real source.
//
//   - A card automation offers the task step (Next up for the owner) and From the
//     card's owner; a form automation keeps its own steps and senders.
//   - A new task step has the shape automation_validate_flow accepts.
//   - "They reply" is a real stop now: on unless turned off.
//   - What starts a card automation: stage entered, grade set, call outcome.
//
// FAILS-ON-REVERT: before P3 there is no CARD_STEP_TYPES / CARD_FROM_OPTIONS /
// TRIGGER_KINDS, newStep("task") throws, and normalizeStops forces replied off.
//
// Run: node --test src/__tests__/issue4847_automations_builder.implementor.test.js (from mingla-admin).
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHarness } from "./support/issue4452Harness.js";

let F;

describe("#4847 card automation builder model", () => {
  before(async () => {
    F = await buildHarness(`export * from "../../lib/flowModel.js";`, { name: "issue4847-flow" });
  });
  it("a card automation adds the owner's task step; forms keep theirs", () => {
    assert.deepEqual(F.CARD_STEP_TYPES.map((s) => s.type), ["email", "team", "wait", "branch", "stage", "task"]);
    assert.ok(!F.STEP_TYPES.some((s) => s.type === "task"), "forms_validate_flow refuses a task step");
  });
  it("From can be the card's owner (first), on card automations only", () => {
    assert.equal(F.CARD_FROM_OPTIONS[0].id, "owner");
    assert.ok(!F.FROM_OPTIONS.some((o) => o.id === "owner"));
  });
  it("a new task step is what the server accepts (name, title, verb, due_hours 0 to 720)", () => {
    const t = F.newStep("task", { steps: [] });
    assert.equal(t.type, "task");
    assert.match(t.id, /^[a-z0-9_-]{2,40}$/);
    assert.ok(t.name.length >= 1 && t.name.length <= 60);
    assert.ok(t.title.length >= 1 && t.title.length <= 120);
    assert.ok(F.TASK_VERBS.some((v) => v.id === t.verb));
    assert.ok(Number.isInteger(t.due_hours) && t.due_hours >= 0 && t.due_hours <= 720);
    assert.equal(F.stepTitle(t), "Call them");
    assert.equal(F.stepSub(t, {}), "In the owner's Next up, due in 24 h");
  });
  it("they reply is a real stop, on unless turned off; unsubscribe is always on", () => {
    assert.deepEqual(F.normalizeStops(null), { booked: true, replied: true, unsub: true, stage: true });
    assert.equal(F.normalizeStops({ replied: false }).replied, false);
    assert.equal(F.normalizeStops({ unsub: false }).unsub, true);
    const replied = F.STOP_RULES.find((r) => r.id === "replied");
    assert.equal(Boolean(replied.locked || replied.soon), false);
  });
  it("what starts a card automation (S23.8)", () => {
    assert.deepEqual(F.TRIGGER_KINDS.map((t) => t.id), ["stage_entered", "grade_set", "call_outcome"]);
  });
});
