// MINGLA-INVARIANT: I-4569-NG-SMS-OWN-CODE | issue #4569 | a +234 text sign-in code goes out as Mingla's own code on Termii's DND route (channel "dnd", sender from public.otp_termii_sms_settings, the approved wording only) only while that row is enabled; no row, a disabled row, a missing key, a database error, any non-2xx Termii reply (402 empty wallet included), a 2xx without a message id, a network error or an 8 s timeout voids the code and returns a non-'sent' result so send-otp falls through to Twilio Verify; only a SHA-256 hash of user:number:code is ever sent to the database; the code and the number never reach a log line.
/**
 * issue #4569 — Nigerian sign-in texts on Termii's DND route (shared modules).
 *
 * FAILS-ON-REVERT: changing the wording, the `dnd` channel or the sender
 * source, treating a 402 / timeout / message-id-less reply as sent, forgetting
 * to void a failed code, sending the raw code to the database, or logging the
 * code or number fails named rows. Fictional numbers only; no network.
 */
import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertNotEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  checkOwnOtp,
  generateOtpCode,
  hashOtpCode,
  issueOwnOtp,
  type OwnOtpRpcClient,
  voidOwnOtp,
} from "../ownOtp.ts";
import {
  isTermiiOtpDestination,
  sendTermiiOtpSms,
  TERMII_OTP_MESSAGE_TEMPLATE,
  TERMII_OTP_TIMEOUT_MS,
  type TermiiOtpDeps,
  termiiOtpConfigFromEnv,
  termiiOtpMessage,
} from "../termiiOtpSms.ts";

const USER = "45690000-0000-4000-a000-000000000001";
const NG = "+2348030000000";
const US = "+14155550123";
const CODE = "042917";
const BASE = "https://termii.example.test";

type Call = { fn: string; args: Record<string, unknown> };

function fakeClient(
  answers: Record<string, { data: unknown; error: { message: string } | null }>,
): { client: OwnOtpRpcClient; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    client: {
      rpc: (fn, args) => {
        calls.push({ fn, args });
        return Promise.resolve(answers[fn] ?? { data: null, error: null });
      },
    },
  };
}

const ISSUED = {
  issue_own_otp: { data: { result: "issued", id: "c0de0000-0000-4000-a000-000000000001" }, error: null },
};
const ENABLED = { sender_id: "OE Alert", channel: "dnd", enabled: true };

type FetchCall = { url: string; body: Record<string, unknown> };

function fakeFetch(
  respond: (call: FetchCall, init?: RequestInit) => Promise<Response>,
): { fetchImpl: TermiiOtpDeps["fetchImpl"]; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetchImpl: (input, init) => {
      const call = { url: String(input), body: JSON.parse(String(init?.body)) };
      calls.push(call);
      return respond(call, init);
    },
  };
}

function deps(
  over: Partial<TermiiOtpDeps> & { settings?: unknown; settingsError?: unknown } = {},
): TermiiOtpDeps {
  const { settings = ENABLED, settingsError = null, ...rest } = over;
  return {
    client: fakeClient(ISSUED).client,
    readSettings: () =>
      Promise.resolve({ data: settings as never, error: settingsError }),
    config: { apiKey: "test-termii-key", baseUrl: `${BASE}/` },
    generate: () => CODE,
    ...rest,
  };
}

/** Runs fn while capturing every console line; returns them. */
async function captureLogs(fn: () => Promise<unknown>): Promise<string> {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const grab = (...args: unknown[]) => {
    lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  console.log = grab;
  console.warn = grab;
  console.error = grab;
  console.info = grab;
  try {
    await fn();
  } finally {
    Object.assign(console, saved);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- the code

Deno.test("T-01 generateOtpCode: always six digits, leading zeros kept", () => {
  for (let i = 0; i < 2000; i++) assertMatch(generateOtpCode(), /^\d{6}$/);
  assertEquals(generateOtpCode((b) => { b[0] = 7; return b; }), "000007");
});

Deno.test("T-02 generateOtpCode: rejection sampling skips the biased top of the range", () => {
  const values = [4_294_967_295, 4_294_000_000, 1_000_123];
  const code = generateOtpCode((b) => { b[0] = values.shift()!; return b; });
  assertEquals(code, "000123");
});

Deno.test("T-03 generateOtpCode: digits are spread evenly (no digit far off 10%)", () => {
  const counts = new Array(10).fill(0);
  const n = 5000;
  for (let i = 0; i < n; i++) for (const d of generateOtpCode()) counts[Number(d)]++;
  for (const c of counts) {
    const share = c / (n * 6);
    assert(share > 0.08 && share < 0.12, `digit share ${share}`);
  }
});

Deno.test("T-04 hashOtpCode: hex sha256 of user:phone:code, bound to all three", async () => {
  const h = await hashOtpCode(USER, NG, CODE);
  assertMatch(h, /^[0-9a-f]{64}$/);
  const expected = Array.from(new Uint8Array(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(`${USER}:${NG}:${CODE}`),
  ))).map((b) => b.toString(16).padStart(2, "0")).join("");
  assertEquals(h, expected);
  assertNotEquals(h, await hashOtpCode(USER, NG, "042918"));
  assertNotEquals(h, await hashOtpCode(USER, "+2348030000001", CODE));
  assertNotEquals(h, await hashOtpCode("45690000-0000-4000-a000-000000000002", NG, CODE));
});

// ---------------------------------------------------------------- the wording

Deno.test("T-05 the text is exactly the wording Termii approved, only the digits swapped", () => {
  assertEquals(
    TERMII_OTP_MESSAGE_TEMPLATE,
    "Your Mingla Authentication code is {code}. It expires in 10 minutes. Do not share it with anyone.",
  );
  assertEquals(
    termiiOtpMessage("042917"),
    "Your Mingla Authentication code is 042917. It expires in 10 minutes. Do not share it with anyone.",
  );
});

// ---------------------------------------------------------------- sending

Deno.test("T-06 enabled row + Nigerian number: one DND send, hash only to the database, 'sent'", async () => {
  const db = fakeClient(ISSUED);
  const net = fakeFetch(() =>
    Promise.resolve(new Response(JSON.stringify({ code: "ok", message_id: "3017000000001", message: "Successfully Sent" }), { status: 200 }))
  );
  const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl }));
  assertEquals(result, { kind: "sent" });
  assertEquals(net.calls.length, 1);
  assertEquals(net.calls[0].url, `${BASE}/api/sms/send`);
  assertEquals(net.calls[0].body, {
    api_key: "test-termii-key",
    to: "2348030000000",
    from: "OE Alert",
    sms: "Your Mingla Authentication code is 042917. It expires in 10 minutes. Do not share it with anyone.",
    type: "plain",
    channel: "dnd",
  });
  assertEquals(db.calls.map((c) => c.fn), ["issue_own_otp"]);
  assertEquals(db.calls[0].args, {
    p_user_id: USER,
    p_phone: NG,
    p_channel: "sms",
    p_code_hash: await hashOtpCode(USER, NG, CODE),
  });
  assertFalse(JSON.stringify(db.calls).includes(CODE));
});

for (const [label, status, body] of [
  ["402 empty wallet", 402, { message: "Insufficient balance" }],
  ["400 country inactive", 400, { code: 400, message: "Country Inactive." }],
  ["500 server error", 500, null],
  ["200 without message id", 200, { code: "ok", message: "queued" }],
  ["200 with a non-JSON body", 200, "<html>oops</html>"],
] as const) {
  Deno.test(`T-07 ${label}: failed, code voided, caller falls back`, async () => {
    const db = fakeClient(ISSUED);
    const net = fakeFetch(() =>
      Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }))
    );
    const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl }));
    assertEquals(result.kind, "failed");
    if (result.kind === "failed") {
      assertEquals(result.httpStatus, status);
      assertEquals(result.reason, status === 200 ? "termii_rejected" : "termii_http");
    }
    assertEquals(db.calls.map((c) => c.fn), ["issue_own_otp", "void_own_otp"]);
    assertEquals(db.calls[1].args, { p_id: "c0de0000-0000-4000-a000-000000000001" });
  });
}

Deno.test("T-08 network error: failed termii_network, code voided", async () => {
  const db = fakeClient(ISSUED);
  const net = fakeFetch(() => Promise.reject(new TypeError("connection reset")));
  const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl }));
  assertEquals(result, { kind: "failed", reason: "termii_network", httpStatus: null });
  assertEquals(db.calls.map((c) => c.fn), ["issue_own_otp", "void_own_otp"]);
});

Deno.test("T-09 no answer within the timeout: aborted, failed termii_timeout, code voided", async () => {
  const db = fakeClient(ISSUED);
  const net = fakeFetch((_call, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })
  );
  const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl, timeoutMs: 20 }));
  assertEquals(result, { kind: "failed", reason: "termii_timeout", httpStatus: null });
  assertEquals(db.calls.map((c) => c.fn), ["issue_own_otp", "void_own_otp"]);
  assertEquals(TERMII_OTP_TIMEOUT_MS, 8_000);
});

for (const [label, settings] of [
  ["no row", null],
  ["disabled row", { ...ENABLED, enabled: false }],
  ["row with enabled missing", { sender_id: "OE Alert", channel: "dnd" }],
] as const) {
  Deno.test(`T-10 ${label}: not_configured, no code issued, nothing sent`, async () => {
    const db = fakeClient(ISSUED);
    const net = fakeFetch(() => Promise.reject(new Error("must not send")));
    const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl, settings }));
    assertEquals(result, { kind: "not_configured" });
    assertEquals(db.calls.length, 0);
    assertEquals(net.calls.length, 0);
  });
}

Deno.test("T-11 a non-Nigerian number never reads settings, issues or sends", async () => {
  let read = 0;
  const db = fakeClient(ISSUED);
  const net = fakeFetch(() => Promise.reject(new Error("must not send")));
  const result = await sendTermiiOtpSms(US, US, {
    ...deps({ client: db.client, fetchImpl: net.fetchImpl }),
    readSettings: () => { read++; return Promise.resolve({ data: ENABLED, error: null }); },
  });
  assertEquals(result, { kind: "not_configured" });
  assertEquals([read, db.calls.length, net.calls.length], [0, 0, 0]);
  assert(isTermiiOtpDestination(NG));
  assertFalse(isTermiiOtpDestination(US));
});

Deno.test("T-12 settings read error, bad row, or missing key: failed before any code is issued", async () => {
  for (const [over, reason] of [
    [{ settingsError: { message: "boom" } }, "settings_read_error"],
    [{ settings: { ...ENABLED, channel: "generic" } }, "settings_invalid"],
    [{ settings: { ...ENABLED, sender_id: "  " } }, "settings_invalid"],
    [{ config: { apiKey: null, baseUrl: BASE } }, "env_missing"],
    [{ config: { apiKey: "k", baseUrl: null } }, "env_missing"],
  ] as const) {
    const db = fakeClient(ISSUED);
    const net = fakeFetch(() => Promise.reject(new Error("must not send")));
    const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl, ...over }));
    assertEquals(result, { kind: "failed", reason, httpStatus: null });
    assertEquals([db.calls.length, net.calls.length], [0, 0]);
  }
});

Deno.test("T-13 rate_limited from the database: rate_limited, nothing sent", async () => {
  const db = fakeClient({ issue_own_otp: { data: { result: "rate_limited" }, error: null } });
  const net = fakeFetch(() => Promise.reject(new Error("must not send")));
  const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl }));
  assertEquals(result, { kind: "rate_limited" });
  assertEquals(net.calls.length, 0);
});

Deno.test("T-14 issue RPC error: failed issue_failed, nothing sent", async () => {
  const db = fakeClient({ issue_own_otp: { data: null, error: { message: "db down" } } });
  const net = fakeFetch(() => Promise.reject(new Error("must not send")));
  const result = await sendTermiiOtpSms(USER, NG, deps({ client: db.client, fetchImpl: net.fetchImpl }));
  assertEquals(result, { kind: "failed", reason: "issue_failed", httpStatus: null });
  assertEquals(net.calls.length, 0);
});

Deno.test("T-15 the code and the number never reach a log line, on any path", async () => {
  const logs = await captureLogs(async () => {
    const respond = [
      () => Promise.resolve(new Response(JSON.stringify({ message_id: "1" }), { status: 200 })),
      () => Promise.resolve(new Response(JSON.stringify({ message: "Insufficient balance" }), { status: 402 })),
      () => Promise.reject(new TypeError("reset")),
    ];
    for (const r of respond) {
      await sendTermiiOtpSms(USER, NG, deps({ fetchImpl: fakeFetch(r).fetchImpl }));
    }
    const failing = fakeClient({
      issue_own_otp: ISSUED.issue_own_otp,
      void_own_otp: { data: null, error: { message: "void failed" } },
      check_own_otp: { data: null, error: { message: "check failed" } },
    });
    await sendTermiiOtpSms(USER, NG, deps({
      client: failing.client,
      fetchImpl: fakeFetch(() => Promise.reject(new TypeError("reset"))).fetchImpl,
    }));
    await checkOwnOtp(failing.client, USER, NG, CODE);
  });
  assertFalse(logs.includes(CODE), "code logged");
  assertFalse(logs.includes("8030000000"), "number logged");
  assertFalse(logs.includes("test-termii-key"), "key logged");
});

// ---------------------------------------------------------------- own codes

Deno.test("T-16 issueOwnOtp / voidOwnOtp / checkOwnOtp read the database answers safely", async () => {
  assertEquals(
    await issueOwnOtp(fakeClient({ issue_own_otp: { data: { result: "issued" }, error: null } }).client, USER, NG, "sms", CODE),
    { kind: "failed", detail: "issue_rpc_unexpected" },
  );
  assertEquals(await voidOwnOtp(fakeClient({}).client, "x"), true);
  assertEquals(await voidOwnOtp(fakeClient({ void_own_otp: { data: null, error: { message: "e" } } }).client, "x"), false);
  for (const answer of ["approved", "wrong", "locked", "none"]) {
    const db = fakeClient({ check_own_otp: { data: answer, error: null } });
    assertEquals(await checkOwnOtp(db.client, USER, NG, CODE), answer);
    assertEquals(db.calls[0].args, { p_user_id: USER, p_phone: NG, p_code_hash: await hashOtpCode(USER, NG, CODE) });
  }
  assertEquals(await checkOwnOtp(fakeClient({ check_own_otp: { data: "weird", error: null } }).client, USER, NG, CODE), "none");
  const throwing: OwnOtpRpcClient = { rpc: () => { throw new Error("x"); } };
  assertEquals(await checkOwnOtp(throwing, USER, NG, CODE), "none");
  assertEquals((await issueOwnOtp(throwing, USER, NG, "sms", CODE)).kind, "failed");
});

Deno.test("T-17 config reads TERMII_API_KEY and the base URL the way termiiSend does", () => {
  const saved = {
    key: Deno.env.get("TERMII_API_KEY"),
    base: Deno.env.get("TERMII_BASE_URL"),
    bundle: Deno.env.get("MINGLA_RUNTIME_CONFIG_JSON"),
  };
  try {
    Deno.env.delete("MINGLA_RUNTIME_CONFIG_JSON");
    Deno.env.set("TERMII_API_KEY", "test-termii-key");
    Deno.env.set("TERMII_BASE_URL", BASE);
    assertEquals(termiiOtpConfigFromEnv(), { apiKey: "test-termii-key", baseUrl: BASE });
    Deno.env.delete("TERMII_API_KEY");
    Deno.env.delete("TERMII_BASE_URL");
    assertEquals(termiiOtpConfigFromEnv(), { apiKey: null, baseUrl: null });
  } finally {
    for (const [name, value] of [
      ["TERMII_API_KEY", saved.key],
      ["TERMII_BASE_URL", saved.base],
      ["MINGLA_RUNTIME_CONFIG_JSON", saved.bundle],
    ] as const) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
  const src = Deno.readTextFileSync(new URL("../termiiOtpSms.ts", import.meta.url));
  assert(src.includes('resolveRuntimeConfigValue(\n    "termii_base_url",\n    "TERMII_BASE_URL",\n  )'));
  assertFalse(/v[34]\.api\.termii\.com/.test(src), "base URL must not be hardcoded");
});
