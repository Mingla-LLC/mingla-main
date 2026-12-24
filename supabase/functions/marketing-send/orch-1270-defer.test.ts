// ORCH-1270 — a held text is sent once: two cron passes over a mixed audience call the provider at most
// once per person and leave one row each. The source checks keep the deferred write, the skip of
// finished rows, the unique-key upsert and the finalizer.
// The only hold is the Nigerian networks' night (#4931); orch-1270-tester-boundaries pins its minutes.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { countryFromE164 } from "../_shared/e164Country.ts";
import { decideSmsDisposition } from "./index.ts";

const SRC = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
const SMS_TERMINAL_STATUSES = [
  "sent", "delivered", "opened", "clicked",
  "failed", "bounced", "unsubscribed", "preview_skipped",
];

// ─── RC-3: two-pass idempotency (mock adapter, in-memory upsert store) ─────────

interface Row { status: string; created_at: string; attempt_count?: number; next_attempt_at?: string | null; }

Deno.test({ sanitizeResources: false, sanitizeOps: false, name: "cron re-invocation never double-dispatches: held→sent across two passes, one call + one row per recipient", fn: () => {
  const PASS1 = new Date("2026-06-29T04:39:00Z"); // 05:39 in Lagos
  const campaign = "camp-1";
  const store = new Map<string, Row>(); // key = campaign|phone (the uq_mkt_msg_campaign_phone identity)
  const adapterCalls = new Map<string, number>();

  // Pre-seed a recipient that already SENT on a prior run — must be skipped.
  store.set(`${campaign}|+13125550000`, { status: "sent", created_at: PASS1.toISOString() });

  const audience = ["+12125550000", "+14155550000", "+2348000000000", "+13125550000"];

  function runPass(now: Date) {
    for (const phone of audience) {
      const key = `${campaign}|${phone}`;
      const existing = store.get(key) ?? null;
      // In-loop terminal-skip guard (SPEC §5.1 rule 1).
      if (existing !== null && SMS_TERMINAL_STATUSES.includes(existing.status)) continue;
      const d = decideSmsDisposition(countryFromE164(phone), now, existing);
      const created_at = existing?.created_at ?? now.toISOString();
      if (d.action === "defer") {
        store.set(key, { status: "deferred", created_at, attempt_count: d.attempt_count, next_attempt_at: d.next_attempt_at });
      } else {
        adapterCalls.set(phone, (adapterCalls.get(phone) ?? 0) + 1); // mock provider send
        store.set(key, { status: "sent", created_at });
      }
    }
  }

  // Pass 1 — night everywhere: the US texts go, the Nigerian one waits for its networks.
  runPass(PASS1);
  assertEquals(store.get(`${campaign}|+12125550000`)?.status, "sent");
  assertEquals(store.get(`${campaign}|+14155550000`)?.status, "sent");
  assertEquals(store.get(`${campaign}|+2348000000000`)?.status, "deferred");
  assertEquals(store.get(`${campaign}|+2348000000000`)?.next_attempt_at, "2026-06-29T07:00:00.000Z");
  // The pre-seeded sent recipient was skipped (not re-processed).
  assertEquals(store.get(`${campaign}|+13125550000`)?.status, "sent");

  // Pass 2 — 16:00 UTC (17:00 in Lagos): the held one goes, once.
  const PASS2 = new Date("2026-06-29T16:00:00Z");
  runPass(PASS2);
  assertEquals(store.get(`${campaign}|+12125550000`)?.status, "sent");
  assertEquals(store.get(`${campaign}|+14155550000`)?.status, "sent");
  assertEquals(store.get(`${campaign}|+2348000000000`)?.status, "sent");
  assertEquals(adapterCalls.get("+12125550000"), 1);
  assertEquals(adapterCalls.get("+14155550000"), 1);
  assertEquals(adapterCalls.get("+2348000000000"), 1);
  // The already-sent recipient was NEVER dispatched by this run.
  assertEquals(adapterCalls.has("+13125550000"), false);

  // Pass 3 — a redundant re-pick after everyone is terminal: ZERO new calls.
  runPass(PASS2);
  assertEquals(adapterCalls.get("+12125550000"), 1, "terminal-skip prevents a second dispatch");
  assertEquals(adapterCalls.get("+14155550000"), 1);
  assertEquals(adapterCalls.get("+2348000000000"), 1);

  // Exactly one row per distinct recipient (the uq_mkt_msg_campaign_phone identity).
  assertEquals(store.size, 4);
} });

// ─── fails-on-revert: SOURCE-CONTRACT on the deployed index.ts ────────────────
function srcHas(needle: string, why: string) {
  assert(SRC.includes(needle), `marketing-send/index.ts must contain \`${needle}\` (${why})`);
}

Deno.test("source carries the RC-1 defer + idempotency machinery (anti-revert)", () => {
  srcHas("export function decideSmsDisposition", "the pure, exported disposition helper must exist (SPEC §5.1)");
  srcHas('status: "deferred"', "a held text must be written status='deferred', not failed");
  // The in-loop terminal-skip idempotency guard.
  srcHas("SMS_TERMINAL_STATUSES", "the terminal-status skip list must exist");
  srcHas('onConflict: "campaign_id,recipient_phone"', "SMS writes must upsert on the (campaign,phone) unique index (double-send guard)");
  // RC-2 finalizer replaced the inline unconditional campaign 'sent' UPDATE.
  srcHas("mkt_finalize_campaign", "the honest-status finalizer RPC must be called");
});
