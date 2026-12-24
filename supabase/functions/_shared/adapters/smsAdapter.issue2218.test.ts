// ===========================================================================
// #2218 / #4931 — A NIGERIAN TEXT GOES TO TERMII AT ONCE, AT ANY HOUR.
// ===========================================================================
// #2218 held these texts from 20:00 to 08:00 WAT, because operators there may drop Termii's `generic`
// route then. Seth ended that on 24 Dec 2026: they go at once, and what Termii could not confirm is
// reported (T-3f). FAILS-ON-REVERT: any hour check put back in the adapter fails T-3c.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { FakeTime } from "https://deno.land/std@0.224.0/testing/time.ts";
import { smsAdapter } from "./smsAdapter.ts";

const TERMII_HOST = "termii.test.local";
const TWILIO_HOST = "api.twilio.com";

const NG = "+2348162646567"; // the founder's own handset, per the #2218 report
const US = "+19843822876";

interface Capture {
  url: string;
  body: string;
}

let captures: Capture[] = [];

function envSnapshot(keys: string[]): Record<string, string | undefined> {
  const snap: Record<string, string | undefined> = {};
  for (const k of keys) snap[k] = Deno.env.get(k);
  return snap;
}

const ENV_KEYS = [
  "MINGLA_DELIVERY_FLAGS_JSON",
  "SMS_LIVE_ENABLED_NG",
  "SMS_LIVE_ENABLED_US",
  "TERMII_API_KEY",
  "TERMII_BASE_URL",
  "TERMII_SENDER_ID",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_MESSAGING_SERVICE_SID",
];

async function withHarness(fn: () => Promise<void>): Promise<void> {
  const snap = envSnapshot(ENV_KEYS);
  const realFetch = globalThis.fetch;
  captures = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    captures.push({ url, body: String(init?.body ?? "") });
    if (url.includes(TERMII_HOST)) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ code: "ok", message_id: "3017858407816658717238173" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ sid: "SM_test_2218" }), { status: 201 }),
    );
  }) as typeof fetch;
  Deno.env.set(
    "MINGLA_DELIVERY_FLAGS_JSON",
    JSON.stringify({
      schema_version: 1,
      marketing_send_live_enabled: false,
      sms_live_enabled: { ng: true, us: true },
    }),
  );
  Deno.env.set("TERMII_API_KEY", "tk_2218");
  Deno.env.set("TERMII_BASE_URL", `https://${TERMII_HOST}`);
  Deno.env.set("TERMII_SENDER_ID", "Mingla");
  Deno.env.set("TWILIO_ACCOUNT_SID", "AC_2218");
  Deno.env.set("TWILIO_AUTH_TOKEN", "tok_2218");
  Deno.env.set("TWILIO_MESSAGING_SERVICE_SID", "MG_2218");
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(snap)) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

/** WAT hour on 2026-08-18 as a UTC instant (Nigeria is UTC+1, no DST). */
const wat = (hour: number, minute = 0): Date =>
  new Date(Date.UTC(2026, 7, 18, hour - 1, minute, 0));

const termiiCalls = () => captures.filter((c) => c.url.includes(TERMII_HOST));
const twilioCalls = () => captures.filter((c) => c.url.includes(TWILIO_HOST));

Deno.test("#2218 T-3b: a Nigerian text goes to Termii, on `generic`, never to Twilio", async () => {
  await withHarness(async () => {
    const result = await smsAdapter.send({
      to: NG,
      brandName: "Mingla",
      message: "Mingla: your 2 tickets are confirmed. Order ABC123.",
    });
    assertEquals(result.status, "sent");
    assertEquals(result.provider, "termii");
    assertEquals(result.providerMessageId, "3017858407816658717238173");
    assertEquals(termiiCalls().length, 1, "Termii IS contacted");
    assertEquals(twilioCalls().length, 0, "NG never routes to Twilio (#1227)");
    // ORCH-1227 is not weakened by any of this: the route and the channel are
    // exactly what #1518 left behind.
    assert(
      termiiCalls()[0].body.includes('"channel":"generic"'),
      "still `generic`",
    );
  });
});

Deno.test("#4931 T-3c: every hour of the day in Lagos sends at once, to Nigeria and to the US", async () => {
  for (let h = 0; h < 24; h += 1) {
    await withHarness(async () => {
      const time = new FakeTime(wat(h, 10));
      try {
        for (const to of [NG, US]) {
          const r = await smsAdapter.send({ to, brandName: "Mingla", message: "tickets" });
          assertEquals([r.status, r.retryAfter], ["sent", undefined], `${to} at ${h}:10 WAT`);
        }
      } finally {
        time.restore();
      }
      assertEquals([termiiCalls().length, twilioCalls().length], [1, 1], `${h}:10 WAT`);
    });
  }
});

Deno.test("#2218 T-3e: the kill switch still wins — a dark market reports dark, not held", async () => {
  await withHarness(async () => {
    Deno.env.set(
      "MINGLA_DELIVERY_FLAGS_JSON",
      JSON.stringify({
        schema_version: 1,
        marketing_send_live_enabled: false,
        sms_live_enabled: { ng: false, us: true },
      }),
    );
    const result = await smsAdapter.send({
      to: NG,
      brandName: "Mingla",
      message: "dark",
    });
    assertEquals(
      result.status,
      "skipped",
      "ORDER MATTERS: an operator who switched Nigeria off must see " +
        "`provider_kill_switch_off`, not a hold that implies we will try again",
    );
    assertEquals(result.error, "provider_kill_switch_off");
    assertEquals(result.provider, "termii");
    assertEquals(
      result.retryAfter,
      undefined,
      "a dark market has no scheduled reopening",
    );
    assertEquals(captures.length, 0);
  });
});

Deno.test("#2218 T-3f: an unreconcilable accept-id is announced at the moment it arrives", async () => {
  await withHarness(async () => {
    const realWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      globalThis.fetch = ((input: RequestInfo | URL) => {
        captures.push({ url: String(input), body: "" });
        return Promise.resolve(
          new Response(
            // Verbatim shape of the failing production response.
            JSON.stringify({
              message_id: "sig_7678b296aa6240b4864a6dcb294124b4",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }) as typeof fetch;
      const result = await smsAdapter.send({
        to: NG,
        brandName: "Mingla",
        message: "tickets",
      });
      // It IS a send — Termii accepted it, and pretending otherwise would be
      // its own fabrication. What must not happen is that it passes silently.
      assertEquals(result.status, "sent");
      assertEquals(
        result.providerMessageId,
        "sig_7678b296aa6240b4864a6dcb294124b4",
      );
      assert(
        warnings.some((w) => w.includes("termii_accept_id_unreconcilable")),
        "an id no delivery report and no History lookup can ever match must be said out loud",
      );
    } finally {
      console.warn = realWarn;
    }
  });
});

Deno.test("#2218 T-3g: a numeric accept-id raises nothing", async () => {
  await withHarness(async () => {
    const realWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const result = await smsAdapter.send({
        to: NG,
        brandName: "Mingla",
        message: "tickets",
      });
      assertEquals(result.status, "sent");
      assertEquals(
        warnings.filter((w) => w.includes("termii_accept_id_unreconcilable"))
          .length,
        0,
        "the alarm must be specific, or it becomes noise and stops being read",
      );
    } finally {
      console.warn = realWarn;
    }
  });
});
