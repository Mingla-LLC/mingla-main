// Issue #4847 S41 — the Review queue's words, as plain functions (no React, no
// Supabase) so a node test reads them.

/** The kinds of evidence (S41.5) and their marks, in the design's order. */
export const EVIDENCE_KINDS = Object.freeze({
  email: Object.freeze({ icon: "✉", one: "email", many: "emails" }),
  call: Object.freeze({ icon: "☎", one: "call", many: "calls" }),
  whatsapp: Object.freeze({ icon: "◎", one: "WhatsApp line", many: "WhatsApp lines" }),
  note: Object.freeze({ icon: "✎", one: "note or touch", many: "notes and touches" }),
  demo: Object.freeze({ icon: "▶", one: "demo", many: "demos" }),
  order: Object.freeze({ icon: "₦", one: "paid orders", many: "paid orders" }),
  // #4847 M22: the linked brand on sale (the Live proof) is evidence too.
  brand: Object.freeze({ icon: "◆", one: "brand on sale", many: "brand on sale" }),
});

/** "2 emails · 1 call" or "no evidence", from the server's counts by kind. */
export function evidenceSummary(counts) {
  const parts = Object.entries(EVIDENCE_KINDS)
    .map(([k, w]) => [Number(counts?.[k]) || 0, k, w])
    .filter(([n]) => n > 0)
    .map(([n, k, w]) => (k === "order" || k === "brand" ? w.many : `${n} ${n === 1 ? w.one : w.many}`));
  return parts.length ? parts.join(" · ") : "no evidence";
}

/**
 * S41.10: the batches that go a page at a time, and the stage a page of
 * no-evidence cards is confirmed into (each card's own suggestion: New lead for
 * Prospects; Lost stays Lost). Other batches are reviewed card by card.
 */
export function bulkStageFor(batch) {
  if (Number(batch) === 3) return Object.freeze({ stage: "prospect", label: "New lead" });
  if (Number(batch) === 4) return Object.freeze({ stage: "lost", label: "Lost" });
  return null;
}

/** S41.2: "1 · Live, Onboarded, Demo booked · 3 of 79". */
export function reviewBatchButton(b) {
  return `${b.batch} · ${b.label} · ${Number(b.done) || 0} of ${Number(b.total) || 0}`;
}

/** Short words for what a stage is missing (S41.8: one line in the Another stage menu, even at 390 px). */
export const NEEDS_SHORT = Object.freeze({
  first_touch: "a first touch", linked_demo: "a linked demo", demo_held: "a held demo", demo_outcome_yes: "demo outcome Yes",
  brand_on_sale: "brand linked and on sale", first_paid_order: "a paid order", agreement_signed: "a signed agreement",
  required: "ICP, grade, city and owner",
});
export function needsWords(option) {
  return NEEDS_SHORT[option?.needs_rule] || option?.needs || "proof";
}
