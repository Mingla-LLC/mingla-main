// #4962 — deliverability on the other campaign-domain paths: host "Message all" (guarded, paced,
// holdable: D3), the alert outbox drain (D9: email on hold and lift only), the two-tier sender
// allowlist (D12) and the open-signal guard (I-EMAIL-NO-OPEN-SIGNAL). Demo brand: Harmattan Club.
//
// MINGLA-INVARIANT: I-EMAIL-NO-OPEN-SIGNAL | issue #4962 | nothing that ranks, gates or paces email reads an open (opened_at, open_count, open_tracking_eligible_at): deliverability.ts and the SQL engagement / pacing / reputation functions (O-1; strict-grep gate .github/scripts/strict-grep/issue-4962-email-deliverability.mjs).
// MINGLA-INVARIANT: I-SENDER-DOMAIN-ALLOWLIST | issue #4962 | every campaign-path From domain is campaigns.usemingla.com or updates.usemingla.com (CAMPAIGN_SENDER_DOMAINS), or news.usemingla.com for Admin campaigns; anything else throws campaign_sender_domain_not_allowed (S-1).
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  brandCampaignSender,
  CAMPAIGN_SENDER_DOMAINS,
  NEWS_SENDER_DOMAIN,
} from "../_shared/email/brandCampaignSender.ts";
import { drainDeliverabilityAlerts, hostAlertEmail } from "./deliverability.ts";
import { handleEmailOptOut, messageAllLedgerId } from "../marketing-unsubscribe/emailOptOut.ts";
import { signUnsubscribeToken } from "../_shared/marketingTokens.ts";
import {
  parseUnfinishedSendBody,
  runUnfinishedSend,
  type UnfinishedDeps,
  type UnfinishedEmailGate,
  type UnfinishedRecipient,
} from "./unfinishedMessage.ts";

const EVENT = "49620000-0000-4000-8000-0000000000e1";
const REQ = "49620000-0000-4000-8000-0000000000f1";
const BRAND = "49620000-0000-4000-8000-0000000000b2";

function person(id: string): UnfinishedRecipient {
  return {
    unfinishedId: id, channel: "email", firstName: "Kemi", email: `${id}@guest.test`, phone: null, userId: null,
    eventId: EVENT, eventTitle: "Rooftop Supper", eventTimezone: "Africa/Lagos", eventSlug: "rooftop-supper",
    startsAt: "2026-12-30T18:00:00Z", cartLabel: "2 × General", brandId: BRAND, brandName: "Harmattan Club",
    brandSlug: "harmattan-club", brandContactEmail: null,
  };
}

const BODY = parseUnfinishedSendBody({
  client_request_id: REQ,
  event_id: EVENT,
  unfinished_ids: null,
  methods: { email: { subject: "Your seats for {event}", body: "Hi {first_name}. {finish_link}" } },
})!;

function messageAll(people: UnfinishedRecipient[], gate?: (emails: string[]) => Promise<UnfinishedEmailGate>, domain?: string) {
  const sent: Array<{ to: string; from: string }> = [];
  const finished: Array<{ ledgerId: string; ok: boolean; providerId: string | null | undefined }> = [];
  const finalized: string[] = [];
  const ledger = new Set<string>();
  const deps: UnfinishedDeps = {
    prepare: () => Promise.resolve({
      replay: false, groupId: REQ,
      campaigns: [{ id: "c-email", channel: "email", status: "sending", payload: { subject: "Your seats for {event}", body_text: "Hi {first_name}. {finish_link}" } }],
    }),
    recipients: (_c, after, limit) =>
      Promise.resolve(people.filter((p) => !ledger.has(p.unfinishedId) && (after === null || p.unfinishedId > after)).slice(0, limit)),
    begin: (_c, id) => {
      ledger.add(id);
      return Promise.resolve({ ledgerId: `l-${id}`, messageId: `m-${id}` });
    },
    finish: (ledgerId, ok, _reason, providerId) => {
      finished.push({ ledgerId, ok, providerId });
      return Promise.resolve();
    },
    finalize: (id) => {
      finalized.push(id);
      return Promise.resolve("sent");
    },
    groupTotals: () => Promise.resolve({ sent: sent.length, failed: 0, byMethod: { push: 0, email: sent.length, sms: 0 } }),
    shortLink: () => Promise.resolve("https://usemingla.com/m/x"),
    signUnsubscribe: () => Promise.resolve("u"),
    sendEmail: (input) => {
      sent.push({ to: input.to, from: input.from });
      return Promise.resolve({ ok: true, providerId: `re_${input.to}` });
    },
    sendSms: () => Promise.resolve({ ok: true }),
    sendPush: () => Promise.resolve({ ok: true }),
    smsWindowOpen: () => true,
    sender: (brand, d) => brandCampaignSender(brand, d),
    ...(domain === undefined ? {} : { senderDomain: () => Promise.resolve(domain) }),
    ...(gate === undefined ? {} : { emailGate: (_c: string, _b: string, emails: string[]) => gate(emails) }),
    live: true,
    webOrigin: "https://host.usemingla.com",
    unsubscribeOrigin: "https://usemingla.com/unsubscribe",
    randomToken: () => "t".repeat(43),
    sha256Hex: () => Promise.resolve("a".repeat(64)),
    now: () => Date.parse("2026-12-19T12:00:00Z"),
    log: () => {},
  };
  return { deps, sent, finalized, ledger, finished };
}

Deno.test("M-1 no gate (absent dep): Message all is unchanged", async () => {
  const h = messageAll([person("a"), person("b")]);
  const r = await runUnfinishedSend("actor", BODY, h.deps);
  assertEquals(h.sent.map((s) => s.to), ["a@guest.test", "b@guest.test"]);
  assertEquals(h.sent[0].from, "Harmattan Club <harmattanclub@campaigns.usemingla.com>");
  assertEquals([r.done, r.emailWaiting], [true, undefined]);
  assertEquals(h.finalized, ["c-email"]);
});

Deno.test("M-2 the guard drops blocked addresses with their reason; never says complaint", async () => {
  const h = messageAll([person("a"), person("b"), person("c")], () =>
    Promise.resolve({
      blocked: new Map([["b@guest.test", "undeliverable" as const], ["c@guest.test", "opted_out" as const]]),
      allowed: null,
      stop: null,
    }));
  const r = await runUnfinishedSend("actor", BODY, h.deps);
  assertEquals(h.sent.map((s) => s.to), ["a@guest.test"]);
  assertEquals(r.droppedReasons, { undeliverable: 1, opted_out: 1 });
  assertEquals(h.finalized, ["c-email"]);
});

Deno.test("M-3 paced: only allowed addresses go; the campaign waits (not finalized) and the repeat continues", async () => {
  let allowed = new Set(["a@guest.test"]);
  const h = messageAll([person("a"), person("b")], () => Promise.resolve({ blocked: new Map(), allowed, stop: null }));
  const first = await runUnfinishedSend("actor", BODY, h.deps);
  assertEquals(h.sent.map((s) => s.to), ["a@guest.test"]);
  assertEquals([first.done, first.emailWaiting], [false, "paced"]);
  assertEquals(h.finalized, [], "a paced campaign is not closed");
  assert(!h.ledger.has("b"), "the waiting person is not in the ledger, so the repeat picks them up");
  allowed = new Set(["b@guest.test"]);
  const second = await runUnfinishedSend("actor", BODY, h.deps);
  assertEquals(h.sent.map((s) => s.to), ["a@guest.test", "b@guest.test"]);
  assertEquals([second.done, h.finalized], [true, ["c-email"]]);
});

Deno.test("M-4 held: nothing sent, the campaign waits; a gate failure waits too (never sent unchecked)", async () => {
  const held = messageAll([person("a")], () => Promise.resolve({ blocked: new Map(), allowed: null, stop: "held" }));
  const r = await runUnfinishedSend("actor", BODY, held.deps);
  assertEquals([held.sent.length, r.done, r.emailWaiting, held.finalized.length], [0, false, "held", 0]);
  const broken = messageAll([person("a")], () => Promise.reject(new Error("guard down")));
  const r2 = await runUnfinishedSend("actor", BODY, broken.deps);
  assertEquals([broken.sent.length, r2.done, r2.emailWaiting, broken.finalized.length], [0, false, "paced", 0]);
});

Deno.test("M-5 past the event deadline: nothing more is sent and the campaign closes", async () => {
  const h = messageAll([person("a")], () => Promise.resolve({ blocked: new Map(), allowed: null, stop: "past_event" }));
  const r = await runUnfinishedSend("actor", BODY, h.deps);
  assertEquals([h.sent.length, r.done, h.finalized], [0, true, ["c-email"]]);
});

Deno.test("M-6 Message all follows the brand's tier (updates.)", async () => {
  const h = messageAll([person("a")], undefined, "updates.usemingla.com");
  await runUnfinishedSend("actor", BODY, h.deps);
  assertEquals(h.sent[0].from, "Harmattan Club <harmattanclub@updates.usemingla.com>");
});

Deno.test("S-1 the two-tier allowlist: default campaigns., updates. allowed, anything else throws", () => {
  const brand = { name: "Harmattan Club", slug: "harmattan-club", contactEmail: null };
  assertEquals(brandCampaignSender(brand).fromAddress, "harmattanclub@campaigns.usemingla.com");
  assertEquals(brandCampaignSender(brand).domain, "campaigns.usemingla.com");
  assertEquals(brandCampaignSender(brand, "updates.usemingla.com").fromAddress, "harmattanclub@updates.usemingla.com");
  for (const bad of ["usemingla.com", "news.usemingla.com", "evil.example.com", "campaigns.usemingla.com.evil.test", ""]) {
    assertThrows(() => brandCampaignSender(brand, bad), Error, "campaign_sender_domain_not_allowed");
  }
  assertEquals([...CAMPAIGN_SENDER_DOMAINS], ["campaigns.usemingla.com", "updates.usemingla.com"]);
  assertEquals(NEWS_SENDER_DOMAIN, "news.usemingla.com");
});

Deno.test("A-1 the outbox: ops for every alert; the host only on hold and lift (D9); a failure stays unsent", async () => {
  const done: Array<{ id: unknown; ok: unknown; error: unknown }> = [];
  const alerts = [
    { id: "w", kind: "brand_warning", brand_id: BRAND, brand_name: "Harmattan Club", campaign_id: null, payload: {}, host_recipients: [] },
    { id: "h", kind: "brand_held", brand_id: BRAND, brand_name: "Harmattan Club", campaign_id: null, payload: {}, host_recipients: ["owner@harmattan.test"] },
    { id: "l", kind: "brand_lifted", brand_id: BRAND, brand_name: "Harmattan Club", campaign_id: null, payload: {}, host_recipients: ["owner@harmattan.test"] },
  ];
  const client = {
    rpc: (name: string, args: Record<string, unknown>) => {
      if (name === "mkt_deliverability_alerts_claim_v1") return Promise.resolve({ data: alerts, error: null });
      done.push({ id: args.p_id, ok: args.p_ok, error: args.p_error });
      return Promise.resolve({ data: null, error: null });
    },
  };
  const ops: string[] = [];
  const hosts: Array<{ to: string[]; subject: string; body: string[] }> = [];
  const out = await drainDeliverabilityAlerts(client, {
    ops: (subject) => {
      ops.push(subject);
      return Promise.resolve(true);
    },
    host: (to, subject, body) => {
      hosts.push({ to, subject, body });
      return Promise.resolve(subject.includes("back on") ? false : true);
    },
  });
  assertEquals(out, { claimed: 3, sent: 2, failed: 1 });
  assertEquals(ops.length, 3);
  assertEquals(hosts.map((h) => h.subject), [
    "Email campaigns are paused for Harmattan Club",
    "Email campaigns are back on for Harmattan Club",
  ]);
  const held = hosts[0].body.join(" ");
  assert(held.includes("open Messages in the Mingla Host app"));
  assert(!/@usemingla\.com|support@/.test(held), "no support address in the hold email");
  assertEquals(done, [
    { id: "w", ok: true, error: null },
    { id: "h", ok: true, error: null },
    { id: "l", ok: false, error: "host_send_failed" },
  ]);
  assertEquals(hostAlertEmail("brand_warning", "Harmattan Club"), null, "warnings are in-app only");
});

Deno.test("O-1 I-EMAIL-NO-OPEN-SIGNAL: no ranking, gating or pacing code reads an open", async () => {
  const forbidden = /opened_at|open_count|open_tracking_eligible_at/;
  const ts = await Deno.readTextFile(new URL("./deliverability.ts", import.meta.url));
  assert(!forbidden.test(ts.replace(/^\s*\/\/.*$/gm, "")), "deliverability.ts reads an open");
  const sql = await Deno.readTextFile(
    new URL("../../migrations/20290306014962_issue_4962_email_deliverability_functions.sql", import.meta.url),
  );
  for (
    const fn of [
      "public.mkt_email_engagement_v1", "public.mkt_pacing_grant_v1", "public.issue_4962_brand_metrics",
      "public.issue_4962_tier_progress", "public.mkt_reputation_evaluate_v1", "public.mkt_email_deliverable_v1",
    ]
  ) {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${fn}(`);
    assert(start >= 0, fn);
    const end = sql.indexOf("$fn$;", sql.indexOf("$fn$", start) + 4);
    const body = sql.slice(start, end).replace(/^\s*--.*$/gm, "");
    assert(!forbidden.test(body), `${fn} reads an open`);
  }
});

Deno.test("S-2 I-SENDER-DOMAIN-ALLOWLIST strict-grep: no campaign-path source hard-codes a sending subdomain", async () => {
  // Every From domain comes from CAMPAIGN_SENDER_DOMAINS / NEWS_SENDER_DOMAIN. The one literal left is the
  // pre-#4959 Admin fallback sender (ADMIN_SENDER), kept so older rows go out as they were reviewed.
  const allowed = new Set(["admin-send-email/index.ts:hello@campaigns.usemingla.com"]);
  const hits: string[] = [];
  for (const dir of ["marketing-send", "unfinished-checkout-remind", "admin-send-email"]) {
    for await (const entry of Deno.readDir(new URL(`../${dir}/`, import.meta.url))) {
      if (!entry.isFile || !entry.name.endsWith(".ts") || entry.name.includes(".test.")) continue;
      const source = (await Deno.readTextFile(new URL(`../${dir}/${entry.name}`, import.meta.url)))
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n").map((line) => line.replace(/(^|[^:])\/\/.*$/, "$1")).join("\n");
      for (const m of source.matchAll(/[a-z0-9._%+-]*@(?:[a-z0-9-]+\.)+usemingla\.com/g)) {
        const key = `${dir}/${entry.name}:${m[0]}`;
        if (!allowed.has(key)) hits.push(key);
      }
    }
  }
  assertEquals(hits, []);
});

Deno.test("M-7 Message all keeps Resend's email id on the row, so its bounces and complaints reach the brand", async () => {
  const h = messageAll([person("a"), person("b")]);
  await runUnfinishedSend("actor", BODY, h.deps);
  assertEquals(h.finished, [
    { ledgerId: "l-a", ok: true, providerId: "re_a@guest.test" },
    { ledgerId: "l-b", ok: true, providerId: "re_b@guest.test" },
  ]);
});

Deno.test("U-1 an unsubscribe from a Message all email marks its own row through the signed ledger id", async () => {
  Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", "issue-4962-test-secret-not-a-real-key-0123456789");
  const LEDGER = "49620000-0000-4000-8000-00000000a001";
  assertEquals(messageAllLedgerId(`unfinished-message:${LEDGER}`), LEDGER);
  assertEquals(messageAllLedgerId("unfinished-message:l-a"), null, "only a uuid ledger id");
  assertEquals(messageAllLedgerId(EVENT), null, "a Blast campaign id is not a ledger id");
  const rpcs: Array<{ name: string; args: unknown }> = [];
  const updates: unknown[] = [];
  const admin = {
    rpc: (name: string, args: unknown) => {
      rpcs.push({ name, args });
      return Promise.resolve({ data: 1, error: null });
    },
    from: (table: string) => {
      // deno-lint-ignore no-explicit-any
      const chain: any = {
        insert: () => chain, select: () => chain, eq: () => chain,
        update: (v: unknown) => {
          updates.push({ table, v });
          return chain;
        },
        maybeSingle: () => Promise.resolve({ data: { name: "Harmattan Club" }, error: null }),
        then: (r: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(r),
      };
      return chain;
    },
  };
  const token = await signUnsubscribeToken({
    campaign_id: `unfinished-message:${LEDGER}`, recipient_email: "a@guest.test", brand_id: BRAND,
  });
  const res = await handleEmailOptOut(new Request(`https://usemingla.com/unsubscribe/${token}`, { method: "POST" }), admin, token);
  assertEquals(res.status, 200);
  assertEquals(rpcs, [{ name: "mkt_unfinished_message_unsubscribed_v1", args: { p_ledger_id: LEDGER } }]);
  assertEquals(updates, [], "no update by a campaign id that is not a uuid");
});
