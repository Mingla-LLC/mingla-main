// #4847 S6 — a form moved to Flows is answered as the form until its flow is in use (flows_submit_mode).
// FAILS-ON-REVERT: with servedKind returning "flow" for every flow row, MF-1 fails (a moved form's visitors get 409 use_flow).
import { assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { servedKind } from "./submit.ts";

Deno.test("MF-1 a moved form whose flow is not in use is answered as the form", () => {
  assertEquals(servedKind("flow", "form"), "form");
});
Deno.test("MF-2 a flow in use, or a flow that never was a form, is answered as a flow", () => {
  assertEquals(servedKind("flow", "flow"), "flow");
  assertEquals(servedKind("flow", null), "flow");
});
Deno.test("MF-3 a form is a form whatever the mode says", () => {
  assertEquals(servedKind("form", "flow"), "form");
  assertEquals(servedKind(undefined, "flow"), "form");
});
