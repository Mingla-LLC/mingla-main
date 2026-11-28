/**
 * issue #3645 honest payout states — payout-release-sweep side:
 *   - resolveStripeClearDate takes the latest available_on, and makes no
 *     provider call when there are no sale references;
 *   - captureStripeClearDate reads only when the release needs a date (not
 *     when one exists, not for a non-marker block, not on Paystack), records
 *     the max, and a read failure is logged and never thrown;
 *   - the Stripe execution loop reads the clear date only after a marker
 *     blocked_balance, never after Stripe's own balance_insufficient refusal;
 *   - drainLateNotices: NGN amount format, the per-episode idempotency key,
 *     and a failed dispatch leaves the notice open for the next tick.
 *
 * FAILS-ON-REVERT: removing the captureStripeClearDate call from the loop, the
 * max in resolveStripeClearDate, or the complete-only-delivered rule in
 * drainLateNotices turns these red.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  resolveStripeClearDate,
  STRIPE_BALANCE_BELOW_RELEASE,
  type StripeReleaseCandidate,
} from "../engine.ts";
import {
  captureStripeClearDate,
  handlePayoutReleaseSweep,
  type FeeCandidate,
} from "../index.ts";
import {
  drainLateNotices,
  type OrganiserNotifyDeps,
  type OrganiserNotifyInput,
} from "../../_shared/organiserPayoutNotify.ts";
import { formatMoneyCents } from "../../_shared/stripeEdgeAuth.ts";

type RpcResult = { data: unknown; error: { message: string } | null };

function captureLogs<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; errors: string[] }> {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(
      args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" "),
    );
  };
  return fn().then(
    (result) => {
      console.error = original;
      return { result, errors };
    },
    (error) => {
      console.error = original;
      throw error;
    },
  );
}

function feeResolver(
  availableOn: Record<string, number | null>,
  calls: string[],
  fail: string | null = null,
): (candidate: FeeCandidate) => Promise<{
  provider_fee_cents: number;
  provider_balance_transaction_id: string;
  provider_available_on: number | null;
}> {
  return (candidate) => {
    const reference = candidate.provider_reference;
    calls.push(`${reference}@${candidate.stripe_account_id}`);
    if (reference === fail) {
      return Promise.reject(
        Object.assign(new Error("permission denied"), { statusCode: 403 }),
      );
    }
    return Promise.resolve({
      provider_fee_cents: 45,
      provider_balance_transaction_id: `txn_for_${reference}`,
      provider_available_on: availableOn[reference] ?? null,
    });
  };
}

function clearDateRow(
  reference: string,
  sourceId: string,
  stripeAccount = "acct_77events",
) {
  return {
    needs_date: true,
    source_type: "order",
    source_id: sourceId,
    provider: "stripe",
    provider_reference: reference,
    stripe_account_id: stripeAccount,
  };
}

function admin(
  handlers: Record<string, (args: Record<string, unknown>) => RpcResult>,
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    client: {
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        const handler = handlers[name];
        if (!handler) throw new Error(`unexpected RPC ${name}`);
        return Promise.resolve(handler(args));
      },
    },
  };
}

// 2026-12-01 and 2026-12-02 00:00 UTC.
const DEC_1 = Date.UTC(2026, 11, 1) / 1000;
const DEC_2 = Date.UTC(2026, 11, 2) / 1000;

Deno.test("#3645 resolveStripeClearDate takes the latest available_on", async () => {
  const seen: string[] = [];
  const date = await resolveStripeClearDate(["ch_a", "pi_b", "ch_c"], {
    retrieveAvailableOn: (reference) => {
      seen.push(reference);
      return Promise.resolve(reference === "pi_b" ? DEC_2 : DEC_1);
    },
  });
  assertEquals(seen, ["ch_a", "pi_b", "ch_c"]);
  assertEquals(date?.toISOString(), "2026-12-02T00:00:00.000Z");
});

Deno.test("#3645 resolveStripeClearDate makes no provider call without references", async () => {
  let calls = 0;
  const date = await resolveStripeClearDate([], {
    retrieveAvailableOn: () => {
      calls++;
      return Promise.resolve(DEC_1);
    },
  });
  assertEquals(date, null);
  assertEquals(calls, 0);
});

Deno.test("#3645 resolveStripeClearDate refuses a missing available_on (never a partial answer)", async () => {
  await assertRejects(
    () =>
      resolveStripeClearDate(["ch_a", "pi_b"], {
        retrieveAvailableOn: (reference) =>
          Promise.resolve(reference === "ch_a" ? DEC_2 : null),
      }),
    Error,
    "stripe_available_on_missing:pi_b",
  );
});

Deno.test("#3645 captureStripeClearDate records the max date with the connected account", async () => {
  const stripeCalls: string[] = [];
  const db = admin({
    payout_release_stripe_clear_date_inputs: () => ({
      data: [
        clearDateRow("ch_one", "source-one"),
        clearDateRow("pi_two", "source-two"),
      ],
      error: null,
    }),
    record_stripe_provider_available_on: () => ({ data: true, error: null }),
  });
  const outcome = await captureStripeClearDate(
    db.client as never,
    "release-77",
    feeResolver({ ch_one: DEC_1, pi_two: DEC_2 }, stripeCalls),
  );
  assertEquals(outcome, "recorded");
  assertEquals(stripeCalls, ["ch_one@acct_77events", "pi_two@acct_77events"]);
  assertEquals(db.calls.map((c) => c.name), [
    "payout_release_stripe_clear_date_inputs",
    "record_stripe_provider_available_on",
  ]);
  assertEquals(db.calls[0].args, { p_release_id: "release-77" });
  assertEquals(db.calls[1].args, {
    p_release_id: "release-77",
    p_available_on: "2026-12-02T00:00:00.000Z",
  });
});

Deno.test("#3645 captureStripeClearDate makes no Stripe call when no date is needed", async () => {
  // needs_date is false when the date already exists, for a non-marker block,
  // and on Paystack (payout_release_stripe_clear_date_inputs owns that rule).
  let clientBuilt = 0;
  const db = admin({
    payout_release_stripe_clear_date_inputs: () => ({
      data: [{
        needs_date: false,
        source_type: null,
        source_id: null,
        provider: null,
        provider_reference: null,
        stripe_account_id: null,
      }],
      error: null,
    }),
  });
  const outcome = await captureStripeClearDate(
    db.client as never,
    "release-paystack",
    () => {
      clientBuilt++;
      throw new Error("no Stripe client expected");
    },
  );
  assertEquals(outcome, "not_needed");
  assertEquals(clientBuilt, 0);
  assertEquals(db.calls.map((c) => c.name), [
    "payout_release_stripe_clear_date_inputs",
  ]);
});

Deno.test("#3645 a clear-date read failure is logged and never thrown", async () => {
  const stripeCalls: string[] = [];
  const db = admin({
    payout_release_stripe_clear_date_inputs: () => ({
      data: [
        clearDateRow("ch_one", "source-one"),
        clearDateRow("pi_forbidden", "source-two"),
      ],
      error: null,
    }),
    record_stripe_provider_available_on: () => {
      throw new Error("must not record a partial date");
    },
  });
  const { result, errors } = await captureLogs(() =>
    captureStripeClearDate(
      db.client as never,
      "release-77",
      feeResolver({ ch_one: DEC_1 }, stripeCalls, "pi_forbidden"),
    )
  );
  assertEquals(result, "unavailable");
  assertEquals(db.calls.map((c) => c.name), [
    "payout_release_stripe_clear_date_inputs",
  ]);
  assertEquals(errors.length, 1);
  const logged = JSON.parse(errors[0]);
  assertEquals(logged.event, "payout_release_clear_date_unavailable");
  assertEquals(logged.release_id, "release-77");
  assertStringIncludes(logged.reason, "permission denied");
});

Deno.test("#3645 missing references or account are logged as unavailable without a Stripe call", async () => {
  for (
    const row of [
      {
        needs_date: true,
        source_type: null,
        source_id: null,
        provider: "stripe",
        provider_reference: null,
        stripe_account_id: "acct_x",
      },
      {
        ...clearDateRow("ch_a", "source-a"),
        stripe_account_id: null as string | null,
      },
    ]
  ) {
    let providerCalls = 0;
    const db = admin({
      payout_release_stripe_clear_date_inputs: () => ({
        data: [row],
        error: null,
      }),
    });
    const { result, errors } = await captureLogs(() =>
      captureStripeClearDate(db.client as never, "release-x", () => {
        providerCalls++;
        throw new Error("no Stripe read expected");
      })
    );
    assertEquals(result, "unavailable");
    assertEquals(providerCalls, 0);
    assertEquals(
      JSON.parse(errors[0]).event,
      "payout_release_clear_date_unavailable",
    );
  }
});

// ── The Stripe execution loop ───────────────────────────────────────────────

const release: StripeReleaseCandidate = {
  release_id: "release-77",
  brand_id: "brand-77",
  stripe_account_id: "acct_77events",
  currency: "usd",
  net_release_cents: 4_000,
  maturity_recredit_cents: 0,
  attempt_count: 0,
  claim_id: "claim-77",
};

const EMPTY = new Set([
  "list_missing_payout_source_fees",
  "list_missing_stay_provider_fees",
  "claim_payout_release_alerts",
  "claim_paystack_payout_releases",
  "surface_payout_releases_waiting_for_bank",
  "claim_brand_payout_pause_notices",
  "claim_brand_payout_outcome_notices",
  "claim_reservation_slot_unavailable_alerts",
]);

async function runExecuteTick(
  stripeRelease: Record<string, unknown>,
  stripeClearDateCalls: string[],
) {
  const rpcNames: string[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const response = await handlePayoutReleaseSweep(
    new Request("https://example.test", {
      method: "POST",
      headers: { authorization: "Bearer service-secret" },
    }),
    {
      env: (key: string) =>
        key === "SUPABASE_URL"
          ? "https://example.test"
          : key === "SUPABASE_SERVICE_ROLE_KEY"
          ? "service-secret"
          : key === "PAYOUT_RELEASE_EXECUTE"
          ? "true"
          : undefined,
      createAdmin: (() => ({
        rpc: (name: string, args: Record<string, unknown>) => {
          rpcNames.push(name);
          if (EMPTY.has(name)) {
            return Promise.resolve({ data: [], error: null });
          }
          if (name === "run_payout_release_dark_sweep") {
            return Promise.resolve({
              data: { dark: true, executed: 0 },
              error: null,
            });
          }
          if (name === "plan_pending_payout_partner_legs") {
            return Promise.resolve({
              data: { blocked_partner_attributions: 0 },
              error: null,
            });
          }
          if (name === "claim_stripe_payout_releases") {
            return Promise.resolve({ data: [release], error: null });
          }
          if (name === "authorize_stripe_payout_execution") {
            return Promise.resolve({ data: true, error: null });
          }
          if (name === "record_stripe_payout_execution") {
            recorded.push(args);
            return Promise.resolve({ data: "blocked_balance", error: null });
          }
          if (name === "payout_release_stripe_clear_date_inputs") {
            return Promise.resolve({
              data: [clearDateRow("ch_3UfoXs", "source-77")],
              error: null,
            });
          }
          if (name === "record_stripe_provider_available_on") {
            return Promise.resolve({ data: true, error: null });
          }
          throw new Error(`unexpected RPC ${name}`);
        },
        from: (table: string) => {
          if (table === "brand_payout_releases") {
            return {
              select: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => Promise.resolve({ data: [], error: null }),
                  }),
                }),
              }),
            };
          }
          throw new Error("no table reads expected");
        },
      })) as never,
      resolveProviderFee: feeResolver(
        { ch_3UfoXs: DEC_2 },
        stripeClearDateCalls,
      ),
      createStripeReleaseClient: () => stripeRelease as never,
      drainLateNotices: () =>
        Promise.resolve({ opened: 0, resolved: 0, listed: 0, delivered: 0 }),
      notifyKycBlocked: () => Promise.resolve(),
    },
  );
  return { response, rpcNames, recorded };
}

Deno.test("#3645 a marker blocked_balance in the loop records the clear date", async () => {
  const clearCalls: string[] = [];
  const { response, rpcNames, recorded } = await runExecuteTick({
    balance: {
      retrieve: () =>
        Promise.resolve({ available: [{ currency: "usd", amount: 0 }] }),
    },
    payouts: {
      create: () => {
        throw new Error("no payout while the funds are clearing");
      },
    },
  }, clearCalls);
  assertEquals(response.status, 200);
  assertEquals(recorded[0].p_outcome, "blocked_balance");
  assertEquals(recorded[0].p_error_message, STRIPE_BALANCE_BELOW_RELEASE);
  assertEquals(clearCalls, ["ch_3UfoXs@acct_77events"]);
  assert(rpcNames.includes("record_stripe_provider_available_on"));
  assert(
    rpcNames.indexOf("record_stripe_payout_execution") <
      rpcNames.indexOf("payout_release_stripe_clear_date_inputs"),
    "the clear date is read after the block is recorded",
  );
});

Deno.test("#3645 Stripe's own balance_insufficient refusal never reads a clear date", async () => {
  const clearCalls: string[] = [];
  const { response, rpcNames, recorded } = await runExecuteTick({
    balance: {
      retrieve: () =>
        Promise.resolve({ available: [{ currency: "usd", amount: 10_000 }] }),
    },
    payouts: {
      create: () => {
        throw Object.assign(new Error("Insufficient funds"), {
          code: "balance_insufficient",
          type: "invalid_request_error",
        });
      },
    },
  }, clearCalls);
  assertEquals(response.status, 200);
  assertEquals(recorded[0].p_outcome, "blocked_balance");
  assert(recorded[0].p_error_message !== STRIPE_BALANCE_BELOW_RELEASE);
  assertEquals(clearCalls, []);
  assertEquals(
    rpcNames.includes("payout_release_stripe_clear_date_inputs"),
    false,
  );
});

// ── Late notices ────────────────────────────────────────────────────────────

function notifyDeps(
  sent: OrganiserNotifyInput[],
  failBrand: string | null = null,
): OrganiserNotifyDeps {
  return {
    notifyBrandManagers: (_supabase, input) => {
      if (input.brandId === failBrand) {
        return Promise.reject(new Error("dispatch down"));
      }
      sent.push(input);
      return Promise.resolve();
    },
    claimMilestone: () => Promise.resolve(false),
    resolveOwnerUserId: () => Promise.resolve(null),
    postAppsFlyer: () => Promise.resolve(false),
  };
}

Deno.test("#3645 drainLateNotices sends one business.payout_late per episode", async () => {
  const sent: OrganiserNotifyInput[] = [];
  const db = admin({
    sync_brand_payout_late_episodes: () => ({
      data: [{ opened: 1, resolved: 0 }],
      error: null,
    }),
    claim_brand_payout_late_notices: () => ({
      data: [{
        episode_id: "ep-tinoe",
        brand_id: "brand-tinoe",
        currency: "ngn",
        late_total_cents: 4_297_500,
      }],
      error: null,
    }),
    complete_brand_payout_late_notices: () => ({ data: 1, error: null }),
  });
  const result = await drainLateNotices(
    db.client as never,
    notifyDeps(sent),
    () => new Date("2026-11-28T20:00:00Z"),
  );
  assertEquals(result, { opened: 1, resolved: 0, listed: 1, delivered: 1 });
  assertEquals(db.calls[0], {
    name: "sync_brand_payout_late_episodes",
    args: { p_now: "2026-11-28T20:00:00.000Z" },
  });
  assertEquals(sent.length, 1);
  const notice = sent[0];
  assertEquals(notice.type, "business.payout_late");
  assertEquals(notice.title, "Payout late");
  // The shared money formatter, in the release currency (never GBP).
  assertStringIncludes(notice.body, formatMoneyCents(4_297_500, "NGN"));
  assertStringIncludes(notice.body, "42,975");
  assertEquals(
    notice.body.replace(/^Your .+ payout/, "Your X payout"),
    "Your X payout is late. That’s on us, and we’re on it. No action needed.",
  );
  assertEquals(notice.idempotencyKey, "business.payout_late:ep-tinoe");
  assertEquals(notice.relatedType, "payout_late_episode");
  assertEquals(notice.relatedId, "ep-tinoe");
  assertEquals(notice.data, {
    episodeId: "ep-tinoe",
    currency: "NGN",
    lateTotalCents: 4_297_500,
  });
  assertEquals(notice.deepLink, "mingla-business://brand/brand-tinoe/payments");
  assertEquals(db.calls[2], {
    name: "complete_brand_payout_late_notices",
    args: { p_episode_ids: ["ep-tinoe"] },
  });
});

Deno.test("#3645 a failed late-notice dispatch stays open for the next tick", async () => {
  const sent: OrganiserNotifyInput[] = [];
  const db = admin({
    sync_brand_payout_late_episodes: () => ({
      data: [{ opened: 2, resolved: 0 }],
      error: null,
    }),
    claim_brand_payout_late_notices: () => ({
      data: [
        {
          episode_id: "ep-down",
          brand_id: "brand-down",
          currency: "ngn",
          late_total_cents: 19_100,
        },
        {
          episode_id: "ep-ok",
          brand_id: "brand-ok",
          currency: "usd",
          late_total_cents: 4_000,
        },
      ],
      error: null,
    }),
    complete_brand_payout_late_notices: () => ({ data: 1, error: null }),
  });
  const { result, errors } = await captureLogs(() =>
    drainLateNotices(db.client as never, notifyDeps(sent, "brand-down"))
  );
  assertEquals(result.listed, 2);
  assertEquals(result.delivered, 1);
  assertEquals(sent.map((s) => s.relatedId), ["ep-ok"]);
  const complete = db.calls.find((c) =>
    c.name === "complete_brand_payout_late_notices"
  );
  assertEquals(complete?.args, { p_episode_ids: ["ep-ok"] });
  assertEquals(
    JSON.parse(errors[0]).event,
    "payout_late_notice_dispatch_failed",
  );
});

Deno.test("#3645 nothing delivered completes nothing; a sync error is thrown for the stage log", async () => {
  const sent: OrganiserNotifyInput[] = [];
  const db = admin({
    sync_brand_payout_late_episodes: () => ({
      data: [{ opened: 0, resolved: 0 }],
      error: null,
    }),
    claim_brand_payout_late_notices: () => ({ data: [], error: null }),
  });
  const result = await drainLateNotices(db.client as never, notifyDeps(sent));
  assertEquals(result, { opened: 0, resolved: 0, listed: 0, delivered: 0 });
  assertEquals(db.calls.map((c) => c.name), [
    "sync_brand_payout_late_episodes",
    "claim_brand_payout_late_notices",
  ]);

  const broken = admin({
    sync_brand_payout_late_episodes: () => ({
      data: null,
      error: { message: "db down" },
    }),
  });
  await assertRejects(
    () => drainLateNotices(broken.client as never, notifyDeps(sent)),
    Error,
    "late_episode_sync_failed:db down",
  );
});

Deno.test("#3645 the sweep runs the late-notice stage every tick and survives its failure", async () => {
  let drained = 0;
  const response = await handlePayoutReleaseSweep(
    new Request("https://example.test", {
      method: "POST",
      headers: { authorization: "Bearer service-secret" },
    }),
    {
      env: (key: string) =>
        key === "SUPABASE_URL"
          ? "https://example.test"
          : key === "SUPABASE_SERVICE_ROLE_KEY"
          ? "service-secret"
          : undefined,
      createAdmin: (() => ({
        rpc: (name: string) =>
          Promise.resolve({
            data: EMPTY.has(name) ? [] : { dark: true, executed: 0 },
            error: null,
          }),
        from: () => {
          throw new Error("no table reads expected");
        },
      })) as never,
      resolveProviderFee: () => {
        throw new Error("no provider-fee candidates expected");
      },
      drainLateNotices: () => {
        drained++;
        return Promise.reject(new Error("late stage down"));
      },
    },
  );
  assertEquals(response.status, 200);
  assertEquals(drained, 1);
});
