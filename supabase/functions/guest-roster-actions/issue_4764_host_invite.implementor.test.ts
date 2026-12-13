// #4764 contacts track: guest-roster-actions invite_preview / invite_remove
// body validation and refusal mapping. Fake ids only.
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { executeRefusal, handler, inviteRemoveRefusal, inviteResolveRefusal, isBody } from "./index.ts";

const EVENT = "11111111-1111-4111-8111-111111111111";
const PERSON_A = "22222222-2222-4222-8222-222222222222";
const PERSON_B = "33333333-3333-4333-8333-333333333333";
const REQUEST = "44444444-4444-4444-8444-444444444444";

Deno.test("#4764 invite_preview body is exact: ids 1..500 unique uuids, channels 1..3 unique", () => {
  const ok = { operation: "invite_preview", eventId: EVENT, brandPersonIds: [PERSON_A, PERSON_B], channels: ["sms", "email"] };
  assert(isBody(ok));
  assert(!isBody({ ...ok, extra: true }), "extra key refused");
  assert(!isBody({ ...ok, brandPersonIds: [] }), "empty refused");
  assert(!isBody({ ...ok, brandPersonIds: [PERSON_A, PERSON_A] }), "duplicates refused");
  assert(!isBody({ ...ok, brandPersonIds: ["not-a-uuid"] }), "non-uuid refused");
  assert(!isBody({ ...ok, brandPersonIds: Array.from({ length: 501 }, () => crypto.randomUUID()) }), "over 500 refused");
  assert(!isBody({ ...ok, channels: ["sms", "sms"] }), "duplicate channel refused");
  assert(!isBody({ ...ok, channels: ["fax"] }), "unknown channel refused");
  const { channels: _c, ...missing } = ok;
  assert(!isBody(missing), "missing key refused");
});

Deno.test("#4764 invite_remove body is exact", () => {
  const ok = { operation: "invite_remove", eventId: EVENT, rosterKey: `person:${PERSON_A}`, clientRequestId: REQUEST };
  assert(isBody(ok));
  assert(!isBody({ ...ok, notify: true }), "extra key refused");
  assert(!isBody({ ...ok, clientRequestId: "x" }), "bad request id refused");
  assert(!isBody({ ...ok, rosterKey: "" }), "empty roster key refused");
  // execute keeps its old exact shape.
  assert(isBody({ operation: "execute", previewId: REQUEST, clientRequestId: REQUEST }));
  assert(!isBody({ operation: "execute", previewId: REQUEST, clientRequestId: REQUEST, eventId: EVENT }));
});

Deno.test("#4764 refusal mapping matches the app contract", () => {
  assertEquals(inviteResolveRefusal({ message: "offering_send_actor_forbidden" }), { code: "forbidden", status: 403 });
  assertEquals(inviteResolveRefusal({ message: "guest_roster_invite_people_invalid" }), { code: "invite_people_invalid", status: 409 });
  assertEquals(inviteResolveRefusal({ message: "guest_roster_action_invalid" }), { code: "preview_failed", status: 409 });
  assertEquals(inviteRemoveRefusal({ message: "offering_send_actor_forbidden" }), { code: "forbidden", status: 403 });
  assertEquals(inviteRemoveRefusal({ message: "guest_roster_status_changed" }), { code: "status_changed", status: 409 });
  assertEquals(executeRefusal({ error: "invite_text_monthly_limit_exceeded", cap: 250, used: 249, providerIo: false }),
    { ok: false, code: "invite_text_monthly_limit_exceeded", cap: 250, used: 249 });
  assertEquals(executeRefusal({ error: "offering_execute_failed", providerIo: false }),
    { ok: false, code: "offering_execute_failed", providerIo: false });
});

Deno.test("#4764 handler refuses a malformed invite body before any auth or RPC", async () => {
  const response = await handler(new Request("https://edge/guest-roster-actions", {
    method: "POST",
    body: JSON.stringify({ operation: "invite_preview", eventId: EVENT, brandPersonIds: [PERSON_A], channels: ["sms"], x: 1 }),
  }));
  assertEquals(response.status, 400);
  assertEquals(await response.json(), { ok: false, code: "invalid_request" });
});

Deno.test("#4764 wiring: invitation execute is keyed by clientRequestId; dispatch surfaces the cap", async () => {
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const dispatch = await Deno.readTextFile(new URL("../offering-invite-dispatch/index.ts", import.meta.url));
  for (const token of ['"biz_guest_roster_resolve_invite_people"', '"biz_guest_roster_invite_remove"',
    'action === "invitation"', "clientRequestId: executeKey", "p_client_request_id: executeKey"]) {
    assert(source.includes(token), token);
  }
  assert(dispatch.includes('error: "invite_text_monthly_limit_exceeded", cap, used'));
});
