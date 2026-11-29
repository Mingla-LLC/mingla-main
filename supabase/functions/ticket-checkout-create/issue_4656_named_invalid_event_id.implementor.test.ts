// #4656 SC-11 — ticket-checkout-create: a non-UUID eventId or eventDateId is 400 invalid_event_id before any lookup; the event/occurrence lookup 500s log pg_code and no longer return the raw Postgres message. Error codes and statuses are unchanged.
// Invariant: I-4656-MALFORMED-CLIENT-ID-IS-NAMED-400 (declared in
// marketing-send/issue_4656_malformed_client_id.implementor.test.ts).
// The handler needs Stripe and Supabase deps, so the order and shape are asserted in code (comments stripped).
//
// FAILS-ON-REVERT: delete the CHECKOUT_UUID_PATTERN check or put a `detail: xErr.message` back on a lookup 500 and a case fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
/** Code only: comments may describe what the code must not do. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((line) => !line.trim().startsWith("//")).join("\n");
const UUID_SOURCE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const LOOKUP_CODES = ["event_date_lookup_failed", "occurrence_lookup_failed", "event_lookup_failed", "intake_schema_lookup_failed"];

Deno.test("#4656 malformed eventId / eventDateId are 400 invalid_event_id before any lookup", () => {
  assert(code.includes(UUID_SOURCE), "strict UUID pattern present");
  const check = code.indexOf("!CHECKOUT_UUID_PATTERN.test(eventId)");
  assert(check > 0, "eventId check present");
  assert(code.indexOf("!CHECKOUT_UUID_PATTERN.test(eventDateId)") > check, "eventDateId check present");
  const firstLookup = code.indexOf('.from("event_dates")');
  assert(firstLookup > check, "checks run before the first event_dates lookup");
  assert(/return refuse\(\{ error: "invalid_event_id" \}, 400\);/.test(code));
});

Deno.test("#4656 lookup 500s log pg_code and carry no raw Postgres message", () => {
  for (const lookup of LOOKUP_CODES) {
    assert(!new RegExp(`error: "${lookup}",\\s*detail:`).test(code), `${lookup} still returns detail`);
  }
  assert(/function logLookupFailure\([\s\S]{0,300}pg_code: typeof error\?\.code === "string"/.test(code));
  assert((code.match(/logLookupFailure\(/g) ?? []).length >= 11, "every lookup failure is logged");
});
