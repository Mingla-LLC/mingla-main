// #4764: a guest-roster invitation runs its own execute; a roster reminder
// still runs the #4134-checked execute; everything else is unchanged.
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { executionRpcFor } from "./index.ts";

Deno.test("#4764 a guest-roster invitation runs biz_execute_guest_roster_invitation_group", () => {
  assertEquals(
    executionRpcFor("invitation", { kind: "resolved_brand_people_v1", source: "guest_roster_actions" }),
    "biz_execute_guest_roster_invitation_group",
  );
});

Deno.test("#4764 a guest-roster reminder still runs biz_execute_guest_roster_send_group", () => {
  assertEquals(
    executionRpcFor("reminder", { kind: "resolved_brand_people_v1", source: "guest_roster_actions" }),
    "biz_execute_guest_roster_send_group",
  );
});

Deno.test("#4764 a wizard or Blast invitation and a retry keep their executes", () => {
  assertEquals(executionRpcFor("invitation", { kind: "invited_people" }), "biz_execute_offering_send_group");
  assertEquals(executionRpcFor("reminder", { kind: "all_brand_people" }), "biz_execute_offering_send_group");
  assertEquals(executionRpcFor("retry_delivery", { kind: "failed_attempts_v1", source: "guest_roster_actions" }),
    "biz_execute_offering_delivery_retry");
});
