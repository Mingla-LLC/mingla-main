// #4656 SC-11 — rsvp-contribution-create: a non-UUID eventId is 400 invalid_event_id and a non-UUID rsvpId is 400 invalid_rsvp_id, both before any lookup (a malformed eventId used to read as 404 event_not_found).
// Invariant: I-4656-MALFORMED-CLIENT-ID-IS-NAMED-400 (declared in
// marketing-send/issue_4656_malformed_client_id.implementor.test.ts).
// The function serves at module load, so the order of checks is asserted in code (comments stripped).
//
// FAILS-ON-REVERT: delete either CONTRIBUTION_UUID_PATTERN check and a case fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
/** Code only: comments may describe what the code must not do. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((line) => !line.trim().startsWith("//")).join("\n");
const UUID_SOURCE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

Deno.test("#4656 malformed eventId / rsvpId are named 400s before any lookup", () => {
  assert(code.includes(UUID_SOURCE), "strict UUID pattern present");
  const eventCheck = code.indexOf("!CONTRIBUTION_UUID_PATTERN.test(eventId)");
  const rsvpCheck = code.indexOf("!CONTRIBUTION_UUID_PATTERN.test(claimedRsvpId)");
  const firstLookup = code.indexOf(".from(", eventCheck > 0 ? eventCheck - 4000 : 0);
  assert(eventCheck > 0 && rsvpCheck > eventCheck, "both checks present, eventId first");
  assert(firstLookup === -1 || firstLookup > rsvpCheck, "checks run before the first table read");
  assert(/test\(eventId\)\) \{\s*return jsonResponse\(\{ error: "invalid_event_id" \}, 400\);/.test(code));
  assert(/claimedRsvpId !== null && !CONTRIBUTION_UUID_PATTERN\.test\(claimedRsvpId\)\) \{\s*return jsonResponse\(\{ error: "invalid_rsvp_id" \}, 400\);/.test(code));
});
