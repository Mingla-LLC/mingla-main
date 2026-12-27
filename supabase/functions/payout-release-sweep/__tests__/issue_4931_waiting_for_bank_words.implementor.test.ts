// #4931: "Add a bank to get paid" follows the words the team chose. Runs the real payout sweep into the
// real notify-dispatch.
// FAILS-ON-REVERT: without `words: copy.words` in notifyWaitingForBank, an edited alert is held back
// instead of sent, so tests 2 and 3 fail.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, db, id, queued, reset, post, type Row, rpcs, SERVICE, start, test } from "../../_shared/push/__tests__/issue_4931_inbox_harness.ts";
import { handlePayoutReleaseSweep } from "../index.ts";

await start("notify-dispatch");
const [BRAND, RELEASE] = [40, 44].map(id);
const KIND = "business.payout_waiting_for_bank";
const ORIGINAL = ["Add a bank to get paid", "A payout is ready to send, but Mingla is waiting until you add a bank account."];
const EDITED = ["Your money is ready", "Add a bank account and we will send it."];
const edited = ({ p_outcome }: Row) => p_outcome === "all" ? { on: true, title: EDITED[0], body: EDITED[1] } : { on: true, needs_words: true };
const down = () => new Response(JSON.stringify({ message: "down" }), { status: 500, headers: { "content-type": "application/json" } });

async function sweep(rule: (args: Row) => unknown): Promise<Row> {
  reset();
  db.brand_team_members = [{ brand_id: BRAND, user_id: ANNA, role: "brand_owner", accepted_at: "2026-01-01" }];
  for (const name of ["list_missing_payout_source_fees", "list_missing_stay_provider_fees", "claim_payout_release_alerts", "claim_brand_payout_pause_notices",
    "claim_brand_payout_outcome_notices", "claim_reservation_slot_unavailable_alerts", "claim_brand_payout_late_notices"]) rpcs[name] = () => [];
  rpcs.run_payout_release_dark_sweep = rpcs.plan_pending_payout_partner_legs = () => ({});
  rpcs.surface_payout_releases_waiting_for_bank = () => [{ release_id: RELEASE, brand_id: BRAND, provider: "stripe", net_due_cents: 5000 }];
  rpcs.push_alert_rule_v1 = rule;
  const env: Row = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE };
  const answer = await handlePayoutReleaseSweep(
    new Request("https://sweep.example.test", { method: "POST", headers: { authorization: `Bearer ${SERVICE}` } }),
    // deno-lint-ignore no-explicit-any
    { env: (key: string) => env[key], createAdmin: createClient, resolveProviderFee: () => Promise.reject(new Error("none")) } as any,
  );
  assertEquals(answer.status, 200);
  const result = await answer.json();
  assertEquals(result.waitingForBank, { surfaced: 1 });
  return result;
}
const bell = () => (db.notifications ?? []).filter((row) => row.type === KIND);

test("unedited, it reads as it always has", async () => {
  await sweep(() => ({ on: true }));
  assertEquals(queued.map((m) => [m.to, m.title, m.body]), [[ANNA, ...ORIGINAL]]);
  assertEquals(bell().map((row) => [row.title, row.body]), [ORIGINAL]);
  assertEquals(bell()[0].idempotency_key, `${KIND}:${RELEASE}:${ANNA}`);
  assert(!JSON.stringify([bell(), queued]).includes('"words"'), "what the words were made from stays out of the bell and the push");
});

test("edited, it goes out in the team's words", async () => {
  await sweep(edited);
  assertEquals(queued.map((m) => [m.to, m.title, m.body]), [[ANNA, ...EDITED]]);
  assertEquals(bell().map((row) => [row.title, row.body]), [EDITED]);
});

test("while the settings cannot be read it waits, then goes out in the team's words", async () => {
  await sweep(down);
  assertEquals([queued.length, bell().length, db.notification_outbox?.length], [0, 0, 1]);
  rpcs.push_alert_rule_v1 = edited;
  await post("notify-dispatch", { ...db.notification_outbox[0].payload.legacy, queued_at: new Date().toISOString() });
  assertEquals(queued.map((m) => [m.title, m.body]), [EDITED]);
});
