// #4764 tester adversarial (uncommitted): edges the implementor's suite does
// not cover. Pure helpers only; no network, no model.

import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  continuationFallbackText,
  continuationToolSet,
  CREATE_ESSENTIALS_COPY as C,
  createEssentialsQuestion,
  safeRefusalReason,
  titleIsGrounded,
} from "../agentCreateEssentials.ts";
import { geminiErrorSummary } from "../agentGemini.ts";
import { validateAgentToolArgsBeforeAuthorization } from "../agentToolAuthorization.ts";
import { ToolError } from "../agentToolHelpers.ts";

const WHICH_EVENT = "Which event should I use for this change?";
const ALL_WRITES = [
  "create_event",
  "create_rsvp",
  "create_experience",
  "create_trip",
  "create_venue",
  "update_event",
  "upsert_ticket_tier",
  "set_refund_policy",
  "create_discount_code",
  "send_blast",
  "update_brand",
];

Deno.test("adv: no brand events (false) or unknown (null) never yields 'Which event'", () => {
  for (const name of ALL_WRITES) {
    for (const has of [false, null] as const) {
      const text = continuationFallbackText([name], has);
      assert(text !== WHICH_EVENT, `${name}/${has} said Which event`);
    }
  }
  // Every create, whatever the events flag, never asks which event.
  for (const name of ["create_event", "create_rsvp", "create_trip", "create_experience"]) {
    for (const has of [true, false, null] as const) {
      assert(continuationFallbackText([name], has) !== WHICH_EVENT);
    }
  }
  // Mixed batch: a create wins over an edit.
  assertEquals(continuationFallbackText(["update_event", "create_rsvp"], true), C.C4);
  // Empty write list is the plain line, never a question about events.
  assertEquals(continuationFallbackText([], true), C.C8);
});

Deno.test("adv: grounded names the host plainly gave pass (no needless C1)", () => {
  const cases: Array<[string, string]> = [
    ["Create Sundown Sessions on 19 December", "Sundown Sessions"],
    ["an RSVP called tolu's birthday for friday", "Tolu's Birthday"],
    ["call it  JAZZ   night!", "Jazz Night"],
    ["Free RSVP for Lagos Book Club on the 20th", "Lagos Book Club"],
  ];
  for (const [owner, title] of cases) {
    assert(titleIsGrounded(title, [owner]), `${title} should be grounded in "${owner}"`);
  }
});

Deno.test("adv: invented or generic names never pass", () => {
  assert(!titleIsGrounded("Free Event", ["A free event"]));
  assert(!titleIsGrounded("My First Party", ["my first party please"]));
  assert(!titleIsGrounded("Untitled", ["untitled"]));
  assert(!titleIsGrounded("", ["anything"]));
  assert(!titleIsGrounded("   ", ["anything"]));
  assert(!titleIsGrounded(42 as unknown, ["42"]));
  // A substring inside a word is not a name ("Jazz" inside "Jazzy").
  assert(!titleIsGrounded("Jazz", ["a jazzy night"]));
  // #4764 F4 (rework): a reordering of the host's own words is now grounded
  // (see issue_4764_name_and_logs.implementor.test.ts); a name built only from
  // date words still asks.
  assert(!titleIsGrounded("Friday Social", ["a free event on friday"]));
});

Deno.test("adv: RSVP date via stated values; event multi_date skips the end-time ask", () => {
  assertEquals(
    createEssentialsQuestion("create_rsvp", { title: "Book Club" }, ["Book Club"], {
      date: "2026-12-19",
    }),
    null,
  );
  assertEquals(
    createEssentialsQuestion("create_rsvp", { title: "Book Club" }, ["Book Club"]),
    C.C2,
  );
  assertEquals(
    createEssentialsQuestion(
      "create_event",
      {
        title: "Book Club",
        when_mode: "multi_date",
        multi_dates: [{ date: "2026-12-19", start_time: "18:00", end_time: "20:00" }],
      },
      ["Book Club"],
    ),
    null,
  );
  // Non-create tools are never asked.
  for (const name of ["update_event", "create_trip", "upsert_ticket_tier"]) {
    assertEquals(createEssentialsQuestion(name, {}, []), null);
  }
  // Null args do not crash and ask for the name.
  assertEquals(createEssentialsQuestion("create_event", null, []), C.C1);
});

Deno.test("adv: refusal reason never carries values, emails, URLs or digits", () => {
  const raw =
    'Event "Sundown Sessions" for host@example.com at https://x.test/e/123 needs 5 tiers “VIP” and \'Early\'';
  const reason = safeRefusalReason(raw);
  for (const leak of ["Sundown", "host@", "example.com", "https", "123", "VIP", "Early", "5"]) {
    assert(!reason.includes(leak), `leaked ${leak}: ${reason}`);
  }
  assert(reason.length <= 120);
  // #4764 F5 (rework): unknown words are dropped, so free text logs nothing.
  assert(safeRefusalReason("x".repeat(500)).length <= 120);
  assert(safeRefusalReason("RPC_FAILED " + "a_b ".repeat(100)).length <= 120);
  assertEquals(safeRefusalReason(undefined), "");
  assertEquals(
    safeRefusalReason("tickets[0].capacity is required"),
    "tickets[#].capacity is required",
  );
});

Deno.test("adv: gemini summary is bounded and never echoes a non-error body", () => {
  assertEquals(geminiErrorSummary(undefined), {});
  assertEquals(geminiErrorSummary(""), {});
  assertEquals(geminiErrorSummary('{"candidates":[]}'), {});
  const long = JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "m".repeat(900) } });
  const out = geminiErrorSummary(long);
  assertEquals(out.status, "INVALID_ARGUMENT");
  assertEquals(out.message?.length, 200);
  // Truncated body (cut at 500) still yields bounded fields.
  const cut = geminiErrorSummary(long.slice(0, 500));
  assertEquals(cut.status, "INVALID_ARGUMENT");
  assert((cut.message ?? "").length <= 200);
});

Deno.test("adv: continuation tool set never allows a read to be called", () => {
  const writes = [{ name: "create_rsvp" }];
  const contents = [
    { role: "model", parts: [{ functionCall: { name: "get_operator_snapshot", args: {} } }] },
    { role: "user", parts: [{ functionResponse: { name: "get_operator_snapshot", response: {} } }] },
    { role: "model", parts: [{ functionCall: { name: "ghost_tool", args: {} } }] },
  ];
  const set = continuationToolSet(writes, contents, (name) =>
    name === "ghost_tool" ? null : { name }
  );
  assert(set);
  assertEquals(set.allowedFunctionNames, ["create_rsvp"]);
  assertEquals(set.tools.map((t) => t.name), ["create_rsvp", "get_operator_snapshot"]);
  for (const allowed of set.allowedFunctionNames) {
    assert(set.tools.some((t) => t.name === allowed));
  }
});

Deno.test("adv: nullable-required relaxation does not let undefined or non-nullable null through", () => {
  const tool = {
    name: "probe",
    parameters: {
      type: "object",
      properties: {
        tier: {
          type: "object",
          required: ["capacity", "name"],
          properties: {
            capacity: { type: "integer", nullable: true },
            name: { type: "string" },
          },
        },
      },
    },
  } as never;
  // null capacity (unlimited) passes.
  validateAgentToolArgsBeforeAuthorization(tool, { tier: { capacity: null, name: "GA" } });
  // missing capacity still refused.
  const e1 = assertThrows(() =>
    validateAgentToolArgsBeforeAuthorization(tool, { tier: { name: "GA" } })
  );
  assert(e1 instanceof ToolError && e1.code === "INVALID_ARGS");
  // null name (not nullable) still refused.
  const e2 = assertThrows(() =>
    validateAgentToolArgsBeforeAuthorization(tool, { tier: { capacity: 10, name: null } })
  );
  assert(e2 instanceof ToolError && e2.code === "INVALID_ARGS");
});
