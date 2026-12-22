// issue #3281 (bundle 5) — G5: a door sale on an event that is cancelled, or
// whose every date is cancelled.
//
//   1 doorErrorFromDb keeps door_event_unavailable as its own code (it used to
//     fold into invalid_lines, so the Host said "pick a ticket");
//   2 Ari start_door_sale with event_id: every date cancelled → no route and no
//     ticket_types read; a cancelled/ended status → no route; one open date or
//     no date rows → the door sale route; the events read failing → READ_FAILED;
//   3 Ari start_door_sale for a brand only counts open dates
//     (.is("event_dates.cancelled_at", null));
//   4 manage_event_door_sale create refused with door_event_unavailable is a
//     definite DOMAIN_REFUSED ("Nothing was recorded."), never RPC_FAILED: the
//     code is a row of the #3355 D-9 refusal table (ariRefusalCopy.ts), so
//     callRpc types it on the direct call (4a) and the confirm path's
//     retypeAriRefusal types it at confirm time, terminal and 409, even for a
//     transport-shaped RPC_FAILED / EDGE_FAILED carrying the token (4b, 4c).
//
// FAILS-ON-REVERT: fold door_event_unavailable back into invalid_lines → 1;
// drop the explicit-event read → 2; drop the brand-path filter → 3; remove
// the door_event_unavailable row from ARI_REFUSAL_COPY → 4a, 4b, 4c.
//
// Run:
//   deno test --allow-env --allow-net --allow-read --no-check supabase/functions/_shared/__tests__/issue_3281_door_closed_event.implementor.test.ts
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { doorErrorFromDb } from "../doorPay.ts";
import { startDoorSale } from "../agentBrandSetupTools.ts";
import { DOMAIN_TOOLS } from "../agentDomainTools.ts";
import { retypeAriRefusal, ToolError } from "../agentToolHelpers.ts";
import {
  ARI_REFUSAL_CODES,
  ARI_REFUSAL_COPY,
  detectAriRefusalCode,
  DOMAIN_REFUSED_CODE,
} from "../ariRefusalCopy.ts";
import { mapLegacyAriErrorCode } from "../agentReliability.ts";
import {
  isAmbiguousExecutionFailure,
  toolErrorHttpStatus,
} from "../../agent-confirm-action/executionOutcome.ts";

const BRAND = "32810000-0000-4000-b000-0000000000b5";
const EVENT = "32810000-0000-4000-e000-0000000000b5";
const TIER = "32810000-0000-4000-f000-0000000000b5";
const OPERATION = "32810000-0000-4000-a000-0000000000b5";

type Result = { data: unknown; error: { message: string } | null };

// A recording PostgREST fake: every builder call is kept as "table.method(args)".
function recordingClient(results: Record<string, Result>) {
  const calls: string[] = [];
  const client = {
    rpc: () => Promise.resolve({ data: null, error: null }),
    from(table: string) {
      const result = results[table] ?? { data: null, error: null };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "is", "gt", "limit"]) {
        q[m] = (...args: unknown[]) => {
          calls.push(`${table}.${m}(${args.map((a) => JSON.stringify(a)).join(",")})`);
          return q;
        };
      }
      q.maybeSingle = () => {
        calls.push(`${table}.maybeSingle()`);
        return Promise.resolve(result);
      };
      q.then = (resolve: (v: unknown) => void) => resolve(result);
      return q;
    },
  };
  return { client, calls };
}

const run = (args: Record<string, unknown>, client: unknown) =>
  startDoorSale.executor(args, client as never, "u", {} as never) as Promise<Record<string, unknown>>;

Deno.test("#3281 b5 1 — doorErrorFromDb keeps door_event_unavailable as its own code", () => {
  assertEquals(
    doorErrorFromDb('ERROR: door_event_unavailable (SQLSTATE 22023)'),
    { error: "door_event_unavailable", status: 400 },
  );
  assertEquals(doorErrorFromDb("invalid_lines"), { error: "invalid_lines", status: 400 });
  assertEquals(doorErrorFromDb("door_event_date_invalid"), { error: "invalid_lines", status: 400 });
});

Deno.test("#3281 b5 2a — start_door_sale on an event whose every date is cancelled: no route, no ticket read", async () => {
  const f = recordingClient({
    events: { data: { id: EVENT, status: "scheduled", event_dates: [{ cancelled_at: "2026-12-01T00:00:00Z" }, { cancelled_at: "2026-12-02T00:00:00Z" }] }, error: null },
    ticket_types: { data: { id: TIER }, error: null },
  });
  const r = await run({ event_id: EVENT, ticket_type_id: TIER, quantity: 1 }, f.client);
  assertEquals(r.route, null);
  assert(String(r.message).includes("cancelled"), String(r.message));
  assert(f.calls.includes(`events.eq("id","${EVENT}")`), f.calls.join("\n"));
  assertEquals(f.calls.filter((c) => c.startsWith("ticket_types.")), []);
});

Deno.test("#3281 b5 2b — a cancelled or ended event status: no route", async () => {
  for (const status of ["cancelled", "ended", "draft"]) {
    const f = recordingClient({ events: { data: { id: EVENT, status, event_dates: [] }, error: null } });
    const r = await run({ event_id: EVENT }, f.client);
    assertEquals(r.route, null, status);
  }
  const missing = recordingClient({ events: { data: null, error: null } });
  assertEquals((await run({ event_id: EVENT }, missing.client)).route, null);
});

Deno.test("#3281 b5 2c — one open date, or no date rows at all: the door sale route as before", async () => {
  const mixed = recordingClient({
    events: { data: { id: EVENT, status: "live", event_dates: [{ cancelled_at: "2026-12-01T00:00:00Z" }, { cancelled_at: null }] }, error: null },
    ticket_types: { data: { id: TIER }, error: null },
  });
  const r1 = await run({ event_id: EVENT, ticket_type_id: TIER, quantity: 2 }, mixed.client);
  assert(String(r1.route).startsWith(`/event/${EVENT}/door/sell?draft=`), String(r1.route));
  assertEquals(r1.takes_payment, false);
  const none = recordingClient({ events: { data: { id: EVENT, status: "scheduled", event_dates: [] }, error: null } });
  assertEquals((await run({ event_id: EVENT }, none.client)).route, `/event/${EVENT}/door/sell`);
});

Deno.test("#3281 b5 2d — the events read failing is READ_FAILED, never a route", async () => {
  const f = recordingClient({ events: { data: null, error: { message: "boom" } } });
  const err = await assertRejects(() => run({ event_id: EVENT }, f.client), ToolError);
  assertEquals((err as ToolError).code, "READ_FAILED");
});

Deno.test("#3281 b5 3 — start_door_sale for a brand counts only open dates", async () => {
  const f = recordingClient({ events: { data: [], error: null } });
  const r = await run({ brand_id: BRAND }, f.client);
  assertEquals(r.route, null);
  assert(f.calls.includes('events.is("event_dates.cancelled_at",null)'), f.calls.join("\n"));
});

const DOOR_CLOSED = "This event is cancelled or has ended, so it can't take door sales. Nothing was recorded.";

function doorSaleTool() {
  const tool = DOMAIN_TOOLS.find((t) => t.name === "manage_event_door_sale");
  assert(tool);
  return tool;
}

function doorSaleClient(rpcError: string) {
  return {
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.is = () => q;
      q.maybeSingle = () => Promise.resolve({ data: { id: EVENT, brand_id: BRAND }, error: null });
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: { message: rpcError } }),
  };
}

const CREATE_ARGS = {
  brand_id: BRAND,
  event_id: EVENT,
  action: "create",
  payment_method: "cash",
  lines: [{ ticket_type_id: TIER, quantity: 1 }],
};

const createFailure = (rpcError: string) =>
  assertRejects(
    () =>
      doorSaleTool().executor(CREATE_ARGS, doorSaleClient(rpcError) as never, "u", { operationId: OPERATION } as never) as Promise<unknown>,
    ToolError,
  ) as Promise<ToolError>;

Deno.test("#3281 b5 4a — door_event_unavailable is a row of the #3355 D-9 table; the direct create call is DOMAIN_REFUSED", async () => {
  assert(ARI_REFUSAL_CODES.includes("door_event_unavailable"));
  assertEquals(ARI_REFUSAL_COPY.door_event_unavailable.message, DOOR_CLOSED);
  assertEquals(ARI_REFUSAL_COPY.door_event_unavailable.fixRoute, null);
  // Whole tokens only: a longer code that contains it is another refusal.
  assertEquals(detectAriRefusalCode("ERROR: door_event_unavailable (SQLSTATE 22023)"), "door_event_unavailable");
  assertEquals(detectAriRefusalCode("door_event_unavailable_for_tier"), null);

  for (const raw of ["door_event_unavailable", 'ERROR:  door_event_unavailable\nCONTEXT: PL/pgSQL function issue_4830_door_price']) {
    const err = await createFailure(raw);
    assertEquals(err.code, DOMAIN_REFUSED_CODE, raw);
    assertEquals(err.message, DOOR_CLOSED);
    assert(!err.message.includes("door_event_unavailable"), err.message);
  }
  // Any other RPC failure stays ambiguous (the confirm path verifies it).
  assertEquals((await createFailure("connection reset")).code, "RPC_FAILED");
});

Deno.test("#3281 b5 4b — at confirm time the refusal is terminal, 409 and worded", async () => {
  // The confirm handler's own sequence: executor throws → retypeAriRefusal →
  // isAmbiguousExecutionFailure / toolErrorHttpStatus (executionOutcome.ts).
  const err = retypeAriRefusal(await createFailure("door_event_unavailable"));
  assert(err instanceof ToolError);
  assertEquals(err.code, DOMAIN_REFUSED_CODE);
  assertEquals(err.message, DOOR_CLOSED);
  // Terminal even if the tool were receipt-backed: nothing was recorded.
  assertEquals(isAmbiguousExecutionFailure(true, err), false);
  assertEquals(toolErrorHttpStatus(err.code), 409);
  assertEquals(mapLegacyAriErrorCode(err.code), "DOMAIN_ACTION_REFUSED");
  // A real transport failure on the same write keeps its ambiguity.
  const transport = retypeAriRefusal(await createFailure("fetch failed: connection reset"));
  assert(transport instanceof ToolError);
  assertEquals(transport.code, "RPC_FAILED");
  assertEquals(isAmbiguousExecutionFailure(true, transport), true);
});

Deno.test("#3281 b5 4c — retypeAriRefusal types an untyped door_event_unavailable failure from any door path", () => {
  for (
    const raw of [
      new ToolError("RPC_FAILED", "biz_door_sale_record: door_event_unavailable"),
      new ToolError("EDGE_FAILED", "door-tap-intent: door_event_unavailable"),
      new ToolError("WRITE_FAILED", "ERROR: door_event_unavailable (SQLSTATE 22023)"),
    ]
  ) {
    const err = retypeAriRefusal(raw);
    assert(err instanceof ToolError);
    assertEquals(err.code, DOMAIN_REFUSED_CODE, raw.code);
    assertEquals(err.message, DOOR_CLOSED);
    assertEquals(isAmbiguousExecutionFailure(true, err), false);
  }
  // An already-typed error keeps its meaning.
  const typed = new ToolError("INVALID_ARGS", "door_event_unavailable");
  assertEquals(retypeAriRefusal(typed), typed);
});

