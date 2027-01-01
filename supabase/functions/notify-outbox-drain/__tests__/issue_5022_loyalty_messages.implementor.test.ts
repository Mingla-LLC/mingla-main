// I-5022-LOYALTY-MESSAGE-ONCE, declared in the database test of the same name: a loyalty message is one row in the queue and one push, bell row and email per person, whatever dies or overlaps on the way
// I-5022-LOYALTY-MESSAGE-STILL-TRUE, declared in the database test of the same name: the queue asks the database before every try whether a loyalty message may still go
//
// Runs the real queue reader and the real dispatcher over HTTP against a small in-memory database. The
// database's own half is supabase/migrations/__tests__/issue_5022_loyalty_messages.implementor.pg17.test.sql.
//
// FAILS-ON-REVERT: drop startLoyaltyLane from the reader and nothing is sent; send loyalty messages in the
// other messages' run, or wait for each batch to finish, and "a notice to thousands" fails; drop
// loyaltyMessageCheck and "blocked" and "unreadable" fail; keep the words written at first and "today's words"
// fails; drop the private words and "hidden host names" fails; drop loyaltyChannelOff and "only the ways"
// fails; end a loyalty message after some number of tries and "provider is down" fails; let a missing signing
// secret throw and "no secret" fails; try a refused address again, or treat our own account's trouble as one,
// and "an address the provider refuses" fails; drop the unsubscribe token, or take one from anybody, and "the
// reminder" and "nobody else" fail.
//
// Proves I-5022-LOYALTY-LANE-APART, declared in the database test of the same name.
import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { setEnv } from "../../_shared/push/__tests__/issue_4931_env.ts";
import { LOYALTY_CATEGORIES, loyaltyDeepLinkValid, loyaltyRetryMs } from "../../_shared/loyaltyMessages.ts";
import { verifyUnsubscribeToken } from "../../_shared/marketingTokens.ts";
import { handleNotifyOutboxDrain, LOYALTY_RUN, runLoyaltyLane } from "../index.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const id = (n: number) => `50220000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ADA, OWNER, CARD, BRAND, OTHER] = [1, 2, 3, 4, 5].map(id);
const SERVICE = "test-service-key";
const BASE = "https://db.example.test";

const w: {
  outbox: Row[]; waiting: Row[]; bell: Row[]; deliveries: Row[]; pushes: Row[]; emails: Row[]; dispatched: Row[];
  answer: unknown; words: string | null; mail: number; allowed: (kind: string, channel: string) => boolean; down: Set<string>; dieAfter: string | null; asked: number;
} = { outbox: [], waiting: [], bell: [], deliveries: [], pushes: [], emails: [], dispatched: [], answer: "yes", words: null, mail: 503, allowed: () => true, down: new Set(), dieAfter: null, asked: 0 };
function reset() {
  Object.assign(w, { outbox: [], waiting: [], bell: [], deliveries: [], pushes: [], emails: [], dispatched: [], answer: "yes", words: null, mail: 503, allowed: () => true, down: new Set(), dieAfter: null, asked: 0 });
}

const realFetch = globalThis.fetch;
let port = 0;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const CHANNELS = ["inapp", "push", "email"];

const RPC: Record<string, (args: Row) => unknown> = {
  // As the database does it: marked, queued and handed to this run in one save, under the message's own key.
  loyalty_messages_queue: ({ p_limit }) => {
    for (const row of w.waiting.splice(0, p_limit)) if (!w.outbox.some((o) => o.idempotency_key === row.idempotency_key)) w.outbox.push(row);
    const due = () => w.outbox.filter((o) => String(o.idempotency_key).startsWith("loyalty:") && o.status === "pending");
    const rows = due().slice(0, p_limit);
    for (const row of rows) row.status = "processing";
    return { rows: rows.map((row) => ({ ...row })), more: due().length + w.waiting.length > 0 };
  },
  loyalty_message_check: ({ p_message_id }) => {
    w.asked++;
    if (w.answer === "no") return { go: false };
    if (w.answer !== "yes" && w.answer !== "private") return w.answer;
    return { go: true, private: w.answer === "private", body: w.words ?? w.outbox.find((o) => o.payload.loyalty_message_id === p_message_id)?.payload.body ?? "Hi" };
  },
  claim_notification_outbox: () => {
    const rows = w.outbox.filter((o) => o.status === "pending" && !String(o.idempotency_key).startsWith("loyalty:"));
    for (const row of rows) row.status = "processing";
    return rows.map((row) => ({ ...row }));
  },
  claim_source_refund_notification_outbox: () => [],
  issue_3720_notification_email: ({ p_user_id }) => p_user_id === ADA ? "ada@example.test" : "owner@example.test",
  can_send: ({ p_category_key, p_channel }) => w.allowed(p_category_key, p_channel),
  issue_3720_notification_denial_reason: () => "preference_off",
  issue_3720_claim_notification_channel: ({ p_notification_id, p_channel }) => {
    let row = w.deliveries.find((d) => d.notification_id === p_notification_id && d.channel === p_channel);
    const outcome = !row ? "claimed" : ["sent", "delivered", "suppressed", "skipped"].includes(row.status) ? "terminal" : row.status === "queued" && !row.old ? "in_flight" : "claimed";
    if (!row) w.deliveries.push(row = { id: crypto.randomUUID(), notification_id: p_notification_id, channel: p_channel });
    if (outcome === "claimed") Object.assign(row, { status: "queued", old: false });
    return { outcome, deliveryId: row.id, status: row.status, providerMessageId: null };
  },
  issue_3720_complete_notification_channel: ({ p_delivery_id, p_status, p_failed_reason }) => {
    const row = w.deliveries.find((d) => d.id === p_delivery_id)!;
    if (w.dieAfter === row.channel) throw new Error("the run died here");
    Object.assign(row, { status: p_status, failed_reason: p_failed_reason });
    return true;
  },
  push_route_v1: () => "mingla",
  // The real one keeps one push per person and key.
  push_enqueue_v1: ({ p_user_id, p_message, p_app }) => {
    if (!w.pushes.some((p) => p.to === p_user_id && p.dedupe_key === p_message.dedupe_key)) w.pushes.push({ to: p_user_id, app: p_app, ...p_message });
    return { route: "mingla", message_id: id(70), phones: 1 };
  },
};

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname === "127.0.0.1") return await realFetch(request);
  const text = await request.text();
  const body = text ? JSON.parse(text) as Row : {};
  if (url.pathname === "/functions/v1/notify-outbox-drain") {
    assertEquals(body, { mode: "loyalty" });
    return await handleNotifyOutboxDrain(new Request(url, { method: "POST", headers: request.headers, body: text }));
  }
  if (url.pathname === "/functions/v1/notify-dispatch") {
    w.dispatched.push(body);
    return await realFetch(`http://127.0.0.1:${port}/`, { method: "POST", headers: request.headers, body: text });
  }
  if (url.hostname === "api.resend.com") {
    if (w.down.has("email")) return json({ message: "down" }, w.mail);
    // The provider keeps one email per key too.
    const key = request.headers.get("idempotency-key");
    if (!w.emails.some((e) => e.key === key)) w.emails.push({ key, ...body });
    return json({ id: crypto.randomUUID() });
  }
  if (url.pathname === "/auth/v1/user") return json({ id: OTHER, aud: "authenticated" });
  const rpc = /\/rpc\/(\w+)$/.exec(url.pathname)?.[1];
  if (rpc) {
    if (w.down.has(rpc)) return json({ message: "down", code: "57014" }, 500);
    try {
      return json(RPC[rpc]?.(body) ?? null);
    } catch (error) {
      return json({ message: String(error), code: "XX000" }, 500);
    }
  }
  const table = url.pathname.replace("/rest/v1/", "");
  const one = request.headers.get("accept")?.includes("vnd.pgrst.object") ?? false;
  const eq = (column: string) => /^eq\.(.*)$/.exec(url.searchParams.get(column) ?? "")?.[1];
  if (table === "notification_categories") {
    const key = eq("key") ?? "";
    const row = { key, is_transactional: key !== "loyalty_reward_ending", default_channels: CHANNELS, bypass_quiet_hours: true, active: true };
    return json(one ? row : [row]);
  }
  if (table === "notification_outbox" && request.method === "PATCH") {
    const rows = w.outbox.filter((o) => o.id === eq("id") && (!eq("status") || eq("status") === o.status));
    for (const row of rows) Object.assign(row, body);
    return json(rows);
  }
  if (table === "notifications") {
    if (request.method === "POST") {
      const row: Row = { id: crypto.randomUUID(), ...(Array.isArray(body) ? body[0] : body) };
      if (w.bell.some((b) => b.idempotency_key === row.idempotency_key)) return json({ code: "23505", message: "duplicate key" }, 409);
      w.bell.push(row);
      return json(one ? row : [row], 201);
    }
    const found = w.bell.filter((b) => (!eq("idempotency_key") || b.idempotency_key === eq("idempotency_key")) && (!eq("id") || b.id === eq("id")));
    if (request.method === "PATCH") for (const row of found) Object.assign(row, body);
    return one ? found.length ? json(found[0]) : json({ code: "PGRST116", message: "no rows" }, 406) : json(found);
  }
  return one ? json({ code: "PGRST116", message: "no rows" }, 406) : json([]);
}) as typeof fetch;

setEnv({
  SUPABASE_URL: BASE, SUPABASE_ANON_KEY: "test-anon-key", SUPABASE_SERVICE_ROLE_KEY: SERVICE, RESEND_API_KEY: "test", MINGLA_FOOTER_ADDRESS: "1 Test Street",
  UNSUBSCRIBE_TOKEN_SECRET: "a-test-secret-that-is-long-enough-to-sign-with",
  ONESIGNAL_APP_ID: id(90), ONESIGNAL_REST_API_KEY: "test", ONESIGNAL_BUSINESS_APP_ID: id(91), ONESIGNAL_BUSINESS_REST_API_KEY: "test",
});
// The dispatcher opens its own server when it loads; give it a free port and remember it.
const realListen = Deno.listen;
const opened = new Promise<number>((resolve) => {
  // deno-lint-ignore no-explicit-any
  (Deno as any).listen = () => {
    const listener = realListen({ port: 0, hostname: "127.0.0.1" });
    resolve((listener.addr as Deno.NetAddr).port);
    return listener;
  };
});
await import("../../notify-dispatch/index.ts");
port = await opened;
Object.assign(Deno, { listen: realListen });
addEventListener("unload", () => globalThis.fetch = realFetch);

let next = 100;
/** A message as loyalty_messages_queue puts it in the queue. */
function message(over: Row = {}, payload: Row = {}): Row {
  const n = id(next++);
  const host = String(over.category_key ?? "").startsWith("business.");
  return {
    id: id(next++), category_key: "loyalty_stamp_added", user_id: host ? OWNER : ADA, brand_id: BRAND, contact: null, status: "pending", attempts: 0,
    created_at: new Date().toISOString(), idempotency_key: `loyalty:${n}`, ...over,
    payload: {
      loyalty_message_id: n, cardId: CARD, brandId: BRAND, card_id: CARD, brand_id: BRAND, title: "Stamp added", body: "Visit 3 of 6 at Lantern Room.", private_body: "Visit 3 of 6 on one of your cards.",
      push: true, also_email: true, written_at: 1_798_000_000, deep_link: host ? `mingla-business://brand/${BRAND}/loyalty` : `mingla://profile?loyalty=${CARD}`, ...payload,
    },
  };
}
async function run() {
  const res = await handleNotifyOutboxDrain(new Request("http://localhost/", { method: "POST", headers: { authorization: `Bearer ${SERVICE}` } }));
  return await res.json();
}
const counts = () => ({ bell: w.bell.length, pushes: w.pushes.length, emails: w.emails.length, state: w.outbox.map((o) => o.status).join(" ") });
const again = () => w.outbox.forEach((o) => o.status = o.status === "retry_wait" ? "pending" : o.status);
const calm = { sanitizeOps: false, sanitizeResources: false };

Deno.test({ name: "#5022 a message goes once by push, bell and email, and opens their card", ...calm, fn: async () => {
  reset();
  w.waiting.push(message());
  await run();
  await run();
  assertEquals(counts(), { bell: 1, pushes: 1, emails: 1, state: "done" });
  assertEquals([w.bell[0].type, w.bell[0].title, w.bell[0].body, w.bell[0].user_id], ["loyalty_stamp_added", "Stamp added", "Visit 3 of 6 at Lantern Room.", ADA]);
  assertEquals([w.pushes[0].app, w.pushes[0].title, w.pushes[0].body], ["consumer", "Stamp added", "Visit 3 of 6 at Lantern Room."]);
  assertEquals([w.emails[0].to, w.emails[0].subject], [["ada@example.test"], "Stamp added"]);
  assertStringIncludes(JSON.stringify(w.pushes[0]), `mingla://profile?loyalty=${CARD}`);
  assertStringIncludes(JSON.stringify(w.bell[0]), `mingla://profile?loyalty=${CARD}`);
  // Nothing kept for sending is kept in the bell or sent to a phone.
  for (const kept of [w.bell[0], w.pushes[0]]) assert(!/private_body|also_email|loyalty_message_id|written_at|on one of your cards/.test(JSON.stringify(kept)));
} });

Deno.test({ name: "#5022 every kind goes, to its own app", ...calm, fn: async () => {
  for (const category_key of LOYALTY_CATEGORIES) {
    reset();
    w.waiting.push(message({ category_key }));
    await run();
    assertEquals(counts(), { bell: 1, pushes: 1, emails: 1, state: "done" }, category_key);
    assertEquals(w.pushes[0].app, category_key.startsWith("business.") ? "business" : "consumer", category_key);
    if (category_key.startsWith("business.")) assertStringIncludes(w.emails[0].html, `https://host.usemingla.com/brand/${BRAND}/loyalty`);
  }
} });

Deno.test({ name: "#5022 only the ways it was written for", ...calm, fn: async () => {
  reset();
  w.waiting.push(message({}, { also_email: false }), message({}, { push: false }));
  await run();
  assertEquals(counts(), { bell: 2, pushes: 1, emails: 1, state: "done done" });
} });

Deno.test({ name: "#5022 blocked, gone or switched off since it was written: nothing goes, and it is not tried again", ...calm, fn: async () => {
  reset();
  w.answer = "no";
  w.waiting.push(message());
  await run();
  w.answer = "yes";
  await run();
  assertEquals(counts(), { bell: 0, pushes: 0, emails: 0, state: "done" });
  assertEquals([w.outbox[0].last_error, w.dispatched.length], ["no_longer_true", 0]);
} });

Deno.test({ name: "#5022 blocked between two tries: the second sends nothing", ...calm, fn: async () => {
  reset();
  w.down.add("email");
  w.waiting.push(message());
  await run();
  assertEquals(counts(), { bell: 1, pushes: 1, emails: 0, state: "retry_wait" });
  w.down.clear();
  w.answer = "no";
  again();
  await run();
  assertEquals([counts().emails, counts().pushes, w.outbox[0].last_error], [0, 1, "no_longer_true"]);
} });

Deno.test({ name: "#5022 when the answer can't be read nothing goes on a guess, and it is asked again", ...calm, fn: async () => {
  for (const answer of [null, "maybe", true, {}, { go: true }, { go: true, private: false }, { go: true, body: "Hi" }, { go: true, private: false, body: "" }, { go: "yes", private: false, body: "Hi" }]) {
    reset();
    w.answer = answer;
    w.waiting.push(message());
    await run();
    assertEquals(counts(), { bell: 0, pushes: 0, emails: 0, state: "retry_wait" });
    w.answer = "yes";
    again();
    await run();
    assertEquals(counts(), { bell: 1, pushes: 1, emails: 1, state: "done" });
  }
} });

Deno.test({ name: "#5022 hidden host names: the lock screen leaves the host out, the bell and the email keep it", ...calm, fn: async () => {
  reset();
  w.answer = "private";
  w.waiting.push(message());
  await run();
  assertEquals([w.pushes[0].body, w.bell[0].body], ["Visit 3 of 6 on one of your cards.", "Visit 3 of 6 at Lantern Room."]);
  assert(!JSON.stringify(w.pushes[0]).includes("Lantern"));
  assertStringIncludes(w.emails[0].html, "Lantern Room");
} });

Deno.test({ name: "#5022 what they switched off stays off, and the bell still has it", ...calm, fn: async () => {
  reset();
  w.allowed = (_kind, channel) => channel !== "push";
  w.waiting.push(message());
  await run();
  assertEquals(counts(), { bell: 1, pushes: 0, emails: 1, state: "done" });
} });

Deno.test({ name: "#5022 a run that dies after sending and before saying so: the next one repeats nothing", ...calm, fn: async () => {
  for (const channel of ["push", "email"]) {
    reset();
    w.dieAfter = channel;
    w.waiting.push(message());
    await run();
    assertEquals([counts().pushes, counts().emails, counts().state], [1, 1, "retry_wait"], channel);
    w.dieAfter = null;
    again();
    await run(); // Too soon: the first run may still be going.
    assertEquals(counts().state, "retry_wait", channel);
    w.deliveries.forEach((d) => d.old = true);
    again();
    await run();
    assertEquals(counts(), { bell: 1, pushes: 1, emails: 1, state: "done" }, channel);
  }
} });

Deno.test({ name: "#5022 two runs with the same message in hand send it once", ...calm, fn: async () => {
  reset();
  const row = message();
  w.outbox.push(row);
  const take = RPC.loyalty_messages_queue;
  RPC.loyalty_messages_queue = ({ p_limit }) => p_limit ? { rows: [{ ...row }], more: false } : { rows: [], more: true };
  await Promise.all([run(), run()]);
  RPC.loyalty_messages_queue = take;
  assertEquals([w.bell.length, w.pushes.length, w.emails.length], [1, 1, 1]);
} });

Deno.test({ name: "#5022 every try says today's words, and keeps nothing of the day before", ...calm, fn: async () => {
  reset();
  w.down.add("email");
  w.words = "Ends in 2 days: a free cocktail.";
  w.waiting.push(message({ category_key: "loyalty_reward_ending" }, { body: "Ends in 3 days: a free cocktail." }));
  await run();
  w.down.clear();
  w.words = "Ends in 1 day: a free cocktail.";
  again();
  await run();
  assertEquals([w.bell[0].body, w.pushes[0].body], ["Ends in 2 days: a free cocktail.", "Ends in 2 days: a free cocktail."]);
  assertStringIncludes(w.emails[0].html, "Ends in 1 day: a free cocktail.");
  assert(!w.emails[0].html.includes("in 3 days") && !w.emails[0].html.includes("in 2 days"));
} });

Deno.test({ name: "#5022 a mail provider that is down for hours loses nothing: no number of tries ends it, and they are at most an hour apart", ...calm, fn: async () => {
  reset();
  assertEquals([1, 2, 3, 4, 5, 6, 60].map((n) => loyaltyRetryMs(n) / 60_000), [2, 4, 8, 16, 32, 60, 60]);
  w.down.add("email");
  w.waiting.push(message({ attempts: 46 }));
  for (let i = 47; i < 50; i++) {
    const at = Date.now();
    await run();
    assertEquals([w.outbox[0].status, w.outbox[0].attempts, w.outbox[0].processed_at], ["retry_wait", i, null]);
    assert(Math.abs(Date.parse(w.outbox[0].next_attempt_at) - at - 60 * 60_000) < 5_000);
    again();
  }
  w.down.clear();
  await run();
  assertEquals(counts(), { bell: 1, pushes: 1, emails: 1, state: "done" });
} });

Deno.test({ name: "#5022 everyone else still gets three tries", ...calm, fn: async () => {
  reset();
  w.down.add("issue_3720_notification_email");
  w.outbox.push({ ...message(), category_key: "business.support_new_ticket", idempotency_key: "ticket:1", attempts: 2 });
  await run();
  assertEquals([w.outbox[0].status, w.outbox[0].attempts], ["failed", 3]);
} });

Deno.test({ name: "#5022 an address the provider refuses is not tried again; trouble with our own account is", ...calm, fn: async () => {
  for (const [status, state] of [[400, "done"], [409, "done"], [413, "done"], [422, "done"], [401, "retry_wait"], [403, "retry_wait"], [429, "retry_wait"], [500, "retry_wait"]] as const) {
    reset();
    w.down.add("email");
    w.mail = status;
    w.waiting.push(message());
    await run();
    assertEquals(counts(), { bell: 1, pushes: 1, emails: 0, state }, String(status));
    const mail = w.deliveries.find((d) => d.channel === "email")!;
    assertEquals(mail.status, state === "done" ? "skipped" : "failed", String(status));
    // What loyalty_messages_watch counts for Mingla's team. At 409 the provider holds the email already.
    if (state === "done") assertEquals(mail.failed_reason, status === 409 ? "provider_rejected" : "loyalty_email_refused", String(status));
    else assertEquals(mail.failed_reason === "loyalty_email_refused", false, String(status));
  }
} });

Deno.test({ name: "#5022 no secret to sign the unsubscribe link: bell and push go, the email waits and goes once there is one", ...calm, fn: async () => {
  const secret = Deno.env.get("UNSUBSCRIBE_TOKEN_SECRET")!;
  for (const broken of ["", "short"]) {
    reset();
    setEnv({ UNSUBSCRIBE_TOKEN_SECRET: broken });
    try {
      w.waiting.push(message({ category_key: "loyalty_reward_ending" }), message());
      await run();
    } finally {
      setEnv({ UNSUBSCRIBE_TOKEN_SECRET: secret });
    }
    assertEquals(counts(), { bell: 2, pushes: 2, emails: 1, state: "retry_wait done" }, broken);
    again();
    await run();
    assertEquals(counts(), { bell: 2, pushes: 2, emails: 2, state: "done done" }, broken);
    assertStringIncludes(w.emails[1].html, "unsubscribe?token=");
  }
} });

Deno.test({ name: "#5022 loyalty can't be read, or its run can't start: everyone else's messages still go", ...calm, fn: async () => {
  for (const broken of ["loyalty_messages_queue", "nothing"]) {
    reset();
    w.down.add(broken);
    w.outbox.push({ ...message(), category_key: "mingla_updates", idempotency_key: "other:1" });
    await run();
    assertEquals(w.dispatched.length, 1, broken);
  }
} });

Deno.test({ name: "#5022 a notice to thousands goes in a run of its own, ten every four seconds, and a slow provider slows it down", ...calm, fn: async () => {
  reset();
  let now = 0;
  const clock = { now: () => now, sleep: (ms: number) => Promise.resolve(void (now += ms)) };
  const takes: number[] = [];
  let most = 0, open = 0, held: Array<() => void> = [];
  // deno-lint-ignore no-explicit-any
  const admin: any = { rpc: (name: string, args: Row) => {
    if (name !== "loyalty_messages_queue") return Promise.resolve({ data: { go: false }, error: null });
    takes.push(now);
    assertEquals(args, { p_limit: 10 });
    return Promise.resolve({ data: { rows: Array.from({ length: args.p_limit }, () => message()), more: true }, error: null });
  }, from: () => ({
    update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
    select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { name: "Lantern Room" }, error: null }) }) }),
  }) };
  assertEquals(await runLoyaltyLane(admin, BASE, SERVICE, clock), { processed: 150, failed: 0 });
  assertEquals([takes.length, takes[1] - takes[0], takes.at(-1)], [15, 4_000, 56_000]); // 150 a minute
  // Nobody answers: no more than three batches are out at a time.
  takes.length = now = 0;
  const slow = { ...admin, rpc: async (name: string, args: Row) => {
    if (name !== "loyalty_messages_queue") {
      most = Math.max(most, ++open);
      await new Promise<void>((done) => held.push(done));
      open--;
      return { data: { go: false }, error: null };
    }
    return await admin.rpc(name, args);
  } };
  const going = runLoyaltyLane(slow, BASE, SERVICE, clock);
  for (let i = 0; i < 400 && takes.length < 15; i++) {
    await new Promise((done) => setTimeout(done, 0));
    if (held.length >= LOYALTY_RUN.atOnce * LOYALTY_RUN.take) { const batch = held.splice(0, LOYALTY_RUN.take); batch.forEach((done) => done()); }
  }
  const drain = setInterval(() => { held.forEach((done) => done()); held = []; }, 1);
  await going;
  clearInterval(drain);
  assertEquals(most, 30);
} });

Deno.test({ name: "#5022 the reminder to use a reward carries a working unsubscribe link, the same at every try", ...calm, fn: async () => {
  const tokens: string[] = [];
  for (let i = 0; i < 2; i++) {
    reset();
    w.waiting.push(message({ category_key: "loyalty_reward_ending" }, { title: "Your reward ends soon" }));
    await run();
    const mail = w.emails[0];
    const token = decodeURIComponent(/unsubscribe\?token=([^"&\s]+)/.exec(mail.html)![1]);
    assertStringIncludes(mail.headers["List-Unsubscribe"], encodeURIComponent(token));
    assertEquals(mail.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assertStringIncludes(mail.text, "Unsubscribe: ");
    tokens.push(token);
    // The link is for the email alone.
    assert(![...w.bell, ...w.pushes, ...w.outbox].some((row) => JSON.stringify(row).includes(token)));
  }
  assertEquals(tokens[0], tokens[1]);
  const read = await verifyUnsubscribeToken(tokens[0], { nowSeconds: 1_798_000_001 });
  assertStringIncludes(JSON.stringify(read), "ada@example.test");
  // A message about something of theirs has none.
  reset();
  w.waiting.push(message());
  await run();
  assert(!/unsubscribe\?token/.test(w.emails[0].html) && w.emails[0].headers === undefined);
} });

Deno.test({ name: "#5022 only the queue's own reader can hand the dispatcher a link to put in that email", ...calm, fn: async () => {
  const row = message({ category_key: "loyalty_reward_ending" });
  const otherServer = ["x", btoa(JSON.stringify({ role: "service_role" })), "x"].join(".");
  for (const [who, emails] of [["not-the-server", 0], [otherServer, 0], [SERVICE, 1]] as const) {
    reset();
    await realFetch(`http://127.0.0.1:${port}/`, {
      method: "POST", headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
      body: JSON.stringify({ ...row, contact: "ada@example.test", queued_at: row.created_at, deep_link: row.payload.deep_link, unsubscribe_token: "forged" }),
    }).then((r) => r.text());
    assertEquals(w.emails.length, emails, who);
  }
} });

Deno.test({ name: "#5022 a message with somebody else's link is not sent", ...calm, fn: async () => {
  reset();
  w.waiting.push(message({}, { deep_link: `mingla://profile?loyalty=${OTHER}` }));
  await run();
  assertEquals([w.bell.length, w.pushes.length, w.emails.length, w.outbox[0].status], [0, 0, 0, "retry_wait"]);
} });

Deno.test({ name: "#5022 a link opens the card or the page the message is about, or it isn't sent", ...calm, fn: () => {
  const guest = { card_id: CARD, brand_id: BRAND };
  assert(loyaltyDeepLinkValid("loyalty_closing", `mingla://profile?loyalty=${CARD}`, guest));
  assert(loyaltyDeepLinkValid("business.loyalty_question", `mingla-business://brand/${BRAND}/loyalty`, guest));
  for (const link of [null, "", "https://example.test", `mingla://profile?loyalty=${OTHER}`, `mingla://profile?loyalty=${CARD}&to=x`, `mingla-business://brand/${BRAND}/loyalty`]) assert(!loyaltyDeepLinkValid("loyalty_closing", link, guest), String(link));
  for (const link of [`mingla-business://brand/${OTHER}/loyalty`, `mingla://profile?loyalty=${CARD}`, `mingla-business://brand/${BRAND}/payments`]) assert(!loyaltyDeepLinkValid("business.loyalty_question", link, guest), link);
  assert(!loyaltyDeepLinkValid("loyalty_closing", `mingla://profile?loyalty=${CARD}`, {}));
} });
