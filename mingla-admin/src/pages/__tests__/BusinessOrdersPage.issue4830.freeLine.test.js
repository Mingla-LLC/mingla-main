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
