// #4764 tester notes F4 and F5 (one-PR pass).
// F5: refusal logs keep an UPPER_SNAKE code or a snake_case word only when it
//     is on the fixed allow-list; any other code-shaped or underscored token is
//     the host's data and is dropped.
// F4: after the host says "you pick", the title Ari chose is never treated as
//     host-confirmed: it is returned as Ari's pick and the proposal lead names
//     it for the host to accept on the card.
// FAILS-ON-REVERT: drop the allow-lists, or the picked-title lead.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariPickedCreateTitle,
  ariPickedNameLead,
  CREATE_ESSENTIALS_COPY,
  createEssentialsContextFrom,
  createEssentialsQuestion,
  REFUSAL_LOG_CODES,
  REFUSAL_LOG_FIELDS,
  safeRefusalReason,
} from "../agentCreateEssentials.ts";

Deno.test("F5: an unlisted UPPER_SNAKE or snake_case value never reaches the log", () => {
  const reason = safeRefusalReason(
    "RPC_FAILED: duplicate key jazz_night violates unique constraint SUMMER_PARTY on brand_id NIGHT_OWLS_LAGOS",
  );
  for (const leak of ["jazz_night", "SUMMER_PARTY", "NIGHT_OWLS_LAGOS"]) {
    assert(!reason.includes(leak), `leaked ${leak}: ${reason}`);
  }
  assertStringIncludes(reason, "RPC_FAILED");
  assertStringIncludes(reason, "brand_id");
  assertStringIncludes(reason, "duplicate key");
});

Deno.test("F5: allow-listed codes, fields and paths are kept; unlisted path segments drop the path", () => {
  assertEquals(
    safeRefusalReason("VALIDATION_FAILED: start_at missing"),
    "VALIDATION_FAILED start_at missing",
  );
  assertEquals(
    safeRefusalReason("tickets[0].capacity is required"),
    "tickets[#].capacity is required",
  );
  assertEquals(safeRefusalReason("tickets[0].vip_lounge is required"), "is required");
  assertEquals(safeRefusalReason("MY_SECRET_CODE"), "");
  assert(REFUSAL_LOG_CODES.has("RPC_FAILED"));
  assert(REFUSAL_LOG_FIELDS.has("start_at"));
  for (const code of REFUSAL_LOG_CODES) assert(/^[A-Z][A-Z0-9_]+$/.test(code), code);
  for (const field of REFUSAL_LOG_FIELDS) assert(/^[a-z][a-z0-9_]*$/.test(field), field);
});

const askedThenYouPick = [
  { role: "user", content: "make an rsvp for saturday 8pm" },
  { role: "assistant", content: CREATE_ESSENTIALS_COPY.C1 },
];

Deno.test("F4: after 'you pick' Ari's own title is its pick, not the host's", () => {
  const context = createEssentialsContextFrom(askedThenYouPick);
  assertEquals(context.nameAlreadyAsked, true);
  const owner = ["make an rsvp for saturday 8pm", "you pick"];
  const args = { title: "Saturday Supper Club", date: "2029-01-20" };
  // No loop: the card goes out.
  assertEquals(createEssentialsQuestion("create_rsvp", args, owner, null, context), null);
  // But the name is Ari's.
  assertEquals(
    ariPickedCreateTitle("create_rsvp", args, owner, null, context),
    "Saturday Supper Club",
  );
  const lead = ariPickedNameLead("Here's your RSVP draft.", "Saturday Supper Club");
  assertStringIncludes(lead, 'I picked the name "Saturday Supper Club".');
  assertStringIncludes(lead, "Confirm it on the card or tell me another.");
});

Deno.test("F4: a name the host gave or accepted is not flagged as Ari's pick", () => {
  const owner = ["make an rsvp called jazz night for saturday"];
  assertEquals(
    ariPickedCreateTitle("create_rsvp", { title: "Jazz Night" }, owner, null, {}),
    null,
  );
  const accepted = createEssentialsContextFrom([
    { role: "assistant", content: "How about Moonlight Mixer?" },
  ]);
  assertEquals(
    ariPickedCreateTitle(
      "create_event",
      { title: "Moonlight Mixer" },
      ["yes, go"],
      null,
      accepted,
    ),
    null,
  );
  assertEquals(ariPickedCreateTitle("create_trip", { title: "X Y" }, [], null, {}), null);
  assertEquals(ariPickedNameLead("Lead.", null), "Lead.");
});
