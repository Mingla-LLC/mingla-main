// #4959 Admin texts — the opt-out link page (SC-13) and the delivery reports (spec §6.3, §6.4).
//
//   O-1  /u/<code> posts { text_code }: a known code writes ONE sms suppression (scope marketing, reason
//        admin_text_link) for that delivery's number; a bad or unknown code writes nothing; a GET never opts out.
//   O-2  the next text campaign leaves that number out as "Opted out of texts".
//   O-3  delivery reports: Termii's "Message Sent" leaves an Admin text accepted ("Not confirmed"), DELIVERED
//        delivers it, a failure never overwrites a delivery, Twilio 21610 fails it as recipient_opted_out and
//        suppresses the number; a report that cannot be applied never breaks the webhook.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { __setTextCodeClientFactory, handler } from "./index.ts";
import {
  applyAdminTextReport,
  termiiAdminTextReport,
  twilioAdminTextReport,
} from "../_shared/adminTextDeliveryStatus.ts";
import { loadTextSuppressions } from "../admin-send-email/text.ts";
import { textReachFor } from "../admin-send-email/textRules.ts";
import { parseSmsCountrySwitches } from "../_shared/smsCountrySwitches.ts";

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  function chain(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "update" | "insert" = "select";
    let patch: Row | null = null;
    let rows: Row[] = [];
    let single = false;
    let range: [number, number] | null = null;
    const run = () => {
      const all = (tables[table] ??= []);
      if (op === "insert") {
        for (const r of rows) all.push({ id: crypto.randomUUID(), ...r });
        return { data: rows, error: null };
      }
      let hit = all.filter((r) => filters.every((f) => f(r)));
      if (op === "update" && patch) for (const r of hit) Object.assign(r, patch);
      if (range) hit = hit.slice(range[0], range[1] + 1);
      return single ? { data: hit[0] ?? null, error: null } : { data: hit.map((r) => ({ ...r })), error: null };
    };
    const api: Record<string, unknown> = {
      select: () => api,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), api),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), api),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), api),
      not: (k: string, _o: string, v: unknown) => (filters.push((r) => (r[k] ?? null) !== v), api),
      order: () => api,
      range: (a: number, b: number) => ((range = [a, b]), api),
      update: (p: Row) => ((op = "update"), (patch = p), api),
      insert: (r: Row | Row[]) => ((op = "insert"), (rows = Array.isArray(r) ? r : [r]), api),
      maybeSingle: () => ((single = true), api),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return api;
  }
  return { from: chain, tables };
}

async function withEnv<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { url: Deno.env.get("SUPABASE_URL"), key: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") };
  Deno.env.set("SUPABASE_URL", "https://issue4959.supabase.test");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-4959");
  try {
    return await fn();
  } finally {
    saved.url === undefined ? Deno.env.delete("SUPABASE_URL") : Deno.env.set("SUPABASE_URL", saved.url);
    saved.key === undefined ? Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY") : Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", saved.key);
    __setTextCodeClientFactory(null);
  }
}

let ip = 0;
const post = (body: unknown, method = "POST") =>
  new Request("https://issue4959.supabase.test/functions/v1/self-serve-unsubscribe", {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${(ip += 1)}` },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });

Deno.test("#4959 O-1 a known code opts that number out once; a bad or unknown code, or a GET, writes nothing", async () => {
  await withEnv(async () => {
    const db = fakeDb({
      admin_text_recipient_deliveries: [{ id: "d1", optout_code: "AbCd1234", recipient_phone: "+2348030000001" }],
      channel_suppressions: [],
      marketing_unsubscribes: [],
    });
    __setTextCodeClientFactory(() => db);
    assertEquals((await handler(post({}, "GET"))).status, 405);
    assertEquals((await handler(post({ text_code: "short" }))).status, 400);
    assertEquals((await handler(post({ text_code: "ZZZZ9999" }))).status, 400);
    assertEquals(db.tables.channel_suppressions.length, 0);
    const ok = await handler(post({ text_code: "AbCd1234" }));
    assertEquals(ok.status, 200);
    assertEquals((await ok.json()).ok, true);
    assertEquals(
      db.tables.channel_suppressions.map((r) => `${r.channel}:${r.scope}:${r.reason}:${r.contact}`),
      ["sms:marketing:admin_text_link:+2348030000001"],
    );
    assertEquals(db.tables.marketing_unsubscribes.map((r) => r.contact_phone), ["+2348030000001"]);
  });
});

Deno.test("#4959 O-2 the next text campaign leaves an opted-out number out (SC-13, SC-3)", async () => {
  const db = fakeDb({
    channel_suppressions: [{ contact: "+2348030000001", channel: "sms", scope: "marketing", reason: "admin_text_link", created_at: "2026-12-19T10:00:00Z" }],
    marketing_unsubscribes: [{ contact_phone: "+2348030000002" }],
  });
  const suppressions = await loadTextSuppressions(db);
  const switches = parseSmsCountrySwitches({
    marketingServiceSid: null,
    countries: [{ country: "NG", marketingEnabled: true, sender: "termii", registrationRequired: false, registrationDone: false }],
  }, { US: true, NG: true });
  const reach = textReachFor([
    { person_key: "u:1", phone_e164: "+2348030000001", marketing_consent: "yes" },
    { person_key: "u:2", phone_e164: "+2348030000002", marketing_consent: "yes" },
    { person_key: "u:3", phone_e164: "+2348030000003", marketing_consent: "yes" },
  ], { body: "Mingla: hi", switches, suppressions, now: new Date("2026-12-19T09:00:00Z") });
  assertEquals(reach.reasons.opted_out, 2);
  assertEquals(reach.recipients.map((r) => r.recipient_phone), ["+2348030000003"]);
});

Deno.test("#4959 O-3 delivery reports reach the Admin text ledger and never over-promise (SC-12, R4)", async () => {
  const db = fakeDb({
    admin_text_recipient_deliveries: [
      { id: "a", provider_message_id: "tm-1", status: "accepted", recipient_phone: "+2348030000001" },
      { id: "b", provider_message_id: "SM2", status: "accepted", recipient_phone: "+12125550123" },
      { id: "c", provider_message_id: "tm-3", status: "delivered", recipient_phone: "+2348030000003" },
    ],
    channel_suppressions: [],
  });
  const rows = db.tables.admin_text_recipient_deliveries;
  assertEquals(await applyAdminTextReport(db, termiiAdminTextReport("tm-1", "Message Sent")), 0);
  assertEquals(rows[0].status, "accepted", "Message Sent is not a delivery: Admin reads Not confirmed");
  await applyAdminTextReport(db, termiiAdminTextReport("tm-1", "DELIVERED"));
  assertEquals(rows[0].status, "delivered");
  await applyAdminTextReport(db, termiiAdminTextReport("tm-3", "Expired"));
  assertEquals(rows[2].status, "delivered", "a late failure never un-delivers");
  await applyAdminTextReport(db, twilioAdminTextReport("SM2", "undelivered", "21610", "Unsubscribed recipient"));
  assertEquals([rows[1].status, rows[1].failed_reason], ["failed", "recipient_opted_out"]);
  assertEquals(db.tables.channel_suppressions.map((r) => `${r.contact}:${r.scope}`), ["+12125550123:marketing"]);
  assertEquals(termiiAdminTextReport("x", "DND Active").reason, "recipient_opted_out");
  // A client that cannot run the update never breaks the webhook.
  assertEquals(await applyAdminTextReport({ from: () => ({ update: () => ({ eq: () => ({}) }) }) }, termiiAdminTextReport("x", "DELIVERED")), 0);
});
