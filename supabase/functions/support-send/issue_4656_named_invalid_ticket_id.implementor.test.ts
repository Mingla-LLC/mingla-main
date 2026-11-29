// #4656 SC-11 — support-send: a present but malformed ticketId is 400 invalid_ticket_id (parsed before any lookup); the ticket lookup and the catch-all no longer return raw error text, and both log.
// Invariant: I-4656-MALFORMED-CLIENT-ID-IS-NAMED-400 (declared in
// marketing-send/issue_4656_malformed_client_id.implementor.test.ts).
// parseSendRequest is exercised directly; index.ts serves at module load, so its error responses are checked in code (comments stripped).
//
// FAILS-ON-REVERT: restore `ticketId_required` for a malformed id, or `json({ error: tErr.message }, 500)`, and a case fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

import { parseSendRequest } from "./sendLogic.ts";
const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
/** Code only: comments may describe what the code must not do. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((line) => !line.trim().startsWith("//")).join("\n");
const UUID_SOURCE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

Deno.test("#4656 a malformed ticketId is invalid_ticket_id; a missing one stays ticketId_required", () => {
  const malformed = parseSendRequest({ ticketId: "1a224c42b67-0000-4000-8000-000000000000", content: "hi" });
  assertEquals(malformed.ok, false);
  assertEquals(malformed.ok === false ? malformed.error : null, "invalid_ticket_id");
  const missing = parseSendRequest({ content: "hi" });
  assertEquals(missing.ok === false ? missing.error : null, "ticketId_required");
  const valid = parseSendRequest({ ticketId: "46560000-0000-4000-8000-0000000000c1", content: "hi" });
  assertEquals(valid.ok, true);
});

Deno.test("#4656 no raw Postgres or exception text in support-send responses", () => {
  assert(!/json\(\{ error: tErr\.message \}/.test(code), "ticket lookup no longer returns tErr.message");
  assert(!/error: e instanceof Error \? e\.message/.test(code), "catch-all no longer returns e.message");
  assert(/return json\(\{ error: "ticket_lookup_failed" \}, 500\)/.test(code));
  assert(/return json\(\{ error: "internal_error" \}, 500\)/.test(code));
  assertEquals((code.match(/logError\("support-send/g) ?? []).length, 2, "both failures are logged");
});
