// #4830 — Buy X, get Y free offer refusals from the SQL writer reach the Host
// as stable details (worded in packages/offering-rendering/
// discountWriteRefusalCopy.ts), never a bare 500. Messages are the exact
// errors issue_3872_target_guard and the brand_discounts CHECKs raise.
// FAILS-ON-REVERT: drop offer_overlap / offer_needs_paid_ticket from DETAILS
// or bd_bxgy_shape from CONSTRAINT_DETAILS in index.ts -> 500 "internal".
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createDiscountUpsertHandler } from "../index.ts";

async function answer(error: { message: string; code?: string }) {
  const handler = createDiscountUpsertHandler({
    actorId: () => Promise.resolve("actor-1"),
    rpc: () => Promise.resolve({ data: null, error }),
  });
  const response = await handler(
    new Request("https://example.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "create",
        payload: { kind: "buy_x_get_y", valueType: "free_units" },
      }),
    }),
  );
  return { status: response.status, body: await response.json() };
}

Deno.test("#4830 an overlapping offer and an offer on a free ticket are refusals", async () => {
  for (const detail of ["offer_overlap", "offer_needs_paid_ticket"]) {
    assertEquals(await answer({ message: detail, code: "P0001" }), {
      status: 409,
      body: { error: "discount_write_failed", detail },
    });
  }
});

Deno.test("#4830 an offer's shape CHECKs map to offer_shape_invalid (422)", async () => {
  for (const name of ["bd_bxgy_shape", "brand_discounts_buy_qty_check", "brand_discounts_get_qty_check"]) {
    assertEquals(
      await answer({
        message: `new row for relation "brand_discounts" violates check constraint "${name}"`,
        code: "23514",
      }),
      { status: 422, body: { error: "discount_write_failed", detail: "offer_shape_invalid" } },
      name,
    );
  }
});
