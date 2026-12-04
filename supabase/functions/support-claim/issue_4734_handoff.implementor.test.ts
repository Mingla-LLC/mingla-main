// #4734 — support-claim: Hand to a teammate and the teammates list.
// Bodies without the new fields are today's claim, unchanged.
//
// Run:
//   deno test --allow-read supabase/functions/support-claim/issue_4734_handoff.implementor.test.ts

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handOffResult,
  mapHandOffError,
  parseClaimRequest,
  toTeammates,
} from "./handOff.ts";

const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((line) => !line.trim().startsWith("//")).join("\n");
const TICKET = "47340000-0000-4000-8000-000000000101";
const ADA = "47340000-0000-4000-8000-0000000000a2";

Deno.test("today's claim bodies parse as before", () => {
  assertEquals(parseClaimRequest({ ticketId: TICKET }), {
    ok: true,
    value: { kind: "claim", ticketId: TICKET, takeOver: false },
  });
  assertEquals(parseClaimRequest({ ticketId: TICKET, takeOver: true }), {
    ok: true,
    value: { kind: "claim", ticketId: TICKET, takeOver: true },
  });
  assertEquals(parseClaimRequest({ ticketId: TICKET, takeOver: "yes" }), {
    ok: true,
    value: { kind: "claim", ticketId: TICKET, takeOver: false },
  });
  for (const bad of [null, {}, { ticketId: "nope" }, "text"]) {
    assertEquals(parseClaimRequest(bad), {
      ok: false,
      status: 400,
      error: "ticketId_required",
    });
  }
});

Deno.test("the teammates action and a hand-off body", () => {
  assertEquals(parseClaimRequest({ action: "teammates" }), {
    ok: true,
    value: { kind: "teammates" },
  });
  assertEquals(
    parseClaimRequest({ ticketId: TICKET, handTo: ADA.toUpperCase() }),
    {
      ok: true,
      value: { kind: "hand", ticketId: TICKET, handTo: ADA },
    },
  );
  assertEquals(parseClaimRequest({ ticketId: TICKET, handTo: "ada" }), {
    ok: false,
    status: 400,
    error: "handTo_invalid",
  });
  assertEquals(parseClaimRequest({ ticketId: TICKET, handTo: null }), {
    ok: false,
    status: 400,
    error: "handTo_invalid",
  });
  assertEquals(
    parseClaimRequest({ ticketId: TICKET, handTo: ADA, takeOver: true }),
    {
      ok: false,
      status: 400,
      error: "bad_request",
    },
  );
  assertEquals(parseClaimRequest({ handTo: ADA }), {
    ok: false,
    status: 400,
    error: "ticketId_required",
  });
});

Deno.test("refusals map to the spec's codes; names are never emails", () => {
  assertEquals(
    mapHandOffError({
      code: "PT409",
      message: "claimed_by_other",
      details: "Zara Bello",
    }),
    {
      status: 409,
      body: {
        error: "claimed_by_other",
        message: "Zara Bello has this.",
        holder_name: "Zara Bello",
      },
    },
  );
  assertEquals(
    mapHandOffError({
      code: "PT409",
      message: "claimed_by_other",
      details: "zara@usemingla.com",
    }).body
      .holder_name,
    "Someone else",
  );
  assertEquals(mapHandOffError({ code: "PT409", message: "ticket_closed" }), {
    status: 409,
    body: { error: "ticket_closed" },
  });
  assertEquals(
    mapHandOffError({ code: "22023", message: "cannot_hand_to_self" }),
    {
      status: 400,
      body: { error: "cannot_hand_to_self" },
    },
  );
  assertEquals(
    mapHandOffError({ code: "22023", message: "teammate_unavailable" }),
    {
      status: 400,
      body: { error: "teammate_unavailable" },
    },
  );
  assertEquals(
    mapHandOffError({ code: "P0002", message: "ticket_not_found" }),
    {
      status: 404,
      body: { error: "ticket_not_found" },
    },
  );
  assertEquals(
    mapHandOffError({ code: "42501", message: "forbidden" }).status,
    403,
  );
  assertEquals(mapHandOffError({ code: "XX000", message: "boom" }), {
    status: 500,
    body: { error: "hand_off_failed" },
  });
});

Deno.test("a hand-off counts only when the target is the new holder", () => {
  assertEquals(
    handOffResult(
      {
        status: "handed_off",
        assigned_staff_id: ADA,
        handed_to_name: "Ada Obi",
      },
      TICKET,
      ADA,
    ),
    {
      ok: true,
      ticket_id: TICKET,
      assigned_staff_id: ADA,
      status: "handed_off",
      handed_to_name: "Ada Obi",
    },
  );
  assertEquals(
    handOffResult(
      {
        status: "already_theirs",
        assigned_staff_id: ADA,
        handed_to_name: "Ada Obi",
      },
      TICKET,
      ADA,
    )
      ?.status,
    "already_theirs",
  );
  assertEquals(
    handOffResult(
      { status: "handed_off", assigned_staff_id: TICKET, handed_to_name: "x" },
      TICKET,
      ADA,
    ),
    null,
  );
  assertEquals(
    handOffResult({ status: "claimed", assigned_staff_id: ADA }, TICKET, ADA),
    null,
  );
  assertEquals(handOffResult(null, TICKET, ADA), null);
});

Deno.test("teammates rows: names never emails, malformed rows dropped", () => {
  assertEquals(
    toTeammates([
      { user_id: ADA, name: "Ada Obi", available: true },
      { user_id: TICKET, name: "zara@usemingla.com", available: false },
      { user_id: "bad", name: "x", available: true },
      null,
    ]),
    [
      { user_id: ADA, name: "Ada Obi", available: true },
      { user_id: TICKET, name: "Someone else", available: false },
    ],
  );
  assertEquals(toTeammates(null), []);
});

Deno.test("both new actions run after the staff check, as the verified caller", () => {
  const staffGate = code.indexOf(
    'if (isStaff !== true && isAdmin !== true) return json({ error: "Forbidden" }, 403);',
  );
  const teammates = code.search(
    /admin\.rpc\(\s*"issue_4734_support_teammates"/,
  );
  const hand = code.search(/admin\.rpc\(\s*"issue_4734_hand_support_ticket"/);
  assert(staffGate > 0 && teammates > staffGate && hand > staffGate);
  assertStringIncludes(code, "p_caller: user.id,");
  assertStringIncludes(code, "p_from: user.id,");
  assert(
    !/p_from:\s*(body|request\.handTo)/.test(code),
    "the hander is never taken from the body",
  );
  assertStringIncludes(code, 'admin.rpc("claim_support_ticket", {');
});

Deno.test("the new owner's push is queued by the hand-off function, never from here", async () => {
  // One alert per real hand-off, in the same transaction as the hand-off
  // (proven by the pg17 suite, T-ALERT); this function adds no second send.
  assert(
    !code.includes("notify-support"),
    "support-claim sends no notification",
  );
  assert(!code.includes("enqueue_alert"), "no alert is queued from the edge");
  assert(!code.includes("support_assigned"), "no notification type is used");
  const migration = await Deno.readTextFile(
    new URL(
      "../../migrations/20290101124734_issue_4734_support_handoff_and_send_keys.sql",
      import.meta.url,
    ),
  );
  const fn = migration.slice(
    migration.indexOf("FUNCTION public.issue_4734_hand_support_ticket"),
    migration.indexOf(
      "REVOKE ALL ON FUNCTION public.issue_4734_hand_support_ticket",
    ),
  );
  const enqueue = fn.indexOf("PERFORM public.issue_3988_enqueue_alert(");
  assert(
    enqueue > fn.indexOf("'already_theirs'"),
    "queued after the already_theirs return",
  );
  assert(
    enqueue > fn.indexOf("'claimed_by_other'"),
    "queued after every refusal",
  );
  assertStringIncludes(
    fn.slice(enqueue),
    "'business.support_ticket_reply',\n    p_to,",
  );
  assertStringIncludes(fn.slice(enqueue), "'handed_off', true");
});
