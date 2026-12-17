// MINGLA-INVARIANT: I-4928-MESSAGE-SEND-LANE | issue #4928 | The send_unfinished_v1 lane sends each claimed person exactly one message by the campaign's own method, sends nothing for a person the claim refuses (paid, already messaged, no longer reachable), records every provider answer, sends nothing while marketing-send is not live, and the generic Blast resolver refuses the unfinished_checkouts kind so no other send path can write its contacts.
// #4928 S4 — Message / Message all, the marketing-send lane (./unfinishedMessage.ts).
// Fails on revert: drop the claim check and U-2 sends to a paid person; drop the channel filter and
// U-1 sends twice; drop the live gate and U-5 calls a provider; drop the resolver throw and U-9
// resolves contacts through the generic path.
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  fillTokens,
  parseUnfinishedSendBody,
  renderUnfinishedMessageEmail,
  runUnfinishedSend,
  tokenValues,
  type UnfinishedDeps,
  type UnfinishedRecipient,
} from "./unfinishedMessage.ts";
import { resolveAudience } from "../_shared/marketingAudience.ts";

const EVENT = "11111111-1111-4111-8111-111111111111";
const REQ = "22222222-2222-4222-8222-222222222222";
const SMS_TEMPLATE = "{brand}: your {event} tickets are saved. Finish in one tap: {finish_link}";

function person(id: string, channel: "push" | "email" | "sms", extra: Partial<UnfinishedRecipient> = {}): UnfinishedRecipient {
  return {
    unfinishedId: id,
    channel,
    firstName: "Kemi",
    email: channel === "email" ? `${id}@guest.test` : null,
    phone: channel === "sms" ? "+2348030000000" : null,
    userId: channel === "push" ? "33333333-3333-4333-8333-333333333333" : null,
    eventId: EVENT,
    eventTitle: "Rooftop Supper",
    eventTimezone: "Africa/Lagos",
    eventSlug: "rooftop-supper",
    startsAt: "2026-12-20T18:00:00Z",
    cartLabel: "2 × General",
    brandId: "44444444-4444-4444-8444-444444444444",
    brandName: "Harmattan Club",
    brandSlug: "harmattan-club",
    brandContactEmail: null,
    ...extra,
  };
}

interface Calls {
  email: Array<{ to: string; subject: string; html: string; text: string }>;
  sms: Array<{ to: string; message: string }>;
  push: Array<{ userId: string; title: string; body: string }>;
  finish: Array<{ ledgerId: string; ok: boolean; reason: string | null }>;
  finalized: string[];
}

function fakeDeps(opts: {
  recipients: Record<string, UnfinishedRecipient[]>;
  refuse?: Set<string>;
  live?: boolean;
  failEmail?: boolean;
  replay?: boolean;
}): { deps: UnfinishedDeps; calls: Calls } {
  const calls: Calls = { email: [], sms: [], push: [], finish: [], finalized: [] };
  const claimed = new Set<string>();
  const deps: UnfinishedDeps = {
    prepare: () =>
      Promise.resolve({
        replay: opts.replay === true,
        groupId: REQ,
        campaigns: Object.keys(opts.recipients).map((channel) => ({
          id: `c-${channel}`,
          channel: channel as "push" | "email" | "sms",
          status: "sending",
        })),
      }),
    recipients: (campaignId) => Promise.resolve(opts.recipients[campaignId.slice(2)] ?? []),
    begin: (_campaignId, unfinishedId) => {
      // One per person per group, and the paid / unreachable refusals, are the database's.
      if (opts.refuse?.has(unfinishedId) || claimed.has(unfinishedId)) return Promise.resolve(null);
      claimed.add(unfinishedId);
      return Promise.resolve({ ledgerId: `l-${unfinishedId}`, messageId: `m-${unfinishedId}` });
    },
    finish: (ledgerId, ok, reason) => {
      calls.finish.push({ ledgerId, ok, reason });
      return Promise.resolve();
    },
    finalize: (campaignId) => {
      calls.finalized.push(campaignId);
      return Promise.resolve("sent");
    },
    shortLink: () => Promise.resolve("https://usemingla.com/m/55555555-5555-4555-8555-555555555555"),
    signUnsubscribe: () => Promise.resolve("unsub-token"),
    sendEmail: (input) => {
      calls.email.push(input);
      return Promise.resolve(opts.failEmail ? { ok: false, error: "provider_500" } : { ok: true });
    },
    sendSms: (input) => {
      calls.sms.push(input);
      return Promise.resolve({ ok: true });
    },
    sendPush: (input) => {
      calls.push.push(input);
      return Promise.resolve({ ok: true });
    },
    sender: () => ({ fromHeader: "Harmattan Club <harmattan-club@campaigns.usemingla.com>", replyTo: "support@usemingla.com" }),
    live: opts.live ?? true,
    webOrigin: "https://host.usemingla.com",
    unsubscribeOrigin: "https://usemingla.com/unsubscribe",
    randomToken: () => "t".repeat(43),
    sha256Hex: () => Promise.resolve("a".repeat(64)),
    log: () => {},
  };
  return { deps, calls };
}

const BODY = parseUnfinishedSendBody({
  client_request_id: REQ,
  event_id: EVENT,
  unfinished_ids: null,
  methods: {
    push: { title: "{event}", body: "Your tickets are still in your cart. Tap to finish." },
    email: {
      subject: "Your seats for {event} are still waiting",
      body: "Hi {first_name}, you were almost done booking {event} on {date}. We kept your {cart}, so it only takes a tap.\n\n{finish_link}",
    },
    sms: { body: SMS_TEMPLATE },
  },
})!;

Deno.test("U-1 one message per person, by the campaign's own method (push, email, SMS)", async () => {
  const { deps, calls } = fakeDeps({
    recipients: {
      push: [person("pia", "push")],
      email: [person("ken", "email"), person("sam", "email")],
      // A row of another method in this campaign's list is never sent here.
      sms: [person("pat", "sms"), person("ken", "email")],
    },
  });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.push.length, 1);
  assertEquals(calls.email.map((e) => e.to).sort(), ["ken@guest.test", "sam@guest.test"]);
  assertEquals(calls.sms.map((s) => s.to), ["+2348030000000"]);
  assertEquals(result.sent, 4);
  assertEquals(result.byMethod, { push: 1, email: 2, sms: 1 });
  assertEquals(calls.finalized, ["c-push", "c-email", "c-sms"]);
});

Deno.test("U-2 a person the claim refuses (paid since the quote) is never sent (SC-F3)", async () => {
  const { deps, calls } = fakeDeps({
    recipients: { email: [person("ken", "email"), person("sam", "email")] },
    refuse: new Set(["ken"]),
  });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.email.map((e) => e.to), ["sam@guest.test"]);
  assertEquals(result.dropped, 1);
  assertEquals(calls.finish.map((f) => f.ledgerId), ["l-sam"]);
});

Deno.test("U-3 sending twice in one group reaches each person once", async () => {
  const { deps, calls } = fakeDeps({ recipients: { email: [person("sam", "email"), person("sam", "email")] } });
  await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.email.length, 1);
});

Deno.test("U-4 a provider failure is recorded (the reminder comes back in SQL)", async () => {
  const { deps, calls } = fakeDeps({ recipients: { email: [person("sam", "email")] }, failEmail: true });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(result.failed, 1);
  assertEquals(calls.finish, [{ ledgerId: "l-sam", ok: false, reason: "provider_500" }]);
});

Deno.test("U-5 not live: no provider is called, each claim is closed as preview_skipped", async () => {
  const { deps, calls } = fakeDeps({
    recipients: { push: [person("pia", "push")], email: [person("sam", "email")], sms: [person("pat", "sms")] },
    live: false,
  });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.email.length + calls.sms.length + calls.push.length, 0);
  assertEquals(result.previewSkipped, 3);
  assert(calls.finish.every((f) => !f.ok && f.reason === "preview_skipped"));
});

Deno.test("U-6 a replay sends nothing", async () => {
  const { deps, calls } = fakeDeps({ recipients: { email: [person("sam", "email")] }, replay: true });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assert(result.replay);
  assertEquals(calls.email.length, 0);
});

Deno.test("U-7 the email: tokens filled, the link is the one button, brand text escaped", () => {
  const values = tokenValues(person("sam", "email", { brandName: "<script>x</script>" }), "https://usemingla.com/m/abc");
  const out = renderUnfinishedMessageEmail({
    subject: BODY.methods.email!.subject,
    body: BODY.methods.email!.body,
    values,
    brandName: "<script>x</script>",
    unsubscribeUrl: "https://usemingla.com/unsubscribe/u",
  });
  assertEquals(out.subject, "Your seats for Rooftop Supper are still waiting");
  assert(out.html.includes("Hi Kemi, you were almost done booking Rooftop Supper on"));
  assert(out.html.includes("2 × General"));
  assertEquals(out.html.split("Finish booking</a>").length - 1, 1, "one Finish booking button");
  assert(!out.html.includes("<script>x</script>"));
  assert(out.html.includes("https://usemingla.com/unsubscribe/u"));
  assert(out.text.includes("https://usemingla.com/m/abc"));
  assert(!/\{(first_name|event|date|cart|brand|finish_link)\}/.test(out.html + out.text), "no token left unfilled");
});

Deno.test("U-8 the SMS template is 160 characters or less with the short link and the STOP line", () => {
  const values = tokenValues(person("pat", "sms"), "https://usemingla.com/m/55555555-5555-4555-8555-555555555555");
  const sms = `${fillTokens(SMS_TEMPLATE, values)}\n\nReply STOP to opt out.`;
  assert(sms.length <= 160, `SMS is ${sms.length} characters`);
});

Deno.test("U-9 parse: unknown methods, empty bodies and bad ids are refused", () => {
  const base = { client_request_id: REQ, event_id: EVENT, methods: { sms: { body: "x" } } };
  assert(parseUnfinishedSendBody(base) !== null);
  assertEquals(parseUnfinishedSendBody({ ...base, methods: { fax: { body: "x" } } }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, methods: { sms: { body: "  " } } }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, methods: {} }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, event_id: "nope" }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, unfinished_ids: ["nope"] }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, unfinished_ids: [] }), null);
});

Deno.test("U-10 the generic Blast resolver refuses the unfinished_checkouts kind (no contact path)", async () => {
  let message = "";
  try {
    // deno-lint-ignore no-explicit-any
    await resolveAudience({} as any, {
      kind: "unfinished_checkouts",
      brand_id: "44444444-4444-4444-8444-444444444444",
      event_id: EVENT,
      unfinished_ids: null,
    }, "c-email");
  } catch (error) {
    message = String(error);
  }
  assert(message.includes("unfinished_audience_uses_its_own_lane"));
});
