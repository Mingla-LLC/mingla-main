// #4734 tester adversarial: support-send's request key and holder check, and
// support-claim's hand-off, at the edges the implementor suites do not take:
// key boundaries and look-alikes, null and wrong-typed fields, error mapping
// that must never leak an email or the holder's id, and the handlers' order
// (the staff gate and the verified caller come before every new branch).
//
// Run:
//   deno test --allow-read supabase/functions/support-send/issue_4734_keys_and_handoff.tester.adversarial.test.ts

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  mapPostError,
  parseSendRequest,
  REQUEST_KEY_RE,
  usesKeyedSend,
} from "./sendLogic.ts";
import {
  handOffResult,
  mapHandOffError,
  parseClaimRequest,
  toTeammates,
} from "../support-claim/handOff.ts";

const T = "4734ad00-0000-4000-b000-000000000001";
const U = "4734ad00-0000-4000-a000-000000000002";
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
    .filter((l) => !l.trim().startsWith("//")).join("\n");
const sendSrc = strip(
  await Deno.readTextFile(new URL("./index.ts", import.meta.url)),
);
const claimSrc = strip(
  await Deno.readTextFile(
    new URL("../support-claim/index.ts", import.meta.url),
  ),
);

function parsedKey(requestKey: unknown) {
  return parseSendRequest({ ticketId: T, content: "hi", requestKey });
}

Deno.test("requestKey: the 8 and 128 boundaries", () => {
  assertEquals(parsedKey("a".repeat(8)).ok, true);
  assertEquals(parsedKey("a".repeat(128)).ok, true);
  for (const bad of ["a".repeat(7), "a".repeat(129)]) {
    const r = parsedKey(bad);
    assertEquals(r.ok ? "accepted" : r.error, "requestKey_invalid");
  }
});

Deno.test("requestKey: look-alikes and wrong types are refused, never trimmed or coerced", () => {
  for (
    const bad of [
      "",
      "        ",
      " outbox:abcdefgh",
      "outbox:abcdefgh ",
      "abcdefgh\n",
      "abc\ndefgh",
      "clé-ünïcode-key",
      "outbox:abc/def",
      "abcdefgh;drop",
      "ａｂｃｄｅｆｇｈ",
      null,
      12345678,
      true,
      ["outbox:abcdefgh"],
      { k: "outbox:abcdefgh" },
    ]
  ) {
    const r = parsedKey(bad);
    assertEquals(
      r.ok ? "accepted" : r.error,
      "requestKey_invalid",
      JSON.stringify(bad),
    );
  }
  // The edge rule is the database CHECK, character for character.
  assertEquals(REQUEST_KEY_RE.source, "^[A-Za-z0-9:_-]{8,128}$");
  assertEquals(REQUEST_KEY_RE.flags, "");
});

Deno.test("holderCheck: only a real boolean counts; the string 'true' is today's path", () => {
  const asString = parseSendRequest({
    ticketId: T,
    content: "hi",
    holderCheck: "true",
  });
  assert(asString.ok);
  if (asString.ok) {
    assertEquals(asString.value.holderCheck, null);
    assertEquals(usesKeyedSend(asString.value), false);
  }
  const off = parseSendRequest({
    ticketId: T,
    content: "hi",
    holderCheck: false,
  });
  assert(off.ok);
  if (off.ok) assertEquals(usesKeyedSend(off.value), true);
});

Deno.test("held_by_other never carries an email or an empty name", () => {
  const map = (details: unknown) =>
    mapPostError({
      code: "PT409",
      message: "held_by_other",
      details: details as string,
    });
  assertEquals(map("Ada Obi"), {
    status: 409,
    error: "held_by_other",
    holder_name: "Ada Obi",
  });
  assertEquals(map("ada@mingla.test").holder_name, "Someone else");
  assertEquals(map("   ").holder_name, "Someone else");
  assertEquals(map(null).holder_name, "Someone else");
  // Other conflicts keep today's mapping, with no holder field.
  assertEquals(
    mapPostError({ code: "PT409", message: "request_key_conflict" }),
    {
      status: 409,
      error: "request_key_conflict",
    },
  );
  assertEquals(
    mapPostError({ code: "22023", message: "requestKey_invalid" }),
    {
      status: 400,
      error: "requestKey_invalid",
    },
  );
});

Deno.test("support-send: the holder check is asked for only on a staff send, and a replay notifies nobody", () => {
  assert(
    /p_holder_check:\s*senderIsStaff\s*&&\s*send\.holderCheck\s*===\s*true/
      .test(sendSrc),
  );
  assert(/p_sender_id:\s*user\.id/.test(sendSrc));
  const authAt = sendSrc.indexOf("auth.getUser()");
  const forbidAt = sendSrc.indexOf('actorMode === "requester" && !isRequester');
  const keyedAt = sendSrc.indexOf("issue_4734_post_support_message");
  assert(
    authAt > 0 && forbidAt > authAt && keyedAt > forbidAt,
    "the keyed send runs after the caller is verified and authorised",
  );
  const notifyAt = sendSrc.indexOf("functions/v1/notify-support");
  const guardAt = sendSrc.lastIndexOf("if (!replayed)", notifyAt);
  assert(
    guardAt > 0 && guardAt < notifyAt,
    "notify-support sits behind !replayed",
  );
});

Deno.test("support-claim: a hand-off body never chooses the caller", () => {
  for (
    const extra of [{ from: U }, { p_from: U }, { staffId: U }, { callerId: U }]
  ) {
    const r = parseClaimRequest({ ticketId: T, handTo: U, ...extra });
    assertEquals(r, {
      ok: true,
      value: { kind: "hand", ticketId: T, handTo: U },
    });
  }
  assert(/p_from:\s*user\.id/.test(claimSrc));
  assert(/p_caller:\s*user\.id/.test(claimSrc));
  const gateAt = claimSrc.indexOf('return json({ error: "Forbidden" }, 403)');
  const teamAt = claimSrc.indexOf("issue_4734_support_teammates");
  const handAt = claimSrc.indexOf("issue_4734_hand_support_ticket");
  assert(
    gateAt > 0 && teamAt > gateAt && handAt > gateAt,
    "the staff gate comes before both new branches",
  );
});

Deno.test("support-claim: hand-off body edges", () => {
  const p = (b: unknown) => {
    const r = parseClaimRequest(b);
    return r.ok ? r.value.kind : `${r.status}:${r.error}`;
  };
  assertEquals(p({ ticketId: T, handTo: null }), "400:handTo_invalid");
  assertEquals(p({ ticketId: T, handTo: "" }), "400:handTo_invalid");
  assertEquals(
    p({ ticketId: T, handTo: U, takeOver: false }),
    "400:bad_request",
  );
  assertEquals(
    p({ ticketId: T, handTo: U, takeOver: true }),
    "400:bad_request",
  );
  assertEquals(p({ handTo: U }), "400:ticketId_required");
  assertEquals(p({ action: "TEAMMATES" }), "400:ticketId_required");
  assertEquals(p([{ action: "teammates" }]), "400:ticketId_required");
  assertEquals(p({ action: "teammates", ticketId: "nope" }), "teammates");
  const upper = parseClaimRequest({ ticketId: T, handTo: U.toUpperCase() });
  assert(upper.ok && upper.value.kind === "hand" && upper.value.handTo === U);
});

Deno.test("support-claim: refusals never leak an email or the holder's id", () => {
  const r = mapHandOffError({
    code: "PT409",
    message: "claimed_by_other",
    details: "zara@mingla.test",
    hint: U,
  } as never);
  assertEquals(r.status, 409);
  assertEquals(r.body.holder_name, "Someone else");
  assert(!JSON.stringify(r.body).includes(U));
  assert(!JSON.stringify(r.body).includes("@"));
  assertEquals(
    mapHandOffError({ code: "42501", message: "forbidden" }).status,
    403,
  );
  // An unexpected database error is a plain 500, never its text.
  const raw = mapHandOffError({
    code: "22023",
    message: "ticket_from_and_to_required",
  });
  assertEquals(raw, { status: 500, body: { error: "hand_off_failed" } });
});

Deno.test("support-claim: only an answer naming the target as holder counts", () => {
  assertEquals(
    handOffResult(
      { status: "handed_off", assigned_staff_id: "someone-else" },
      T,
      U,
    ),
    null,
  );
  assertEquals(
    handOffResult({ status: "claimed", assigned_staff_id: U }, T, U),
    null,
  );
  assertEquals(handOffResult(null, T, U), null);
  const ok = handOffResult(
    {
      status: "already_theirs",
      assigned_staff_id: U.toUpperCase(),
      handed_to_name: "x@y.z",
    },
    T,
    U,
  );
  assertEquals(ok?.status, "already_theirs");
  assertEquals(ok?.handed_to_name, "Someone else");
});

Deno.test("support-claim: teammates drop malformed rows and never show an email", () => {
  assertEquals(
    toTeammates([
      { user_id: U, name: "ada@mingla.test", available: "yes" },
      { user_id: "not-a-uuid", name: "X", available: true },
      null,
      { name: "No id" },
    ]),
    [{ user_id: U, name: "Someone else", available: false }],
  );
  assertEquals(toTeammates({ rows: [] }), []);
});
