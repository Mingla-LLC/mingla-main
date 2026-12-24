// #4931 push-sender: sends queued pushes straight to Apple and Google.
//
// AUTH: service-role bearer only, compared in code. Called by push_kick_v1 (pg_net) right after a
// push is queued, and by the one-minute sweep. The body carries only which of two fixed actions to
// run; nothing a caller sends chooses who gets a push or what it says.
//   {"action":"run"}     send what is waiting
//   {"action":"health"}  email the operations list when something is wrong
//
// Keys are read from Vault through push_keys_v1 on each run and never stored or logged.
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { jsonResponse, serviceClient } from "../_shared/ticketCheckout.ts";
import { isExactServiceBearer } from "../_shared/legacyEmailIdempotency.ts";
import { resolveAppCredentials } from "../_shared/push-utils.ts";
import { allowlistFromEnv } from "../_shared/sendGuard.ts";
import { sendOpsAlertEmail } from "../_shared/stripeOpsAlertEmail.ts";
import { apiHealthAlertRecipients } from "../_shared/secretBundle.ts";
import { lookUpPhones } from "./lookup.ts";
import { appleProvider, googleProvider, type Provider, type PushKeys } from "./providers.ts";
import { type Finished, type Job, type Lookup, runSender } from "./run.ts";

type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

function caller(rpc: Rpc) {
  return async <T>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
    const { data, error } = await rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as T;
  };
}

/** A test copy of production must never reach a real phone. */
const lockedProvider: Provider = {
  send: () => Promise.resolve({ outcome: "refused", status: null, reason: "blocked_by_test_allowlist", provider_id: null, retry_after: null }),
};

serve(async (req) => {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
  if (!serviceKey || !isExactServiceBearer(req.headers.get("authorization"), serviceKey)) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  const body = await req.json().catch(() => ({})) as { action?: unknown };
  const db = serviceClient() as unknown as { rpc: Rpc };
  const call = caller((fn, args) => db.rpc(fn, args));

  try {
    if (body.action === "health") {
      const problems = await call<string[]>("push_claim_alert_v1");
      if (problems.length === 0) return jsonResponse({ ok: true, problems: 0 });
      const sent = await sendOpsAlertEmail({
        subject: "Mingla pushes need attention",
        paragraphs: problems.map((p) => `${p}.`),
        recipients: apiHealthAlertRecipients(),
      });
      // Nobody was told, so the next check offers it again.
      if (sent.succeeded === 0) await call("push_release_alert_v1");
      return jsonResponse({ ok: sent.succeeded > 0, problems: problems.length });
    }
    if (body.action !== "run") return jsonResponse({ error: "unknown_action" }, 400);

    const keys = await call<PushKeys>("push_keys_v1");
    const locked = allowlistFromEnv() !== null;
    const providerDeps = { fetchImpl: fetch, now: Date.now };
    const summary = await runSender({
      store: {
        claimLookups: (n) => call<Lookup[]>("push_claim_lookups_v1", { p_limit: n }),
        saveLookup: async (app, userId, phones, checkedAt) => {
          await call("push_save_lookup_v1", { p_app: app, p_user_id: userId, p_phones: phones, p_checked_at: checkedAt });
        },
        claimJobs: (n) => call<Job[]>("push_claim_jobs_v1", { p_limit: n }),
        finishJobs: async (results: Finished[]) => {
          await call("push_finish_jobs_v1", { p_results: results });
        },
      },
      lookUp: (app, userId) =>
        app === "consumer" || app === "business"
          ? lookUpPhones(resolveAppCredentials(app), userId, fetch)
          // An app that never used the old provider has nothing to look up.
          : Promise.resolve([]),
      apple: locked ? lockedProvider : appleProvider(keys, providerDeps),
      google: locked ? lockedProvider : googleProvider(keys, providerDeps),
      now: Date.now,
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    });
    console.log("[push-sender] run", summary);
    return jsonResponse({ ok: true, ...summary });
  } catch (error) {
    console.error("[push-sender] failed", error instanceof Error ? error.message : "unknown");
    return jsonResponse({ error: "push_sender_failed" }, 500);
  }
});
