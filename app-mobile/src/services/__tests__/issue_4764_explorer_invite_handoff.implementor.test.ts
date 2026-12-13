// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
// MINGLA-INVARIANT: I-4764-EXPLORER-HANDOFF-KEEPS-INVITE | issue #4764 | An invited guest handed from the public RSVP page to Explorer keeps their invite: the OneLink token in deep_link_sub4 reaches only that event's RSVP submit.
//
// Issue #4764: an invited guest handed from the public RSVP page to Explorer
// keeps their invite (I-4764-EXPLORER-HANDOFF-KEEPS-INVITE). The OneLink carries
// the token in deep_link_sub4; the resolver puts it on the event destination;
// pendingRsvpInvite hands it to that event's RSVP submit only.
//
// FAILS-ON-REVERT: drop the deep_link_sub4 read -> X-1 fails; drop the slug
// match -> X-3 fails.
import { resolveOneLinkDestination } from "../oneLinkResolver.ts";
import {
  clearPendingRsvpInvite,
  pendingRsvpInviteFor,
  rememberPendingRsvpInvite,
} from "../pendingRsvpInvite.ts";

function assertEquals(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab";
const base = { deep_link_value: "event", deep_link_sub1: "lantern-room", deep_link_sub2: "supper", deep_link_sub3: "guest-list" };

Deno.test("X-1 the event destination carries a well-formed invite token", () => {
  assertEquals(resolveOneLinkDestination({ ...base, deep_link_sub4: TOKEN }), {
    kind: "entity", entity: "event", brandSlug: "lantern-room", entitySlug: "supper", landing: "guest-list", inviteToken: TOKEN,
  }, "X-1");
});

Deno.test("X-2 a malformed or absent token leaves the destination unchanged", () => {
  const plain = resolveOneLinkDestination(base);
  assertEquals(resolveOneLinkDestination({ ...base, deep_link_sub4: "short" }), plain, "X-2a");
  assertEquals(resolveOneLinkDestination({ ...base, deep_link_sub4: TOKEN + "!" }), plain, "X-2b");
  assertEquals("inviteToken" in plain, false, "X-2c");
  assertEquals("inviteToken" in resolveOneLinkDestination({ ...base, deep_link_value: "trip", deep_link_sub4: TOKEN }), false, "X-2d");
});

Deno.test("X-3 the remembered invite goes only to that event, then clears", () => {
  clearPendingRsvpInvite();
  rememberPendingRsvpInvite("Lantern-Room", "supper", TOKEN, 1_000);
  assertEquals(pendingRsvpInviteFor("lantern-room", "SUPPER", 2_000), TOKEN, "X-3a same event (case-insensitive)");
  assertEquals(pendingRsvpInviteFor("lantern-room", "brunch", 2_000), undefined, "X-3b other event");
  assertEquals(pendingRsvpInviteFor(null, undefined, 2_000), undefined, "X-3c no slugs");
  clearPendingRsvpInvite(TOKEN);
  assertEquals(pendingRsvpInviteFor("lantern-room", "supper", 2_000), undefined, "X-3d cleared after the RSVP");
});

Deno.test("X-4 a stale or malformed token is never sent", () => {
  rememberPendingRsvpInvite("lantern-room", "supper", TOKEN, 0);
  assertEquals(pendingRsvpInviteFor("lantern-room", "supper", 25 * 60 * 60 * 1000), undefined, "X-4a expired after 24h");
  rememberPendingRsvpInvite("lantern-room", "supper", "nope", 0);
  assertEquals(pendingRsvpInviteFor("lantern-room", "supper", 1), undefined, "X-4b malformed never stored");
});
