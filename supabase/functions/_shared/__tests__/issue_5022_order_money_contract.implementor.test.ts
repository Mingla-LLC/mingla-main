// #5022: the money contract the apps import is the one the database makes.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type OrderMoneyLines,
  readOrderMoneyLines,
} from "../../../../packages/offering-rendering/orderMoneyLines.ts";
import { orderMoneyLinesByToken } from "../orderMoneyLines.ts";
import {
  handleStayStaffPaymentLink,
  resetStayStaffPaymentLinkRateLimitForTests,
} from "../../stay-staff-payment-link/index.ts";

const examples = JSON.parse(
  await Deno.readTextFile(
    new URL(
      "../../../../packages/offering-rendering/orderMoneyLines.examples.json",
      import.meta.url,
    ),
  ),
) as Record<string, OrderMoneyLines>;
const suite = await Deno.readTextFile(
  new URL(
    "../../../migrations/__tests__/issue_5022_order_money_lines.implementor.pg17.test.sql",
    import.meta.url,
  ),
);

Deno.test("#5022 the six examples are exactly what the database test makes", () => {
  const made = Object.fromEntries(
    [...suite.matchAll(
      /t50_same\('(\w+)',[^\n]*\n\$example\$([\s\S]*?)\$example\$/g,
    )]
      .map((match) => [match[1], JSON.parse(match[2])]),
  );
  assertEquals(Object.keys(made).length, 6);
  assertEquals(made, examples as unknown as Record<string, unknown>);
});

Deno.test("#5022 every example is read, and one of each harder shape is there", () => {
  for (const [name, example] of Object.entries(examples)) {
    assertEquals(readOrderMoneyLines(example), example, name);
  }
  assertEquals(examples.ticket.reductions.length, 3);
  assert(
    examples.paymentPlan.nextPayment !== null &&
      examples.paymentPlan.dueMinor > 0,
  );
  assert(
    examples.tableOrder.tipMinor > 0 && examples.tableOrder.serviceMinor > 0,
  );
});

Deno.test("#5022 a payload that does not add up, or is newer, is not shown", () => {
  const good = examples.ticket;
  for (
    const bad of [
      null,
      [],
      "x",
      { ...good, version: 2 },
      { ...good, kind: "other" },
      { ...good, totalMinor: good.totalMinor + 1 },
      { ...good, listMinor: good.listMinor + 1 },
      { ...good, tipMinor: 0.5 },
      { ...good, paidMinor: "9269" },
      { ...good, reductions: good.reductions.slice(1) },
      { ...good, items: good.items?.slice(1) },
    ]
  ) assertEquals(readOrderMoneyLines(bad), null);
  const { items: _items, takenOffMinor: _off, ...list } = good;
  assertEquals(readOrderMoneyLines(list), list as OrderMoneyLines);
});

Deno.test("#5022 the order link door passes only the token's hash, and never fails the page", async () => {
  const calls: unknown[] = [];
  type Answer = { data: unknown; error: { message?: string } | null };
  const client = (answer: Answer | Error) => ({
    rpc: (fn: string, args: unknown) => {
      calls.push([fn, args]);
      return answer instanceof Error
        ? Promise.reject<Answer>(answer)
        : Promise.resolve(answer);
    },
  });
  assertEquals(
    await orderMoneyLinesByToken(
      client({ data: examples.ticket, error: null }),
      "ticket",
      "o1",
      "hash",
    ),
    { moneyLines: examples.ticket },
  );
  assertEquals(calls, [["order_money_lines_by_token", {
    p_kind: "ticket",
    p_id: "o1",
    p_token_hash: "hash",
  }]]);
  assertEquals(
    await orderMoneyLinesByToken(
      client({ data: null, error: null }),
      "ticket",
      "o1",
      "h",
    ),
    {},
  );
  assertEquals(
    await orderMoneyLinesByToken(
      client({ data: null, error: { message: "no function" } }),
      "ticket",
      "o1",
      "h",
    ),
    {},
  );
  assertEquals(
    await orderMoneyLinesByToken(
      client(new Error("down")),
      "ticket",
      "o1",
      "h",
    ),
    {},
  );
});

Deno.test("#5022 a stay's payment link answers with the stay's money lines", async () => {
  Deno.env.set("SUPABASE_URL", "http://127.0.0.1:54321");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
  resetStayStaffPaymentLinkRateLimitForTests();
  const details = { groupId: examples.stay.id, totalMinor: "45900" };
  const calls: Array<[string, Record<string, unknown>]> = [];
  const view = async (
    page: unknown,
    pageError: { message: string } | null,
    money: unknown,
  ) => {
    calls.length = 0;
    const response = await handleStayStaffPaymentLink(
      new Request("http://local/stay-staff-payment-link", {
        method: "POST",
        body: JSON.stringify({ action: "view", token: "A".repeat(43) }),
      }),
      {
        createServiceRpcClient: () => ({
          rpc: (name, params) => {
            calls.push([name, params]);
            return Promise.resolve(
              name === "issue_4188_staff_payment_link_details"
                ? { data: page, error: pageError }
                : { data: money, error: null },
            );
          },
        }),
      },
    );
    return { status: response.status, body: await response.json() };
  };

  const shown = await view(details, null, examples.stay);
  assertEquals(shown.body, {
    kind: "success",
    data: { ...details, moneyLines: examples.stay },
  });
  const pageHash = String(calls[0][1].p_token_hash);
  assertEquals(calls[1], ["order_money_lines_by_token", {
    p_kind: "stay",
    p_id: examples.stay.id,
    p_token_hash: pageHash.slice(2),
  }]);
  assert(/^[0-9a-f]{64}$/.test(pageHash.slice(2)));

  // No lines: the answer is as it was. A refused link asks for no money.
  assertEquals((await view(details, null, null)).body, {
    kind: "success",
    data: details,
  });
  const refused = await view(
    null,
    { message: "stay_payment_link_expired" },
    examples.stay,
  );
  assertEquals([refused.status, calls.length], [409, 1]);
  assertEquals("data" in refused.body, false);
});
