// Issue #4422 — a text a provider asks us to try later comes back from the dispatcher as `deferred`
// with the time to try again, never as `retryable` (which burned the RSVP retry ladder and dropped the
// text). Since #4931 the hour is never a reason to defer: a Nigerian RSVP text at 23:00 goes at once.
//
// Runs the real dispatchRsvpChannel; the first test also runs the real SMS adapter.
//
// fails-on-revert: map `deferred` back to `outcome: "retryable"` in dispatchRsvpChannel and the second
// test reds; hold texts at night again and the first does.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  dispatchRsvpChannel,
  type MinimalClient,
  type RsvpChannelInput,
} from "../notifyV2.ts";
import { FakeTime } from "https://deno.land/std@0.224.0/testing/time.ts";
import { smsAdapter } from "../adapters/smsAdapter.ts";

const env: Record<string, string> = {
  SMS_LIVE_ENABLED_NG: "true",
  TERMII_API_KEY: "fixture-only",
  TERMII_BASE_URL: "https://termii.fixture.invalid",
  TERMII_SENDER_ID: "Mingla",
};

function fakeClient(calls: string[]): MinimalClient {
  return {
    from(table: string) {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: table === "notification_categories"
                  ? {
                    key: "rsvp_pass",
                    active: true,
                    default_channels: ["inapp", "push", "email", "sms"],
                  }
                  : null,
                error: null,
              }),
          }),
        }),
        insert: () =>
          Object.assign(Promise.resolve({ data: null, error: null }), {}),
      };
    },
    rpc(fn: string) {
      calls.push(fn);
      return Promise.resolve({ data: true, error: null });
    },
  };
}

const input: RsvpChannelInput = {
  channel: "sms",
  user_id: null,
  contact: "+2348030000001",
  category_key: "rsvp_pass",
  payload: { brandName: "Fixture host" },
  idempotency_key: "fixture-key",
  title: "t",
  body: "b",
  sms_body:
    "Mingla: You RSVP'd to Fixture, Fri 27 Nov. Here's your pass: usemingla.com/c/ABCDEFGHJK",
  deep_link: "https://usemingla.com",
  delivery_id: "fixture-delivery",
  lease_id: "fixture-lease",
};

async function withFixture<T>(at: Date, work: () => Promise<T>): Promise<T> {
  const previousGet = Deno.env.get;
  const previousFetch = globalThis.fetch;
  Deno.env.get = (name: string) => env[name];
  globalThis.fetch = ((request: string | URL | Request) => {
    const url = String(request instanceof Request ? request.url : request);
    if (!url.includes("termii")) throw new Error("Unexpected external request blocked");
    return Promise.resolve(new Response(JSON.stringify({ code: "ok", message_id: "30178578" })));
  }) as typeof fetch;
  const time = new FakeTime(at);
  try {
    return await work();
  } finally {
    time.restore();
    Deno.env.get = previousGet;
    globalThis.fetch = previousFetch;
  }
}

// 23:00 in Lagos.
const NIGHT = new Date("2026-11-11T22:00:00.000Z");

Deno.test("#4931 a Nigerian RSVP text at 23:00 goes at once", async () => {
  const result = await withFixture(NIGHT, () => dispatchRsvpChannel(fakeClient([]), input));
  assertEquals([result.outcome, result.providerMessageId, result.nextAttemptAt], ["sent", "30178578", null]);
});

Deno.test("#4422 a deferred text is deferred to the time the provider names, not retryable", async () => {
  const realSend = smsAdapter.send;
  smsAdapter.send = () =>
    Promise.resolve({
      ok: false,
      providerMessageId: null,
      provider: "termii",
      status: "deferred",
      error: "provider_rate_limited",
      retryAfter: "2026-11-12T07:00:00.000Z",
    });
  try {
    const result = await withFixture(NIGHT, () => dispatchRsvpChannel(fakeClient([]), input));
    assertEquals(
      [result.outcome, result.providerMessageId, result.safeCode, result.nextAttemptAt],
      ["deferred", null, "provider_rate_limited", "2026-11-12T07:00:00.000Z"],
    );
  } finally {
    smsAdapter.send = realSend;
  }
});

Deno.test("#4422 every other RSVP outcome carries no reopen instant", async () => {
  const result = await withFixture(
    NIGHT,
    () =>
      dispatchRsvpChannel(fakeClient([]), {
        ...input,
        contact: null,
      }),
  );
  assertEquals(result.outcome, "terminal");
  assertEquals(result.nextAttemptAt, null);
});
