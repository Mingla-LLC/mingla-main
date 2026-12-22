import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type ClaimLinkDeps, createClaimLinkHandler } from "../index.ts";

// MINGLA-INVARIANT: I-4995-OWN-CLAIM-LINK-OPENS-PASS | issue #4995 | claim-link resolve asks issue_4995_claim_link_owner_view with the verified caller and the resolved claim code; it answers ownedByCaller (and the Purchases kind and id only when true) to a signed-in caller, and adds no ownership field for a signed-out caller.

const PEPPER = {
  bytes: new Uint8Array(32).fill(7),
  format: "hex" as const,
  fingerprint: "test",
};
const USER_ID = "49950000-0000-4000-8000-0000000000aa";
const RSVP_ID = "49950000-0000-4000-8000-0000000000bb";

function request(auth: boolean): Request {
  return new Request("https://project.supabase.co/functions/v1/claim-link", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(auth ? { authorization: "Bearer user-token" } : {}),
    },
    body: JSON.stringify({ op: "resolve", code: "ab12cd34ef" }),
  });
}

type Call = { name: string; args: Record<string, unknown> };

function handlerWith(
  calls: Call[],
  viewer: string | null,
  ownerView: Record<string, unknown> | null,
) {
  const rpc: ClaimLinkDeps["rpc"] = (name, args) => {
    calls.push({ name, args });
    if (name === "pg_venue_order_rate_limit_hit") {
      return Promise.resolve({ data: { allowed: true }, error: null });
    }
    if (name === "resolve_claim_link") {
      return Promise.resolve({
        data: {
          status: "active",
          code: "AB12CD34EF",
          kind: "rsvp",
          noun: "pass",
          title: "Rooftop",
          emailMasked: "g•••@e•••.test",
        },
        error: null,
      });
    }
    if (name === "issue_4995_claim_link_owner_view") {
      return Promise.resolve(
        ownerView === null
          ? { data: null, error: { message: "boom" } }
          : { data: ownerView, error: null },
      );
    }
    throw new Error(`unexpected rpc ${name}`);
  };
  return createClaimLinkHandler({
    rpc,
    pepper: () => Promise.resolve(PEPPER),
    userId: () => Promise.resolve(viewer),
    sendEmail: () => Promise.resolve(true),
    createEmailUser: () => Promise.resolve(true),
    magicLinkToken: () => Promise.resolve("token"),
  });
}

Deno.test("#4995 the owner's own link says it is theirs and which pass to open", async () => {
  const calls: Call[] = [];
  const handler = handlerWith(calls, USER_ID, {
    ownedByCaller: true,
    ownedKind: "rsvp",
    ownedId: RSVP_ID,
  });
  const result = await (await handler(request(true))).json();
  assertEquals(result.status, "active");
  assertEquals(result.ownedByCaller, true);
  assertEquals(result.ownedKind, "rsvp");
  assertEquals(result.ownedId, RSVP_ID);
  const ownerCall = calls.find((c) => c.name === "issue_4995_claim_link_owner_view");
  assertEquals(ownerCall?.args, { p_code: "AB12CD34EF", p_user_id: USER_ID });
});

Deno.test("#4995 someone else's link answers false and names no purchase", async () => {
  const calls: Call[] = [];
  const handler = handlerWith(calls, USER_ID, { ownedByCaller: false, ownedKind: "rsvp", ownedId: RSVP_ID });
  const result = await (await handler(request(true))).json();
  assertEquals(result.ownedByCaller, false);
  assertEquals("ownedKind" in result, false);
  assertEquals("ownedId" in result, false);
  assertEquals(result.emailMasked, "g•••@e•••.test");
});

Deno.test("#4995 a failed ownership read falls back to not owned", async () => {
  const calls: Call[] = [];
  const handler = handlerWith(calls, USER_ID, null);
  const response = await handler(request(true));
  const result = await response.json();
  assertEquals(response.status, 200);
  assertEquals(result.ownedByCaller, false);
});

Deno.test("#4995 a signed-out resolve is unchanged: no ownership field, no extra read", async () => {
  const calls: Call[] = [];
  const handler = handlerWith(calls, null, { ownedByCaller: true });
  const result = await (await handler(request(false))).json();
  assertEquals("ownedByCaller" in result, false);
  assertEquals(calls.map((c) => c.name), [
    "pg_venue_order_rate_limit_hit",
    "resolve_claim_link",
  ]);
});
