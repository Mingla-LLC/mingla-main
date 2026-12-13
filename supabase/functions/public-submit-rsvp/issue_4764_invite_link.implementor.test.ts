// #4764 S1/S2 — invite link handling in public-submit-rsvp (no network).
import { assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  handleInviteOpen,
  inviteRefusal,
  inviteTokenHash,
  isPlausibleInviteToken,
} from "./inviteLink.ts";
import { hashOfferingInviteToken } from "../_shared/offeringInviteToken.ts";

const TOKEN = "A".repeat(43);
const PEPPER = new Uint8Array(32).fill(7);

Deno.test("I-01 only base64url tokens of a sane length are hashed", () => {
  assertEquals(isPlausibleInviteToken(TOKEN), true);
  assertEquals(isPlausibleInviteToken("short"), false);
  assertEquals(isPlausibleInviteToken("x".repeat(40) + "'; drop"), false);
  assertEquals(isPlausibleInviteToken(42), false);
});

Deno.test("I-02 the hash is the same lookup hash marketing-send stored", async () => {
  assertEquals(
    await inviteTokenHash(TOKEN, PEPPER),
    await hashOfferingInviteToken(TOKEN, PEPPER),
  );
});

Deno.test("I-03 invite_open passes only the hash to SQL and maps states", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const deps = {
    hash: (t: string) => inviteTokenHash(t, PEPPER),
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      return Promise.resolve({ data: { state: "ok", eventId: "e" }, error: null });
    },
  };
  const ok = await handleInviteOpen({ op: "invite_open", inviteToken: TOKEN }, deps);
  assertEquals(ok.status, 200);
  assertEquals(calls[0][0], "biz_offering_invite_open_v1");
  assertEquals(JSON.stringify(calls[0][1]).includes(TOKEN), false);
  const bad = await handleInviteOpen({ op: "invite_open", inviteToken: "nope" }, deps);
  assertEquals(bad.status, 404);
  const extra = await handleInviteOpen({ op: "invite_open", inviteToken: TOKEN, eventId: "x" }, deps);
  assertEquals(extra.status, 404);
  const invalid = await handleInviteOpen({ op: "invite_open", inviteToken: TOKEN }, {
    ...deps,
    rpc: () => Promise.resolve({ data: { state: "invalid" }, error: null }),
  });
  assertEquals(invalid.status, 404);
});

Deno.test("I-04 a missing pepper or RPC error is loud, never a silent empty page", async () => {
  const noPepper = await handleInviteOpen({ op: "invite_open", inviteToken: TOKEN }, {
    hash: () => Promise.reject(new Error("offering_invite_token_pepper_unavailable")),
    rpc: () => Promise.resolve({ data: null, error: null }),
  });
  assertEquals(noPepper.status, 503);
  const rpcError = await handleInviteOpen({ op: "invite_open", inviteToken: TOKEN }, {
    hash: (t) => inviteTokenHash(t, PEPPER),
    rpc: () => Promise.resolve({ data: null, error: { message: "boom" } }),
  });
  assertEquals(rpcError.status, 500);
});

Deno.test("I-05 gate refusals map to honest answers", () => {
  assertEquals(inviteRefusal("rsvp_invite_required")?.status, 403);
  assertEquals(inviteRefusal("rsvp_invite_sign_in_required")?.status, 401);
  assertEquals(inviteRefusal("rsvp_invite_not_yours")?.body.error, "rsvp_invite_not_yours");
  assertEquals(inviteRefusal("rsvp_full"), null);
});
