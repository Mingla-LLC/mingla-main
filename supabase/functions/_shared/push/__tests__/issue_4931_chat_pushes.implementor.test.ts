// MINGLA-INVARIANT: I-4931-CHAT-ONE-NOTIFICATION | issue #4931 | On our own sender a group chat is one notification: every message updates it, one sound per 5 minutes, and a tag always sounds once.
// MINGLA-INVARIANT: I-4931-CHAT-MUTE-HOLDS | issue #4931 | Muting a chat or a friend stops their messages and shared cards; only a tag gets through, and only on our own sender.
// MINGLA-INVARIANT: I-4931-NIGHT-RULE | issue #4931 | At night only our own sender may send: chats without sound, urgent kinds as normal. Everyone on the old provider waits until morning, as before.
//
// Runs the real notify-message and notify-dispatch over HTTP against a small in-memory database.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type DispatchV2Input, dispatchV2, type MinimalClient } from "../../notifyV2.ts";
import { processGenericOutcome } from "../../../notify-outbox-drain/index.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const id = (n: number) => `49310000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [SENDER, ANNA, BEN, GROUP, DM, M1, M2, M3] = [1, 2, 3, 10, 11, 21, 22, 23].map(id);
const SERVICE = "test-service-key";
const BASE = "https://db.example.test";

/** A time zone where it is about noon, or about 2 in the morning, right now. */
function zone(hour: number): string {
  const offset = ((hour - new Date().getUTCHours() + 36) % 24) - 12;
  return offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
}

const db: Record<string, Row[]> = {};
let route: "mingla" | "provider" = "mingla";
let queued: Row[] = [];
let oldProvider: Row[] = [];

function reset(options: { route?: "mingla" | "provider"; night?: boolean } = {}) {
  route = options.route ?? "mingla";
  queued = [];
  oldProvider = [];
  for (const table of Object.keys(db)) delete db[table];
  const timezone = zone(options.night ? 2 : 12);
  db.profiles = [
    { id: SENDER, display_name: "Sam", timezone },
    { id: ANNA, display_name: "Anna", timezone },
    { id: BEN, display_name: "Ben", timezone },
  ];
  const chat = { name: "Weekend", session_id: null, event_id: null, brand_id: null, program_kind: null, program_target_user_id: null };
  db.conversations = [
    { ...chat, id: GROUP, type: "group", linked_entity_type: null },
    { ...chat, id: DM, type: "direct", linked_entity_type: "direct" },
  ];
  db.conversation_participants = [
    ...[SENDER, ANNA, BEN].map((user_id) => ({ conversation_id: GROUP, user_id, notifications_muted: false })),
    ...[SENDER, ANNA].map((user_id) => ({ conversation_id: DM, user_id, notifications_muted: false })),
  ];
  db.messages = [M1, M2, M3].map((mid) => ({ id: mid, conversation_id: GROUP, sender_id: SENDER, mentions: [], deleted_at: null }));
}

const realFetch = globalThis.fetch;
const ports: Record<string, number> = {};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Just enough of the database's web interface for these two functions. */
function table(name: string, request: Request, url: URL, body: Row | null): Response {
  const rows = db[name] ??= [];
  const value = (row: Row, column: string) => column.includes("->>") ? String(row[column.split("->>")[0]]?.[column.split("->>")[1]]) : row[column];
  const found = rows.filter((row) =>
    [...url.searchParams].every(([column, filter]) => {
      if (["select", "limit", "order", "on_conflict", "columns", "or"].includes(column)) return true;
      const [, op, want] = /^(eq|neq|gte|in|is)\.(.*)$/s.exec(filter) ?? [];
      const have = value(row, column);
      if (op === "eq") return String(have) === want;
      if (op === "neq") return String(have) !== want;
      if (op === "gte") return String(have) >= want;
      if (op === "in") return want.slice(1, -1).replaceAll('"', "").split(",").includes(String(have));
      return op === "is" ? have === null || have === undefined : false;
    })
  );
  const one = request.headers.get("accept")?.includes("vnd.pgrst.object") ?? false;
  if (request.method === "HEAD") return new Response(null, { status: 200, headers: { "content-range": `*/${found.length}` } });
  if (request.method === "GET") {
    if (one) return found.length === 1 ? json(found[0]) : json({ code: "PGRST116", message: "no rows" }, 406);
    return json(found);
  }
  if (request.method === "PATCH") {
    for (const row of found) Object.assign(row, body);
    return json(found);
  }
  const row: Row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...(Array.isArray(body) ? body[0] : body) };
  if (row.idempotency_key && rows.some((r) => r.idempotency_key === row.idempotency_key)) return json({ code: "23505" }, 409);
  rows.push(row);
  return json(one ? row : [row], 201);
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname === "127.0.0.1") return await realFetch(request);
  const text = await request.text();
  const body = text ? JSON.parse(text) as Row : null;
  if (url.pathname === "/functions/v1/notify-dispatch") {
    return await realFetch(`http://127.0.0.1:${ports["notify-dispatch"]}/`, { method: "POST", headers: request.headers, body: text });
  }
  if (url.pathname === "/auth/v1/user") return json({ id: SENDER, aud: "authenticated" });
  if (url.pathname.endsWith("/rpc/push_route_v1")) return json(route);
  if (url.pathname.endsWith("/rpc/push_enqueue_v1")) {
    const { p_user_id, p_message } = body!;
    const messages = db.push_messages ??= [];
    // The real function keeps one push per person and key.
    if (!messages.some((m) => m.user_id === p_user_id && m.dedupe_key === p_message.dedupe_key)) {
      messages.push({ id: crypto.randomUUID(), app: body!.p_app, user_id: p_user_id, dedupe_key: p_message.dedupe_key, content: p_message, created_at: new Date().toISOString() });
      queued.push({ to: p_user_id, ...p_message });
    }
    return json({ route: "mingla", message_id: crypto.randomUUID(), phones: 1 });
  }
  if (url.pathname.endsWith("/rpc/can_send")) return json(true);
  if (url.pathname.includes("/rpc/")) return json(null);
  if (url.pathname.startsWith("/rest/v1/")) return table(url.pathname.slice(9), request, url, body);
  if (url.hostname === "api.onesignal.com") {
    oldProvider.push(body!);
    return json({ id: crypto.randomUUID() });
  }
  throw new Error(`unexpected request: ${url}`);
}) as typeof fetch;

for (const [name, value] of Object.entries({
  SUPABASE_URL: BASE, SUPABASE_ANON_KEY: "test-anon-key", SUPABASE_SERVICE_ROLE_KEY: SERVICE,
  ONESIGNAL_APP_ID: id(90), ONESIGNAL_REST_API_KEY: "test", ONESIGNAL_BUSINESS_APP_ID: id(91), ONESIGNAL_BUSINESS_REST_API_KEY: "test",
})) Deno.env.set(name, value);

// Each function opens its own server when it loads; give each a free port and remember it.
const realListen = Deno.listen;
for (const name of ["notify-dispatch", "notify-message"]) {
  let opened: ((port: number) => void) | null = null;
  const port = new Promise<number>((resolve) => opened = resolve);
  // deno-lint-ignore no-explicit-any
  (Deno as any).listen = () => {
    const listener = realListen({ port: 0, hostname: "127.0.0.1" });
    opened?.((listener.addr as Deno.NetAddr).port);
    return listener;
  };
  await import(`../../../${name}/index.ts`);
  ports[name] = await port;
}
Object.assign(Deno, { listen: realListen });

async function post(name: string, body: Row, key = "a-signed-in-person") {
  const res = await realFetch(`http://127.0.0.1:${ports[name]}/`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const answer = await res.json();
  assertEquals(res.status, 200, JSON.stringify(answer));
  return answer as Row;
}
const say = (messageId: string, conversationId = GROUP) =>
  post("notify-message", { type: "message", senderId: SENDER, conversationId, messageId, messagePreview: `text ${messageId.slice(-2)}` });
const tag = (messageId: string, mentionedUserIds: string[]) =>
  post("notify-message", { type: "message_mention", senderId: SENDER, conversationId: GROUP, messageId, messagePreview: "hey", mentionedUserIds });
const dispatch = (body: Row) => post("notify-dispatch", body, SERVICE);
const to = (person: string) => queued.filter((p) => p.to === person);
const mute = (conversation: string, person: string) => {
  db.conversation_participants.find((p) => p.conversation_id === conversation && p.user_id === person)!.notifications_muted = true;
};
/** Group messages share a saved row per clock 5 minutes; do not start just before the next one. */
const sameFiveMinutes = async () => {
  if (Date.now() % 300_000 > 295_000) await new Promise((r) => setTimeout(r, 5_500));
};
const test = (name: string, fn: () => Promise<void>) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });

test("a group chat is one notification: every message updates it, the first sounds, the rest are quiet", async () => {
  reset();
  await sameFiveMinutes();
  for (const message of [M1, M2, M3]) await say(message);
  const pushes = to(ANNA);
  assertEquals(pushes.map((p) => [p.kind, p.body, p.silent]), [
    ["board_message_received", "text 21", false],
    ["board_message_received", "text 22", true],
    ["board_message_received", "text 23", true],
  ]);
  assertEquals(new Set(pushes.map((p) => p.collapse)), new Set([`group:${GROUP}`]));
  assertEquals(new Set(pushes.map((p) => p.group)), new Set([`group:${GROUP}`]));
  assertEquals(pushes[2].data.messageId, M3);
  assertEquals(db.notifications.filter((n) => n.user_id === ANNA).length, 1, "still one saved row");
  assertEquals(oldProvider, []);
  // The app asks once per person in the chat: the same message is still one push.
  await say(M3);
  assertEquals(to(ANNA).length, 3);
  // Six minutes later the chat makes a sound again.
  for (const m of db.push_messages) m.created_at = new Date(Date.now() - 6 * 60_000).toISOString();
  db.messages.push({ ...db.messages[0], id: id(24) });
  await say(id(24));
  assertEquals(to(ANNA).at(-1)!.silent, false);
});

test("on the old provider a busy group still pushes once per 5 minutes", async () => {
  reset({ route: "provider" });
  await sameFiveMinutes();
  for (const message of [M1, M2]) await say(message);
  const anna = oldProvider.filter((p) => p.include_aliases.external_id[0] === ANNA);
  assertEquals(anna.length, 1);
  assertEquals(anna[0].idempotency_key, undefined);
  assertEquals(anna[0].data.type, "board_message_received");
  assertEquals(queued, []);
});

test("a tag is one push with sound, even in a busy chat and whichever call comes first", async () => {
  for (const order of ["message first", "mention first"]) {
    for (const sender of ["mingla", "provider"] as const) {
      reset({ route: sender });
      await say(M1);
      db.messages[1].mentions = [{ userId: ANNA, displayName: "Anna" }];
      const calls = [() => say(M2), () => tag(M2, [ANNA])];
      for (const call of order === "message first" ? calls : calls.reverse()) await call();
      const forM2 = sender === "mingla"
        ? to(ANNA).filter((p) => p.data.messageId === M2).map((p) => [p.kind, p.silent])
        : oldProvider.filter((p) => p.include_aliases.external_id[0] === ANNA && p.data.messageId === M2).map((p) => [p.data.type, false]);
      assertEquals(forM2, [["board_message_mention", false]], `${order}, ${sender}`);
      if (sender === "mingla") assertEquals(to(BEN).filter((p) => p.data.messageId === M2).map((p) => p.kind), ["board_message_received"]);
    }
  }
});

test("a muted group is silent, except a tag on our own sender", async () => {
  for (const sender of ["mingla", "provider"] as const) {
    reset({ route: sender });
    mute(GROUP, ANNA);
    await say(M1);
    db.messages[1].mentions = [{ userId: ANNA }];
    await say(M2);
    assertEquals(to(ANNA).map((p) => [p.kind, p.silent]), sender === "mingla" ? [["board_message_mention", false]] : []);
    assertEquals(oldProvider.filter((p) => p.include_aliases.external_id[0] === ANNA), []);
    // It is in the in-app list either way.
    assertEquals(db.notifications.filter((n) => n.user_id === ANNA).map((n) => n.type), ["board_message_mention"]);
  }
});

test("muting a friend stops their messages and shared cards; so does muting the chat", async () => {
  const share = () => post("notify-message", { type: "direct_card_message", senderId: SENDER, conversationId: DM, recipientId: ANNA, messageId: M2, cardTitle: "A place", cardId: id(60) });
  for (const sender of ["mingla", "provider"] as const) {
    const sent = () => sender === "mingla" ? to(ANNA).length : oldProvider.length;
    reset({ route: sender });
    db.messages[0].conversation_id = DM;
    await say(M1, DM);
    await share();
    assertEquals(sent(), 2, "both arrive when nothing is muted");

    reset({ route: sender });
    db.muted_users = [{ id: id(70), muter_id: ANNA, muted_id: SENDER }];
    await say(M1, DM);
    await share();
    assertEquals(sent(), 0, "friend muted");

    reset({ route: sender });
    // Muting works one way: Sam muting Anna does not stop Sam's own messages.
    db.muted_users = [{ id: id(70), muter_id: SENDER, muted_id: ANNA }];
    await say(M1, DM);
    assertEquals(sent(), 1);

    reset({ route: sender });
    mute(DM, ANNA);
    await share();
    assertEquals(sent(), 0, "chat muted");
  }
});

test("at night our own sender delivers a chat without sound and an urgent push with it; the rest waits", async () => {
  const waiting = () => (db.notification_outbox ?? []).map((r) => r.payload.legacy.type);
  const notice = (type: string) => dispatch({ userId: ANNA, type, title: "Title", body: "Body", data: {}, idempotencyKey: type });

  reset({ night: true });
  await say(M1, DM);
  await notice("calendar_reminder_today");
  await notice("friend_request_received");
  assertEquals(to(ANNA).map((p) => [p.kind, p.silent]), [["direct_message_received", true], ["calendar_reminder_today", false]]);
  assertEquals(waiting(), ["friend_request_received"]);

  reset({ night: true, route: "provider" });
  await say(M1, DM);
  await notice("calendar_reminder_today");
  await notice("friend_request_received");
  assertEquals([queued, oldProvider], [[], []]);
  assertEquals(waiting(), ["direct_message_received", "calendar_reminder_today", "friend_request_received"]);

  reset();
  await say(M1, DM);
  assertEquals(to(ANNA).map((p) => p.silent), [false], "by day a chat sounds");
});

test("a pay link opens the order in the app and still opens the payment page", async () => {
  const url = `https://host.usemingla.com/pay/${"a".repeat(43)}`;
  for (const sender of ["mingla", "provider"] as const) {
    reset({ route: sender });
    await dispatch({
      transientPayLinkPush: true, userId: ANNA, type: "installment_pay_link", title: "Due", body: "Pay",
      data: { orderId: id(80), url }, deepLink: url, oneSignalIdempotencyKey: "49310000-0000-5000-8000-000000000081",
    });
    const [push] = sender === "mingla" ? queued : oldProvider;
    assertEquals([push.url, push.data.deepLink], [url, `com.mingla.app.v2://purchases/order/${id(80)}`]);
  }
});

test("a Host notice carries its brand, and its saved row keeps the link it always had", async () => {
  reset({ route: "provider" });
  const deepLink = "mingla-business://payments";
  await dispatch({ userId: ANNA, brandId: id(40), type: "business.payout_paid", title: "Paid", body: "Money sent", data: { payoutId: id(41) }, deepLink, idempotencyKey: "p1" });
  assertEquals([oldProvider[0].data.brandId, oldProvider[0].data.deepLink], [id(40), `mingla-business://brand/${id(40)}/payments`]);
  assertEquals([db.notifications[0].deep_link, db.notifications[0].data.deepLink, db.notifications[0].data.brandId], [deepLink, deepLink, undefined]);
});

// ── Notices that come through the outbox ──────────────────────────────────────────────────
const client = {
  from(name: string) {
    const rows = db[name] ??= [];
    const query = (filters: Array<[string, unknown]>): Row => ({
      eq: (column: string, value: unknown) => query([...filters, [column, value]]),
      maybeSingle: () => Promise.resolve({ data: rows.find((r) => filters.every(([c, v]) => r[c] === v)) ?? null, error: null }),
    });
    return {
      select: () => query([]),
      insert: (row: Row) => {
        const saved = { id: crypto.randomUUID(), ...row };
        rows.push(saved);
        return { select: () => ({ single: () => Promise.resolve({ data: saved, error: null }) }) };
      },
      update: (values: Row) => ({ eq: (_c: string, value: unknown) => {
        (db.updated ??= []).push({ id: value, ...values });
        return Promise.resolve({ data: null, error: null });
      } }),
    };
  },
  rpc: (fn: string) =>
    Promise.resolve({
      data: fn === "can_send" ? true : fn.includes("_claim_") ? { outcome: "claimed", deliveryId: id(95), status: "sending" } : true,
      error: null,
    }),
} as unknown as MinimalClient;

const groupMessage = (messageId: string, more: Row = {}): DispatchV2Input => ({
  user_id: ANNA, category_key: "business.brand_group_message", brand_id: id(40), idempotency_key: `g:${messageId}`,
  payload: { conversation_id: GROUP, message_id: messageId, brand_id: id(40), sender_name: "Sam", body: "hello", ...more },
  deep_link: `mingla-business://messages/${GROUP}`,
});
const category = (key: string) => ({ key, is_transactional: true, urgency: "high", active: true, default_channels: ["inapp", "push"] });

test("a brand group chat: one notification that updates, quiet follow-ups, a tag that sounds, silent at night", async () => {
  reset();
  db.notification_categories = [category("business.brand_group_message")];
  for (const input of [groupMessage(M1), groupMessage(M2), groupMessage(M3, { mentioned: true })]) {
    const result = await dispatchV2(client, input);
    assert(result.success, JSON.stringify(result));
  }
  assertEquals(queued.map((p) => [p.silent, p.collapse, p.group]), [
    [false, `brand_group:${GROUP}`, `brand_group:${GROUP}`],
    [true, `brand_group:${GROUP}`, `brand_group:${GROUP}`],
    [false, null, `brand_group:${GROUP}`],
  ]);
  assertEquals([queued[0].data.brandId, queued[0].data.conversationId, queued[0].data.messageId], [id(40), GROUP, M1]);

  reset({ night: true });
  db.notification_categories = [category("business.brand_group_message")];
  await dispatchV2(client, groupMessage(M3, { mentioned: true }));
  assertEquals(queued.map((p) => p.silent), [true]);
});

test("a team chat waits for morning on the old provider and goes out at night on ours", async () => {
  for (const sender of ["mingla", "provider"] as const) {
    reset({ night: true, route: sender });
    db.notification_categories = [category("business.team_message"), category("business.team_due")];
    const drain = (key: string, payload: Row) =>
      processGenericOutcome(client, { id: id(97), category_key: key, user_id: ANNA, payload, idempotency_key: key }, BASE, SERVICE);
    const message = { thread_id: id(50), message_id: M1, deep_link: `mingla-business://team/${id(50)}` };
    assertEquals(await drain("business.team_message", message), sender === "mingla" ? "done" : "held");
    assertEquals(queued.map((p) => [p.kind, p.silent, p.data.threadId]), sender === "mingla" ? [["business.team_message", true, id(50)]] : []);
    assertEquals(await drain("business.team_due", {}), "held", "a due date waits on both");
  }
});
