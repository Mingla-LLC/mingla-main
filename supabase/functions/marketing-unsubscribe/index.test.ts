// ORCH-0815-B / #4809 — Source-introspection tests for marketing-unsubscribe.
// The behaviour (redirect, POST, scopes) is in issue_4809_email_optout.implementor.test.ts.

import { assert } from "https://deno.land/std@0.168.0/testing/asserts.ts";

const INDEX = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
const EMAIL = await Deno.readTextFile(new URL("./emailOptOut.ts", import.meta.url));

Deno.test("marketing-unsubscribe: default scope is 'brand'; global only by ?scope or JSON body", () => {
  assert(EMAIL.includes('searchParams.get("scope") === "global"'));
  assert(EMAIL.includes('parsed.scope === "global"'));
  assert(/insertRow\.brand_id\s*=\s*brandId/.test(EMAIL));
});

Deno.test("marketing-unsubscribe: verifies the signed token before any DB write", () => {
  const verifyIdx = EMAIL.indexOf("await verifyUnsubscribeToken(token)");
  const insertIdx = EMAIL.indexOf('.from("marketing_unsubscribes")');
  assert(verifyIdx > -1 && insertIdx > -1);
  assert(verifyIdx < insertIdx, "signature must be verified BEFORE DB insert");
});

Deno.test("marketing-unsubscribe: flips marketing_messages for the signed pair only", () => {
  assert(EMAIL.includes('status: "unsubscribed"'));
  assert(EMAIL.includes(".eq(\"campaign_id\", payload.campaign_id)"));
  assert(EMAIL.includes(".eq(\"recipient_email\", payload.recipient_email)"));
});

Deno.test("marketing-unsubscribe: re-tap is idempotent (tolerates 23505)", () => {
  assert(EMAIL.includes("isUniqueViolation"));
  assert(EMAIL.includes('"23505"'));
});

Deno.test("marketing-unsubscribe: missing secret is 503, never rendered HTML", () => {
  assert(EMAIL.includes('"unavailable"'));
  assert(EMAIL.includes("503"));
  for (const src of [INDEX, EMAIL]) {
    assert(!src.includes("htmlConfirmation") && !src.includes("htmlError"));
    assert(!src.includes("text/html"), "a function GET is served as text/plain");
  }
});
