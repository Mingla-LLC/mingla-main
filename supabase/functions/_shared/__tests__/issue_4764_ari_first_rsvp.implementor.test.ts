// MINGLA-INVARIANT: I-4764-CREATE-ASKS-ESSENTIALS | issue #4764 | A create_event / create_rsvp card never carries a name the host did not give or a missing date; Ari asks (C1-C3) first.
// MINGLA-INVARIANT: I-4764-HONEST-CONTINUATION-FALLBACK | issue #4764 | A failed forced-write continuation never answers a create with "Which event should I use for this change?".

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  continuationFallbackText,
  continuationToolSet,
  CREATE_ESSENTIALS_COPY as C,
  createEssentialsQuestion,
  FLOW_START_UNAVAILABLE_TEXT,
  flowStartUnavailableReason,
  flowStartUnavailableText,
  functionCallNamesIn,
  safeRefusalReason,
} from "../agentCreateEssentials.ts";
import { geminiErrorSummary } from "../agentGemini.ts";
import {
  currentAriTurnRefusal,
  noteAriTurnRefusal,
  runWithAriRequest,
} from "../agentReliabilityHttp.ts";
import {
  OWNER_SPOKEN_REFUSAL_CODES,
  validateAgentToolArgsBeforeAuthorization,
} from "../agentToolAuthorization.ts";
import { AGENT_TOOLS } from "../agentTools.ts";
import { ARI_INTENT_READ_SYSTEM_PROMPT } from "../ariIntentRead.ts";
import { firstRunContextBlock } from "../agentSystemPrompt.ts";
import { ToolError } from "../agentToolHelpers.ts";

// ── W2.1 create essentials ───────────────────────────────────────────────

Deno.test("#4764 W2.1 R1: an invented 'Free RSVP' title asks C1", () => {
  assertEquals(
    createEssentialsQuestion("create_rsvp", {
      title: "Free RSVP",
      timezone: "America/New_York",
      format: "in_person",
    }, ["A free RSVP"]),
    C.C1,
  );
  assertEquals(
    createEssentialsQuestion("create_rsvp", { title: "Free RSVP Event" }, [
      "A free RSVP",
    ]),
    C.C1,
  );
});

Deno.test("#4764 W2.1 R2: a dated create with no name asks C1", () => {
  const owner = ["Create a free event for Saturday December 19"];
  assertEquals(
    createEssentialsQuestion("create_event", {
      when_mode: "single",
      visibility: "public",
      start_at: "2026-12-19T20:00:00Z",
    }, owner),
    C.C1,
  );
  assertEquals(
    createEssentialsQuestion("create_event", {
      title: "Free Event",
      when_mode: "single",
      visibility: "public",
    }, owner),
    C.C1,
  );
});

Deno.test("#4764 W2.1 a name the host gave passes; a name never said asks", () => {
  assertEquals(
    createEssentialsQuestion("create_rsvp", {
      title: "Jazz Night",
      date: "2026-12-19",
    }, ["Free RSVP called jazz night on Dec 19"]),
    null,
  );
  assertEquals(
    createEssentialsQuestion("create_rsvp", {
      title: "Jazz Night",
      date: "2026-12-19",
    }, ["A free RSVP"]),
    C.C1,
  );
  // The intent read's stated title also grounds it.
  assertEquals(
    createEssentialsQuestion(
      "create_rsvp",
      { title: "Jazz Night", date: "2026-12-19" },
      ["yes that one"],
      { title: "jazz night" },
    ),
    null,
  );
});

Deno.test("#4764 W2.1 name known, no date asks C2; start without end asks C3", () => {
  assertEquals(
    createEssentialsQuestion("create_rsvp", { title: "Jazz Night" }, [
      "RSVP for Jazz Night",
    ]),
    C.C2,
  );
  assertEquals(
    createEssentialsQuestion("create_event", {
      title: "Jazz Night",
      when_mode: "single",
      visibility: "public",
      start_at: "2026-12-19T20:00:00Z",
    }, ["Jazz Night on the 19th at 8pm"]),
    C.C3,
  );
  assertEquals(
    createEssentialsQuestion("create_event", {
      title: "Jazz Night",
      when_mode: "single",
      visibility: "public",
      start_at: "2026-12-19T20:00:00Z",
      end_at: "2026-12-19T23:00:00Z",
    }, ["Jazz Night on the 19th 8 to 11pm"]),
    null,
  );
  // Only event creates are checked.
  assertEquals(
    createEssentialsQuestion("update_event", {}, ["change it"]),
    null,
  );
});

Deno.test("#4764 W2.1 the essentials code is said as text, not a 400", () => {
  assert(OWNER_SPOKEN_REFUSAL_CODES.has("CREATE_ESSENTIALS_NEEDED"));
});

// ── R2 root cause: the pre-authorization shape check ─────────────────────

const createEvent = AGENT_TOOLS.find((tool) => tool.name === "create_event")!;

Deno.test("#4764 R2: a free unlimited tier (capacity null) is not refused", () => {
  // capacity is declared required AND nullable; null means unlimited. Before
  // #4764 the nested check read null as missing and refused the whole create
  // with INVALID_ARGS → VALIDATION_FAILED (HTTP 400).
  validateAgentToolArgsBeforeAuthorization(createEvent, {
    title: "Jazz Night",
    when_mode: "single",
    visibility: "public",
    tickets: [{
      id: "ari-free-entry",
      name: "Free entry",
      capacity: null,
      isFree: true,
      isUnlimited: true,
      visibility: "public",
    }],
  });
});

Deno.test("#4764 R2: a required, non-nullable child that is null is still refused", () => {
  const error = assertThrows(
    () =>
      validateAgentToolArgsBeforeAuthorization(createEvent, {
        title: "Jazz Night",
        when_mode: "single",
        visibility: "public",
        tickets: [{
          id: "ari-free-entry",
          name: null,
          capacity: null,
          isFree: true,
          isUnlimited: true,
          visibility: "public",
        }],
      }),
    ToolError,
  );
  assertEquals((error as ToolError).code, "INVALID_ARGS");
  assertStringIncludes((error as ToolError).message, "tickets[0].name");
});

// ── W2.2 continuation tool set ───────────────────────────────────────────

Deno.test("#4764 W2.2 the continuation declares history reads, allows only the named write", () => {
  const contents = [
    { role: "user", parts: [{ text: "A free RSVP" }] },
    {
      role: "model",
      parts: [{ functionCall: { name: "get_market_rules", args: {} } }],
    },
    {
      role: "user",
      parts: [{ functionResponse: { name: "get_market_rules", response: {} } }],
    },
  ];
  assertEquals(functionCallNamesIn(contents), ["get_market_rules"]);
  const registry = [
    { name: "create_rsvp" },
    { name: "create_event" },
    { name: "get_market_rules" },
  ];
  const lookup = (name: string) => registry.find((tool) => tool.name === name);
  // #4599 P3: two writes and no named target is no forced call at all.
  assertEquals(
    continuationToolSet([registry[0], registry[1]], contents, lookup),
    null,
  );
  const set = continuationToolSet(
    [registry[0], registry[1]],
    contents,
    lookup,
    { candidates: ["create_rsvp"] },
  );
  assert(set);
  assertEquals(set.tools.map((tool) => tool.name), [
    "create_rsvp",
    "get_market_rules",
  ]);
  assertEquals(set.allowedFunctionNames, ["create_rsvp"]);
  // Allowed names are always a subset of declarations.
  for (const name of set.allowedFunctionNames) {
    assert(set.tools.some((tool) => tool.name === name));
  }
});

// ── W3 fallback copy ─────────────────────────────────────────────────────

Deno.test("#4764 W3 fallback copy by kind × brand-has-events", () => {
  const table: Array<[string[], boolean | null, string]> = [
    [["create_rsvp"], false, C.C4],
    [["create_event"], true, C.C4],
    [["create_event", "update_event"], null, C.C4],
    [["create_experience"], false, C.C5],
    [["create_trip"], true, C.C5],
    [["update_event"], true, C.C6],
    [["update_event"], false, C.C7],
    [["upsert_ticket_tier"], false, C.C7],
    [["update_event"], null, C.C8],
    [["draft_campaign"], true, C.C8],
    [["draft_campaign"], false, C.C8],
  ];
  for (const [names, hasEvents, expected] of table) {
    assertEquals(continuationFallbackText(names, hasEvents), expected);
  }
  for (const create of ["create_event", "create_rsvp", "create_trip"]) {
    for (const hasEvents of [true, false, null]) {
      assert(
        continuationFallbackText([create], hasEvents) !==
          "Which event should I use for this change?",
      );
    }
  }
});

// ── W1 error truth ───────────────────────────────────────────────────────

Deno.test("#4764 W1.4 geminiErrorSummary parses and truncates the 400 body", () => {
  const long = "x".repeat(400);
  const body = JSON.stringify({
    error: { code: 400, status: "INVALID_ARGUMENT", message: `Bad ${long}` },
  });
  const summary = geminiErrorSummary(body);
  assertEquals(summary.status, "INVALID_ARGUMENT");
  assertEquals(summary.message!.length, 200);
  // A body cut at 500 characters still yields its fields.
  const cut = geminiErrorSummary(body.slice(0, 120));
  assertEquals(cut.status, "INVALID_ARGUMENT");
  assert(cut.message!.startsWith("Bad x"));
  assertEquals(geminiErrorSummary("not json"), {});
  assertEquals(geminiErrorSummary(undefined), {});
});

Deno.test("#4764 W1.1 refusal reasons carry no values, digits, emails or URLs", () => {
  const reason = safeRefusalReason(
    'title "Jazz at Ola\'s" is required for brand 42 see https://x.test/a mail a@b.co',
  );
  assert(!reason.includes("Jazz"));
  assert(!/\d/.test(reason));
  assert(!reason.includes("https"));
  assert(!reason.includes("a@b.co"));
  assertStringIncludes(reason, "is required");
  assert(safeRefusalReason("y".repeat(500)).length <= 120);
  assertEquals(safeRefusalReason(undefined), "");
});

Deno.test("#4764 W1.2 the refusal is request-scoped", async () => {
  const seen = await Promise.all(["INVALID_ARGS", "ROLE_DENIED"].map((code) =>
    runWithAriRequest({}, async () => {
      assertEquals(currentAriTurnRefusal(), null);
      await new Promise((resolve) => setTimeout(resolve, 5));
      noteAriTurnRefusal({ code, status: 400, reason: "r" });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return currentAriTurnRefusal()?.code;
    })
  ));
  assertEquals(seen, ["INVALID_ARGS", "ROLE_DENIED"]);
  // Outside a request it is a no-op.
  noteAriTurnRefusal({ code: "X", status: 400, reason: "" });
  assertEquals(currentAriTurnRefusal(), null);
});

Deno.test("#4764 W1.5 flow-start reasons and failure 4 copy", () => {
  assertEquals(
    flowStartUnavailableReason({
      allowed: false,
      parsed: true,
      hasActiveBrand: true,
    }),
    "not_allowed",
  );
  assertEquals(
    flowStartUnavailableReason({
      allowed: true,
      parsed: false,
      hasActiveBrand: true,
    }),
    "args_unparsed",
  );
  assertEquals(
    flowStartUnavailableReason({
      allowed: false,
      parsed: false,
      hasActiveBrand: false,
    }),
    "no_active_brand",
  );
  assertEquals(
    flowStartUnavailableReason({
      allowed: true,
      parsed: true,
      hasActiveBrand: true,
    }),
    "engine_none",
  );
  // "Help me set up a free RSVP": an event setup asks for its essentials.
  assertEquals(flowStartUnavailableText({ flow_key: "create_event" }), C.C1);
  assertEquals(
    flowStartUnavailableText({ flow_key: "create_trip" }),
    FLOW_START_UNAVAILABLE_TEXT,
  );
});

// ── W2.3 intent read, W4 first-run block ─────────────────────────────────

Deno.test("#4764 W2.3 an RSVP is never upsert_ticket_tier in the intent read", () => {
  assertStringIncludes(
    ARI_INTENT_READ_SYSTEM_PROMPT,
    'An RSVP, "a free RSVP", a "free event" or "free entry" is tool create_rsvp or flow create_event, never upsert_ticket_tier',
  );
});

Deno.test("#4764 W4 the first-run block asks before any draft", () => {
  const block = firstRunContextBlock({ stage: "empty_brand", intent: "rsvp" });
  assert(!block.includes("Offer the first draft"));
  assertStringIncludes(
    block,
    "Ask in one short question for what is missing (name and date for an event or RSVP) before any draft. Never invent a name, date or time zone.",
  );
});
