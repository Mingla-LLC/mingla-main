// #4656 SC-11 — venue-reservation-confirm: a non-UUID reservationDraftId is a named 400 before the session lookup, and the lookup's 500 no longer returns the raw Postgres message (it is logged with pg_code).
// Invariant: I-4656-MALFORMED-CLIENT-ID-IS-NAMED-400 (declared in
// marketing-send/issue_4656_malformed_client_id.implementor.test.ts).
// The function serves at module load, so this suite checks the code (comments stripped), as the neighbouring #1221 suites do.
//
// FAILS-ON-REVERT: delete the RESERVATION_DRAFT_ID_PATTERN check or put `detail: sessionErr.message` back and a case fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const source = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
/** Code only: comments may describe what the code must not do. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((line) => !line.trim().startsWith("//")).join("\n");
const UUID_SOURCE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

Deno.test("#4656 a malformed reservationDraftId is 400 invalid_input before the lookup", () => {
  assert(code.includes(UUID_SOURCE), "strict UUID pattern present");
  const check = code.indexOf("!RESERVATION_DRAFT_ID_PATTERN.test(sessionId)");
  const lookup = code.indexOf('.from("reservation_checkout_sessions")');
  assert(check > 0 && check < lookup, "UUID check runs before the session lookup");
  assert(/!RESERVATION_DRAFT_ID_PATTERN\.test\(sessionId\)\) \{\s*return jsonResponse\(\{ error: "invalid_input" \}, 400\);/.test(code));
});

Deno.test("#4656 session_lookup_failed logs pg_code and returns no raw Postgres text", () => {
  assert(!/detail: sessionErr\.message/.test(code), "raw message no longer in the response");
  assert(/logError\("venue-reservation-confirm session lookup failed", sessionErr\.message, \{[\s\S]{0,120}pg_code:/.test(code));
  assertEquals((code.match(/error: "session_lookup_failed"/g) ?? []).length, 1);
});
