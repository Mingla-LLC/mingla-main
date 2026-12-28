// #5022: the lines a person reads for one order, from the server's figures.
// FAILS-ON-REVERT: list a discount without "Full price" above it, or call an
// unsettled order's total "paid" -> red.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import examples from "../orderMoneyLines.examples.json" with { type: "json" };
import { type OrderMoneyLines, readOrderMoneyLines } from "../orderMoneyLines.ts";
import { orderMoneyRowLabel, orderMoneyRows } from "../orderMoneyRows.ts";

const read = (raw: unknown): OrderMoneyLines => {
  const money = readOrderMoneyLines(raw);
  assert(money !== null);
  return money;
};

Deno.test("#5022 the lines above the total add up to it, for every example", () => {
  for (const raw of Object.values(examples)) {
    const money = read(raw);
    const rows = orderMoneyRows(money);
    const discounted = rows.sums.some((r) => r.kind === "fullPrice");
    const parts = discounted ? rows.sums : [...rows.items, ...rows.sums];
    const sum = parts.reduce((t, r) => t + (r.minus ? -r.amountMinor : r.amountMinor), 0);
    assertEquals(sum, money.totalMinor, money.kind);
    assertEquals(rows.total.amountMinor, money.totalMinor);
  }
});

Deno.test("#5022 each named discount is one line and appears once", () => {
  const rows = orderMoneyRows(read(examples.ticket));
  assertEquals(rows.sums.filter((r) => r.kind === "discount").map((r) => r.name), [
    "Harmattan ten",
    "Happy hour",
    "Early friends",
  ]);
  assert(rows.items.every((r) => r.kind !== "discount"));
});

Deno.test("#5022 a list price shows only where it differs from what was paid", () => {
  assertEquals(orderMoneyRows(read(examples.ticket)).items.map((r) => r.wasMinor), [10000, null]);
});

Deno.test("#5022 an order not paid in full is never called paid", () => {
  const rows = orderMoneyRows(read(examples.paymentPlan));
  assertEquals(rows.settled, false);
  assertEquals(orderMoneyRowLabel(rows.total, { buyer: true, settled: rows.settled }), "Order total");
  assertEquals(rows.after.map((r) => r.kind), ["paid", "due"]);
});

Deno.test("#5022 a list answer without items still reads", () => {
  const { items: _items, takenOffMinor: _takenOff, ...listed } = read(examples.ticket);
  const rows = orderMoneyRows(listed);
  assertEquals(rows.items, []);
  assertEquals(rows.total.amountMinor, 9269);
});
