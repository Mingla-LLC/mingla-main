// MINGLA-INVARIANT: I-ARI-ACTIVITY-DETAIL-OWNER-SAFE | issue #4637 | Activity detail is a bounded closed-copy object and durable work trails contain only the last eight real read/research/verify steps.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariApprovedActionDetail,
  ariWorkTrailForAttempt,
  clearAriActivityTrail,
  finishAriActivityStep,
  rememberAriActivityStep,
  safeAriActivityDetail,
} from "../../_shared/ariActivityDetail.ts";
import {
  READ_TOOL_ACTIVITY,
  readToolActivity,
} from "../../_shared/ariPresentation/activityLabels.ts";
import { READ_ONLY_TOOL_NAMES } from "../../_shared/agentTools.ts";

Deno.test("#4637 every registered read has owner-safe activity copy", () => {
  for (const name of READ_ONLY_TOOL_NAMES) {
    const activity = readToolActivity(name);
    assert(activity, name);
    assert(!activity.label.includes(name), `${name} leaked into owner copy`);
  }
  assert(Object.keys(READ_TOOL_ACTIVITY).length >= READ_ONLY_TOOL_NAMES.size);
  assert(readToolActivity("manage_support_inbox"));
  assert(readToolActivity("manage_venue_gallery"));
});

Deno.test("#4637 detail rejects identifiers and raw internal labels", () => {
  assertEquals(
    safeAriActivityDetail({
      v: 1,
      step_key: "read",
      label_key: "checking_settings",
      label: "Checking 46370000-0000-4000-8000-000000000001",
    }),
    null,
  );
  assertEquals(
    safeAriActivityDetail({
      v: 1,
      step_key: "read",
      label_key: "checking_settings",
      label: "LIST_EVENTS",
    }),
    null,
  );
  assertEquals(
    safeAriActivityDetail({
      v: 1,
      step_key: "read",
      label_key: "checking_settings",
      label: "Checking your records",
    })?.label,
    "Checking your records",
  );
});

Deno.test("#4637 approved actions use card-style owner copy", () => {
  const detail = ariApprovedActionDetail("create_discount");
  assertEquals(detail?.step_key, "card");
  assertEquals(detail?.label_key, "preparing_card");
  assert(detail?.label.startsWith("Working on "));
  assert(!detail?.label.includes("create_discount"));
});

Deno.test("#4637 durable work trail keeps eight real steps", () => {
  const attempt = crypto.randomUUID();
  clearAriActivityTrail(attempt);
  rememberAriActivityStep(attempt, {
    v: 1,
    step_key: "plan",
    label_key: "planning",
    label: "Planning the next step",
  });
  for (let index = 0; index < 10; index += 1) {
    rememberAriActivityStep(attempt, {
      v: 1,
      step_key: "read",
      label_key: "checking_settings",
      label: `Checking record ${index + 1}`,
    });
  }
  finishAriActivityStep(attempt, "checking_settings", "empty");
  const trail = ariWorkTrailForAttempt(attempt, 4_321);
  assertEquals(trail?.checked_count, 8);
  assertEquals(trail?.steps.length, 8);
  assertEquals(trail?.steps.at(-1)?.outcome, "empty");
  assertEquals(trail?.elapsed_ms, 4_321);
  clearAriActivityTrail(attempt);
});

Deno.test("#4637 duplicate labels finish the newest unfinished real step", () => {
  const attempt = crypto.randomUUID();
  const detail = {
    v: 1 as const,
    step_key: "read",
    label_key: "checking_settings",
    label: "Checking your records",
  };
  rememberAriActivityStep(attempt, detail);
  rememberAriActivityStep(attempt, detail);
  finishAriActivityStep(attempt, "checking_settings", "failed");
  finishAriActivityStep(attempt, "checking_settings", "empty");
  assertEquals(
    ariWorkTrailForAttempt(attempt, 1)?.steps.map((step) => step.outcome),
    ["empty", "failed"],
  );
  clearAriActivityTrail(attempt);
});

Deno.test("#4637 indexed parallel labels retain their own outcomes", () => {
  const attempt = crypto.randomUUID();
  for (const index of [1, 2]) {
    rememberAriActivityStep(attempt, {
      v: 1,
      step_key: "read",
      label_key: "checking_settings",
      label: "Checking your records",
      index,
      total: 2,
    });
  }
  finishAriActivityStep(attempt, "checking_settings", "ok", 1);
  finishAriActivityStep(attempt, "checking_settings", "failed", 2);
  assertEquals(
    ariWorkTrailForAttempt(attempt, 1)?.steps.map((step) => step.outcome),
    ["ok", "failed"],
  );
  clearAriActivityTrail(attempt);
});
