// #4928 S1: ticket-checkout-create links its new session to the buyer's unfinished checkout, by
// the cart's unfinishedKey, and never lets that link affect the checkout.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { linkUnfinishedCheckout } from "./unfinishedLink.ts";

const KEY = "49280000-0000-4000-8000-0000000000a1";
const EVENT = "49280000-0000-4000-8000-000000000001";
const SESSION = "49280000-0000-4000-8000-0000000000d1";

function client(result: { data: unknown; error: unknown } | Error) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result);
    },
  };
}

Deno.test("links the session by the cart's unfinishedKey", async () => {
  const c = client({ data: { linked: true, id: "x" }, error: null });
  assertEquals(await linkUnfinishedCheckout(c, KEY.toUpperCase(), EVENT, SESSION), true);
  assertEquals(c.calls, [{
    fn: "unfinished_checkout_link_session",
    args: { p_key: KEY, p_event: EVENT, p_session: SESSION },
  }]);
});

Deno.test("no key or a malformed key is a no-op (requests without one are unchanged)", async () => {
  for (const key of [undefined, null, "", "nope", 42]) {
    const c = client({ data: null, error: null });
    assertEquals(await linkUnfinishedCheckout(c, key, EVENT, SESSION), false);
    assertEquals(c.calls.length, 0);
  }
});

Deno.test("an RPC error or a throw fails open", async () => {
  assertEquals(
    await linkUnfinishedCheckout(client({ data: null, error: { message: "x" } }), KEY, EVENT, SESSION),
    false,
  );
  assertEquals(
    await linkUnfinishedCheckout(client(new Error("network")), KEY, EVENT, SESSION),
    false,
  );
});
