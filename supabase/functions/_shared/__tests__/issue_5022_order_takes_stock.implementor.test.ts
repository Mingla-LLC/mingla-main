// #5022: free guest orders and staff pad orders take their stock once.
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { takeVenueOrderStock } from "../venueOrderCore.ts";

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

Deno.test("#5022 a free order is written pending, takes its stock, and only then tells the venue", () => {
  const insert = create.indexOf("await insertVenueOrderRow(");
  const free = create.indexOf("if (!movesMoney) {", insert);
  const take = create.indexOf("takeVenueOrderStock(supabase, orderId)", free);
  const alert = create.indexOf(
    "fireVenueOrderPlacedForOrder(supabase, orderId)",
    free,
  );
  const done = create.indexOf('kind: "free_completed"', free);
  assert(
    insert > 0 && free > insert && take > free && alert > take && done > alert,
  );
  assert(!create.includes('payment_status: movesMoney ? "pending" : "paid"'));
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

Deno.test("#5022 the staff pad takes stock on a new order and on a repeat, before it says created", () => {
  const start = staff.indexOf("async function handleStaffCreate(");
  const body = staff.slice(
    start,
    staff.indexOf("async function handleSettle("),
  );
  const replay = body.indexOf(
    "staffOrderStockRefusal(supabase, String(existing.id))",
  );
  const insert = body.indexOf("await insertVenueOrderRow(");
  const fresh = body.indexOf("staffOrderStockRefusal(supabase, orderId)");
  assert(replay > 0 && replay < body.indexOf("replayed: true"));
  assert(
    fresh > insert && fresh < body.lastIndexOf('kind: "staff_order_created"'),
  );
});
