// #4931 — staff moments: words, links, ids, the night rule, the drain and the dispatcher, and
// replies to our texts. FAILS ON REVERT: without the module's hooks the drain sends at night, the
// dispatcher accepts any link and hands the message words to the push provider.
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  isStaffMomentCategory,
  renderStaffMoment,
  STAFF_MOMENT_CATEGORIES,
  staffMomentDeepLinkValid,
  staffMomentNight,
} from "../staffMomentNotify.ts";
import { providerSafePayload } from "../notifyV2.ts";
import { renderCategoryMessage } from "../notifyTemplates.ts";
import { pushKind, withPushLink } from "../push/pushKinds.ts";
import { resolveOneSignalApp } from "../push-utils.ts";
import { teamQuietUntil } from "../teamNotifications.ts";
import { recordSmsReply } from "../smsReplies.ts";

const ME = "4931aaaa-0000-4000-8000-000000000001";
const OTHER = "4931aaaa-0000-4000-8000-000000000002";
const link = (id: string) => `mingla-business://team/mention/${id}`;
const migration = await Deno.readTextFile(
  new URL("../../../migrations/20290317144931_issue_4931_staff_moments.sql", import.meta.url),
);

Deno.test("every kind the database can queue has a row, a category and goes to the Host app", () => {
  const seeded = [...migration.matchAll(/^\s+\('(admin\.[a-z_]+)',\s+'(?:team|support)'/gm)].map((m) => m[1]);
  assertEquals(seeded.toSorted(), [...STAFF_MOMENT_CATEGORIES].toSorted());
  assertEquals(seeded.length, 17);
  for (const kind of seeded) {
    assertEquals(resolveOneSignalApp(kind), "business");
    assertEquals(withPushLink(kind, { mention_id: ME }).deepLink, link(ME));
    assertEquals(withPushLink(kind, {}).deepLink, undefined);
    assertEquals(pushKind(kind).purpose, "update");
  }
  assert(!isStaffMomentCategory("admin.team_mention") && !isStaffMomentCategory("toString"));
});

Deno.test("only the person's own notice opens", () => {
  assert(staffMomentDeepLinkValid(link(ME), { mention_id: ME }));
  for (
    const bad of [link(OTHER), "https://admin.usemingla.com/#/claims", `${link(ME)}?x=1`, "", null, undefined]
  ) assert(!staffMomentDeepLinkValid(bad, { mention_id: ME }), String(bad));
  assert(!staffMomentDeepLinkValid(link(ME), {}));
});

Deno.test("words come from the queue; the provider's data bag holds ids only", () => {
  const payload = { title: "Text from Ada", body: "Is it on?", mention_id: ME, messageId: OTHER, deep_link: link(ME), brand_name: "Mingla", silent: true };
  assertEquals(renderCategoryMessage("admin.text_reply", payload).push, { title: "Text from Ada", body: "Is it on?" });
  assertEquals(providerSafePayload("admin.text_reply", payload), { mention_id: ME, messageId: OTHER });
  assertEquals(renderStaffMoment({}).push, { title: "Mingla team", body: "Open Mingla Host to see it." });
  const long = renderStaffMoment({ title: "a".repeat(120), body: "b ".repeat(200) }).push;
  assert(long.title.length <= 65 && long.body.length <= 160);
});

Deno.test("night: chats go without sound, everything else waits until 8 on their clock", () => {
  const at = (iso: string) => new Date(iso);
  // 23:30 in Lagos (UTC+1)
  assertEquals(staffMomentNight("admin.whatsapp_message", "Africa/Lagos", at("2026-12-23T22:30:00Z")), { holdUntil: null, silent: true });
  assertEquals(staffMomentNight("admin.report", "Africa/Lagos", at("2026-12-23T22:30:00Z")).holdUntil, "2026-12-24T07:00:00.000Z");
  // 07:30 is still night here, though team chat's own quiet hours end at 07:00.
  assertEquals(staffMomentNight("admin.card_message", "Africa/Lagos", at("2026-12-24T06:30:00Z")).holdUntil, "2026-12-24T07:00:00.000Z");
  assertEquals(teamQuietUntil("Africa/Lagos", at("2026-12-24T06:30:00Z")), null);
  assertEquals(staffMomentNight("admin.report", "Africa/Lagos", at("2026-12-24T07:00:00Z")), { holdUntil: null, silent: false });
});

// ---- the drain ----
const realServe = Deno.serve;
// deno-lint-ignore no-explicit-any
(Deno as any).serve = () => ({ finished: Promise.resolve(), shutdown: () => Promise.resolve() });
const drain = await import("../../notify-outbox-drain/index.ts");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://stub.test");

// deno-lint-ignore no-explicit-any
function admin(updates: Record<string, unknown>[]): any {
  return {
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: table === "profiles" ? { timezone: "UTC" } : null, error: null }) }) }),
      update: (row: Record<string, unknown>) => ({ eq: () => { updates.push(row); return Promise.resolve({ error: null }); } }),
    }),
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
}
async function run(kind: string, iso: string) {
  const updates: Record<string, unknown>[] = [];
  const sent: Record<string, unknown>[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_: unknown, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Promise.resolve(new Response(JSON.stringify({ success: true, deliveries: [{ channel: "push", status: "sent" }] }), { status: 200 }));
  }) as typeof fetch;
  try {
    const outcome = await drain.processGenericOutcome(
      admin(updates),
      { id: "o1", category_key: kind, user_id: ME, idempotency_key: `${kind}:${ME}`, attempts: 0, payload: { title: "T", body: "B", mention_id: ME, deep_link: link(ME) } },
      "http://stub.test",
      "key",
      new Date(iso),
    );
    return { outcome, updates, sent };
  } finally {
    globalThis.fetch = realFetch;
  }
}

Deno.test("the drain holds a quiet staff push overnight and sends a chat without sound", async () => {
  const held = await run("admin.card_message", "2026-12-23T23:00:00Z");
  assertEquals([held.outcome, held.sent.length], ["held", 0]);
  assertEquals(held.updates[0].next_attempt_at, "2026-12-24T08:00:00.000Z");
  const chat = await run("admin.creator_reply", "2026-12-23T23:00:00Z");
  assertEquals(chat.sent.length, 1);
  assertEquals((chat.sent[0].payload as Record<string, unknown>).silent, true);
  assertEquals(chat.sent[0].deep_link, link(ME));
  const day = await run("admin.creator_reply", "2026-12-23T12:00:00Z");
  assertEquals((day.sent[0].payload as Record<string, unknown>).silent, undefined);
});

// ---- replies to our texts ----
const form = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
Deno.test("a reply is kept; carrier words, empty texts and failures never break the webhook", async () => {
  const calls: Record<string, unknown>[] = [];
  const ok = { rpc: (_: string, a: Record<string, unknown>) => { calls.push(a); return Promise.resolve({ data: true, error: null }); } };
  assertEquals(await recordSmsReply(ok, form({ From: "+2348030000001", Body: " Is it on? ", MessageSid: "SM1" })), true);
  assertEquals(calls, [{ p_from: "+2348030000001", p_body: "Is it on?", p_sid: "SM1" }]);
  assertEquals(await recordSmsReply(ok, form({ From: "+1", Body: "", NumMedia: "1", MessageSid: "MM1" })), true);
  for (const f of [{ From: "+1", Body: "START", MessageSid: "SM2" }, { From: "+1", Body: "", MessageSid: "SM3" }, { From: "+1", Body: "hi" }]) {
    assertEquals(await recordSmsReply(ok, form(f as Record<string, string>)), false);
  }
  assertEquals(calls.length, 2);
  assertEquals(await recordSmsReply({ rpc: () => Promise.reject(new Error("down")) }, form({ From: "+1", Body: "x", MessageSid: "SM4" })), false);
  assertEquals(await recordSmsReply({ rpc: () => Promise.resolve({ data: null, error: { message: "no such function" } }) }, form({ From: "+1", Body: "x", MessageSid: "SM5" })), false);
});

Deno.test("STOP and HELP answer before a reply is ever kept", async () => {
  const src = await Deno.readTextFile(new URL("../../twilio-inbound-sms/index.ts", import.meta.url));
  const [stop, help, keep] = ["if (STOP_KEYWORDS.has(keyword))", "if (HELP_KEYWORDS.has(keyword))", "await recordSmsReply("].map((x) => src.indexOf(x));
  assert(stop > 0 && stop < help && help < keep);
  assertEquals(src.split("recordSmsReply(").length, 2);
});
