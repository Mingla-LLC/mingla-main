// MINGLA-INVARIANT: I-ARI-INTENT-READ-FIELD-BY-FIELD | issue #4599 | The intent read is parsed field by field: only its core (JSON, intent, confidence, a registered setup for a flow, a live setup for a card answer) voids it; any other bad field is dropped alone and the rest of the read routes the turn, and every dropped field is logged by name and reason, never with the host's words or the model's values.
//
// Live failure (12-12 to 12-13): 10 of 12 intent reads were thrown away as
// "invalid" (one off field voided the whole read), so turns routed on
// keyword hints and the ~1.9 s intent call was wasted.
//
// FAILS-ON-REVERT: with the all-or-nothing parser the read below is null and
// readAriIntent falls back to the hints with reason "invalid".

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  collectAriIntentHints,
  parseAriIntentRead,
  readAriIntent,
} from "../ariIntentRead.ts";

const ctx = { openFlow: null, toolNames: new Set(["create_discount"]) };
const HOST_SECRET_WORDS = "Lantern Room VIP night for my cousin";

/** One bad field (an over-long requirement), every other value good. */
const ONE_BAD_FIELD = {
  intent: "tool",
  target: "create_discount",
  confidence: 0.92,
  difficulty: "quick",
  difficulty_reasons: [],
  stated_values: { code: "LANTERN10", percent_off: 10 },
  wants_action: true,
  requirements: [
    { key: "audience", text: "x".repeat(121), kind: "scope" },
    { key: "limit", text: "first 20 buyers", kind: "limit" },
  ],
};

Deno.test("#4599 0c: one bad field is dropped; the good fields stand", () => {
  const read = parseAriIntentRead(ONE_BAD_FIELD, ctx);
  assert(read, "the read survives one bad field");
  assertEquals(read.intent, "tool");
  assertEquals(read.target, "create_discount");
  assertEquals(read.confidence, 0.92);
  assertEquals(read.stated_values, { code: "LANTERN10", percent_off: 10 });
  assertEquals(read.wants_action, true);
  assertEquals(read.requirements, [
    { key: "limit", text: "first 20 buyers", kind: "limit" },
  ]);
  // Several bad fields at once still keep the rest.
  const messy = parseAriIntentRead({
    ...ONE_BAD_FIELD,
    extra_note: HOST_SECRET_WORDS,
    difficulty: "hard",
    wants_action: "yes",
    stated_values: { code: "LANTERN10", ends_on: "next friday", price: -1 },
  }, ctx);
  assertEquals(messy?.difficulty, "quick");
  assertEquals(messy?.wants_action, true); // tool intent default
  assertEquals(messy?.stated_values, { code: "LANTERN10" });
});

Deno.test("#4599 0c: readAriIntent routes on the model read and logs only field names", async () => {
  const logged: string[] = [];
  const original = console.warn;
  console.warn = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "));
  };
  try {
    const result = await readAriIntent({
      input: {
        message: HOST_SECRET_WORDS,
        snapshotText: null,
        openFlow: null,
        recentOwnerTurns: [],
        hints: collectAriIntentHints(HOST_SECRET_WORDS, null),
        toolNames: ["create_discount"],
      },
      call: () =>
        Promise.resolve({
          ...ONE_BAD_FIELD,
          extra_note: HOST_SECRET_WORDS,
          stated_values: { code: "LANTERN10", title: "y".repeat(500) },
        }),
    });
    assertEquals(result.source, "model");
    assertEquals(result.read.target, "create_discount");
    const fields = (result.dropped ?? []).map((item) => item.field).sort();
    assertEquals(fields, [
      "(extra keys)",
      "requirements[0]",
      "stated_values.title",
    ]);
    const line = logged.find((text) => text.includes("fields dropped"));
    assert(line, "the dropped fields are logged");
    assert(line.includes("requirements[0]") && line.includes("too_long"));
    assert(!line.includes("Lantern Room"), "never the host's words");
    assert(!line.includes("yyyy"), "never the model's values");
  } finally {
    console.warn = original;
  }
});
