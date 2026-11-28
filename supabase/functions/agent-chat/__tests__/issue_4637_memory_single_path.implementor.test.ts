// MINGLA-INVARIANT: I-ARI-W1-MEMORY-SINGLE-PATH | issue #4637 | Reversible Ari-owned state runs inline with the caller's JWT in the single-call path, writes a tool receipt, names the saved note in owner copy, and never creates a confirmation proposal.

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariInlineStateReply,
  ariInlineStateStructuredData,
} from "../../_shared/ariInlineState.ts";
import { ToolError } from "../../_shared/agentToolHelpers.ts";
import { rememberNoteArgs } from "../../_shared/ariMemory.ts";

Deno.test("#4637 single-path memory reply names the note and emits memory_saved", () => {
  const args = {
    scope: "brand",
    kind: "preference",
    text: "  Use the rooftop entrance for every evening event  ",
    brand_id: "brand-1",
  };
  assertEquals(
    ariInlineStateReply("remember_note", args, "Harmattan Club"),
    "Noted for Harmattan Club: Use the rooftop entrance for every evening event.",
  );
  assertEquals(
    ariInlineStateStructuredData("remember_note", args, { id: "note-1" }),
    {
      memory_saved: {
        scope: "brand",
        brand_id: "brand-1",
        note_id: "note-1",
      },
    },
  );
  assertEquals(
    ariInlineStateReply("remember_note", {
      scope: "user",
      kind: "correction",
      text: "Spell my name Adaeze",
    }),
    "Noted for you: Spell my name Adaeze.",
  );
});

Deno.test("#4637 single-path memory refuses PII before persistence", () => {
  const error = assertThrows(
    () =>
      rememberNoteArgs({
        scope: "user",
        kind: "fact",
        text: "My email is ada@example.test",
      }),
    ToolError,
  );
  assertEquals(error.code, "MEMORY_SENSITIVE");
});

Deno.test("#4637 single-call state uses caller scope and no confirmation card", async () => {
  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  for (
    const tool of [
      "remember_note",
      "forget_memory_note",
      "update_onboarding_plan",
      "record_brand_context_finding",
    ]
  ) {
    assertStringIncludes(source, `"${tool}"`);
  }
  const start = source.indexOf("#4637 W1 memory: the single-call path");
  const end = source.indexOf("// For READ-ONLY tools", start);
  assert(start > 0 && end > start);
  const lane = source.slice(start, end);
  assertStringIncludes(lane, "w1Memory.on");
  assertStringIncludes(lane, "userClient,");
  assertStringIncludes(lane, '"append_agent_chat_tool_result"');
  assertStringIncludes(lane, "ariInlineStateReply(");
  assertStringIncludes(lane, "ariInlineStateStructuredData(");
  assertStringIncludes(lane, "commitTextTurn({");
  assertEquals(lane.includes("commitPendingTurn("), false);
  assertEquals(lane.includes("agent_pending_actions"), false);
});
