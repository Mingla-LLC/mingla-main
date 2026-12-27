// MINGLA-INVARIANT: I-4931-PUSH-KEY-REFUSAL-KEEPS-PHONES | issue #4931 | An answer about our own key or project (Apple 403 and key reasons, Google 401/403/404 without UNREGISTERED) is key_refused, never gone, so a bad key can never remove anyone's phone.
// MINGLA-INVARIANT: I-4931-PUSH-RESEND-REPLACES | issue #4931 | Every push carries its message id as Apple collapse id (or its own collapse key) and as custom.i on Android, so a resend after a lost answer replaces the first copy.
// MINGLA-INVARIANT: I-4931-APPLE-ONE-TOKEN | issue #4931 | Every copy of the sender gives Apple the same sign-in token for the half hour, whatever is in its memory; Apple refuses pushes when it sees new tokens too often.
// MINGLA-INVARIANT: I-4931-PUSH-ONE-SENDER | issue #4931 | sendPush asks for the route first: "mingla" queues and never calls the old provider, "provider" never queues, and an unknown route goes to the old provider.
import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { appleRequest, channelFor, googleMessage, MAX_BODY_BYTES, type OutgoingPush, type PushContent } from "./payload.ts";
import { appleProvider, forgetAppleToken, googleProvider, type PushKeys, readAppleAnswer, readGoogleAnswer } from "./providers.ts";
import { lookUpPhones } from "./lookup.ts";
import { type Finished, type Job, LAST_LOOK_MS, type Lookup, runSender } from "./run.ts";
import { sendPush } from "../_shared/push-utils.ts";
import { pushKind } from "../_shared/push/pushKinds.ts";
import { pushAdapter } from "../_shared/adapters/pushAdapter.ts";
import { dispatchRsvpChannel, type MinimalClient, type RsvpChannelInput } from "../_shared/notifyV2.ts";
import { processGenericOutcome } from "../notify-outbox-drain/index.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const MESSAGE = "49310000-0000-4000-8000-000000000001";
const USER = "49310000-0000-4000-8000-0000000000a1";
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const push = (content: Partial<PushContent> = {}): OutgoingPush => ({
  messageId: MESSAGE,
  apnsTopic: "com.mingla.app.v2",
  token: "ab".repeat(32),
  content: { title: "New order", body: "Tuesday Night Jazz", data: { type: "business.order_paid", eventId: "e1" }, ...content },
  expiresAt: NOW + 3_600_000,
});
// deno-lint-ignore no-explicit-any
type Any = any;

// Real keys of the right kind, made for this run only.
async function pem(algorithm: "ec" | "rsa"): Promise<string> {
  const pair = algorithm === "ec"
    ? await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
    : await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
  const raw = new Uint8Array(await crypto.subtle.exportKey("pkcs8", (pair as CryptoKeyPair).privateKey));
  const kind = ["PRIVATE", "KEY"].join(" ");
  return `-----BEGIN ${kind}-----\n${btoa(String.fromCharCode(...raw))}\n-----END ${kind}-----\n`;
}
const KEYS: PushKeys = {
  apns_key_id: "TESTKEY001",
  apns_key: await pem("ec"),
  fcm_account: JSON.stringify({ client_email: "push@example.test", private_key: await pem("rsa"), project_id: "demo" }),
};
const answer = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

Deno.test("Apple: installed apps can show, open and count the push", () => {
  const r = appleRequest(push({ picture_url: "https://x.test/p.jpg", group: "event:e1", buttons: [{ id: "accept", text: "Accept" }] }))!;
  const b = r.body as Any;
  assertEquals(b.aps.alert, { title: "New order", body: "Tuesday Night Jazz" });
  assertEquals([b.aps.sound, b.aps["thread-id"], b.aps["mutable-content"]], ["default", "event:e1", 1]);
  assertEquals(b.custom, { i: MESSAGE, a: { type: "business.order_paid", eventId: "e1" }, badge_inc: 1 });
  assertEquals(b.att, { id: "https://x.test/p.jpg" });
  assertEquals(b.buttons, [{ i: "accept", n: "Accept" }]);
  assertEquals(r.headers["apns-collapse-id"], MESSAGE);
  assertEquals(r.headers["apns-expiration"], String(NOW / 1000 + 3600));
  assertEquals(r.headers["apns-priority"], "10");
});

Deno.test("Apple: a silent push has no sound; a chat replaces itself; a long key falls back to the message id", () => {
  const quiet = appleRequest(push({ silent: true, collapse: "chat:1" }))!;
  assertEquals((quiet.body as Any).aps.sound, undefined);
  assertEquals((quiet.body as Any).aps["interruption-level"], "passive");
  assertEquals([quiet.headers["apns-priority"], quiet.headers["apns-collapse-id"]], ["5", "chat:1"]);
  assertEquals(appleRequest(push({ collapse: "k".repeat(65) }))!.headers["apns-collapse-id"], MESSAGE);
});

Deno.test("Android: named category, Mingla orange, pictures, stacking and buttons", () => {
  const m = (googleMessage(push({ channel: "orders", picture_url: "https://x.test/p.jpg", wide_picture: true, group: "g", collapse: "c",
    buttons: [{ id: "accept", text: "Accept" }], url: "https://x.test/pay" }), NOW) as Any).message;
  assertEquals(JSON.parse(m.data.chnl).nm, "Orders and guests");
  assertEquals([m.data.bgac, m.data.licon, m.data.bicon, m.data.grp], ["FFEB7825", "https://x.test/p.jpg", "https://x.test/p.jpg", "g"]);
  assertEquals(JSON.parse(m.data.custom), { i: MESSAGE, a: { type: "business.order_paid", eventId: "e1" }, u: "https://x.test/pay" });
  assertEquals(JSON.parse(m.data.o), [{ i: "accept", n: "Accept" }]);
  assertEquals(m.android, { priority: "HIGH", ttl: "3600s", collapse_key: "c" });
  assert(Object.values(m.data).every((v) => typeof v === "string"), "Google refuses data that is not text");
  assertEquals((googleMessage(push({ picture_url: "https://x.test/p.jpg" }), NOW) as Any).message.data.bicon, undefined);
});

Deno.test("Android: silent uses the quiet category, news is always quiet, an unknown category is Updates", () => {
  assertEquals(channelFor({ title: "a", body: "b", channel: "chats", silent: true }).id, "mingla_quiet");
  assertEquals(channelFor({ title: "a", body: "b", channel: "news" }).id, "mingla_news");
  assertEquals(channelFor({ title: "a", body: "b", channel: "nope" }).id, "mingla_updates");
  assertEquals((googleMessage(push({ silent: true }), NOW) as Any).message.android.priority, "NORMAL");
});

Deno.test("too big: the picture goes first, then the text is cut on whole characters, then it is refused", () => {
  for (const text of ["🎷".repeat(3000), "word ".repeat(3000), "\"\\\n".repeat(2000)]) {
    const p = push({ body: text, picture_url: "https://x.test/p.jpg" });
    const apple = appleRequest(p)!.body as Any;
    const google = (googleMessage(p, NOW) as Any).message.data;
    assert(bytes(apple) <= MAX_BODY_BYTES && bytes(google) <= MAX_BODY_BYTES);
    assertEquals([apple.att, google.licon], [undefined, undefined]);
    assert(apple.aps.alert.body.endsWith("…") && !apple.aps.alert.body.includes("\uFFFD"));
    assert(Array.from(apple.aps.alert.body as string).length > 300, "keeps as much text as fits");
  }
  assertEquals(appleRequest(push({ data: { x: "y".repeat(5000) } })), null);
  assertEquals(googleMessage(push({ data: { x: "y".repeat(5000) } }), NOW), null);
});

Deno.test("Apple answers", () => {
  const cases: Array<[number, string | null, string]> = [
    [200, null, "accepted"], [410, "Unregistered", "gone"], [400, "BadDeviceToken", "gone"], [400, "DeviceTokenNotForTopic", "gone"],
    [403, "InvalidProviderToken", "key_refused"], [403, "ExpiredProviderToken", "retry"], [400, "TopicDisallowed", "key_refused"],
    [403, null, "key_refused"], [429, "TooManyRequests", "retry"], [429, "TooManyProviderTokenUpdates", "retry"],
    [500, "InternalServerError", "retry"], [503, "Shutdown", "retry"], [400, "BadCollapseId", "refused"], [413, "PayloadTooLarge", "refused"],
  ];
  for (const [status, reason, want] of cases) assertEquals(readAppleAnswer(status, reason), want as Any, `${status} ${reason}`);
});

Deno.test("Google answers", () => {
  const e = (status: string, details: unknown[] = []) => ({ error: { status, details } });
  const cases: Array<[number, Record<string, unknown>, string]> = [
    [200, { name: "x" }, "accepted"], [404, e("NOT_FOUND", [{ errorCode: "UNREGISTERED" }]), "gone"],
    [404, e("NOT_FOUND"), "key_refused"], [403, e("PERMISSION_DENIED", [{ errorCode: "SENDER_ID_MISMATCH" }]), "gone"],
    [403, e("PERMISSION_DENIED"), "key_refused"], [401, e("UNAUTHENTICATED"), "key_refused"],
    [400, e("INVALID_ARGUMENT", [{ fieldViolations: [{ field: "message.token" }] }]), "gone"],
    [400, e("INVALID_ARGUMENT", [{ fieldViolations: [{ field: "message.data" }] }]), "refused"],
    [429, e("RESOURCE_EXHAUSTED"), "retry"], [503, e("UNAVAILABLE"), "retry"], [500, {}, "retry"],
  ];
  for (const [status, body, want] of cases) assertEquals(readGoogleAnswer(status, body).outcome, want as Any, `${status} ${JSON.stringify(body)}`);
});

/** Sends one push at a time and reports the token Apple saw. `cold` is a new copy of the function with empty memory. */
async function tokenAppleSees(at: number, { cold = false, reply = answer(200) } = {}): Promise<string> {
  if (cold) forgetAppleToken();
  let seen = "";
  const apple = appleProvider(KEYS, { now: () => at, fetchImpl: ((url: string, init: RequestInit) => {
    assertStringIncludes(url, "https://api.push.apple.com/3/device/abab");
    seen = (init.headers as Record<string, string>).authorization.replace("bearer ", "");
    return Promise.resolve(reply);
  }) as Any });
  await apple.send(push());
  return seen;
}
const b64 = (part: string) => Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const jsonPart = (part: string) => JSON.parse(new TextDecoder().decode(b64(part)));
const MINUTE = 60_000;

Deno.test("Apple: every cold start in the same half hour sends the identical token, and Apple can check it", async () => {
  const first = await tokenAppleSees(NOW, { cold: true });
  for (const at of [NOW + 1, NOW + 7 * MINUTE, NOW + 30 * MINUTE - 1]) {
    assertEquals(await tokenAppleSees(at, { cold: true }), first, `${(at - NOW) / MINUTE} minutes in`);
  }
  assertEquals(await tokenAppleSees(NOW + 5 * MINUTE), first, "a warm copy too");
  const [head, claims, signature] = first.split(".");
  assertEquals(jsonPart(head), { alg: "ES256", kid: "TESTKEY001" });
  assertEquals(jsonPart(claims).iat, NOW / 1000);
  // Checked with the browser's own crypto, not the library that signed it.
  const raw = await crypto.subtle.importKey("pkcs8", b64(KEYS.apns_key!.replace(/-----[^-]+-----|\s/g, "")), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const { d: _, key_ops: __, ...half } = await crypto.subtle.exportKey("jwk", raw);
  const open = await crypto.subtle.importKey("jwk", half, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, open, b64(signature), new TextEncoder().encode(`${head}.${claims}`)));
});

Deno.test("Apple: a new token at each half hour, never dated ahead and never older than Apple's hour", async () => {
  const first = await tokenAppleSees(NOW, { cold: true });
  const next = await tokenAppleSees(NOW + 30 * MINUTE);
  assert(next !== first);
  assertEquals(jsonPart(next.split(".")[1]).iat, NOW / 1000 + 1800);
  for (let m = 0; m < 120; m += 7) {
    const age = NOW / 1000 + m * 60 - jsonPart((await tokenAppleSees(NOW + m * MINUTE, { cold: true })).split(".")[1]).iat;
    assert(age >= 0 && age < 1800, `${m} minutes: ${age}`);
  }
});

Deno.test("Apple: an expired answer gets one token with the exact time, never a string of new ones", async () => {
  const expired = () => answer(403, { reason: "ExpiredProviderToken" });
  const at = NOW + 10 * MINUTE;
  const shared = await tokenAppleSees(at, { cold: true, reply: expired() });
  const exact = await tokenAppleSees(at + 1000, { reply: expired() });
  assert(exact !== shared);
  assertEquals(jsonPart(exact.split(".")[1]).iat, at / 1000);
  // Refused again: signing a third would only make Apple refuse more.
  assertEquals(await tokenAppleSees(at + 2000), exact);
  assertEquals(await tokenAppleSees(at + 29 * MINUTE), exact);
  assert(await tokenAppleSees(at + 31 * MINUTE) !== exact);
});

Deno.test("a push to everyone makes a sound on both phones, in both apps", () => {
  for (const kind of ["mingla_updates", "business.mingla_update"]) {
    const row = pushKind(kind);
    assertEquals([row.loud, row.purpose], ["pop", "promo"], kind);
    const content = { channel: row.channel, silent: row.loud === "quiet" };
    const aps = (appleRequest(push(content))!.body as Any).aps;
    assertEquals([aps.sound, aps["interruption-level"]], ["default", undefined], kind);
    assertEquals(channelFor({ title: "a", body: "b", ...content }).id, "mingla_updates", kind);
    assertEquals((googleMessage(push(content), NOW) as Any).message.android.priority, "HIGH", kind);
  }
});

Deno.test("Google: signs in once for many, and a failed sign-in is never blamed on the phone", async () => {
  let signIns = 0;
  let signIn = () => answer(200, { access_token: "t" });
  const google = googleProvider(KEYS, { now: () => NOW, fetchImpl: ((url: string) => {
    if (String(url).includes("oauth2")) { signIns++; return Promise.resolve(signIn()); }
    return Promise.resolve(answer(200, { name: "projects/demo/messages/0:123" }));
  }) as Any });
  const many = await Promise.all(Array.from({ length: 10 }, () => google.send(push())));
  assertEquals([signIns, many[9].outcome, many[9].provider_id], [1, "accepted", "0:123"]);
  for (const [status, want] of [[400, "key_refused"], [503, "retry"]] as const) {
    signIn = () => answer(status, {});
    const fresh = googleProvider(KEYS, { now: () => NOW, fetchImpl: ((() => Promise.resolve(signIn())) as Any) });
    assertEquals((await fresh.send(push())).outcome, want);
  }
});

Deno.test("no answer means try again; a missing or broken key is our fault, not the phone's", async () => {
  const down = { now: () => NOW, fetchImpl: (() => Promise.reject(new Error("offline"))) as Any };
  assertEquals((await appleProvider(KEYS, down).send(push())).outcome, "retry");
  assertEquals((await googleProvider(KEYS, down).send(push())).outcome, "retry");
  const none: PushKeys = { apns_key: null, apns_key_id: null, fcm_account: null };
  const broken: PushKeys = { apns_key: "nonsense", apns_key_id: "K", fcm_account: "{not json" };
  for (const k of [none, broken]) {
    assertEquals((await appleProvider(k, down).send(push())).outcome, "key_refused");
    assertEquals((await googleProvider(k, down).send(push())).outcome, "key_refused");
  }
});

Deno.test("reading phones: only live ones, nobody known is none, and a failure is not 'none'", async () => {
  const creds = { appId: "app", restKey: "k" };
  const ask = (r: Response | Error) => lookUpPhones(creds, USER, (() => r instanceof Error ? Promise.reject(r) : Promise.resolve(r)) as Any);
  const token = "f".repeat(64);
  assertEquals(await ask(answer(200, { subscriptions: [
    { type: "iOSPush", enabled: true, token }, { type: "AndroidPush", enabled: false, token }, { type: "Email", enabled: true, token: "a@b.test" },
    { type: "AndroidPush", enabled: true, token: "" },
  ] })), [{ platform: "ios", token }]);
  assertEquals(await ask(answer(404)), []);
  for (const bad of [answer(500), answer(429), answer(401), new Error("offline"), answer(200, { subscriptions: "x" })]) assertEquals(await ask(bad), null);
  assertEquals(await lookUpPhones({ appId: "", restKey: "" }, USER, (() => { throw new Error("must not ask"); }) as Any), null);
});

Deno.test("the loop asks once per person, sends every job, and looks once more after it runs dry", async () => {
  const lookups: Lookup[][] = [[
    { message_id: "m1", app: "consumer", user_id: USER }, { message_id: "m2", app: "consumer", user_id: USER }, { message_id: "m3", app: "business", user_id: USER },
  ]];
  const job = (id: string, platform: "ios" | "android"): Job => ({ job_id: id, lease_id: "l", message_id: MESSAGE, apns_topic: "t", platform,
    token: "ab".repeat(32), content: { title: "a", body: "b" }, expires_at: new Date(NOW).toISOString() });
  const jobs: Job[][] = [[job("1", "ios"), job("2", "android")], [], [job("3", "ios")]];
  const asked: string[] = [], finished: Finished[] = [], slept: number[] = [];
  const provider = (outcome: Any) => ({ send: () => Promise.resolve({ outcome, status: 200, reason: null, provider_id: null, retry_after: null }) });
  const summary = await runSender({
    store: {
      claimLookups: () => Promise.resolve(lookups.shift() ?? []),
      saveLookup: (app, _u, phones) => { asked.push(`${app}:${phones === null ? "failed" : phones.length}`); return Promise.resolve(); },
      claimJobs: () => Promise.resolve(jobs.shift() ?? []),
      finishJobs: (r) => { finished.push(...r); return Promise.resolve(); },
    },
    lookUp: (app) => Promise.resolve(app === "business" ? null : []),
    apple: provider("accepted"), google: provider("gone"), now: () => NOW, sleep: (ms) => { slept.push(ms); return Promise.resolve(); },
  });
  assertEquals(asked.sort(), ["business:failed", "consumer:0"]);
  assertEquals(finished.map((f) => `${f.job_id}:${f.outcome}`).sort(), ["1:accepted", "2:gone", "3:accepted"]);
  assertEquals([summary.sent, summary.accepted, summary.other], [3, 2, 1]);
  assertEquals(slept, [LAST_LOOK_MS, LAST_LOOK_MS]);
  assert(LAST_LOOK_MS > 2000, "must outlast the 2-second gap between kicks");
});

// ── The switch point ────────────────────────────────────────────────────────
interface Call { url: string; body: Any }
async function withServer(rpc: Record<string, () => Response>, run: (calls: Call[]) => Promise<void>) {
  const original = globalThis.fetch;
  const env: Record<string, string> = { SUPABASE_URL: "http://db.test", SUPABASE_SERVICE_ROLE_KEY: "svc",
    ONESIGNAL_APP_ID: "49310000-0000-4000-8000-00000000000a", ONESIGNAL_REST_API_KEY: "k",
    ONESIGNAL_BUSINESS_APP_ID: "49310000-0000-4000-8000-00000000000b", ONESIGNAL_BUSINESS_REST_API_KEY: "k" };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const calls: Call[] = [];
  globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : null });
    const name = u.split("/rpc/")[1];
    if (name) return Promise.resolve(rpc[name]());
    if (u === "https://api.onesignal.com/notifications") return Promise.resolve(answer(200, { id: "49310000-0000-4000-8000-0000000000ff" }));
    throw new Error(`unexpected call to ${u}`);
  }) as typeof fetch;
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
    for (const [k, v] of Object.entries(before)) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
}
const names = (calls: Call[]) => calls.map((c) => c.url.split("/").pop());
const ROW = "49310000-0000-4000-8000-0000000000c1";
const text = { targetUserId: USER, rowId: ROW, title: "Hi", body: "There" };

Deno.test("switched off, or migration not applied: the old provider sends, nothing is queued", async () => {
  for (const route of [() => answer(200, "provider"), () => answer(404, { code: "PGRST202" })]) {
    await withServer({ push_route_v1: route }, async (calls) => {
      assertEquals(await sendPush(text), true);
      assertEquals(names(calls), ["push_route_v1", "notifications"]);
    });
  }
});

Deno.test("switched on: it is marked, queued once, labelled ours, and the old provider is never called", async () => {
  await withServer({
    push_route_v1: () => answer(200, "mingla"),
    push_enqueue_v1: () => answer(200, { route: "mingla", message_id: MESSAGE, phones: 1 }),
  }, async (calls) => {
    const order: string[] = [];
    const r = await pushAdapter.send({ userId: USER, title: "Hi", body: "There", routingType: "business.order_paid",
      rowId: ROW, data: { type: "business.order_paid" }, threadId: "event:e1",
      beforeProviderIo: () => { order.push(names(calls).join()); return Promise.resolve(); } });
    assertEquals([r.status, r.providerMessageId, r.provider], ["sent", MESSAGE, "mingla"]);
    assertEquals(names(calls), ["push_route_v1", "push_enqueue_v1"]);
    assertEquals(order, ["push_route_v1"], "marked after the route is known and before the push is queued");
    const { p_app, p_message } = calls[1].body;
    assertEquals([p_app, p_message.kind, p_message.dedupe_key, p_message.data.notificationId, p_message.group], ["business", "business.order_paid", ROW, ROW, "event:e1"]);
  });
});

Deno.test("switched on: no phone is 'skipped', a queue that fails is a failure, an unknown route goes to the old provider", async () => {
  const send = () => pushAdapter.send({ userId: USER, rowId: ROW, title: "Hi", body: "There" });
  await withServer({ push_route_v1: () => answer(200, "mingla"), push_enqueue_v1: () => answer(200, { route: "mingla", message_id: MESSAGE, phones: 0 }) },
    async () => assertEquals((await send()).status, "skipped"));
  await withServer({ push_route_v1: () => answer(200, "mingla"), push_enqueue_v1: () => answer(500) }, async (calls) => {
    assertEquals([(await send()).error, names(calls).includes("notifications")], ["push_queue_unavailable", false]);
  });
  // Nothing was queued with us, so the old provider, while it is still set up, sends it instead.
  await withServer({ push_route_v1: () => answer(503) }, async (calls) => {
    await send();
    assertEquals([names(calls).includes("notifications"), names(calls).includes("push_enqueue_v1")], [true, false]);
  });
});

Deno.test("the old provider's keys gone: someone on our sender still gets theirs, someone on the old one is a plain failure", async () => {
  const gone = ["ONESIGNAL_APP_ID", "ONESIGNAL_REST_API_KEY"];
  const send = () => pushAdapter.send({ userId: USER, rowId: ROW, title: "Hi", body: "There" });
  await withServer({ push_route_v1: () => answer(200, "mingla"), push_enqueue_v1: () => answer(200, { route: "mingla", message_id: MESSAGE, phones: 1 }) }, async () => {
    gone.forEach((k) => Deno.env.delete(k));
    assertEquals((await send()).status, "sent");
  });
  for (const route of [() => answer(200, "provider"), () => answer(503)]) {
    await withServer({ push_route_v1: route }, async (calls) => {
      gone.forEach((k) => Deno.env.delete(k));
      assertEquals([(await send()).ok, names(calls).includes("notifications")], [false, false]);
    });
  }
});

const rsvpInput: RsvpChannelInput = {
  channel: "push", user_id: USER, contact: null, category_key: "rsvp_acknowledgement", push_kind: "rsvp_approved",
  payload: { order_id: "49310000-0000-4000-8000-0000000000d1", event_id: "49310000-0000-4000-8000-0000000000d2", guestEmail: "x@y.z" },
  idempotency_key: "rsvp-1", title: "You're in", body: "See you there", sms_body: "", deep_link: "mingla://purchases",
  delivery_id: "d", lease_id: "l",
};
const rsvpClient = {
  from: (table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ error: null, data: table === "notification_categories"
      ? { key: "rsvp_acknowledgement", active: true, default_channels: ["inapp", "push"] } : null }) }) }),
    insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: ROW }, error: null }) }) }),
  }),
  rpc: (name: string) => Promise.resolve({ data: name === "push_alert_rule_v1" ? { on: true, sound: "sound" } : true, error: null }),
} as unknown as MinimalClient;

Deno.test("an RSVP push says what it is and names its order; a queue that is down is tried again, never lost", async () => {
  await withServer({ push_route_v1: () => answer(200, "mingla"), push_enqueue_v1: () => answer(200, { route: "mingla", message_id: MESSAGE, phones: 1 }) }, async (calls) => {
    assertEquals((await dispatchRsvpChannel(rsvpClient, rsvpInput)).outcome, "sent");
    const message = calls.find((c) => c.url.endsWith("push_enqueue_v1"))!.body.p_message;
    assertEquals([message.kind, message.data.order_id, message.data.category_key, "guestEmail" in message.data], ["rsvp_approved", "49310000-0000-4000-8000-0000000000d1", "rsvp_acknowledgement", false]);
  });
  await withServer({ push_route_v1: () => answer(200, "mingla"), push_enqueue_v1: () => answer(500) }, async () => {
    const result = await dispatchRsvpChannel(rsvpClient, rsvpInput);
    assertEquals([result.outcome, result.safeCode], ["retryable", "push_queue_unavailable"]);
  });
});

Deno.test("a reminder that waited in the queue is asked about again: untrue is taken back, true or no answer is sent", async () => {
  for (const [still, sent] of [[false, 0], [true, 1], [null, 1]] as const) {
    const original = globalThis.fetch;
    let posts = 0;
    const updates: Any[] = [];
    globalThis.fetch = (() => { posts += 1; return Promise.resolve(answer(200, { success: true })); }) as typeof fetch;
    const admin = {
      rpc: (name: string) => Promise.resolve({ data: name === "guest_moment_still_true_v1" ? still : null, error: null }),
      from: () => ({ update: (row: Any) => { updates.push(row); const chain = { eq: () => chain, then: (ok: (v: Any) => void) => ok({ error: null }) }; return chain; } }),
    };
    try {
      await processGenericOutcome(admin, { id: "r1", category_key: "legacy_quiet_hours_push",
        payload: { legacy: { userId: USER, type: "event_reminder_guest", title: "t", body: "b", data: {} } } }, "http://db.test", "svc");
    } finally {
      globalThis.fetch = original;
    }
    assertEquals(posts, sent, String(still));
    if (still === false) assertEquals([updates[0].status, updates[0].last_error], ["done", "no_longer_true"]);
  }
});
