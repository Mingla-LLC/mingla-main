// #4734 — support-send: an optional request key (a retried message is never
// posted twice) and an optional holder check (a staff send into a
// conversation a teammate has is refused). Without either field the send is
// today's path, unchanged.
//
// Run:
//   deno test --allow-read supabase/functions/support-send/issue_4734_request_key.implementor.test.ts

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { mapPostError, parseSendRequest, usesKeyedSend } from "./sendLogic.ts";

const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
/** Code only: comments may describe what the code does. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((line) => !line.trim().startsWith("//")).join("\n");
const TICKET = "47340000-0000-4000-8000-000000000101";

function parse(extra: Record<string, unknown>) {
  return parseSendRequest({ ticketId: TICKET, content: "hi", ...extra });
}

Deno.test("a well-formed request key is kept; the old body has neither field", () => {
  const keyed = parse({ requestKey: "outbox:1a2b3c4d-5e6f" });
  assert(keyed.ok);
  if (keyed.ok) {
    assertEquals(keyed.value.requestKey, "outbox:1a2b3c4d-5e6f");
    assertEquals(keyed.value.holderCheck, null);
    assertEquals(usesKeyedSend(keyed.value), true);
  }
  const plain = parse({});
  assert(plain.ok);
  if (plain.ok) {
    assertEquals(plain.value.requestKey, null);
    assertEquals(plain.value.holderCheck, null);
    assertEquals(usesKeyedSend(plain.value), false);
  }
});

Deno.test("a malformed request key is 400 requestKey_invalid", () => {
  for (
    const bad of [
      "short",
      "has a space",
      "k".repeat(129),
      "emoji🙂emoji",
      "semi;colon-key",
      42,
      null,
      "",
    ]
  ) {
    assertEquals(parse({ requestKey: bad }), {
      ok: false,
      status: 400,
      error: "requestKey_invalid",
    }, String(bad));
  }
  const longest = parse({ requestKey: "k".repeat(128) });
  assert(longest.ok, "128 characters is allowed");
});

Deno.test("holderCheck is read only as a boolean; either field takes the keyed send", () => {
  const on = parse({ holderCheck: true });
  const off = parse({ holderCheck: false });
  const junk = parse({ holderCheck: "yes" });
  assert(on.ok && off.ok && junk.ok);
  if (on.ok && off.ok && junk.ok) {
    assertEquals(on.value.holderCheck, true);
    assertEquals(off.value.holderCheck, false);
    assertEquals(usesKeyedSend(off.value), true);
    assertEquals(
      junk.value.holderCheck,
      null,
      "not a boolean: ignored like any unknown field",
    );
    assertEquals(usesKeyedSend(junk.value), false);
  }
});

Deno.test("held_by_other passes on the holder's name, never an email", () => {
  assertEquals(
    mapPostError({
      code: "PT409",
      message: "held_by_other",
      details: "Ada Obi",
    }),
    { status: 409, error: "held_by_other", holder_name: "Ada Obi" },
  );
  assertEquals(
    mapPostError({
      code: "PT409",
      message: "held_by_other",
      details: "ada@usemingla.com",
    }),
    { status: 409, error: "held_by_other", holder_name: "Someone else" },
  );
  assertEquals(
    mapPostError({ code: "PT409", message: "held_by_other", details: null }),
    { status: 409, error: "held_by_other", holder_name: "Someone else" },
  );
  assertEquals(
    mapPostError({ code: "PT409", message: "request_key_conflict" }),
    {
      status: 409,
      error: "request_key_conflict",
    },
  );
  assertEquals(mapPostError({ code: "22023", message: "requestKey_invalid" }), {
    status: 400,
    error: "requestKey_invalid",
  });
});

Deno.test("without either field the send calls today's function with today's arguments", () => {
  assertStringIncludes(
    code,
    'await admin.rpc("issue_4382_post_support_message", postArgs)',
  );
  const args = code.slice(
    code.indexOf("const postArgs = {"),
    code.indexOf("};", code.indexOf("const postArgs = {")),
  );
  assert(!args.includes("p_request_key"), "the old call never carries the key");
  assert(
    !args.includes("p_holder_check"),
    "the old call never carries the holder check",
  );
  assertStringIncludes(code, "const keyed = usesKeyedSend(send);");
  assertStringIncludes(code, "...(keyed ? { replayed } : {})");
});

Deno.test("the keyed send passes the key, and the holder check only for staff", () => {
  assertStringIncludes(code, 'admin.rpc("issue_4734_post_support_message", {');
  assertStringIncludes(code, "p_request_key: send.requestKey,");
  assertStringIncludes(
    code,
    "p_holder_check: senderIsStaff && send.holderCheck === true,",
  );
});

Deno.test("a replayed key tells nobody again; held_by_other answers with the holder", () => {
  const replayGate = code.indexOf("if (!replayed) {");
  const notify = code.indexOf("/functions/v1/notify-support");
  assert(
    replayGate > 0 && notify > replayGate,
    "notify-support sits behind the replay gate",
  );
  assertStringIncludes(
    code,
    "return json({ error: mapped.error, holder_name: mapped.holder_name }, mapped.status);",
  );
});
