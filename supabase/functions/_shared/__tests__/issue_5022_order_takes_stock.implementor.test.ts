// #5022: free guest orders and staff pad orders take their stock once.
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { insertVenueOrderRow, takeVenueOrderStock } from "../venueOrderCore.ts";
import { venueOrderErrorCopy, venueOrderErrorStatus } from "../venueOrderPricing.ts";

type Answer = { data: unknown; error: { message: string } | null };
function client(answer: Answer) {
  const calls: Array<{ fn: string; args: unknown }> = [];
  // deno-lint-ignore no-explicit-any
  const supabase = {
    rpc: (
      fn: string,
      args: unknown,
    ) => (calls.push({ fn, args }), Promise.resolve(answer)),
  } as any;
  return { supabase, calls };
}

Deno.test("#5022 the order asks the database once, by its id", async () => {
  const { supabase, calls } = client({
    data: { ok: true, replayed: false },
    error: null,
  });
  assertEquals(await takeVenueOrderStock(supabase, "order-1"), {
    kind: "ok",
    replayed: false,
  });
  assertEquals(calls, [{
    fn: "issue_5022_order_take_stock",
    args: { p_order_id: "order-1" },
  }]);
});

Deno.test("#5022 too few left names the item and how many", async () => {
  const { supabase } = client({
    data: {
      ok: false,
      replayed: false,
      reason: "item_sold_out",
      itemName: "Jollof",
      left: 1,
    },
    error: null,
  });
  assertEquals(await takeVenueOrderStock(supabase, "o"), {
    kind: "sold_out",
    item: "Jollof",
    left: 1,
  });
});

Deno.test("#5022 an unknown answer is never read as stock taken", async () => {
  await assertRejects(() =>
    takeVenueOrderStock(
      client({ data: null, error: { message: "down" } }).supabase,
      "o",
    )
  );
  await assertRejects(() =>
    takeVenueOrderStock(client({ data: null, error: null }).supabase, "o")
  );
  await assertRejects(() =>
    takeVenueOrderStock(
      client({ data: { ok: false }, error: null }).supabase,
      "o",
    )
  );
  assertEquals(
    await takeVenueOrderStock(
      client({ data: { ok: false, reason: "order_not_ready" }, error: null })
        .supabase,
      "o",
    ),
    { kind: "not_ready" },
  );
});

const strip = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
const create = strip(
  await Deno.readTextFile(
    new URL("../../venue-order-create/index.ts", import.meta.url),
  ),
);
const staff = strip(
  await Deno.readTextFile(
    new URL("../../venue-order-staff/index.ts", import.meta.url),
  ),
);

/** A client whose insert step answers `answer`, and what was sent to it. */
function roundClient(answer: { data: unknown; error: { message: string } | null }) {
  const sent: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const touched: string[] = [];
  return {
    sent,
    touched,
    supabase: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        sent.push({ fn, args });
        return Promise.resolve(answer);
      },
      from: (table: string) => ({
        update: () => ({
          eq: () => {
            touched.push(table);
            return Promise.resolve({ error: null });
          },
        }),
      }),
    },
  };
}
const line = {
  menuItemId: "item-1",
  lineNo: 1,
  itemNameAtOrder: "Soda",
  unitPriceCents: 300,
  currency: "USD",
  quantity: 2,
  modifiersTotalCents: 50,
  lineTotalCents: 700,
  discountCents: 70,
  notes: "no ice",
  modifiers: [{
    menuModifierId: "mod-1",
    groupNameAtOrder: "Size",
    modifierNameAtOrder: "Large",
    priceDeltaCents: 50,
    currency: "USD",
  }],
  // deno-lint-ignore no-explicit-any
} as any;

Deno.test("#5022 an order, its lines and their choices are written in one database step", async () => {
  const c = roundClient({ data: { ok: true }, error: null });
  assertEquals(
    await insertVenueOrderRow(c.supabase, { session_id: "s", total_cents: 630 }, [line], "o"),
    { kind: "ok" },
  );
  assertEquals(c.sent, [{
    fn: "issue_5022_add_round",
    args: {
      p_order: { session_id: "s", total_cents: 630, id: "o" },
      p_lines: [{
        menu_item_id: "item-1",
        line_no: 1,
        item_name_at_order: "Soda",
        unit_price_cents: 300,
        currency: "USD",
        quantity: 2,
        modifiers_total_cents: 50,
        line_total_cents: 700,
        discount_cents: 70,
        notes: "no ice",
        modifiers: [{
          menu_modifier_id: "mod-1",
          group_name_at_order: "Size",
          modifier_name_at_order: "Large",
          price_delta_cents: 50,
          currency: "USD",
        }],
      }],
    },
  }]);
  assertEquals(c.touched, ["venue_order_sessions"]);
});

Deno.test("#5022 a refused round is told apart, and an unknown answer is an error", async () => {
  const ask = (data: unknown, error: { message: string } | null = null) =>
    insertVenueOrderRow(roundClient({ data, error }).supabase, { session_id: "s" }, [line], "o");
  assertEquals(
    await ask({ ok: false, reason: "session_not_addable", tabState: "settling" }),
    { kind: "not_addable", tabState: "settling" },
  );
  assertEquals(
    await ask({ ok: false, reason: "session_not_addable", tabState: null }),
    { kind: "not_addable", tabState: null },
  );
  assertEquals(
    await ask({ ok: false, replayed: false, reason: "item_sold_out", itemName: "Soda", left: 1 }),
    { kind: "sold_out", item: "Soda", left: 1 },
  );
  await assertRejects(() => ask(null));
  await assertRejects(() => ask({ ok: false, reason: "order_not_ready" }));
  await assertRejects(() => ask(null, { message: "deadlock detected" }), Error, "deadlock");
});

Deno.test("#5022 a round after the bill is refused in words for the guest and for staff", () => {
  assertEquals(venueOrderErrorStatus("table_bill_sent"), 409);
  assertEquals(
    venueOrderErrorCopy("table_bill_sent", "guest"),
    "Your table's bill has already gone out, so this order wasn't placed and nothing was charged. Please ask your server.",
  );
  assertEquals(
    venueOrderErrorCopy("session_not_addable", "staff"),
    "That tab has been closed. Start a new order for this table.",
  );
});

Deno.test("#5022 a free order is written with its stock taken, and only then tells the venue", () => {
  const insert = create.indexOf("await insertVenueOrderRow(");
  const soldOut = create.indexOf('if (added.kind === "sold_out") return failSoldOut(added);', insert);
  const free = create.indexOf("if (!movesMoney) {", insert);
  const alert = create.indexOf("fireVenueOrderPlacedForOrder(supabase, orderId)", free);
  const done = create.indexOf('kind: "free_completed"', free);
  assert(insert > 0 && soldOut > insert && free > soldOut && alert > free && done > alert);
  assert(!create.includes('payment_status: movesMoney ? "pending" : "paid"'));
});

Deno.test("#5022 a guest order: refused while the bill is out, before any discount is held or anything charged", () => {
  const replay = create.indexOf('kind: "already_created"');
  const early = create.indexOf('if (session?.tab_state === "settling") return fail("table_bill_sent");');
  assert(replay > 0 && early > replay);
  assert(early < create.indexOf("callReserveDiscountUses(supabase, {"));
  // Lost the race: the held discount goes back, and no provider is called.
  const insert = create.indexOf("await insertVenueOrderRow(");
  const late = create.indexOf('if (added.kind === "not_addable") {', insert);
  const back = create.indexOf("await releaseDiscountUses();", late);
  const answer = create.indexOf('return fail("table_bill_sent");', late);
  assert(late > insert && back > late && answer > back);
  for (const charge of ["paystackInitializeTransaction({", "checkout.sessions.create(", "paymentIntents.create("]) {
    assert(create.indexOf(charge) > answer, charge);
  }
});

Deno.test("#5022 a guest whose table was closed starts a new sitting instead of being stuck", () => {
  assert(create.includes('data.tab_state !== "closed" && data.tab_state !== "voided"'));
  const insert = create.indexOf("await insertVenueOrderRow(");
  const again = create.indexOf("orderRow.session_id = minted;", insert);
  assert(again > insert && create.indexOf("await insertVenueOrderRow(", again) > again);
});

Deno.test("#5022 a repeat of a free order finishes it before it is answered", () => {
  const replay = create.indexOf("await findReplayableVenueOrder(");
  const take = create.indexOf(
    "takeVenueOrderStock(supabase, String(existing.id))",
  );
  assert(
    replay > 0 && take > replay &&
      take < create.indexOf('kind: "already_created"'),
  );
});

Deno.test("#5022 the staff pad: a repeat is answered first, and a refused round is never called created", () => {
  const start = staff.indexOf("async function handleStaffCreate(");
  const body = staff.slice(
    start,
    staff.indexOf("async function handleSettle("),
  );
  const replay = body.indexOf(
    "staffOrderStockRefusal(supabase, String(existing.id))",
  );
  const closed = body.indexOf("await assertSessionAcceptsRound(");
  const insert = body.indexOf("await insertVenueOrderRow(");
  const late = body.indexOf('if (added.kind === "not_addable") {', insert);
  const back = body.indexOf("await releaseDiscountUses();", late);
  const words = body.indexOf('return fail("session_not_addable");', late);
  const soldOut = body.indexOf('if (added.kind === "sold_out") return failSoldOut(added);', insert);
  assert(replay > 0 && replay < body.indexOf("replayed: true"));
  assert(closed > body.indexOf("replayed: true") && closed < body.indexOf("callReserveDiscountUses(supabase, {"));
  assert(late > insert && back > late && words > back && soldOut > insert);
  assert(soldOut < body.lastIndexOf('kind: "staff_order_created"'));
});
