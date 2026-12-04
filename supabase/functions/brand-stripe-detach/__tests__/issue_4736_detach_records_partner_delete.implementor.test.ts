// MINGLA-INVARIANT: I-4736-DETACH-RECORDS-CONFIRMED-DELETE | issue #4736 | brand-stripe-detach records a partner delete (audit stripe_connect.partner_account_deleted + issue_4736_record_partner_account_deleted) only when the partner answers deleted:true; a refused or thrown delete records nothing; a confirmed delete that cannot be recorded at all is reported (Sentry + ops log), never silent. Proof of a Mingla delete also accepts main's legacy stripe_connect.detach_completed entry whose before.detached_at was null.
/**
 * #4736 pass 6 — behaviour, with the payment partner injected.
 *
 * FAILS-ON-REVERT: recording on a refused/thrown delete, not recording on a
 * confirmed one, dropping the both-failed report, or counting a no-op legacy
 * detach as a delete fails a test below.
 */
import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";

import {
  auditRowProvesPartnerDelete,
  deletePartnerAccountAndRecord,
  LEGACY_DETACH_COMPLETED_ACTION,
  PARTNER_DELETED_AUDIT_ACTION,
  wasDeletedByMingla,
} from "../../_shared/partnerAccountDeletion.ts";

type Spy = { audit: number; record: number; reports: string[] };
const run = async (del: () => Promise<unknown>, fail: { audit?: boolean; record?: boolean } = {}) => {
  const spy: Spy = { audit: 0, record: 0, reports: [] };
  const outcome = await deletePartnerAccountAndRecord({
    del,
    audit: async () => {
      spy.audit += 1;
      if (fail.audit) throw new Error("audit down");
    },
    record: async () => {
      spy.record += 1;
      if (fail.record) throw new Error("rpc down");
    },
    report: (message) => spy.reports.push(message),
  });
  return { outcome, spy };
};

Deno.test("partner answers deleted:true -> the audit entry is written AND the RPC is called", async () => {
  const { outcome, spy } = await run(async () => ({ id: "acct_test4736", object: "account", deleted: true }));
  assertEquals(outcome.confirmedDeleted, true);
  assertEquals(outcome.error, null);
  assertEquals(spy.audit, 1);
  assertEquals(spy.record, 1);
  assertEquals(spy.reports, []);
});

Deno.test("partner refuses (throws) -> neither the audit entry nor the RPC; the error is returned", async () => {
  const { outcome, spy } = await run(async () => {
    throw new Error("cannot delete an account with a balance");
  });
  assertEquals(outcome.confirmedDeleted, false);
  assertEquals(outcome.error, "cannot delete an account with a balance");
  assertEquals([spy.audit, spy.record], [0, 0]);
});

Deno.test("partner answers without deleted:true -> neither is written", async () => {
  for (const answer of [{ id: "acct_test4736", deleted: false }, {}, null]) {
    const { outcome, spy } = await run(async () => answer);
    assertEquals(outcome.confirmedDeleted, false);
    assertEquals([spy.audit, spy.record], [0, 0]);
  }
});

Deno.test("confirmed delete, one write fails -> the other still lands, no alarm; BOTH fail -> reported, never silent", async () => {
  const auditDown = await run(async () => ({ deleted: true }), { audit: true });
  assertEquals(auditDown.outcome.recorded, { audit: false, record: true });
  assertEquals(auditDown.spy.reports, []);
  const both = await run(async () => ({ deleted: true }), { audit: true, record: true });
  assertEquals(both.outcome.confirmedDeleted, true);
  assertEquals(both.outcome.recorded, { audit: false, record: false });
  assertEquals(both.spy.reports, ["partner_delete_unrecorded"]);
});

Deno.test("legacy proof: main's detach_completed counts only when before.detached_at was null", () => {
  assert(auditRowProvesPartnerDelete({ action: PARTNER_DELETED_AUDIT_ACTION, before: {} }));
  assert(auditRowProvesPartnerDelete({ action: LEGACY_DETACH_COMPLETED_ACTION, before: { detached_at: null } }));
  assert(!auditRowProvesPartnerDelete({ action: LEGACY_DETACH_COMPLETED_ACTION, before: { detached_at: "2026-11-30T10:00:00Z" } }));
  assert(!auditRowProvesPartnerDelete({ action: LEGACY_DETACH_COMPLETED_ACTION, before: null }));
  assert(!auditRowProvesPartnerDelete({ action: "stripe_connect.detach_local_success_stripe_rejected", before: { detached_at: null } }));
});

// A tiny fake of the two reads wasDeletedByMingla makes.
const fakeClient = (auditRows: { action: string; before: unknown }[], partnerDeletedAt: string | null = null) => ({
  from: (table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      in: () => q,
      limit: async () => ({ data: table === "audit_log" ? auditRows : [], error: null }),
      maybeSingle: async () => ({
        data: { stripe_account_id: "acct_test4736", partner_deleted_at: partnerDeletedAt, partner_deleted_account_id: partnerDeletedAt ? "acct_test4736" : null },
        error: null,
      }),
    };
    return q;
  },
});

Deno.test("wasDeletedByMingla: main's attached-at-the-time detach_completed is a delete; a no-op one is not", async () => {
  assertEquals(
    await wasDeletedByMingla(fakeClient([{ action: LEGACY_DETACH_COMPLETED_ACTION, before: { detached_at: null } }]), "b", "acct_test4736"),
    true,
  );
  assertEquals(
    await wasDeletedByMingla(fakeClient([{ action: LEGACY_DETACH_COMPLETED_ACTION, before: { detached_at: "2026-11-30T10:00:00Z" } }]), "b", "acct_test4736"),
    false,
  );
  assertEquals(await wasDeletedByMingla(fakeClient([], "2026-12-03T00:00:00Z"), "b", "acct_test4736"), true);
  assertEquals(await wasDeletedByMingla(fakeClient([]), "b", "acct_test4736"), false);
});

Deno.test("wiring: brand-stripe-detach goes through deletePartnerAccountAndRecord and reports to Sentry", async () => {
  const detach = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  assert(detach.includes("await deletePartnerAccountAndRecord({"));
  assert(detach.includes("captureEdgeException(new Error(`brand_stripe_detach_${message}`)"));
  // A delete the partner did not confirm never writes the "completed" entry
  // that wasDeletedByMingla reads as proof.
  assert(detach.includes('partnerDeleteUnconfirmed = !outcome.error && !outcome.confirmedDeleted;'));
  assert(detach.includes('"stripe_connect.detach_local_success_stripe_unconfirmed"'));
});
