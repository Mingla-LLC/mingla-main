// #5022: the confirmation email shows the same money lines as the order page.
// FAILS-ON-REVERT: drop the moneyLines branch in purchaseBody -> the full
// price, named discounts and paid price disappear and the discount is taken
// off a line that is already discounted.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import examples from "../../../../../packages/offering-rendering/orderMoneyLines.examples.json" with { type: "json" };
import { renderPurchaseBody } from "../purchaseBody.ts";
import { purchaseEmailCopy } from "../purchaseCopy.ts";
import { readTicketMoneyLines } from "../../orderMoneyLines.ts";

const copy = purchaseEmailCopy({
  template: "ticket_confirmed",
  title: "Harmattan Night",
  date: "Sat 25 Oct",
  time: "7:30 PM",
  dayWord: "tomorrow",
  firstName: "Ada",
  claimed: false,
  quantity: 2,
  noun: "ticket",
  venue: "Harmattan Club",
  amount: "$92.69",
  brand: "Harmattan Club",
  ticketType: "General",
  expiry: "9:00 PM",
  zoneLabel: "New York time",
  retryDate: "Mon 27 Oct",
});
const render = (moneyLines: unknown) =>
  renderPurchaseBody({
    variant: "purchase_message",
    copy,
    claim: { claimed: true },
    buttonUrl: "https://usemingla.com/c/8KQ2ABCD7Z",
    receipt: {
      currency: "USD",
      items: [{ label: "Earlier line", quantity: 2, amountCents: 7000 }],
      discountRows: [{ label: "Earlier discount", amountCents: 3000 }],
      paidCents: 9269,
      moneyLines,
    } as Parameters<typeof renderPurchaseBody>[0]["receipt"],
  });

Deno.test("#5022 the email shows the server's lines, each discount once", () => {
  const { text, html } = render(examples.ticket);
  for (const part of ["Full price", "Harmattan ten (HARMA10)", "Happy hour", "Early friends", "Fees and tax", "$92.69"]) {
    assertStringIncludes(text, part);
    assertStringIncludes(html, part);
  }
  assertEquals(text.split("Happy hour").length, 2);
  assert(!text.includes("Earlier"), text);
});

Deno.test("#5022 an order without lines keeps the earlier receipt", () => {
  for (const bad of [null, undefined]) {
    assertStringIncludes(render(bad).text, "Earlier line");
  }
});

Deno.test("#5022 a discount's name can't put markup in the email", () => {
  const { html } = render({
    ...examples.ticket,
    reductions: [{ name: "<img src=x>", code: null, amountMinor: 3000 }],
  });
  assert(!html.includes("<img src=x>"));
});

Deno.test("#5022 a server without the function or with lines that don't add up, gives none", async () => {
  const client = (answer: unknown) => ({ rpc: () => Promise.resolve(answer) }) as never;
  assertEquals(await readTicketMoneyLines(client({ data: null, error: { message: "missing" } }), "a"), null);
  assertEquals(await readTicketMoneyLines(client({ data: {}, error: null }), "a"), null);
  const id = examples.ticket.id;
  const wrong = { [id]: { ...examples.ticket, totalMinor: 1 } };
  assertEquals(await readTicketMoneyLines(client({ data: wrong, error: null }), id), null);
  assertEquals((await readTicketMoneyLines(client({ data: { [id]: examples.ticket }, error: null }), id))?.totalMinor, 9269);
});
