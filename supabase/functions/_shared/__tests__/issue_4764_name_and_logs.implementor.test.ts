/**
 * #4764 tester rework (F2, F4, F5): Ari's RSVP create defaults to "Only people
 * with the link", the name question is never asked again when the host gave
 * or accepted the name, and refusal logs carry codes and field names only.
 */
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CREATE_ESSENTIALS_COPY as C,
  createEssentialsContextFrom,
  createEssentialsQuestion,
  safeRefusalReason,
  titleIsGrounded,
  withRsvpCreateDefaults,
} from "../agentCreateEssentials.ts";

const DATE = { date: "2026-12-19" };

Deno.test("F2: Ari's RSVP create defaults to Only people with the link", () => {
  assertEquals(
    withRsvpCreateDefaults({ title: "Book Club" }).requested_visibility,
    "unlisted",
  );
  assertEquals(
    withRsvpCreateDefaults({ title: "x", requested_visibility: "" })
      .requested_visibility,
    "unlisted",
  );
  // A host's own choice is kept.
  for (const chosen of ["public", "private", "unlisted"]) {
    assertEquals(
      withRsvpCreateDefaults({ requested_visibility: chosen })
        .requested_visibility,
      chosen,
    );
  }
});

Deno.test("F2: the create_rsvp executor sends the defaulted args", async () => {
  const src = await Deno.readTextFile(
    new URL("../agentDomainTools.ts", import.meta.url),
  );
  const start = src.indexOf("const createRsvp = writeTool(");
  const body = src.slice(start, src.indexOf("const updateRsvp", start));
  assert(body.includes("withRsvpCreateDefaults(args)"), body);
});

Deno.test("F4: Ari only added words, so the name is not asked again", () => {
  assert(titleIsGrounded("Jazz Night Live", ["call it jazz night"]));
  assert(titleIsGrounded("Friday Jazz Night", ["jazz night on friday"]));
  assertEquals(
    createEssentialsQuestion("create_rsvp", {
      title: "Friday Jazz Night",
      ...DATE,
    }, ["jazz night on friday the 19th"]),
    null,
  );
  // Date words alone are never the host's name.
  assert(!titleIsGrounded("Friday Social", ["a free event on friday"]));
});

Deno.test("F4: an accent normalised or dropped still matches", () => {
  assert(titleIsGrounded("Cafe Ola Brunch", ["call it Café Olá brunch"]));
  assert(titleIsGrounded("Café Olá Brunch", ["call it cafe ola brunch"]));
  assertEquals(
    createEssentialsQuestion("create_rsvp", {
      title: "Soirée Sundays",
      ...DATE,
    }, ["soiree sundays"]),
    null,
  );
});

Deno.test("F4: a name Ari suggested and the host accepted is the host's", () => {
  const history = [
    { role: "user", content: { text: "help me set up a free rsvp" } },
    {
      role: "assistant",
      content: {
        text: "How about Sundown Sessions on Saturday 19 December?",
      },
    },
  ];
  const context = createEssentialsContextFrom(history);
  assertEquals(
    createEssentialsQuestion(
      "create_rsvp",
      { title: "Sundown Sessions", ...DATE },
      ["help me set up a free rsvp", "yes, go"],
      null,
      context,
    ),
    null,
  );
  // Not accepted ("no"), and not suggested: it still asks.
  assertEquals(
    createEssentialsQuestion(
      "create_rsvp",
      { title: "Sundown Sessions", ...DATE },
      ["help me set up a free rsvp", "no, something else"],
      null,
      context,
    ),
    C.C1,
  );
});

Deno.test("F4: no loop, the name is asked at most once per draft", () => {
  const history = [
    { role: "user", content: { text: "A free RSVP" } },
    { role: "assistant", content: { text: C.C1 } },
    { role: "user", content: { text: "the one on the 19th, you pick" } },
    { role: "assistant", content: { text: C.C2 } },
  ];
  const context = createEssentialsContextFrom(history);
  assertEquals(context.nameAlreadyAsked, true);
  const args = { title: "Winter Garden Social", ...DATE };
  const owner = ["A free RSVP", "the one on the 19th, you pick", "7pm"];
  // Without the context it would ask C1 a second time.
  assertEquals(createEssentialsQuestion("create_rsvp", args, owner), C.C1);
  assertEquals(
    createEssentialsQuestion("create_rsvp", args, owner, null, context),
    null,
  );
  // A placeholder name is still never taken.
  assertEquals(
    createEssentialsQuestion(
      "create_rsvp",
      { title: "Free RSVP", ...DATE },
      owner,
      null,
      context,
    ),
    C.C1,
  );
  // A finished create card ends the draft: the next draft may ask once.
  const after = createEssentialsContextFrom([
    ...history,
    {
      role: "assistant",
      content: { text: "" },
      tool_calls: { tool_name: "create_rsvp" },
    },
    { role: "user", content: { text: "another one" } },
  ]);
  assertEquals(after.nameAlreadyAsked, false);
});

Deno.test("F5: refusal logs carry codes and field names, never row values", () => {
  const raw =
    'RPC_FAILED: duplicate key value violates unique constraint "events_slug_key" Key (slug)=(sundown-sessions) already exists. title Sundown Sessions for Tolu Ade +2348012345678 tolu@example.com https://x.test/e/1 notes: bring snacks';
  const reason = safeRefusalReason(raw);
  for (
    const leak of [
      "sundown",
      "Sundown",
      "Sessions",
      "Tolu",
      "Ade",
      "234",
      "tolu@",
      "example",
      "https",
      "snacks",
      "bring",
      "events_slug_key",
    ]
  ) {
    assert(!reason.includes(leak), `leaked ${leak}: ${reason}`);
  }
  assert(reason.startsWith("RPC_FAILED"), reason);
  assert(reason.includes("slug"), reason);
  assertEquals(
    safeRefusalReason("tickets[0].capacity is required"),
    "tickets[#].capacity is required",
  );
  assertEquals(
    safeRefusalReason("VALIDATION_FAILED: start_at missing"),
    "VALIDATION_FAILED start_at missing",
  );
});
