// #4931: the server half of the new host moments. With every switch off the database answers
// false, {} or idle, and each sender must then do exactly what it did before.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { setEnv } from "../push/__tests__/issue_4931_env.ts";
import { HOST_MOMENT_SAFE_KEYS, hostMomentBrand, isHostMoment, runHostMoments, toldRefundStuck, withMoneyAdmins } from "../hostMoments.ts";
import { hostMomentsKinds } from "../push/kinds/hostMoments.ts";
import { withPushLink } from "../push/pushKinds.ts";
import { dispatchV2, type MinimalClient, providerSafePayload } from "../notifyV2.ts";
import { renderCategoryMessage } from "../notifyTemplates.ts";
import { getBrandTeamUserIdsByRoles } from "../stripeEdgeAuth.ts";
import { enqueueSourceRefundNotifications } from "../sourceRefundNotifications.ts";
import { handler } from "../../notify-reminders/index.ts";

const B = "11111111-1111-4111-8111-111111111111";
const V = "22222222-2222-4222-8222-222222222222";
const E = "33333333-3333-4333-8333-333333333333";
const MIGRATION = await Deno.readTextFile(
  new URL("../../../migrations/20290317134931_issue_4931_host_moments.sql", import.meta.url),
);

type Answer = { data: unknown; error: { message: string } | null };
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test("#4931 every host moment has one row, and every row has a moment", () => {
  const inDb = [...MIGRATION.matchAll(/^ {2}\('business\.([a-z_]+)',/gm)].map((m) => `business.${m[1]}`).sort();
  assertEquals(inDb.length, 21);
  assertEquals(Object.keys(hostMomentsKinds).sort(), inDb);
});

Deno.test("#4931 a tap opens a place installed Host apps know, and missing ids never crash", () => {
  const data = { brandId: B, venueId: V, eventId: E, eventKind: "event", bookingId: E, disputeId: "dp_1" };
  const links = Object.fromEntries(Object.keys(hostMomentsKinds).map((k) => [k, withPushLink(k, data).deepLink]));
  const brand = `mingla-business://brand/${B}`;
  const venue = `mingla-business://venue/${V}`;
  const event = `mingla-business://event/${E}`;
  assertEquals(links, {
    "business.table_booked": venue,
    "business.table_requested": venue,
    "business.table_cancelled": venue,
    "business.private_hire_request": `${venue}/requests`,
    "business.booking_cancelled_by_guest": `${venue}/requests`,
    "business.refund_stuck": `${brand}/payments`,
    "business.dispute_due_soon": `${brand}/payments`,
    "business.dispute_won": `${brand}/payments`,
    "business.dispute_lost": `${brand}/payments`,
    "business.listing_removed": `${brand}/listing`,
    "business.event_removed": undefined,
    "business.event_day": event,
    "business.door_duty": event,
    "business.morning_after": event,
    "business.campaign_finished": "mingla-business://(tabs)/marketing",
    "business.campaign_failed": "mingla-business://(tabs)/marketing",
    "business.campaign_paused": "mingla-business://(tabs)/marketing",
    "business.role_changed": brand,
    "business.role_removed": "mingla-business://(tabs)/account",
    "business.invite_declined": `${brand}/team`,
    "business.daily_count": brand,
  });
  assertEquals(withPushLink("business.event_day", { eventId: E, eventKind: "rsvp" }).deepLink, `mingla-business://rsvp/${E}`);
  for (const [kind, row] of Object.entries(hostMomentsKinds)) {
    const kept = withPushLink(kind, { deepLink: "kept" }).deepLink;
    assert(kept === "kept" || String(kept).includes("(tabs)"), kind);
    row.picture?.({});
    row.group?.({});
    row.collapse?.({});
  }
});

Deno.test("#4931 the push carries ids only and the words come from the row", () => {
  const payload = { title: "Table booked", body: "Ada, party of 4.", brandId: B, venueId: V, bookingId: E, deep_link: "x", brand_name: "Lagos Nights" };
  assertEquals(providerSafePayload("business.table_booked", payload), { brandId: B, venueId: V, bookingId: E });
  assert(HOST_MOMENT_SAFE_KEYS.includes("brandId"));
  assertEquals(renderCategoryMessage("business.table_booked", payload).push, { title: "Table booked", body: "Ada, party of 4." });
  assertEquals(hostMomentBrand("business.table_booked", payload), { brand_id: B });
  assertEquals(hostMomentBrand("business.rsvp_new", payload), {});
  assertEquals(isHostMoment("toString"), false);
});

Deno.test("#4931 the inbox row is filed under its brand, and other kinds are stored as before", async () => {
  const rows: Record<string, unknown>[] = [];
  const client: Any = {
    from: (table: string) => ({
      select: () => ({
        eq: (_: string, key: string) => ({
          maybeSingle: () => Promise.resolve({ data: table === "notification_categories" ? { key, active: true, default_channels: ["inapp"] } : null, error: null }),
        }),
      }),
      insert: (row: Record<string, unknown>) => {
        if (table === "notifications") rows.push(row);
        return { select: () => ({ single: () => Promise.resolve({ data: { id: E }, error: null }) }), then: (r: Any) => r({ error: null }) };
      },
    }),
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
  for (const category_key of ["business.table_booked", "business.some_other_kind"]) {
    await dispatchV2(client as MinimalClient, {
      category_key, user_id: V, contact: null, idempotency_key: category_key, country_code: null,
      payload: { title: "T", body: "B", brandId: B }, deep_link: `mingla-business://venue/${V}`,
    } as Any);
  }
  assertEquals(rows.map((r) => [r.type, r.title, "brand_id" in r ? r.brand_id : "none"]), [
    ["business.table_booked", "T", B],
    ["business.some_other_kind", "T", "none"],
  ]);
});

const asking = (answer: Answer | "throw" | undefined, calls: string[] = []): Any =>
  answer === undefined ? {} : {
    rpc: (name: string) => {
      calls.push(name);
      return answer === "throw" ? Promise.reject(new Error("down")) : Promise.resolve(answer);
    },
  };

Deno.test("#4931 admins join a money alert only while the switch is on for them", async () => {
  const money = ["brand_owner", "finance_manager"];
  for (const off of [undefined, "throw" as const, { data: [], error: null }, { data: null, error: { message: "no such function" } }]) {
    assertEquals(await withMoneyAdmins(asking(off), B, money, ["o", "f"]), ["o", "f"]);
  }
  const on = { data: ["a", "o"], error: null };
  assertEquals(await withMoneyAdmins(asking(on), B, money, ["o", "f"]), ["o", "f", "a"]);
  const calls: string[] = [];
  assertEquals(await withMoneyAdmins(asking(on, calls), B, ["brand_owner", "brand_admin", "finance_manager"], ["o"]), ["o"]);
  assertEquals(await withMoneyAdmins(asking(on, calls), B, ["brand_owner"], ["o"]), ["o"]);
  assertEquals(calls, []);
});

Deno.test("#4931 the shared team lookup that every money alert uses adds them", async () => {
  const query: Any = {};
  for (const step of ["select", "eq", "is", "not"]) query[step] = () => query;
  query.in = () => Promise.resolve({ data: [{ user_id: "o" }], error: null });
  const client = { from: () => query, ...asking({ data: ["a"], error: null }) };
  assertEquals(await getBrandTeamUserIdsByRoles(client as Any, B, ["brand_owner", "finance_manager"]), ["o", "a"]);
  assertEquals(await getBrandTeamUserIdsByRoles(client as Any, B, ["brand_owner", "brand_admin"]), ["o"]);
});

Deno.test("#4931 only a stuck refund is asked about, and any problem leaves Explorer as it is", async () => {
  const input = { refundId: E, state: "needs_attention", attentionGeneration: 1 };
  for (const off of [undefined, "throw" as const, { data: false, error: null }, { data: null, error: { message: "x" } }]) {
    assertEquals(await toldRefundStuck(asking(off), input, "u"), false);
  }
  assertEquals(await toldRefundStuck(asking({ data: true, error: null }), input, "u"), true);
  const calls: string[] = [];
  assertEquals(await toldRefundStuck(asking({ data: true, error: null }, calls), { ...input, state: "processed" }, "u"), false);
  assertEquals(calls, []);
});

Deno.test("#4931 a stuck refund goes to Host for a member who is on, and to Explorer for one who is not", async () => {
const key32 = (n: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
  setEnv({ AD_CONVERSION_TOKENS: JSON.stringify({
    SOURCE_REFUND_ATTENTION_TOKEN_CURRENT_KID: "test-token",
    SOURCE_REFUND_ATTENTION_TOKEN_CURRENT_KEY_B64: key32(1),
    SOURCE_REFUND_ATTENTION_IP_CURRENT_KID: "test-ip",
    SOURCE_REFUND_ATTENTION_IP_CURRENT_KEY_B64: key32(2),
    SOURCE_REFUND_NOTIFICATION_RECIPIENT_CURRENT_KID: "test-recipient",
    SOURCE_REFUND_NOTIFICATION_RECIPIENT_CURRENT_KEY_B64: key32(3),
  }) });
  const run = async (on: string[]) => {
    const rows: Any[] = [];
    const client: Any = {
      rpc: (name: string, args: Any) => Promise.resolve({ data: name === "host_moment_refund_stuck_v1" && on.includes(args.p_user_id), error: null }),
      from: (table: string) => {
        const q: Any = { data: [{ user_id: "owner" }, { user_id: "admin" }], error: null };
        for (const step of ["select", "eq", "is", "not", "in"]) q[step] = () => q;
        q.maybeSingle = () => Promise.resolve({ data: { name: "B" }, error: null });
        q.single = () => Promise.resolve({ data: { id: "1" }, error: null });
        q.upsert = (row: Any) => {
          if (table === "notification_outbox") rows.push(row);
          return q;
        };
        return q;
      },
    };
    await enqueueSourceRefundNotifications(client, {
      refundId: E, state: "failed_terminal", eventId: 1, attentionGeneration: 0, brandId: B, amountLabel: "$20", sourceLabel: "Jazz", buyerUserId: "buyer",
    });
    return rows.map((r) => `${r.user_id}:${r.channel}`);
  };
  const today = ["buyer:inapp", "buyer:push", "owner:inapp", "owner:push", "admin:inapp", "admin:push"];
  assertEquals(await run([]), today);
  assertEquals(await run(["owner"]), today.filter((r) => !r.startsWith("owner")));
});

Deno.test("#4931 the reminder run asks last, and its answer never changes the reminders' own", async () => {
  setEnv({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-key" });
  const run = async (tick: Answer | "throw") => {
    const calls: string[] = [];
    const res = await handler(new Request("https://x/notify-reminders", { method: "POST", headers: { Authorization: "Bearer service-key" } }), {
      createAdmin: () => ({
        rpc: (fn: string) => {
          calls.push(fn);
          if (fn !== "host_moments_tick_v1") return Promise.resolve({ data: null, error: null });
          return tick === "throw" ? Promise.reject(new Error("down")) : Promise.resolve(tick);
        },
      }),
    });
    return { last: calls.slice(-2), status: res.status, body: await res.text() };
  };
  const idle = await run({ data: { idle: true }, error: null });
  assertEquals([idle.last, idle.status], [["host_moments_tick_v1", "guest_moments_tick_v1"], 200]);
  for (const bad of ["throw" as const, { data: null, error: { message: "no such function" } }, { data: { failed: ["event_day"] }, error: null }]) {
    assertEquals(await run(bad), idle);
  }
  await runHostMoments({});
});
