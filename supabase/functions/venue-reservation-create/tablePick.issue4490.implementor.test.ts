// #4490 P5 — the guest's table pick; #3729 — checked by the database's own
// resolver (one rule for single tables, preset pairs and table groups).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  TABLE_HOLD_PAYMENT_MAX_MINOR,
  tableHoldCharge,
  tablePickCheck,
} from "./tablePick.ts";

const VENUE = "00000000-4490-4000-8000-0000000000a1";
const T1 = "00000000-4490-4000-8000-0000000000b1";
const T2 = "00000000-4490-4000-8000-0000000000b2";

function client(result: { data: unknown; error: unknown }) {
  const calls: Array<{ name: string; params: Record<string, unknown> }> = [];
  return {
    calls,
    rpc: (name: string, params: Record<string, unknown>) => {
      calls.push({ name, params });
      return Promise.resolve(result);
    },
  };
}

Deno.test("a pick the resolver accepts is free, and the resolver gets the exact ids", async () => {
  const c = client({ data: [{ table_id: T2, joined_table_ids: [T1] }], error: null });
  assertEquals(
    await tablePickCheck(c, VENUE, "2026-11-21T19:00:00Z", 4, [T2, T1]),
    "free",
  );
  assertEquals(c.calls[0]?.name, "issue_4490_resolve_table_pick");
  assertEquals(c.calls[0]?.params.p_table_ids, [T2, T1]);
  assertEquals(c.calls[0]?.params.p_party_size, 4);
});

Deno.test("each database refusal comes back as its own code", async () => {
  for (
    const code of [
      "table_taken",
      "table_not_pickable",
      "table_not_fit",
      "table_pick_unavailable",
      "table_not_found",
    ]
  ) {
    const c = client({ data: null, error: { message: code } });
    assertEquals(
      await tablePickCheck(c, VENUE, "2026-11-21T19:00:00Z", 2, [T1]),
      code,
    );
  }
});

Deno.test("an unknown database error never reads as free", async () => {
  const c = client({ data: null, error: { message: "boom" } });
  assertEquals(
    await tablePickCheck(c, VENUE, "2026-11-21T19:00:00Z", 2, [T1]),
    "table_pick_unavailable",
  );
  const empty = client({ data: [], error: null });
  assertEquals(
    await tablePickCheck(empty, VENUE, "2026-11-21T19:00:00Z", 2, [T1]),
    "table_not_fit",
  );
});

Deno.test("the database total is charged unless it exceeds one-payment size", () => {
  assertEquals(tableHoldCharge("2500000"), {
    amountMinor: 2500000,
    error: null,
  });
  assertEquals(tableHoldCharge(null), { amountMinor: 0, error: null });
  assertEquals(tableHoldCharge(TABLE_HOLD_PAYMENT_MAX_MINOR + 1), {
    amountMinor: 0,
    error: "amount_too_large",
  });
});
