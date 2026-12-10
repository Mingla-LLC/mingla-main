// Issue #4830 pass 3: the admin order detail shows an offer's free line
// read-only ("Free × N" at the server's line total), and the refund modal
// never offers it (the server refuses free_line_not_refundable).
// FAILS-ON-REVERT: drop the free_with_line_item_id branch or the refund-modal
// filter.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { orderPaymentMethodLabel } from "../../lib/orderPaymentMethodLabel.js";

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(resolve(here, "..", "BusinessOrdersPage.jsx"), "utf8");
const migration = readFileSync(
  resolve(here, "..", "..", "..", "..", "supabase", "migrations", "20290110044830_issue_4830_s2d_host_reads.sql"),
  "utf8",
);

test("#4830 admin order detail shows the free line read-only", () => {
  assert.match(page, /li\.free_with_line_item_id\s*\n?\s*\? field\(`Free × \$\{li\.quantity\}`/);
  assert.match(page, /data-testid="issue-4830-admin-free-line"/);
  assert.match(page, /formatMoney\(item\.total_cents, order\.currency\)/);
  assert.match(migration, /'free_with_line_item_id', li\.free_with_line_item_id,/);
});

test("#4830 the admin refund modal leaves free lines out", () => {
  assert.match(page, /\(lineItems \|\| \[\]\)\.filter\(\(li\) => !li\.free_with_line_item_id\)\.map\(/);
});

// #4830 close-out: the drawer's "Payment method" names the instrument the
// provider reported, not the "online_card" channel.
// FAILS-ON-REVERT: print order.payment_method again, or drop a row below.
test("#4830 admin payment method label follows stripe_payment_method_type", () => {
  const label = (payment_method, stripe_payment_method_type) =>
    orderPaymentMethodLabel({ payment_method, stripe_payment_method_type });
  assert.equal(label("online_card", "bank_transfer"), "Bank transfer");
  assert.equal(label("online_card", "bank"), "Bank account");
  assert.equal(label("online_card", "ussd"), "USSD");
  assert.equal(label("online_card", "direct_debit"), "Direct debit");
  assert.equal(label("online_card", "card"), "Card");
  assert.equal(label("online_card", "card_present"), "Card");
  assert.equal(label("online_card", null), "Card");
  assert.equal(label("online_card", "something_new"), "Card");
  assert.equal(label("cash", null), "cash");
  assert.equal(label(null, null), null);
  assert.match(page, /field\("Payment method", orderPaymentMethodLabel\(order\)\)/);
});
