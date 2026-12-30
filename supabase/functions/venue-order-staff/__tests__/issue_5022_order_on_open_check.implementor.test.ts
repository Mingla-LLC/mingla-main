// Issue #5022 — cancelling an order that is on an open Till check is refused in
// words that say where to go (the database raises order_on_open_check, proved
// in issue_5022_till_close_empty.implementor.pg17.test.sql).
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  venueOrderErrorCopy,
  venueOrderErrorStatus,
} from "../../_shared/venueOrderPricing.ts";

const source = await Deno.readTextFile(new URL("../index.ts", import.meta.url));

Deno.test("#5022 order_on_open_check answers 409 with the Till sentence", () => {
  const map = source.slice(
    source.indexOf("function mapQueueRpcError("),
    source.indexOf("async function handleTransition("),
  );
  assert(
    /message\.includes\("order_on_open_check"\)\) \{\s*return fail\("order_on_open_check"\);/
      .test(map),
  );
  assertEquals(venueOrderErrorStatus("order_on_open_check"), 409);
  assertEquals(
    venueOrderErrorCopy("order_on_open_check", "staff"),
    "This order is on an open check. Void it in the Till.",
  );
});

// The database says `transition_not_allowed: order_on_open_check`. Reads the
// codes in the order the function under `source` reads them.
const says = (map: string, message: string): string | undefined =>
  [...map.matchAll(/message\.includes\("([a-z_]+)"\)/g)].map((m) => m[1]).find((code) => message.includes(code));

Deno.test("#5022 the refusal is understood by this function and by the one deployed before it", () => {
  const message = "transition_not_allowed: order_on_open_check";
  const map = source.slice(
    source.indexOf("function mapQueueRpcError("),
    source.indexOf("async function handleTransition("),
  );
  assertEquals(says(map, message), "order_on_open_check");
  assertEquals(says(map, "transition_not_allowed"), "transition_not_allowed");
  // The deployed function has no such code and reads the older one: a 409 with
  // its own sentence, never internal_error.
  const before = map.replace(/  if \(message\.includes\("order_on_open_check"\)\) \{[^}]*\}\n/, "");
  assert(!before.includes('includes("order_on_open_check")'));
  assertEquals(says(before, message), "transition_not_allowed");
  assertEquals(venueOrderErrorStatus("transition_not_allowed"), 409);
});
