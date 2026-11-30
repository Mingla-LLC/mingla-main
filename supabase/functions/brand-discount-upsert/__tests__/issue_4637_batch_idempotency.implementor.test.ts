// MINGLA-INVARIANT: I-ARI-BATCH-EXACTLY-ONCE | issue #4637 | A batch discount row uses its exact <pending_id>:<index> key at the transactional SQL writer.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createDiscountUpsertHandler } from "../index.ts";

Deno.test("#4637 batch create routes the exact operation key to the receipt-backed RPC", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const handler = createDiscountUpsertHandler({
    actorId: () => Promise.resolve("46370000-0000-4000-8000-000000000001"),
    rpc: (name, args) => {
      calls.push({ name, args });
      return Promise.resolve({ data: { id: "discount-1" }, error: null });
    },
  });
  const operationKey = "46370000-0000-4000-8000-000000000099:13";
  const response = await handler(
    new Request("http://local.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "create",
        operationKey,
        payload: { brandId: "brand-1", kind: "code", code: "HOST14" },
      }),
    }),
  );
  assertEquals(response.status, 200);
  assertEquals(calls, [{
    name: "ari_create_batch_discount",
    args: {
      p_actor: "46370000-0000-4000-8000-000000000001",
      p_operation_key: operationKey,
      p_payload: { brandId: "brand-1", kind: "code", code: "HOST14" },
    },
  }]);
});

Deno.test("#4637 operation keys cannot be attached to non-create discount writes", async () => {
  let called = false;
  const handler = createDiscountUpsertHandler({
    actorId: () => Promise.resolve("46370000-0000-4000-8000-000000000001"),
    rpc: () => {
      called = true;
      return Promise.resolve({ data: null, error: null });
    },
  });
  const response = await handler(
    new Request("http://local.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "end",
        operationKey: "46370000-0000-4000-8000-000000000099:0",
        payload: { id: "discount-1" },
      }),
    }),
  );
  assertEquals(response.status, 400);
  assertEquals(called, false);
});

Deno.test("#4637 malformed batch operation keys stop before SQL", async () => {
  let called = false;
  const handler = createDiscountUpsertHandler({
    actorId: () => Promise.resolve("46370000-0000-4000-8000-000000000001"),
    rpc: () => {
      called = true;
      return Promise.resolve({ data: null, error: null });
    },
  });
  const response = await handler(
    new Request("http://local.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "create",
        operationKey: "46370000-0000-4000-8000-000000000099",
        payload: { brandId: "brand-1", kind: "code", code: "HOST14" },
      }),
    }),
  );
  assertEquals(response.status, 400);
  assertEquals(called, false);
});
