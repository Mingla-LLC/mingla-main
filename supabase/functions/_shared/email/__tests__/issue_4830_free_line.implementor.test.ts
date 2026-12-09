// #4830 — Buy X, get Y free: the confirmation email, receipt and legacy
// ticket email show free tickets on their own line, "Free × N", at 0 in the
// order's currency (formatMoneyFromCents, never formatMoneyOrFree's "Free").
// FAILS-ON-REVERT: drop the `item.free === true` branch in purchaseBody's
// receiptRows -> the "Free × 1: <NGN 0.00>" assertion fails.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { renderPurchaseBody } from "../purchaseBody.ts";
import { purchaseEmailCopy } from "../purchaseCopy.ts";
import { doorErrorFromDb } from "../../doorPay.ts";
import { formatMoneyFromCents } from "../currency.ts";

const copy = purchaseEmailCopy({
  template: "ticket_confirmed",
  title: "Harmattan Night",
  date: "Sat 25 Oct",
  time: "7:30 PM",
  dayWord: "tomorrow",
  firstName: "Ada",
  claimed: false,
  quantity: 3,
  noun: "ticket",
  venue: "Harmattan Club",
  amount: "₦10,000.00",
  brand: "Harmattan Club",
  ticketType: "Standard tickets",
  expiry: "9:00 PM",
  zoneLabel: "Lagos time",
  retryDate: "Mon 27 Oct",
});

Deno.test("#4830 the free line reads Free × N at 0 in a non-GBP currency", () => {
  const result = renderPurchaseBody({
    variant: "purchase_message",
    copy,
    claim: { claimed: true },
    buttonUrl: "https://usemingla.com/c/8KQ2ABCD7Z",
    receipt: {
      currency: "NGN",
      items: [
        { label: "Standard", quantity: 2, amountCents: 1000000 },
        { label: "Standard", quantity: 1, amountCents: 0, free: true },
      ],
      discountRows: [],
      paidCents: 1000000,
    },
  });
  assertStringIncludes(result.text, `2× Standard: ${formatMoneyFromCents(1000000, "NGN")}`);
  assertStringIncludes(result.text, `Free × 1: ${formatMoneyFromCents(0, "NGN")}`);
  assert(formatMoneyFromCents(0, "NGN").includes("0.00"));
  assertStringIncludes(result.html, "Free × 1");
  assert(!result.text.includes("£"), "no £ literal on a Naira order");
  assert(!/Free × 1: Free/.test(result.text), "never formatMoneyOrFree on the free line");
});

Deno.test("#4830 a paid £0 line still reads Free (unchanged)", () => {
  const result = renderPurchaseBody({
    variant: "purchase_message",
    copy,
    claim: { claimed: true },
    buttonUrl: "https://usemingla.com/c/8KQ2ABCD7Z",
    receipt: {
      currency: "GBP",
      items: [{ label: "Free RSVP", quantity: 1, amountCents: 0 }],
      discountRows: [],
      paidCents: 0,
    },
  });
  assertStringIncludes(result.text, "1× Free RSVP: Free");
});

Deno.test("#4830 the door maps offer_free_no_room to its own reason", () => {
  assertEquals(doorErrorFromDb("offer_free_no_room"), {
    error: "offer_free_no_room",
    status: 400,
  });
});
